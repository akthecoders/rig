// Compiled only by verify-guide.mjs --delivery-panel or --delivery-bridge.
// AppKit events stay inside this panel. No accessibility grants or audio devices.
import AppKit
import SwiftUI

// Only --delivery-bridge selects this entry point. It runs without NSApplication.
enum DeliveryBridgeMain {
    @MainActor static func cancelSpokenReads() async throws {
        let env = ProcessInfo.processInfo.environment
        guard let home = env["HARNESS_HOME"], let revision = env["RIG_GUIDE_REVISION"] else { throw BridgeError.setup }
        let voice = NativeVoice()
        for action in ["ask", "transcribe"] {
            let input = action == "ask" ? Data(#"{"text":"What is a mutex?","context":"","history":[]}"#.utf8)
                : try Data(contentsOf:URL(fileURLWithPath:home + "/input.wav"))
            let owner = voice.generation
            let pending = Task { @MainActor in
                try await voice.withSpokenRead(owner:owner) {
                    try await NativeVoice.textReply(action,input,revision:revision).text
                }
            }
            func waitFor(_ marker:String) async throws {
                for _ in 0..<200 {
                    if FileManager.default.fileExists(atPath:home + "/" + action + marker) { return }
                    try await Task.sleep(for:.milliseconds(10))
                }
                throw BridgeError.failed
            }
            try await waitFor(".ready")
            voice.cancel()
            do { _ = try await pending.value; throw BridgeError.failed }
            catch is CancellationError {}
            try await waitFor(".closed")
            guard voice.idle else { throw BridgeError.failed }
        }
    }

    @MainActor static func main() async {
        do {
            try await Launcher().runDelivery(bridgeOnly:true)
            try await cancelSpokenReads()
            print("Passed native delivery bridge")
        } catch {
            print("Native delivery bridge failed", error)
            exit(1)
        }
    }
}

extension Launcher {
    func runDelivery(bridgeOnly:Bool = false) async throws {
        let model = RigState()
        let env = ProcessInfo.processInfo.environment
        let home = try require(env["HARNESS_HOME"])
        let endpoint = try require(env["RIG_GUIDE_PROVIDER"])
        let revision = try require(env["RIG_GUIDE_REVISION"])
        let root = home + "/dispatch"
        if !bridgeOnly { try FileManager.default.createDirectory(atPath: root, withIntermediateDirectories: false) }
        try await model.refresh()
        let project = try await model.rpc("project.add", ["name":"Dispatch","root":root]).str("id")
        try await model.refresh()
        model.activeProject = project
        try await model.create("Loan duration", "Revise the loan limit", "feature", project)
        try require(model.selected && model.source == project && model.capabilities.contains("delivery.v1"))
        let source = try await model.rpc("file.import", [
            "name":"loan.ts","kind":"source","text":"export const limit: number = 5;"
        ], scoped:true)
        try await model.rpc("file.import", [
            "name":"sibling.ts","kind":"source","text":"export const privateSibling = 42;"
        ], scoped:true)
        let title = "Internal schedule"
        let passage = "Raise the limit to seven."
        let doc = try await model.rpc("document.create", ["title":title,"expectedRevision":"0"], scoped:true)
        let documentID = doc.str("documentId")
        let draft = try await model.rpc("document.saveDraft", [
            "documentId":documentID,"baseRevision":"1","expectedRevision":"0","title":title,
            "blocks":[["type":"paragraph","text":passage],["type":"paragraph","text":"Unselected passage."]]
        ], scoped:true)
        let saved = try await model.rpc("document.save", [
            "documentId":documentID,"draftId":draft.str("draftId"),"draftRevision":draft.str("revision"),"expectedRevision":"1"
        ], scoped:true)
        let head = try await model.rpc("document.get", ["documentId":documentID], scoped:true)
        for (block, message) in zip(head.rows("blocks"), ["Preserve numeric values.", "Unselected discussion."]) {
            let quote = block.str("text")
            let anchor: Record = ["blockId":block.str("id"),"from":0,"to":quote.count,"quote":quote]
            try await model.rpc("thread.create", [
                "documentId":documentID,"expectedRevision":saved.str("revision"),"expectedThreadRevision":"0",
                "anchor":anchor,"message":message
            ], scoped:true)
        }

        var status: Record = [
            "revision":revision,"chat":true,"code":true,"audioLocal":true,"transcribe":true,"speak":true,
            "workChat":["model":"probe-model","destination":endpoint,"approval":String(repeating:"a",count:64)],
            "workCode":["model":"probe-writer","destination":endpoint,"approval":String(repeating:"b",count:64)]
        ]
        if bridgeOnly {
            try await checkDeliveryBridge(model, fileID:source.str("fileId"), documentID:documentID,
                                          passage:passage, revision:revision, endpoint:endpoint)
            let session = VoiceWorkspaceSession(model)
            await session.checkRoutes()
            try require(session.voice.revision == revision && session.voice.workCode == nil)
            session.voice.applyStatus(status)
            let chat = try require(session.voice.workChat)
            let code = try require(session.voice.workCode)
            try require(session.voice.admitsWorkChat(chat) && !session.voice.admitsWorkChat(code))
            try require(session.voice.admitsWorkCode(code) && !session.voice.admitsWorkCode(chat))
            // Keep the foreground rule intact. No window means no consent.
            session.present()
            session.approveQuestions(chat,enabled:true)
            session.approveCode(code,enabled:true)
            try require(!session.presented && !session.consentedRoute && session.approvedChat == nil && session.approvedCode == nil)
            status["revision"] = UUID().uuidString.lowercased()
            session.voice.applyStatus(status)
            try require(!session.voice.admitsWorkChat(chat) && !session.voice.admitsWorkCode(code))
            try require(!session.voice.conversing && !session.voice.microphoneOn)
            try await checkRelatedTasks(model, fileID:source.str("fileId"))
            print("Synthetic Chat and Code offers stayed distinct, expired on a route change and could not be approved without a foreground window. No UI or audio session ran.")
            return
        }

        let panel = NSWindow(contentRect:NSRect(x:0,y:0,width:950,height:710),
                            styleMask:[.titled,.closable],backing:.buffered,defer:false)
        panel.title = "Rig • Disposable delivery verification"
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        defer { panel.close() }
        panel.center()
        NSApp.activate()
        panel.makeKeyAndOrderFront(nil)
        model.guide.bindWindow(panel)
        @MainActor func markerNames(_ window:NSWindow) -> [String] {
            guard let view = window.contentView else { return [] }
            var queue = [view], names: [String] = []
            while let next = queue.popLast() {
                if let marker = next as? ProbeMarker.Marker { names.append(marker.label) }
                queue.append(contentsOf: next.subviews)
            }
            return names
        }
        @MainActor func wait(_ label:String, _ ready:()->Bool) async throws {
            for _ in 0..<250 {
                panel.contentView?.layoutSubtreeIfNeeded()
                if model.guide.foreground && ready() { return }
                try await Task.sleep(for:.milliseconds(50))
            }
            print("Delivery timeout", label, "foreground", model.guide.foreground, "key", panel.isKeyWindow, "active", NSApp.isActive, "visible", panel.isVisible, "enabled", panel.canBecomeKey, "controls", markerNames(panel))
            throw DriverError.notReady
        }
        try await wait("key window") { true }
        let client = AdaptiveClient(model, project:project, work:true, initial:.delivery, host:panel)
        panel.contentView = NSHostingView(rootView:AdaptiveWorkspace(client:client).environment(\.scenePhase,.active))
        @MainActor func marker(_ name:String) -> NSView? {
            guard let root = panel.contentView else { return nil }
            var pending = [root]
            while let view = pending.popLast() {
                if let node = view as? ProbeMarker.Marker, node.label == name, node.window === panel,
                   !node.isHiddenOrHasHiddenAncestor, !node.bounds.isEmpty { return node }
                pending.append(contentsOf:view.subviews)
            }
            return nil
        }
        @MainActor func tap(_ name:String, checkbox:Bool = false) async throws {
            try await wait(name) { !client.busy && marker(name) != nil }
            let control = try require(marker(name))
            control.scrollToVisible(control.bounds)
            try await Task.sleep(for:.milliseconds(180))
            try await wait("visible " + name) { !client.busy && marker(name)?.visibleRect.isEmpty == false }
            let item = try require(marker(name))
            let point = NSPoint(x:checkbox ? item.bounds.minX + 7 : item.bounds.midX, y:item.bounds.midY)
            try require(item.visibleRect.contains(point) && model.guide.foreground)
            let location = item.convert(point,to:nil)
            for type in [NSEvent.EventType.leftMouseDown,.leftMouseUp] {
                NSApp.postEvent(try require(NSEvent.mouseEvent(with:type,location:location,modifierFlags:[],
                    timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:panel.windowNumber,
                    context:nil,eventNumber:1,clickCount:1,pressure:1)),atStart:false)
            }
            try await Task.sleep(for:.milliseconds(160))
            try await wait("finished " + name) { !client.busy }
            try require(client.message.isEmpty, "After " + name + " " + client.message)
        }
        @MainActor func readFile() async throws -> Record {
            try await model.rpc("file.open", ["fileId":source.str("fileId")], scoped:true)
        }
        try await tap("coordinate")
        try await tap("loan.ts", checkbox:true)
        try await tap("designs")
        try await tap("design")
        try await tap(passage, checkbox:true)
        try await tap("discussion", checkbox:true)
        try await tap("open")
        try await tap("review")
        try await tap("back")
        try await tap("review")
        try await tap("send")
        try await tap("repair")
        try await tap("send repair")
        let original = try await readFile()
        try require(original["hasDraft"] as? Bool == false)
        try await tap("save")
        try await wait("save receipt") { marker("saved") != nil }
        let result = try await readFile()
        try require(result.str("draftRevision") == "1" && result.str("text") == "export const limit: number = 7;")
        print("Native delivery selected one design passage and discussion, backed out, reviewed a Code request, repaired TS2322 and saved once. Document buttons were inline in the probe.")

        // The daemon has no audio engine in this mode. Show a synthetic route
        // offer after the real status read. Never start a conversation.
        client.close()
        let session = VoiceWorkspaceSession(model)
        session.screen.bind(panel)
        session.present()
        try require(session.presented)
        let view = VoiceWorkspace(session:session,workspace:{ true },navigate:{ _ in })
        panel.contentView = NSHostingView(rootView:view.environment(\.scenePhase,.active))
        try await wait("status") { !session.checking && session.voice.revision == revision }
        session.voice.applyStatus(status)
        try await wait("consent choices") { session.routeOffered && session.voice.workCode != nil }
        try require(!session.consent && session.approvedChat == nil && session.approvedCode == nil)
        try await tap("navigation", checkbox:true)
        try require(session.consent && !session.consentedRoute)
        try await tap("chat", checkbox:true)
        try require(session.consentedRoute && session.approvedChat != nil && session.approvedCode == nil)
        try await tap("code", checkbox:true)
        try require(session.consentedRoute && session.approvedCode?.model == "probe-writer")
        status["revision"] = UUID().uuidString.lowercased()
        session.voice.applyStatus(status)
        try await wait("route change clears approvals") {
            !session.consent && session.approvedChat == nil && session.approvedCode == nil
        }
        try await tap("close")
        try require(!session.presented && !session.voice.microphoneOn && !session.voice.conversing)
        print("Native voice checkboxes kept Chat and Code consent separate and cleared both on a synthetic route change. No audio session ran.")
    }

    private func checkRelatedTasks(_ model:RigState, fileID:String) async throws {
        let scope = try require(RelatedTaskScope(model))
        let target: Record = ["workItemId":scope.workItem, "taskId":scope.task]
        let prior = try await model.rpc("file.open", ["fileId":fileID], scoped:true)
        var sent = false
        do {
            try await model.addRelatedTask(scope, objective:"Do not submit", admit:{ throw CancellationError() }, submitting:{ sent = true })
            throw BridgeError.failed
        } catch is CancellationError {}
        try require(!sent && model.session == scope.id)
        try await model.addRelatedTask(scope, objective:"Verify the reader", admit:{}, submitting:{ sent = true })
        try require(sent && model.session != scope.id && model.work.str("taskId") != scope.task)
        try require(model.work.str("workItemId") == scope.workItem && model.work.int("taskNumber") == 2)
        try require(model.work.taskDisplayTitle.contains("Task 2") && model.draft.isEmpty)
        try require(model.checkpoint.obj("checkpoint").str("objective") == "Verify the reader")
        let details = try await model.rpc("file.open", ["fileId":fileID], scoped:true)
        try require(details.str("draftRevision") == "0" && details.str("text") != prior.str("text"))
        let first = try require(model.items.first { $0.str("taskId") == scope.task })
        try await model.selectTask(first)
        let retained = try await model.rpc("file.open", ["fileId":fileID], scoped:true)
        try require(model.session == scope.id && retained.str("draftRevision") == "1" && retained.str("text") == prior.str("text"))
        let other = try await model.rpc("session.open",target,project:scope.project)
        let fresh = RigState()
        try await fresh.refresh()
        fresh.activeProject = scope.project
        try await fresh.inbox(state:"all")
        let item = try require(fresh.items.first { $0.str("taskId") == scope.task })
        let offered = try await fresh.openOrOfferSessions(item,explicitStart:true,preferExisting:true)
        let rows = try require(offered)
        try require(rows.count == 2 && rows.contains { $0.str("sessionId") == scope.id })
        try require(fresh.choiceTask.isEmpty && fresh.sessionChoices.isEmpty)
        try await fresh.selectTask(item)
        try require(fresh.sessionChoices.count == 2 && fresh.choiceTask.str("taskId") == scope.task)
        try await fresh.open(item,resume:other.str("sessionId"))
        try require(fresh.session == other.str("sessionId") && fresh.choiceTask.isEmpty)
        try await fresh.open(item,resume:scope.id)
        try require(fresh.session == scope.id)
        try await checkDemonstration(fresh)
        print("Native bridge kept sibling drafts separate. Session selection offered the exact IDs without opening a command sheet.")
    }

    private func checkDemonstration(_ model:RigState) async throws {
        let steps:[Record] = ["warning","error"].map { level in
            ["target":"attached.logs","expectedOutcome":"logs.matches.v1","parameter":"service","service":"routing","level":level]
        }
        let edit: Record = ["expectedTaskRevision":model.taskRevision]
        let saved = try await model.rpc("guide.template.save",edit.plus(["steps":steps,"name":"Check local findings"]),scoped:true)
        let list = try await model.rpc("skill.list",scoped:true)
        let copy = try require(list.rows("demonstrations").first { $0.str("templateId") == saved.str("templateId") })
        let lesson = copy.obj("lesson"), prepared = try require(FixtureSkillLesson(lesson))
        let ref: Record = ["templateId":saved.str("templateId"),"revision":saved.str("revision")]
        let created = try await model.rpc("skill.teach",edit.plus(["demonstration":ref,"lesson":lesson]),scoped:true)
        try require(prepared.parameters.count == 1 && created.str("activeRevision").isEmpty)
        let cases = try require(prepared.cases(choices:["service1":"media"],fact:"",excluded:"design",
                                              control:"attached.logs.step2",changed:"guide.v2"))
        let base = edit.plus(["skillId":created.str("skillId")])
        let active = try await model.rpc("skill.review",base.plus(["expectedRevision":created.str("revision"),
            "reviewDigest":created.str("reviewDigest"),"cases":cases]),scoped:true)
        let use = base.plus(["revision":active.str("activeRevision")])
        let result = try await model.rpc("skill.use",use.plus(["input":cases[0].obj("input")]),scoped:true)
        try require(result.str("status") == "ready" && result.str("mode") == "guidance_only")
        try require(result.rows("steps").map { $0.obj("parameters").str("service1") } == ["media","media"])
        let changed = try await model.rpc("skill.use",use.plus(["input":cases[2].obj("input")]),scoped:true)
        try require(changed.str("status") == "paused" && changed.rows("steps").isEmpty)
        var draft = SkillCorrection(lesson)
        draft.steps[1].revision = "guide.v2"
        try require(draft.candidate() == nil)
        draft.steps[1].observed = "guide.v2"
        let candidate = try require(draft.candidate())
        let corrected = try await model.rpc("skill.correct",base.plus(["expectedRevision":active.str("revision"),
            "lesson":candidate,"reason":"Observed revised controls"]),scoped:true)
        try require(corrected.str("activeRevision") == active.str("activeRevision"))
        try require(corrected.obj("candidate").str("revision") != active.str("activeRevision"))
        print("Native bridge copied an exact lesson, exercised its shared parameter, paused on drift and preserved the previous approval.")
    }

    private func checkDeliveryBridge(_ model:RigState, fileID:String, documentID:String,
                                     passage:String, revision:String, endpoint:String) async throws {
        let route = try await AdaptiveCoordinatedChangeView.CodeRoute.current()
        try require(route.revision == revision && route.destination.contains(endpoint) && route.destination.contains("probe-writer"))
        let list = try await model.rpc("delivery.designList", scoped:true)
        let doc = try require(list.rows("documents").first { $0.str("documentId") == documentID })
        let design = try await model.rpc("delivery.designRead", [
            "documentId":documentID,"documentRevision":doc.str("revision")
        ], scoped:true)
        let section = try require(design.rows("sections").first { $0.str("text") == passage })
        let thread = try require(section.rows("threads").first)
        try require(thread["messages"] as? [String] == ["Preserve numeric values."])
        let selection: Record = [
            "version":1,"documentId":documentID,"revision":doc.str("revision"),"blockIds":[section.str("id")],
            "threads":[["threadId":thread.str("threadId"),"revision":thread.str("revision")]]
        ]
        let fields: Record = ["fileIds":[fileID],"design":selection,"expectedTaskRevision":model.taskRevision]
        let opened = try await model.rpc("delivery.changeOpen",fields,scoped:true)
        let basis = opened.str("basis"), pin = opened.obj("design").str("pin")
        try require(!basis.isEmpty && !pin.isEmpty && opened["sendKey"] == nil)
        @MainActor func suggest(_ request:Record, repairKey:String? = nil) async throws -> Record {
            var bound = fields.plus(["routeRevision":route.revision])
            if let repairKey { bound["repairKey"] = repairKey }
            let review = try await model.rpc("delivery.changeOpen",bound,scoped:true)
            let key = review.str("sendKey"), current = review.obj("modelRequest")
            try require(UUID(uuidString:key) != nil && review.str("basis") == basis && review.obj("design").str("pin") == pin)
            try require(current.str("format") == "coordinated-v1" && current.str("text") == request.str("text") &&
                        current.str("context") == request.str("context") && current.str("context").contains(passage) &&
                        !current.str("context").contains("Unselected"))
            let input = bound.plus(["basis":basis,"sendKey":key])
            let proposed = try await model.rpc("delivery.changeSuggest",input,scoped:true)
            try require(proposed.str("basis") == basis && !proposed.str("previewDigest").isEmpty)
            do {
                try await model.rpc("delivery.changeSuggest",input,scoped:true)
                throw DriverError.notReady
            } catch let error as RequestError where error.code == "STALE_REVISION" {}
            return proposed
        }
        let first = try await suggest(opened.obj("modelRequest"))
        let check = first.obj("typeCheck"), repair = check.obj("repair")
        try require(check.rows("findings").contains { $0.int("code") == 2322 } && !repair.str("key").isEmpty)
        let fixed = try await suggest(repair.obj("request"), repairKey:repair.str("key"))
        let file = try require(fixed.rows("files").first)
        try require(fixed.obj("typeCheck").str("status") == "clear" && file.str("fileId") == fileID &&
                    file.str("text") == "export const limit: number = 7;")
        let before = try await model.rpc("file.open",["fileId":fileID],scoped:true)
        try require(before["hasDraft"] as? Bool == false)
        let edits = [["fileId":fileID,"text":file.str("text")]]
        let receipt = try await model.rpc("delivery.changeSave", fields.plus([
            "basis":basis,"edits":edits,"previewDigest":fixed.str("previewDigest")
        ]), scoped:true)
        let after = try await model.rpc("file.open",["fileId":fileID],scoped:true)
        try require(receipt.str("status") == "saved" && after.str("draftRevision") == "1" && after.str("text") == file.str("text"))
        let project = try require(privatePresentationProject(model.projects,id:model.source))
        let prepared = try await model.rpc("delivery.prepare",[
            "expectedTaskRevision":model.taskRevision,"fileIds":[fileID],"repository":"tools/dispatch",
            "base":"main","head":"raise-limit",
            "plan":["summary":"Raise the limit","risks":[],"checks":["types"]] as Record,
            "critique":["findings":[],"openQuestions":[]] as Record,
            "pr":["title":"Update dispatch","body":"Increase the loan limit.","rollback":"Restore the prior limit."]
        ],scoped:true)
        let reviewed = try await model.rpc("delivery.review",[
            "deliveryId":prepared.str("deliveryId"),"expectedRevision":prepared.str("revision"),
            "expectedTaskRevision":model.taskRevision,"reviewDigest":prepared.str("reviewDigest")
        ],scoped:true)
        let patch = try require(SelectedCheckoutPatch(reviewed,taskRevision:model.taskRevision,
                                                       generation:project.str("checkoutGeneration")))
        try require(patch.fields["readGit"] == nil && patch.paths == ["loan.ts"])
        let prompt = try await model.rpc("delivery.checkoutPreview",patch.fields,scoped:true)
        let scope = try SelectedCheckoutConsent(prompt,patch:patch)
        let detail = try await model.rpc("delivery.checkoutPreview",scope.request(patch),scoped:true)
        let report = try SelectedCheckoutReport(detail,patch:patch,root:scope.root)
        try require(report.status == .preview && report.cleanliness.str("status") == "verified_clean")
        let recheck = try require(report.recheck(patch))
        let comparison = try await model.rpc("delivery.checkoutVerify",recheck,scoped:true)
        let verified = try SelectedCheckoutReport(comparison,patch:patch,root:scope.root,rechecking:report)
        try require(verified.status == .rechecked && verified.recheck(patch) == nil)
        let text = try String(contentsOfFile:scope.root + "/loan.ts",encoding:.utf8)
        try require(text == "export const limit: number = 5;")
        print("Mac reviewed one Git path and rechecked HEAD, index and file without applying the proposed change.")
        print("Native bridge selected one passage and discussion, reviewed a proposal and TS2322 repair, rejected reused keys and saved one private draft separately.")
    }
}
