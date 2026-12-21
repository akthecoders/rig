// Standalone AppKit host. Never sends global input or selects another app.
import AppKit
import SwiftUI
import WebKit
import AVFoundation

// Used only by the isolated --speech-panel build. The microphone and audio
// output are replaced at their edges. The app still produces each reply WAV.
@MainActor enum PanelAudio {
    static weak var current: VoiceWorkspaceSession?
    static var send: ((String) -> Void)?
    static var replies=0
    static var prepared=[String:String]()
    static let prompts=[
        "Go to documents.","Go to another tab.","Set the next step to check the backlog.",
        "Repeat that.","Cancel review.","Set the next step to check the incident.",
        "Set the next step to check the release.","End conversation."
    ]
    static func output(_ data:Data) throws {
        try require(data.count > 44 && data.prefix(4) == Data("RIFF".utf8))
        replies += 1
    }
    static func heard(_ phrase:String) async throws -> String {
        let revision = ProcessInfo.processInfo.environment["RIG_GUIDE_REVISION"]
        let spoken = try await Bridge.transport(JSONEncoder().encode(["text":phrase]),voice:"speak",revision:revision)
        try require(spoken.count > 44 && spoken.prefix(4) == Data("RIFF".utf8))
        let rate = Double(spoken[24..<28].reversed().reduce(UInt32(0)) { $0 << 8 | UInt32($1) })
        try require(rate == 16000 || rate == 24000)
        let samples = try VoiceSamples(rate:rate)
        let format = try require(AVAudioFormat(standardFormatWithSampleRate:rate,channels:1))
        let count = (spoken.count-44)/2
        let buffer = try require(AVAudioPCMBuffer(pcmFormat:format,frameCapacity:UInt32(count)))
        buffer.frameLength = buffer.frameCapacity
        for i in 0..<count {
            let j = 44+2*i
            let raw = UInt16(spoken[j]) | UInt16(spoken[j+1]) << 8
            buffer.floatChannelData![0][i] = Float(Int16(bitPattern:raw))/32768
        }
        samples.add(buffer)
        return try await NativeVoice.text("transcribe",samples.wav(),revision:revision)
    }
}
struct ProbeMarker: NSViewRepresentable {
    @MainActor static weak var screen:VoiceScreenRegistry?
    @MainActor static weak var commands:PrivateCommandSession?
    @MainActor private static var firstReview=true
    @MainActor static func countdown(_ duration:Int) -> Int {
        guard firstReview else { return duration }
        firstReview=false
        return min(duration,950)
    }
    let name: String
    final class Marker: NSView {
        var label = ""
        override func hitTest(_ point:NSPoint) -> NSView? { nil }
    }
    func makeNSView(context:Context) -> Marker {
        let marker = Marker()
        marker.label = name
        return marker
    }
    func updateNSView(_ view:Marker,context:Context) { view.label = name }
}
enum DriverError: Error { case notReady }
@MainActor func require<T>(_ input:T?, line:Int = #line) throws -> T {
    guard let v=input else { print("No value", line); throw DriverError.notReady }
    return v
}
@MainActor func require(_ input:Bool,_ why:String = "",line:Int = #line) throws {
    if !input { print("Fail",line,why); throw DriverError.notReady }
}
@main enum GuideRunner {
    @MainActor static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let delegate=Launcher()
        app.delegate=delegate
        withExtendedLifetime(delegate){ app.run() }
    }
}
@MainActor final class Launcher:NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification:Notification) {
        Task { @MainActor in
            do {
                if ["--assistant","--speech-panel","--active-screen"].contains(CommandLine.arguments.dropFirst().first ?? "") { try await runAssistant() }
                else if CommandLine.arguments.dropFirst().first == "--teaching" { try await runTeaching() }
                else if CommandLine.arguments.dropFirst().first == "--settings" { try await runSettings() }
                else if CommandLine.arguments.dropFirst().first == "--loopback" { try await runLoopback() }
                else { try await runPanel() }
                print("Passed native guide"); exit(0)
            }
            catch { print(error); exit(1) }
        }
    }
    func runTeaching() async throws {
        let model = RigState()
        try await model.refresh()
        try await model.seed()
        try await model.selectTask(try require(model.assistantTasks.first { $0.str("reference") == "DEV-284" }))
        let session=model.webGuide
        // Teaching is a foreground-only feature. A nonactivating accessory
        // panel can lose the key window as soon as the WKWebView renders.
        let panel=NSPanel(contentRect:NSRect(x:0,y:0,width:1080,height:750),
                          styleMask:[.titled,.closable],backing:.buffered,defer:false)
        panel.title="Rig • Local teaching verification"
        panel.isReleasedWhenClosed=false
        panel.hidesOnDeactivate=false
        let host=NSHostingView(rootView:FixtureTeachingView(model:model).environment(\.scenePhase,.active))
        panel.contentView=host
        defer { session.detach();model.guide.revoke();panel.close() }
        panel.center()
        NSApp.activate()
        panel.makeKeyAndOrderFront(nil)
        model.guide.bindWindow(panel)
        session.attach(localSite:true)
        @MainActor func marker(_ label:String) -> NSView? {
            var pending:[NSView]=[host]
            while let view=pending.popLast() {
                if let item=view as? ProbeMarker.Marker, item.label==label, item.window===panel,
                   !item.isHiddenOrHasHiddenAncestor, !item.visibleRect.isEmpty { return item }
                pending.append(contentsOf:view.subviews)
            }
            return nil
        }
        @MainActor func wait(_ label:String, _ ready:()->Bool) async throws {
            for _ in 0..<100 {
                host.layoutSubtreeIfNeeded()
                if model.guide.foreground && !model.busy && ready() { return }
                try await Task.sleep(for:.milliseconds(50))
            }
            print("Teaching timeout",label,"foreground",model.guide.foreground,"active",NSApp.isActive,
                  "key",panel.isKeyWindow,"visible",panel.occlusionState.contains(.visible),"site",session.failureStage,
                  "route",session.route?.rawValue ?? "none","outcome",session.outcome ?? "none",
                  "service",session.logQuery?.service.rawValue ?? "none","finished",marker("replay") != nil,
                  "pending",marker("confirm") != nil,"navigation",model.guide.status)
            throw DriverError.notReady
        }
        @MainActor func tap(_ label:String) async throws {
            try await wait(label) { marker(label) != nil }
            try await Task.sleep(for:.milliseconds(180))
            let item=try require(marker(label))
            item.scrollToVisible(item.bounds)
            host.layoutSubtreeIfNeeded()
            try await Task.sleep(for:.milliseconds(120))
            try require(model.guide.foreground && !item.visibleRect.isEmpty, "Teaching lost its foreground target.")
            let p=item.convert(NSPoint(x:item.visibleRect.midX,y:item.visibleRect.midY),to:nil)
            for type in [NSEvent.EventType.leftMouseDown,.leftMouseUp] {
                NSApp.postEvent(try require(NSEvent.mouseEvent(with:type,location:p,modifierFlags:[],
                    timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:panel.windowNumber,
                    context:nil,eventNumber:1,clickCount:1,pressure:1)),atStart:false)
            }
            try await Task.sleep(for:.milliseconds(160))
        }
        @MainActor func saved() async throws -> Record {
            let response=try await model.rpc("guide.template.list",scoped:true)
            try require(response.rows("templates").count==1)
            return try require(response.rows("templates").first)
        }
        try await wait("loopback") { session.localSite && session.isVisible(.logs) && session.verifiedURL?.path=="/overview" }
        try await tap("record")
        try await tap("logs")
        try await tap("query")
        try await tap("review")
        try await tap("name")
        let editor=try require(panel.firstResponder as? NSTextView)
        editor.insertText("Routing error investigation",replacementRange:editor.selectedRange())
        try await tap("save")
        try await wait("saved") { marker("replay") != nil }
        let initial=try await saved()
        try require(initial.str("revision")=="1" && initial.rows("steps").first?.str("expectedOutcome")=="logs.matches.v1")
        try await tap("replay")
        try await tap("parameter.media")
        try await wait("selected service") { marker("selected.media") != nil }
        try await tap("confirm")
        try await wait("new service") { marker("replay") != nil && session.logQuery?.service == .media }
        try require(session.outcome == "logs.matches.v1" && session.logQuery?.level == .error)
        try require(try await saved().rows("steps").first?.str("service") == "routing")
        try await tap("v1")
        try await wait("changed fixture") { marker("v2") != nil }
        try await tap("replay")
        try await tap("confirm")
        try await wait("pause for drift") { marker("keep") != nil && session.outcome=="logs.matches.v2" }
        try require(try await saved().str("revision")=="1")
        try await tap("keep")
        try await wait("retained") { marker("replay") != nil }
        try require(try await saved().str("revision")=="1")
        try await tap("replay")
        try await tap("confirm")
        try await wait("drift before page replacement") { marker("revise") != nil }
        let changed = await session.activate(.history,permitted:{ model.guide.foreground })
        try require(changed && session.route == .history)
        let restored = await session.activate(.logs,query:FixtureLogQuery(service:.routing,level:.error,revised:true),permitted:{ model.guide.foreground })
        try require(restored && session.outcome=="logs.matches.v2")
        try await wait("stale revision denied") { marker("replay") != nil && marker("revise") == nil }
        try require(try await saved().str("revision")=="1")
        try await tap("replay")
        try await tap("confirm")
        try await tap("revise")
        try await wait("revision saved") { marker("replay") != nil }
        let revised=try await saved()
        try require(revised.str("templateId")==initial.str("templateId") && revised.str("revision")=="2" &&
                    revised.rows("steps").first?.str("expectedOutcome")=="logs.matches.v2" && revised.rows("history").count==1)
        print("Teaching UI replayed for another service, paused on drift, retained the template, denied a stale revision and saved a current one with history.")
    }

    func runLoopback() async throws {
        let session = WebGuideSession()
        let panel = NSPanel(contentRect:NSRect(x:40,y:40,width:540,height:340),
                            styleMask:[.titled,.nonactivatingPanel],backing:.buffered,defer:false)
        panel.title = "Rig • Local site verification"
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.contentView = NSHostingView(rootView:WebGuideView(session:session))
        defer { session.detach(); panel.close() }
        panel.center()
        panel.orderFrontRegardless()
        panel.makeKey()
        session.attach(localSite:true)
        for _ in 0..<110 {
            if session.attachmentID == nil || session.isVisible(.overview) { break }
            try await Task.sleep(for:.milliseconds(50))
        }
        let home = try require(session.verifiedURL)
        try require(session.localSite && home.scheme == "http" && home.host == "127.0.0.1" &&
                    home.port != nil && home.path == "/overview" && session.outcome == "overview.v1",
                    "Loopback overview did not verify: " + session.failureStage)
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 3
        let independent = URLSession(configuration:config)
        defer { independent.invalidateAndCancel() }
        let (bytes, response) = try await independent.data(from:home)
        try require(bytes.isEmpty && (response as? HTTPURLResponse)?.statusCode == 404 &&
                    session.verifiedURL == home, "An unrelated reader must receive no fixture data.")
        let attachment = try require(session.attachmentID)
        let allow = { @MainActor in panel.isVisible && panel.isKeyWindow && session.attachmentID == attachment }
        // An accessory panel can finish loading before AppKit settles the key window.
        if !panel.isKeyWindow { panel.makeKey() }
        for _ in 0..<40 {
            if allow() { break }
            try await Task.sleep(for:.milliseconds(50))
        }
        try require(allow(), "The practice panel could not regain its key window.")
        try require(await session.activate(.history,permitted:allow), "History navigation failed " + session.failureStage)
        try require(session.verifiedURL == home.deletingLastPathComponent().appendingPathComponent("history") &&
                    session.outcome == "history.v1")
        for (service, revised, outcome) in [(FixtureLogQuery.Service.routing,false,"logs.matches.v1"),
                                            (.media,false,"logs.matches.v1"),(.media,true,"logs.empty.v2")] {
            let query = FixtureLogQuery(service:service,level:.error,revised:revised)
            try require(await session.activate(.logs,query:query,permitted:allow))
            try require(session.logQuery == query && session.outcome == outcome && session.verifiedURL?.path == "/logs")
        }
        let denied = await session.activate(.history,permitted:{ false })
        try require(!denied && session.attachmentID == nil && session.verifiedURL == nil)
        session.attach(localSite:true)
        for _ in 0..<110 {
            if session.attachmentID == nil || session.isVisible(.overview) { break }
            try await Task.sleep(for:.milliseconds(50))
        }
        let next = try require(session.attachmentID)
        try require(next != attachment && session.presentedPage?.route == .overview)
        setenv("RIG_PROBE_WRONG_BODY","1",1)
        defer { unsetenv("RIG_PROBE_WRONG_BODY") }
        let altered = await session.activate(.history,permitted:{ session.attachmentID == next })
        try require(!altered && session.verifiedURL == nil && session.outcome == nil,
                    "A served body with the expected URL and title must still match its observation.")
        print("Verified loopback, unrelated reader denial, changed parameters and outcome, revocation, reattachment and wrong-body rejection.")
    }

    // The key and pointer events stay entirely inside this disposable
    // AppKit process. Do not ask for control over the desktop or other apps.
    func runAssistant() async throws {
        let model = RigState()
        try await model.refresh()
        try await model.seed()
        let base = try require(ProcessInfo.processInfo.environment["HARNESS_HOME"])
        let root = base + "/dispatch"
        try FileManager.default.createDirectory(atPath:root,withIntermediateDirectories:false)
        let project = try await model.rpc("project.add",["name":"Dispatch","root":root])
        try await model.refresh()
        let expectedID = try require(model.projects.first { $0.str("name") == "Dispatch" }).str("id")
        try require(!project.isEmpty && !expectedID.isEmpty)
        try await model.selectTask(try require(model.assistantTasks.first { $0.str("reference")=="DEV-284" }))
        let original = model.session
        if CommandLine.arguments.contains("--speech-panel") {
            if ProcessInfo.processInfo.environment["RIG_GUIDE_PROVIDER"] != nil {
                await model.voice.check()
                try require(model.voice.speakLocal && !model.voice.talkLocal)
                model.question = "What am I working on?"
                try await model.ask()
                try require(!model.inference && model.narration.contains("Retry failed webhooks"))
                try require(model.narration == model.answer || model.narration.hasPrefix(model.answer))
                model.clearPrompt()
            }
            // Prepare fixed audio before showing the panel. The one-use challenge
            // is always generated and recognized live, after a rendered review.
            for phrase in ProcessInfo.processInfo.environment["RIG_GUIDE_PROVIDER"] == nil ? PanelAudio.prompts : ["What is binary search?"] {
                PanelAudio.prepared[phrase]=try await PanelAudio.heard(phrase)
            }
        }
        let panel = NSPanel(contentRect:NSRect(x:40,y:40,width:1300,height:810),
                            styleMask:[.titled,.nonactivatingPanel],backing:.buffered,defer:false)
        panel.level = .floating
        panel.title = "Rig • Isolated assistant verification"
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        defer { panel.close() }
        let host = NSHostingView(rootView:RigWorkspace(model:model,assistant:false).environment(\.scenePhase,.active))
        panel.contentView = host
        panel.center()
        panel.orderFrontRegardless()
        panel.makeKey()
        @MainActor func controls(_ name:String) -> NSView? {
            var stack:[NSView] = [host]
            while let view = stack.popLast() {
                if let marker = view as? ProbeMarker.Marker, marker.label == name, marker.window === panel,
                   !marker.isHiddenOrHasHiddenAncestor, !marker.visibleRect.isEmpty { return marker }
                stack.append(contentsOf:view.subviews)
            }
            return nil
        }
        @MainActor func waitFor(_ what:String,_ condition:()->Bool) async throws {
            for _ in 0..<85 {
                host.layoutSubtreeIfNeeded()
                if condition() { return }
                try await Task.sleep(for:.milliseconds(50))
            }
            print("Window flags",model.guide.foreground,"request",String(describing:model.workspaceSwitch),"panel",controls("Chooser") != nil,"pending",model.question,"voice",model.voice.revision != nil)
            print("Timeout",what,"busy",model.busy,"taskTab",model.taskTab,"notice",model.notice,"answer",model.answer)
            if let screen=ProbeMarker.screen { print("Rendered controls",screen.capture(model,workspace:true)?.controls ?? []) }
            throw DriverError.notReady
        }
        @MainActor func command(_ prompt:String) async throws {
            try require(!model.busy)
            model.question = prompt
            model.run { try await model.ask() }
            try await waitFor("request") { !model.busy }
        }
        @MainActor func press(_ name:String) async throws {
            try await waitFor(name) { controls(name) != nil }
            try await Task.sleep(for:.milliseconds(180))
            // Let the chooser finish replacing its temporary transition view.
            try await waitFor(name + " after layout") { controls(name) != nil && model.guide.foreground }
            let button = try require(controls(name))
            let location = button.convert(NSPoint(x:button.bounds.midX,y:button.bounds.midY),to:nil)
            try require(model.guide.foreground)
            for type in [NSEvent.EventType.leftMouseDown,.leftMouseUp] {
                let press = try require(NSEvent.mouseEvent(with:type,location:location,modifierFlags:[],
                                     timestamp:ProcessInfo.processInfo.systemUptime,
                                     windowNumber:panel.windowNumber,context:nil,eventNumber:1,clickCount:1,pressure:1))
                NSApp.postEvent(press,atStart:false)
            }
        }
        try await waitFor("ready") { model.guide.foreground && !model.busy && controls("Ask Rig") != nil }
        try require(!model.guide.canReview(.documents))
        try await press("Task Focus")
        try await waitFor("hidden side panels") { controls("Show panels") != nil && model.session == original }
        try await press("Show panels")
        try await waitFor("restored panels") { controls("Task Focus") != nil && model.session == original }
        print("Task Focus toggled in the intended panel without changing sessions.")
        if CommandLine.arguments.contains("--active-screen") {
            let screen=try require(ProbeMarker.screen)
            @MainActor func read()->VoiceScreenObservation? { screen.capture(model,workspace:true) }
            try require(read()?.focused == false)
            let files=model.sourceFiles
            try await files.load(model)
            try await files.add(model,name:"route/review.ts",kind:"source",contents:"let limit = 3")
            files.text="let limit = 4"
            try await files.flush(model)
            model.taskTab="files"
            try await waitFor("native source editor") { read()?.controls.contains("sourceEditor") == true }
            files.selection=NSRange(location:4,length:5)
            try await waitFor("editor selection") { read()?.file?.cursor == NSRange(location:4,length:5) }
            let source=try require(read())
            try require(source.matchesSelectionRead(["summary":"limit","detail":"limit"],snapshot:files.file))
            let commands=try require(ProbeMarker.commands)
            commands.present()
            @MainActor func readyToType(_ review:Bool) async throws {
                var last:VoiceScreenObservation?, stable=0
                try await waitFor("stable private command input") {
                    guard panel === NSApp.keyWindow, model.guide.foreground, !model.busy, !files.checking,
                          commands.presented, commands.sameLocation, !commands.processing,
                          controls("Private input") != nil, (controls("Private review") != nil) == review,
                          let seen=read(), seen.surface == "task" else { stable=0; return false }
                    stable = last == seen ? stable+1 : 0
                    last=seen
                    return stable >= 3
                }
            }
            let stream=commands.stream
            var turn=0
            @MainActor func runCommand(_ text:String) async throws {
                turn += 1
                try await readyToType(!commands.review.isEmpty)
                commands.input=text
                commands.submit(workspace:{ true },navigate:{ _ in })
                try require(commands.processing,"Command did not start in the active window.")
                try await waitFor("private command reply") { !commands.processing }
                try require(commands.presented && commands.stream == stream,"Private command interrupted at turn "+String(turn))
            }
            try await runCommand("Replace file named route slash review dot ts saying let limit = 5")
            try require(commands.detail.contains("+let limit = 5"),"A command creates a staged private draft.")
            try await runCommand("Save file draft")
            let expired=commands.review
            try require(expired.hasPrefix("Confirm "))
            try await readyToType(true)
            commands.input=expired
            try await waitFor("expired private draft challenge") { commands.review.isEmpty }
            try require(commands.stream == stream && commands.detail.isEmpty && commands.input.isEmpty && commands.choices.isEmpty)
            try await runCommand(expired)
            try require(commands.review.isEmpty)
            try await runCommand("Save file draft")
            try require(commands.review.hasPrefix("Confirm ") && commands.detail.contains("limit"))
            try await runCommand("Discard proposed file draft")
            try require(commands.summary.contains("Cleared the unsaved proposal."))
            commands.close()
            let file=try require(source.file)
            let saved=try await model.rpc("file.open",["fileId":file.item.id],scoped:true)
            try require(saved.str("text") == "let limit = 4","The stale challenge cannot commit its proposal.")
            print("An expired command discarded its choices, kept the proposal for fresh review and refused a replay.")
            try await files.showDiff(model)
            try await waitFor("native diff") { read()?.controls.contains("sourceDiff") == true }
            let diff=try require(read())
            try require(files.diff?.contains("+let limit = 4")==true && diff.file?.diff == true && diff.file?.cursor.length == 0)
            try require(!diff.controls.contains("sourceEditor") && model.session==original)
            model.taskTab="overview"
            try await waitFor("left diff") { read()?.file == nil }
            try await model.simulate()
            try await model.preview()
            try await model.confirmPreview()
            let quote="Retry server errors twice with exponential backoff."
            let block=try require(model.body.rows("blocks").first { $0.str("text")==quote })
            model.comment=["anchor":["blockId":block.str("id"),"from":0,"to":quote.count,"quote":quote],"message":"Which delay?"]
            try require(read()==nil,"A dialog hides the document.")
            try await model.postComment()
            try await model.inspect()
            try await waitFor("native editor and attached suggestion") {
                read()?.suggestion?.id==model.suggestion.str("suggestionId") && read()?.document != nil
            }
            let doc=try require(read())
            try require(doc.file==nil && doc.thread?.id==model.discussion.str("threadId") && doc.controls.contains("documentEditor"))
            try require(doc.controls.contains("suggestionDiff"))
            model.closeDocument()
            try await waitFor("comparison hidden") { read()?.surface=="task" && read()?.suggestion == nil }
            try await model.selectTask(try require(model.assistantTasks.first { $0.str("reference")=="INC-42" }))
            try await waitFor("rendered chart") { read()?.chart != nil }
            try require(read()?.file == nil && read()?.document == nil && model.session != original)
            model.taskTab="documents"
            try await waitFor("chart hidden") { read()?.chart == nil && read()?.surface=="task" }
            print("Active native screen verified editor selection, diff, masked dialog, pending wording, attached thread and chart with stale references removed.")
            return
        }
        let workKey = try require(NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:[.command,.shift],
                           timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:panel.windowNumber,
                           context:nil,characters:"L",charactersIgnoringModifiers:"L",isARepeat:false,keyCode:37))
        NSApp.postEvent(workKey,atStart:true)
        try await waitFor("voice panel without microphone") { controls("Voice start") != nil }
        try require(!model.workVoice.microphoneOn && !model.workVoice.conversing)
        if CommandLine.arguments.contains("--speech-panel") {
            let s=try require(PanelAudio.current)
            try await waitFor("voice ready") { s.routeOffered && !s.checking && !s.clearing }
            try require(!s.consent && !s.voice.conversing)
            @MainActor func ready() async throws {
                for _ in 0..<450 {
                    if PanelAudio.send != nil && s.voice.conversing && s.stage == .running && !s.processing { return }
                    if s.stage == .ended { break }
                    try await Task.sleep(for:.milliseconds(60))
                }
                print("Turn unavailable",s.stage,s.status,s.voice.phase,s.voice.issue,PanelAudio.replies)
                throw DriverError.notReady
            }
            @MainActor func say(_ phrase:String) async throws {
                try await ready()
                let recognized:String
                if let fixed=PanelAudio.prepared[phrase] { recognized=fixed }
                else { recognized=try await PanelAudio.heard(phrase) }
                print("Generated turn",PanelAudio.replies+1,"panel",model.taskTab)
                let prior=PanelAudio.replies
                let send=try require(PanelAudio.send)
                PanelAudio.send=nil
                send(recognized)
                try await ready()
                try require(PanelAudio.replies == prior+1 && model.session == original && !s.voice.microphoneOn)
            }
            if let destination=ProcessInfo.processInfo.environment["RIG_GUIDE_PROVIDER"] {
                let previousNote=model.notes["nextStep"]
                let offer = try require(s.voice.workChat)
                try require(offer.destination == destination && offer.model == "probe-model" && !s.local)
                s.consent=true
                try require(!s.consentedRoute && !s.voice.conversing)
                s.approveQuestions(offer,enabled:true)
                try require(s.consentedRoute)
                let tab = model.taskTab
                try await press("Voice start")
                try await say("What is binary search?")
                try require(s.summary.contains("Connected answer.") && s.review.isEmpty &&
                            model.taskTab == tab && !s.replayAvailable && model.notes["nextStep"] == previousNote)
                s.end(close:true)
                try require(!s.consent && s.approvedChat == nil && !s.voice.conversing)
                print("Connected question used the selected model with local audio, fresh consent and inert reply.")
                return
            }
            try require(s.local)
            s.consent=true
            try await press("Voice start")
            try await say("Go to documents.")
            try require(model.taskTab == "documents")
            try await say("Go to another tab.")
            try require(model.taskTab != "documents")
            let initial=model.notes["nextStep"]
            try await say("Set the next step to check the backlog.")
            let challenge=s.review
            try require(challenge.hasPrefix("Confirm "))
            try await say("Repeat that.")
            try require(s.review==challenge && model.notes["nextStep"] == initial)
            try await say("Cancel review.")
            try require(s.review.isEmpty && s.summary.contains("Nothing was approved") && model.notes["nextStep"] == initial)
            try await say("Set the next step to check the incident.")
            try require(s.review.hasPrefix("Confirm "))
            try await say(s.review+".")
            try require(s.review.isEmpty && model.notes["nextStep"]?.lowercased().contains("incident") == true,
                        "The generated challenge must succeed without a typed fallback.")
            let saved=model.notes["nextStep"]
            try await say("Set the next step to check the release.")
            try require(s.review.hasPrefix("Confirm "))
            let late=try await PanelAudio.heard(s.review+".")
            let old=try require(PanelAudio.send)
            PanelAudio.send=nil
            let secondary=NSPanel(contentRect:NSRect(x:30,y:30,width:360,height:180),styleMask:[.titled,.nonactivatingPanel],backing:.buffered,defer:false)
            secondary.isReleasedWhenClosed=false
            secondary.hidesOnDeactivate=false
            secondary.orderFrontRegardless()
            secondary.makeKey()
            try await waitFor("lost review window") { !panel.isKeyWindow && !s.voice.conversing }
            old(late)
            try await Task.sleep(for:.milliseconds(250))
            try require(model.notes["nextStep"] == saved && !s.voice.conversing)
            secondary.close()
            panel.makeKey()
            try await waitFor("original key window") { model.guide.foreground && !s.presented }
            NSApp.postEvent(workKey,atStart:true)
            try await waitFor("reopen with no consent") { controls("Voice start") != nil && s.local && !s.checking && !s.clearing }
            try require(!s.consent && !s.voice.conversing)
            s.consent=true
            try await press("Voice start")
            try await ready()
            let stop=try require(PanelAudio.prepared["End conversation."])
            let finish=try require(PanelAudio.send)
            PanelAudio.send=nil
            finish(stop)
            try await waitFor("spoken stop") { !s.voice.conversing && !s.voice.microphoneOn }
            try require(model.session == original && model.notes["nextStep"] == saved)
            print("Generated speech passed foreground navigation, correction, review repeat, denial, confirmation, wrong-window cancellation and spoken stop. Reply WAVs",PanelAudio.replies,"typed fallbacks 0.")
            return
        }
        let escape = try require(NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:[],
                           timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:panel.windowNumber,
                           context:nil,characters:"\u{1b}",charactersIgnoringModifiers:"\u{1b}",isARepeat:false,keyCode:53))
        NSApp.postEvent(escape,atStart:true)
        try await waitFor("closed voice panel") { controls("Voice start") == nil }
        print("Shortcut opened Work by voice without recording. Escape closed it.")
        let event = try require(NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:[.command,.shift],
                           timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:panel.windowNumber,
                           context:nil,characters:"J",charactersIgnoringModifiers:"J",isARepeat:false,keyCode:38))
        NSApp.postEvent(event,atStart:true)
        try await waitFor("shortcut opened companion") { model.guide.canReview(.documents) }
        print("Shortcut mounted the companion.")
        try require(!model.busy && model.guide.foreground)
        try await command("Go to the Another tab.")
        try await waitFor("other tab picker") { model.workspaceSwitch == .tab && controls("Chooser") != nil }
        try require(model.guide.grant == nil && model.session == original)
        try await press("Cancel")
        try await waitFor("picker dismissal") { model.workspaceSwitch == nil }
        try await command("Go to Documents.")
        try await waitFor("target proposal") { model.navigationProposal?.target == .documents }
        try require(model.guide.grant == nil && model.taskTab != "documents")
        try await press("Act · Open once")
        try await waitFor("tab switch") { model.taskTab == "documents" && model.guide.grant == nil }
        print("Confirmed target opened the Documents tab.")
        try await command("Go to another project.")
        try await waitFor("project picker") { model.workspaceSwitch == .project && controls("Chooser") != nil }
        try require(model.session == original)
        try await press("Cancel")
        try await waitFor("return to work") { model.workspaceSwitch == nil }
        try await command("Open project Dispatch.")
        try require(model.session == original)
        try await press("Open this project")
        try await waitFor("project change") { model.activeProject == expectedID && model.session.isEmpty && !model.busy }
        print("Confirmed destination changed the selected project.")
    }

    func runPanel() async throws {
        let app=NSApplication.shared
        let model=RigState()
        try await model.refresh()
        try await model.seed()
        try await model.selectTask(try require(model.assistantTasks.first { $0.str("reference")=="DEV-284" }))
        let scope=try require(GuideScope(model:model))
        try require(model.capabilities.contains("macWebGuide.v1"))
        let session=model.webGuide, guide=model.guide
        @MainActor func panel()->NSPanel {
            let p=NSPanel(contentRect:NSRect(x:40,y:40,width:660,height:440),
                styleMask:[.titled,.nonactivatingPanel],backing:.buffered,defer:false)
            p.level = .floating
            p.hidesOnDeactivate=false
            p.isReleasedWhenClosed=false
            p.title="Rig • Isolated guidance check"
            return p
        }
        let first=panel(),other=panel()
        defer { session.detach(); guide.revoke(); first.close(); other.close() }
        // Exercise the real task navigation control before injecting race cases.
        @MainActor func check(_ fields:Record) async throws -> Record { try await model.rpc("guide.authorize",fields,scoped:true) }
        first.setContentSize(NSSize(width:880,height:620))
        first.center()
        let workspace=NSHostingView(rootView:WorkScreen(m:model,registerGuide:false))
        first.contentView=workspace
        first.orderFrontRegardless()
        first.makeKey()
        guide.bindWindow(first)
        for _ in 0..<100 {
            if guide.foreground { break }
            try await Task.sleep(for:.milliseconds(50))
        }
        try require(guide.foreground,"The task window must be in the foreground.")
        workspace.layoutSubtreeIfNeeded()
        guide.open(mode:.act,scope:scope)
        try require(guide.grant==nil)
        workspace.rootView=WorkScreen(m:model,registerGuide:true)
        try await Task.sleep(for:.milliseconds(250))
        workspace.layoutSubtreeIfNeeded()
        guide.open(mode:.guide,scope:scope)
        try require(guide.grant?.targets.contains(.documents)==true,"The task Documents control must be visible.")
        await guide.request(target:.documents,scope:scope,authorize:check,stillCurrent:{true})
        try require(guide.highlighted == .documents && model.taskTab != "documents")
        guide.open(mode:.act,scope:scope)
        await guide.request(target:.documents,scope:scope,authorize:check,stillCurrent:{true})
        try require(guide.grant == nil && model.taskTab == "documents","Act must select the actual task tab.")
        first.contentView=nil
        let stack=NSStackView()
        stack.orientation = .vertical
        let host=NSHostingView(rootView:WebGuideView(session:session))
        stack.addArrangedSubview(host)
        host.widthAnchor.constraint(equalToConstant:480).isActive=true
        host.heightAnchor.constraint(equalToConstant:250).isActive=true
        first.contentView=stack
        var opened=0
        @MainActor func register(_ target:GuideTarget)->GuideControlMarker.ViewMarker {
            let view=GuideControlMarker.ViewMarker()
            view.guide=guide; view.target=target; view.enabled=true
            view.activate={ opened += 1; return true }
            view.verify={ opened==1 }
            stack.addArrangedSubview(view)
            view.widthAnchor.constraint(equalToConstant:80).isActive=true
            view.heightAnchor.constraint(equalToConstant:24).isActive=true
            return view
        }
        let marker=register(.documents)
        _ = register(.attachedHistory)
        _ = register(.attachedLogs)
        if let screen=NSScreen.main { first.setFrameOrigin(NSPoint(x:screen.visibleFrame.midX-330,y:screen.visibleFrame.midY-220)) }
        first.orderFrontRegardless()
        first.makeKey()
        guide.bindWindow(first)
        session.attach()
        for _ in 0..<100 {
            if session.isVisible(.history) && guide.foreground { break }
            try await Task.sleep(for:.milliseconds(60))
        }
        try require(session.verifiedURL == WebGuideRoute.overview.url,"Fixture rejected at \(session.failureStage)")
        try require(session.isVisible(.history))
        let moved=await session.activate(.history,permitted:{true})
        try require(moved && session.verifiedURL == WebGuideRoute.history.url)
        let back=await session.activate(.overview,permitted:{true})
        try require(back && session.verifiedURL == WebGuideRoute.overview.url)
        if !guide.foreground {
            guide.open(mode:.act,scope:scope)
            try require(guide.grant == nil && opened == 0)
        }
        try require(guide.foreground,"Panel active=\(app.isActive) key=\(first.isKeyWindow) visible=\(first.isVisible) unoccluded=\(first.occlusionState.contains(.visible))")
        guide.open(mode:.act,scope:scope,additionalTargets:[.attachedHistory])
        await guide.request(target:.attachedHistory,scope:scope,authorize:check,stillCurrent:{true},attached:session)
        try require(guide.status == "Opened Attached tab history.")
        let originalQuery = FixtureLogQuery(service:.routing,level:.error,revised:false)
        let changedQuery = FixtureLogQuery(service:.media,level:.error,revised:false)
        try require(await session.activate(.logs,query:originalQuery,permitted:{true}))
        let originalPage = try require(session.presentedPage)
        let priorOutcome = session.outcome
        guide.open(mode:.act,scope:scope,additionalTargets:[.attachedHistory])
        await guide.request(target:.attachedHistory,scope:scope,authorize:{ fields in
            let result = try await check(fields)
            try require(await session.activate(.logs,query:changedQuery,permitted:{true}))
            return result
        },stillCurrent:{true},attached:session)
        try require(guide.grant == nil && session.presentedPage != originalPage &&
                    session.logQuery == changedQuery && session.outcome == priorOutcome,
                    "An approval from a different filter must not navigate, even with the same outcome.")
        var outcomes: [String] = []
        for revised in [false,true] {
            guide.open(mode:.act,scope:scope,additionalTargets:[.attachedLogs])
            let query = FixtureLogQuery(service:.media,level:.error,revised:revised)
            await guide.request(target:.attachedLogs,scope:scope,authorize:check,stillCurrent:{true},
                                attached:session,query:query,observed:{ outcomes.append($0) })
            try require(session.verifiedURL == WebGuideRoute.logs.url && guide.grant == nil,"Fixture log authorization")
        }
        try require(outcomes == ["logs.matches.v1","logs.empty.v2"],"Replay must see a changed outcome")
        let recorded:Record = ["target":"attached.logs","service":"media","level":"error",
                               "parameter":"service","expectedOutcome":outcomes[0]]
        let create:Record = ["name":"Investigate queues","steps":[recorded],"expectedTaskRevision":scope.revision]
        let saved = try await model.rpc("guide.template.save", create, scoped:true)
        let templates = try await model.rpc("guide.template.list", scoped:true)
        let stored = try require(templates.rows("templates").first { $0.str("templateId") == saved.str("templateId") })
        let replay = GuideReplayReference(templateId:stored.str("templateId"),revision:stored.str("revision"),position:0)
        session.detach()
        session.attach(localSite:true)
        for _ in 0..<130 {
            if session.isVisible(.logs) && guide.foreground { break }
            try await Task.sleep(for:.milliseconds(50))
        }
        try require(session.localSite && session.verifiedURL?.host == "127.0.0.1","New attachment must be isolated.")
        @MainActor func replayLogs(_ query:FixtureLogQuery) async throws -> String? {
            var seen:String?
            guide.open(mode:.act,scope:scope,additionalTargets:[.attachedLogs])
            try require(guide.grant != nil, "A visible control is required for template replay.")
            guide.submit(target:.attachedLogs,scope:scope,model:model,attached:session,query:query,
                         replay:replay,replayCurrent:{true},observed:{seen=$0})
            for _ in 0..<120 {
                if guide.grant == nil { break }
                try await Task.sleep(for:.milliseconds(40))
            }
            try require(guide.grant == nil,"Template navigation did not finish.")
            return seen
        }
        let expected = try require(stored.rows("steps").first).str("expectedOutcome")
        let differentService = FixtureLogQuery(service:.routing,level:.error,revised:false)
        let updatedSite = FixtureLogQuery(service:.media,level:.error,revised:true)
        try require(try await replayLogs(differentService) == expected && session.logQuery == differentService,
                    "Saved template did not reach the new service.")
        try require(try await replayLogs(updatedSite) == "logs.empty.v2" && session.outcome != expected,
                    "A changed outcome must remain observable.")
        let unchanged = try await model.rpc("guide.template.list",scoped:true)
        try require(unchanged.rows("templates").first?.str("revision") == replay.revision)
        var changed = create
        changed["templateId"]=replay.templateId
        changed["expectedRevision"]=replay.revision
        changed["name"]="Inspect queue replays"
        let revised = try await model.rpc("guide.template.save",changed,scoped:true)
        try require(try await replayLogs(differentService) == nil && session.logQuery == updatedSite,
                    "A superseded template must never navigate.")
        _ = try await model.rpc("guide.template.remove",["templateId":replay.templateId,
            "expectedRevision":revised.str("revision"),"expectedTaskRevision":scope.revision],scoped:true)
        try require(try await replayLogs(differentService) == nil && session.logQuery == updatedSite,
                    "A withdrawn template must never navigate.")
        print("Saved and replayed a template on the isolated site. A changed observation left the template unchanged. Stale and deleted revisions did not navigate.")
        guide.open(mode:.guide,scope:scope)
        let id=try require(guide.grant?.id)
        guide.admitTranscript("Open documents",grantID:id)
        try require(GuideTarget.from(guide.input) == .documents)
        await guide.request(target:.documents,scope:scope,authorize:check,stillCurrent:{true})
        try require(guide.highlighted == .documents && opened==0)
        guide.open(mode:.act,scope:scope)
        await guide.request(target:.documents,scope:scope,authorize:check,stillCurrent:{true})
        try require(opened==1 && guide.grant==nil)
        guide.open(mode:.act,scope:scope)
        await guide.request(target:.documents,scope:scope,authorize:{ fields in
            let proof=try await check(fields); guide.revoke(); return proof
        },stillCurrent:{true})
        try require(opened==1 && guide.grant==nil)
        guide.open(mode:.act,scope:scope)
        await guide.request(target:.documents,scope:scope,authorize:{ fields in
            let proof=try await check(fields); marker.isHidden=true; return proof
        },stillCurrent:{true})
        try require(opened==1 && guide.grant==nil)
        marker.isHidden=false
        guide.open(mode:.act,scope:scope)
        await guide.request(target:.documents,scope:scope,authorize:{ fields in
            let proof=try await check(fields)
            marker.removeFromSuperview()
            _ = register(.documents)
            return proof
        },stillCurrent:{true})
        try require(opened==1 && guide.grant==nil)
        guide.open(mode:.act,scope:scope)
        await guide.request(target:.documents,scope:scope,authorize:check,stillCurrent:{false})
        try require(opened==1 && guide.grant==nil)
        guide.open(mode:.act,scope:scope)
        await guide.request(target:.documents,scope:scope,authorize:{ fields in
            let proof=try await check(fields); other.makeKeyAndOrderFront(nil); first.orderOut(nil); return proof
        },stillCurrent:{true})
        try require(opened==1 && guide.grant==nil)
        session.detach()
        try require(session.verifiedURL==nil && !session.isVisible(.overview))
        try await runSettings(other)
    }
    // This probe only checks the nonpersistent WebKit document. The standalone
    // path never opens a window, requests foreground authority or drives input.
    func runSettings(_ host:NSWindow? = nil) async throws {
        let settings = NativeSettingsSession()
        defer { settings.close() }
        await settings.start(initialSection:"connectors") { _ in }
        let settingsPage = try require(settings.web)
        host?.contentView = settingsPage
        if host == nil { settingsPage.frame = NSRect(x:0,y:0,width:950,height:740) }
        var initialized = false
        for _ in 0..<100 {
            if settings.unavailable { break }
            let ready = try? await settingsPage.evaluateJavaScript("document.querySelector('#settings-content')?.hidden === false && document.querySelectorAll('#route-fields .route').length === 8 && document.querySelector('#route-embed') && document.activeElement.closest('section')?.id === 'connectors'")
            if ready as? Bool == true { initialized = true; break }
            try await Task.sleep(for:.milliseconds(60))
        }
        try require(initialized && !settings.unavailable, "Settings should render all eight roles, including the optional embedding comparison, in the native sheet")
        try require(!settingsPage.configuration.websiteDataStore.isPersistent)
    }
}
