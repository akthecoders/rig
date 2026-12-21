import AVFoundation
import Foundation
import Testing
@testable import HarnessMac

@Test(.enabled(if: ProcessInfo.processInfo.environment["HARNESS_NODE"] != nil))
func rewriteFailureDistinguishesInlineFormatFromOtherBridgeErrors() async throws {
    let node = try #require(ProcessInfo.processInfo.environment["HARNESS_NODE"])
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? FileManager.default.removeItem(at: root) }
    let cli = root.appendingPathComponent("inline-fixture.mjs")
    try "for await (const _ of process.stdin) {} process.exitCode = 65;".write(to: cli, atomically: true, encoding: .utf8)
    let config = ["HARNESS_NODE": node, "HARNESS_CLI": cli.path, "HOME": root.path]
    try await Bridge.$clientEnvironment.withValue(config) {
        do {
            _ = try await Bridge.transport(Data("{}".utf8), voice: "rewrite")
            Issue.record("A rejected replacement must not be shown as a successful edit.")
        } catch let error as RequestError {
            #expect(error.code == "VOICE_OUTPUT")
            #expect(error.reason.contains("one usable line"))
        }
        await #expect(throws: BridgeError.self) {
            _ = try await Bridge.transport(Data("{}".utf8), voice: "ask")
        }
    }
}

@Test
func nativeVoiceProducesCanonicalBoundedPCM() throws {
    for rate in [44100.0,48000.0] {
        let source = try VoiceSamples(rate:rate)
        #expect(throws:VoiceIssue.self){try source.wav()}
        let format = try #require(AVAudioFormat(standardFormatWithSampleRate:rate,channels:2))
        let buffer = try #require(AVAudioPCMBuffer(pcmFormat:format,frameCapacity:UInt32(rate)))
        buffer.frameLength = buffer.frameCapacity
        for sample in 0..<Int(rate) {
            buffer.floatChannelData![0][sample] = sin(Float(sample)*0.05)/3
        }
        source.add(buffer)
        let wav = try source.wav()
        #expect(wav.prefix(4) == Data("RIFF".utf8))
        #expect(wav[24..<28] == Data([128,62,0,0]))
        #expect((31000...32044).contains(wav.count))
        for _ in 0..<30 {source.add(buffer)}
        let capped = try source.wav()
        #expect(capped.count <= 928044)
        #expect(capped.count > 927000)
    }
}

// Opt-in. Generated speech, no access to the microphone or output device.
@Test(.enabled(if:ProcessInfo.processInfo.environment["RIG_SPEECH_TEST"] == "1"))
@MainActor
func nativeVoiceWithOptInDaemon() async throws {
    let env = ProcessInfo.processInfo.environment
    let node = try #require(env["HARNESS_NODE"])
    let root = URL(fileURLWithPath:#filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent().path
    let fm = FileManager.default
    let dir = "/private/tmp/rig-speech-\(UUID())"
    try fm.createDirectory(atPath:dir,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
    defer {try? fm.removeItem(atPath:dir)}
    let config = ["HARNESS_NODE":node,"HARNESS_HOME":dir,"HARNESS_CLI":root+"/src/cli.ts",
                  "PATH":"/usr/bin:/bin","HOME":try #require(env["HOME"]),"RIG_MAC_VOICE":"1"]
    let server = Process()
    server.executableURL = URL(fileURLWithPath:node)
    server.arguments = [root+"/src/daemon.ts","--voice"]
    server.environment = config
    try server.run()
    defer { if server.isRunning { server.terminate() };server.waitUntilExit() }
    for _ in 0..<160 {
        if fm.fileExists(atPath:dir+"/local.sock") || !server.isRunning {break}
        try await Task.sleep(for:.milliseconds(50))
    }
    try #require(server.isRunning)
    try await Bridge.$clientEnvironment.withValue(config) {
        let model = RigState()
        try await model.refresh()
        try await model.seed()
        let task = try #require(model.assistantTasks.first{$0.str("reference") == "INC-42"})
        try await model.selectTask(task)
        model.notes["nextStep"] = "Kai Liu is the on-call engineer for the delivery incident INC-42."
        model.edited(note:true)
        try await model.saveNote()
        let before = model.checkpoint.str("checkpointRevision")
        await model.voice.check()
        try #require(model.voice.ready)
        let warm = try await Bridge.transport(Data("{}".utf8),voice:"warm",revision:model.voice.revision)
        #expect(!warm.isEmpty)
        model.question = "What am I working on?"
        try await model.ask()
        #expect(!model.inference && model.answer.lowercased().contains("delivery latency"))
        model.question = "What is my next step?"
        try await model.ask()
        #expect(!model.inference && model.answer.contains("Kai Liu"))
        let initialTab = model.taskTab
        model.question = "Show me documents."
        try await model.ask()
        #expect(model.navigationProposal?.target == .documents)
        #expect(model.guide.grant == nil && model.taskTab == initialTab)
        model.clearPrompt()
        #expect(model.navigationProposal == nil)
        @MainActor func transcript(_ phrase:String) async throws -> String {
            let request = try JSONEncoder().encode(["text":phrase])
            let spoken = try await Bridge.transport(request,voice:"speak")
            try #require(model.voice.talkLocal)
            try #require(spoken.count > 44 && spoken.prefix(4) == Data("RIFF".utf8))
            let rate = Double(spoken[24..<28].reversed().reduce(UInt32(0)) { $0 << 8 | UInt32($1) })
            try #require(rate == 16000 || rate == 24000)
            let pcm = try VoiceSamples(rate:rate)
            let format = try #require(AVAudioFormat(standardFormatWithSampleRate:rate,channels:1))
            let count = (spoken.count-44)/2
            let buffer = try #require(AVAudioPCMBuffer(pcmFormat:format,frameCapacity:UInt32(count)))
            buffer.frameLength = buffer.frameCapacity
            for i in 0..<count {
                let j = 44+2*i
                let raw = UInt16(spoken[j]) | UInt16(spoken[j+1]) << 8
                buffer.floatChannelData![0][i] = Float(Int16(bitPattern:raw))/32768
            }
            pcm.add(buffer)
            return try await NativeVoice.text("transcribe",pcm.wav())
        }
        let stop = try await transcript("End conversation.")
        #expect(NativeVoice.isEndRequest(stop), "Heard \(stop)")
        for (phrase, action) in [("Go to another project.", WorkspaceSwitch.project), ("Go to another tab.", .tab)] {
            let heard = try await transcript(phrase)
            model.setTranscribedQuestion(heard)
            try await model.ask()
            #expect(model.workspaceSwitch == action, "Heard \(heard)")
            #expect(!model.inference && model.guide.grant == nil && model.taskTab == initialTab)
            model.clearPrompt()
        }
        let docs = try await transcript("Go to documents.")
        model.setTranscribedQuestion(docs)
        try await model.ask()
        #expect(model.navigationProposal?.target == .documents, "Heard \(docs)")
        model.clearPrompt()
        model.setTranscribedQuestion(try await transcript("Who is the on call engineer for the delivery incident?"))
        try #require(model.question.lowercased().contains("delivery incident"))
        let firstPrompt = model.question
        model.voice.includeCheckpoint = true
        try await model.ask()
        #expect(model.inference && model.answer.contains("Kai Liu"))
        #expect(model.question.isEmpty && model.lastPrompt == firstPrompt)
        let reply = try await Bridge.transport(JSONEncoder().encode(["text":model.answer]),voice:"speak")
        #expect(reply.count > 3200 && reply.prefix(4) == Data("RIFF".utf8))
        model.question = "Deploy INC-42"
        try await model.ask()
        #expect(!model.inference && model.choices.isEmpty)
        let after = try await model.rpc("work.get",scoped:true)
        #expect(after.str("checkpointRevision") == before)
        model.clearPrompt()
        #expect(model.lastPrompt.isEmpty && model.question.isEmpty)
        #expect(!model.voice.includeCheckpoint && model.voice.idle && model.answer.isEmpty)

        let revision = try #require(model.voice.revision)
        @MainActor func drive(_ command:String) async throws -> Record {
            try await model.voiceTurn(command,workspace:true,revision:revision,active:{true})
        }
        let parked=try await model.voiceTurn("Set the next step to park this task",workspace:false,revision:revision,active:{true})
        #expect(parked.str("review").isEmpty && parked.str("permit").isEmpty)
        #expect(model.notes["nextStep"] != "park this task")
        _ = try await drive(docs)
        #expect(model.taskTab == "documents")
        let move = try await transcript("Go to another tab.")
        _ = try await drive(move)
        #expect(model.taskTab == "sources", "Heard \(move)")
        let create = try await transcript("Create project named Cedar.")
        let proposed = try await drive(create)
        try #require(!proposed.str("review").isEmpty, "Heard \(create)")
        let spokenDecision = try await transcript(proposed.str("review")+".")
        let outcome = try await drive(spokenDecision)
        if outcome.str("summary").contains("No approval recorded") {
            // A speech error must fail closed. Use a new review, never fuzzy-match consent.
            try #require(model.selected)
            print("Voice confirmation was not recognized. Initial proposal was not applied.")
            let replacement = try await drive(create)
            _ = try await drive(replacement.str("review"))
        } else {
            print("Generated voice confirmation selected the private project.")
        }
        try #require(!model.activeProject.isEmpty && !model.selected)
        let project = model.activeProject
        let review = try await drive("Create an incident called Delivery stopped.")
        _ = try await drive(review.str("review"))
        try #require(model.selected && model.source == project && model.isIncident)
        let newFile = try await drive("Create file named retries.txt saying const retries = 2;")
        _ = try await drive(newFile.str("review"))
        let files = try await drive("List files")
        #expect(files.str("detail").contains("retries.txt"))
        let change = try await drive("Draft code for file one saying change the retries constant to 3")
        #expect(change.str("detail").contains("3"), "Expected a proposed change to the retry constant")
        #expect(change.str("detail").contains("-const retries = 2;"))
        _ = try await drive("Discard proposed file draft")
        let newDraft = try await drive("Set the next step to check the backlog")
        _ = try await drive(newDraft.str("review"))
        #expect(model.notes["nextStep"] == "check the backlog")
        let nextProject = try await transcript("Go to another project.")
        _ = try await drive(nextProject)
        #expect(model.activeProject != project && !model.selected, "Heard \(nextProject)")
        _ = try await drive("Resume DEV 284.")
        #expect(model.work.str("reference") == "DEV-284")
        await model.clearVoiceWork()
    }
}

@Test
func nativeVoiceRejectsTransientNoiseAndDelayedSpeechEcho() throws {
    var gate = ReplySpeechGate()
    var seed: UInt32 = 17
    for i in 0..<32 {
        var noise = [Float]()
        for _ in 0..<256 {
            seed = seed &* 1664525 &+ 1013904223
            noise.append((Float(seed) / Float(UInt32.max) - 0.5) * 0.08)
        }
        var click = [Float](repeating:0,count:256)
        click[24] = 0.7
        let hum:[Float] = (0..<256).map { 0.04 * sin(2 * Float.pi * 132 * Float($0) / 8000) }
        let stopped = gate.observe(i % 3 == 0 ? click:i % 3 == 1 ? noise:hum)
        #expect(!stopped)
    }
    var triggered = false, echoGate = ReplySpeechGate()
    for i in 0..<7 {
        let amplitude = Float(25+i*8) / 1000
        let pitch:Float = i % 2 == 0 ? 145:181
        let frame:[Float] = (0..<256).map { j in
            let t = 2 * Float.pi * pitch * Float(j) / 8000
            let harmonics = sin(t) + 0.45 * sin(2*t) + 0.20 * sin(3*t)
            return amplitude * harmonics
        }
        let reference = [Float](repeating:0,count:512) + frame
        let echo = ReplySpeechGate.matchesPlayback(frame,reference:reference,expectedStart:768)
        #expect(echo)
        let echoed = echoGate.observe(frame,playbackEcho:echo)
        #expect(!echoed)
        if gate.observe(frame) { triggered = true }
        if i < 4 { #expect(!triggered) }
    }
    #expect(triggered)
}

@Test
func nativeVoiceQuietContinuationInvalidatesEarlyRecognition() throws {
    func progress(_ frames:Int)->VoicePauseProgress {
        VoicePauseProgress(rate:16000,frames:frames,lastActivity:16000,confirmedVoice:true)
    }
    #expect(progress(20479).earlyMarker == nil)
    #expect(progress(20480).earlyMarker == 16000)
    #expect(!progress(28799).endpoint)
    #expect(progress(28800).canReuse(16000))
    let input = try VoiceSamples(rate:16000,detectPause:true,earlyTranscription:true)
    let format = try #require(AVAudioFormat(standardFormatWithSampleRate:16000,channels:1))
    func add(_ count:Int,_ amplitude:Float) throws {
        let buffer = try #require(AVAudioPCMBuffer(pcmFormat:format,frameCapacity:UInt32(count)))
        buffer.frameLength = buffer.frameCapacity
        for i in 0..<count { buffer.floatChannelData![0][i] = amplitude * sin(2 * Float.pi * 170 * Float(i) / 16000) }
        input.add(buffer)
    }
    try add(4800,0.12)
    try add(4800,0)
    let early = try #require(input.earlyAudio())
    #expect(input.sealAtEndpoint() == nil)
    try add(3200,0.006)
    try add(12960,0)
    let final = try #require(input.sealAtEndpoint())
    #expect(!final.canReuse(early.marker))
    #expect(early.input.samples.count == 9600)
    try add(3200,0.16)
    #expect(input.audio().samples.count == final.frames)
}

@Test
func nativeVoiceStopsOnlyWholeCommands() {
    for text in ["End conversation.", "and conversation.", "and the conversation.", "Please stop listening."] {
        #expect(NativeVoice.isEndRequest(text))
    }
    for text in ["How do I end conversation?", "Don't stop.", "What is the end conversation button?", "Stop a deployment."] {
        #expect(!NativeVoice.isEndRequest(text))
    }
}

@Test @MainActor
func nativeVoiceTrialTimings() throws {
    let timings = VoiceTrialTimings()
    timings.captured(end: 1)
    timings.playbackObserved(at: 1.1)
    #expect(timings.summary(.reply).contains("No samples"))
    timings.reset(enabled: true)
    for end in [nil, Double.nan, 2] as [Double?] {
        timings.captured(end: end)
        timings.playbackObserved(at: 1.1)
    }
    #expect(timings.summary(.reply).contains("No samples"))
    timings.captured(end: 1)
    timings.playbackObserved(at: 1.1)
    timings.playbackObserved(at: 1.3)
    #expect(timings.summary(.reply).contains("n=1, p50 100 ms, p95 100 ms"))
    for stop in [1.2, 1.3, 1.1] { timings.stopped(onset: 1, at: stop) }
    #expect(timings.summary(.stop).contains("n=3, p50 200 ms, p95 300 ms"))
    timings.clearTurn()
    timings.verifiedDisplay()
    #expect(timings.summary(.action).contains("No samples"))
    timings.reset()
    #expect(VoiceTrialTimings.Metric.allCases.allSatisfy { timings.summary($0).contains("No samples") })

    let source = try VoiceSamples(rate: 16000)
    let format = try #require(AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1))
    let buffer = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 16000))
    buffer.frameLength = 16000
    buffer.floatChannelData![0].update(repeating: 0, count: 16000)
    source.add(buffer)
    var wave = try source.wav()
    #expect(NativeVoice.firstSignalTime(wave) == nil)
    wave[44] = 32
    wave[44+3200] = 33
    #expect(NativeVoice.firstSignalTime(wave) == 0.1)
    #expect(NativeVoice.firstSignalTime(Data()) == nil)
}

@Test @MainActor
func nativeVoiceConsentExpiresOnRouteChangeAndDisconnect() {
    let voice = NativeVoice()
    var status:Record = ["revision":UUID().uuidString.lowercased(),"chat":true,"transcribe":true,"speak":true,"talkLocal":true]
    voice.applyStatus(status)
    voice.includeCheckpoint = true
    voice.sendAfter = true
    voice.speaking = true
    voice.allowInterruptions = true
    voice.applyStatus(status)
    #expect(voice.includeCheckpoint && voice.sendAfter && voice.speaking && voice.allowInterruptions)
    status["revision"] = UUID().uuidString.lowercased()
    status["chatDestination"] = "http://127.0.0.1:9900/chat"
    status["talkLocal"] = false
    voice.applyStatus(status)
    #expect(voice.chatDestination == "http://127.0.0.1:9900/chat")
    #expect(!voice.includeCheckpoint && !voice.sendAfter && !voice.speaking && !voice.allowInterruptions)
    voice.includeCheckpoint = true
    voice.sendAfter = true
    voice.speaking = true
    voice.applyStatus([:])
    #expect(!voice.includeCheckpoint && !voice.sendAfter && !voice.speaking)
    #expect(voice.chatDestination.isEmpty && !voice.canChat && voice.revision == nil)
}

@Test func fallbackReviewRequiresTwoValidDestinations() throws {
    let version=UUID().uuidString
    var config:Record=["model":"one","destination":"https://primary.invalid/chat","approval":String(repeating:"a",count:64)]
    let first=try #require(WorkChatRoute(config,revision:version))
    #expect(first.fallback == nil)
    config["fallback"]=["model":"two","destination":"http://127.0.0.1:8791/v1"]
    let next=try #require(WorkChatRoute(config,revision:version))
    #expect(next != first)
    #expect(next.fallback?.model=="two")
    config["pin"]=["reportedModel":"named:1","deploymentRevision":"blue-2"]
    config["fallback"]=["model":"two","destination":"http://127.0.0.1:8791/v1","pin":["reportedModel":"spare"]] as Record
    let pinned=try #require(WorkChatRoute(config,revision:version))
    #expect(pinned != next)
    #expect(pinned.primary.pin?.label.contains("named:1")==true)
    #expect(pinned.primary.pin?.label.contains("blue-2")==true)
    #expect(pinned.fallback?.pin?.reportedModel=="spare")
    let valid=config
    for broken:Record in [[:],["reportedModel":"a\nb"],["model":"anything"],["deploymentRevision":"a b"],["reportedModel":"https://bad.invalid"]] {
        config=valid
        config["pin"]=broken
        #expect(WorkChatRoute(config,revision:version)==nil)
        config=valid
        config["fallback"]=["model":"two","destination":"http://127.0.0.1:8791/v1","pin":broken] as Record
        #expect(WorkChatRoute(config,revision:version)==nil)
    }
    config=valid
    for url in ["http://external.invalid/","https://relay.invalid/?key=sensitive","https://user@relay.invalid/"] {
        config["fallback"]=["model":"two","destination":url]
        #expect(WorkChatRoute(config,revision:version) == nil)
    }
}

@Test @MainActor
func conversationDestinationsInvalidatePreviousConsent() {
    let voice = NativeVoice()
    var status: Record = ["revision": UUID().uuidString.lowercased(), "chat": true,
                          "transcribe": true, "speak": true, "talkLocal": false]
    voice.applyStatus(status)
    #expect(!voice.canReviewConversation)
    var labels = ["On device", "https://first.invalid/chat", "On device"]
    status["talkDestinations"] = labels
    voice.applyStatus(status)
    #expect(voice.canReviewConversation && voice.talkDestinations == labels)
    voice.sendAfter = true
    labels[1] += " → fallback https://backup.invalid/chat"
    status["talkDestinations"] = labels
    voice.applyStatus(status)
    #expect(!voice.sendAfter && voice.talkDestinations == labels)
    status["talkDestinations"] = ["On device", " ", "On device"]
    voice.applyStatus(status)
    #expect(!voice.canReviewConversation)
}

@Test @MainActor
func connectedCodeConsentIsSeparateFromChatAndRequiresLocalAudio() throws {
    let voice = NativeVoice()
    let chat: Record = ["model":"reader","destination":"https://reader.invalid/v1","approval":String(repeating:"a",count:64)]
    let code: Record = ["model":"writer","destination":"https://writer.invalid/v1","approval":String(repeating:"b",count:64),
                        "pin":["deploymentRevision":"green-2"],
                        "fallback":["model":"second","destination":"http://127.0.0.1:9900/v1","pin":["reportedModel":"writer-backup"]] as Record]
    var state: Record = ["revision":UUID().uuidString.lowercased(),"transcribe":true,"speak":true,
                         "audioLocal":true,"chat":true,"code":true,"workChat":chat,"workCode":code]
    voice.applyStatus(state)
    let chatOffer = try #require(voice.workChat)
    let codeOffer = try #require(voice.workCode)
    #expect(codeOffer.primary.pin?.deploymentRevision == "green-2")
    #expect(codeOffer.fallback?.pin?.reportedModel == "writer-backup")
    #expect(voice.activeWorkCode == nil)
    #expect(voice.admitsWorkCode(nil))
    #expect(voice.admitsWorkCode(codeOffer))
    #expect(!voice.admitsWorkCode(chatOffer))
    #expect(!voice.admitsWorkChat(codeOffer))
    #expect(!voice.admitsWorkChat(nil))
    state["workCode"] = chat
    voice.applyStatus(state)
    #expect(voice.workCode == nil)
    state["talkLocal"] = true
    state["workCode"] = code
    state["revision"] = UUID().uuidString.lowercased()
    voice.applyStatus(state)
    #expect(voice.workChat == nil)
    #expect(!voice.admitsWorkCode(codeOffer))
    #expect(voice.admitsWorkChat(nil))
    let refreshed = try #require(voice.workCode)
    #expect(voice.admitsWorkCode(refreshed))
    state["audioLocal"] = false
    voice.applyStatus(state)
    #expect(voice.workCode == nil)
    #expect(!voice.admitsWorkCode(refreshed))
}

@Test func voiceSpeechReviewPreservesCompleteAnswers() throws {
    let long = String(repeating:"A short answer. ",count:93)
    #expect(NativeVoice.speechParts(long,local:false)==[long])
    let parts = try #require(NativeVoice.speechParts(long,local:true))
    #expect(parts.count>1 && parts.allSatisfy { $0.utf16.count<=540 })
    #expect(parts.joined()==long)
    let unicode = String(repeating:"🌲",count:1601)
    let extended = try #require(NativeVoice.speechParts(unicode,local:false))
    #expect(extended.count==2 && extended.joined()==unicode)
    #expect(NativeVoice.speechParts(String(repeating:"x",count:8193),local:false)==nil)
    #expect(NativeVoice.speechParts("Confirm blue one",local:true)==["Confirm blue one"])
    #expect(NativeVoice.speechParts("  ",local:false)==nil)
}

@Test @MainActor
func cancelledVoiceReadsCannotOutliveConsentOrClearTheNextRequest() async throws {
    let voice=NativeVoice()
    let original=voice.generation
    var started=false, crossed=false
    let first=Task { @MainActor in
        try await voice.withSpokenRead(owner:original) {
            started=true
            try await Task.sleep(for:.seconds(5))
            crossed=true
            return 1
        }
    }
    for _ in 0..<1000 where !started { await Task.yield() }
    try #require(started)
    #expect(!voice.idle)
    voice.cancel()
    do {
        _ = try await first.value
        Issue.record("A cancelled read returned a result")
    } catch is CancellationError {}
    #expect(!crossed && voice.idle)
    do {
        _ = try await voice.withSpokenRead(owner:original) { crossed=true;return 2 }
        Issue.record("A stale read was accepted")
    } catch is CancellationError {}
    #expect(!crossed)

    var stale: CheckedContinuation<Int,Never>?
    let second=Task { @MainActor in
        try await voice.withSpokenRead(owner:voice.generation) {
            await withCheckedContinuation { stale=$0 }
        }
    }
    for _ in 0..<1000 where stale == nil { await Task.yield() }
    try #require(stale != nil)
    voice.applyStatus(["revision":UUID().uuidString.lowercased(),"speak":true,"transcribe":true])
    #expect(voice.idle)
    var live: CheckedContinuation<Int,Never>?
    let third=Task { @MainActor in
        try await voice.withSpokenRead(owner:voice.generation) {
            await withCheckedContinuation { live=$0 }
        }
    }
    for _ in 0..<1000 where live == nil { await Task.yield() }
    try #require(live != nil)
    stale?.resume(returning:3)
    do {
        _ = try await second.value
        Issue.record("The old route returned after consent changed")
    } catch is CancellationError {}
    #expect(!voice.idle)
    live?.resume(returning:4)
    let current=try await third.value
    #expect(current == 4 && voice.idle)
}

@Test @MainActor
func repeatListReadsAdmitOnlyVerifiedPlainAnswers() {
    for phrase in ["Please list projects","Next tasks","Read project eleven"] {
        #expect(VoiceWorkspaceSession.isListRead(phrase))
    }
    for phrase in ["Open task one","List assignments","Approve","Read selected code"] {
        #expect(!VoiceWorkspaceSession.isListRead(phrase))
    }
    let text="List · Café"
    let action:Record=["version":1,"phase":"answered","automaticRetry":false]
    let answer:Record=["summary":text,"detail":"Other bounded labels","action":action]
    #expect(VoiceWorkspaceSession.listSummary(answer,matching:text)==text)
    #expect(VoiceWorkspaceSession.listSummary(answer,matching:text.decomposedStringWithCanonicalMapping)==nil)
    for key in ["permit","selectTask","review","workCodeAnswer","home","display"] {
        #expect(VoiceWorkspaceSession.listSummary(answer.plus([key:"unused"]),matching:text)==nil)
    }
    for patch:Record in [["proposalId":"unknown"],["phase":"committed"],["automaticRetry":0]] {
        #expect(VoiceWorkspaceSession.listSummary(answer.plus(["action":action.plus(patch)]),matching:text)==nil)
    }
}
