import Foundation
import Testing
@testable import HarnessMac

/// Run with RIG_MAC_TEST=1 and HARNESS_NODE set to the Node executable.
/// Both clients share a disposable daemon profile. Nothing touches a real checkout.
@Test(.enabled(if: ProcessInfo.processInfo.environment["RIG_MAC_TEST"] == "1"))
@MainActor
func relayThroughSwiftBridge() async throws {
    let env = ProcessInfo.processInfo.environment
    let node = try #require(env["HARNESS_NODE"])
    let root = env["RIG_TEST_CHECKOUT"] ?? URL(fileURLWithPath:#filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().path
    let store = "/private/tmp/rig-mac-\(UUID().uuidString)"
    let fm = FileManager.default
    try fm.createDirectory(atPath:store,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
    defer { try? fm.removeItem(atPath:store) }
    let nodeBin = URL(fileURLWithPath:node).deletingLastPathComponent().path
    let vars = ["HARNESS_HOME":store,"HARNESS_CLI":root+"/src/cli.ts","HARNESS_NODE":node,
                "HOME":store,"PATH":nodeBin+":"+(env["PATH"] ?? "/usr/bin:/bin"),"TMPDIR":store]
    func launch(_ executable: String, _ args: [String], stdin: Pipe? = nil, stdout: Pipe? = nil) throws -> Process {
        let child = Process()
        child.executableURL = URL(fileURLWithPath:executable)
        child.arguments = args
        child.environment = vars
        child.currentDirectoryURL = URL(fileURLWithPath:root)
        child.standardInput = stdin ?? Pipe()
        if let stdout { child.standardOutput = stdout }
        try child.run()
        return child
    }
    func stop(_ child: Process) {
        if child.isRunning { child.terminate() }
        child.waitUntilExit()
    }
    func start() async throws -> Process {
        let child = try launch(node,[root+"/src/daemon.ts"])
        do {
            for _ in 0..<100 {
                if !child.isRunning || fm.fileExists(atPath:store+"/local.sock") { break }
                try await Task.sleep(for:.milliseconds(50))
            }
            try #require(child.isRunning && fm.fileExists(atPath:store+"/local.sock"))
            return child
        } catch { stop(child); throw error }
    }
    func studio(reply: Bool) throws -> String {
        let input = Pipe(), output = Pipe()
        let cli = try launch(root+"/rig",["studio"],stdin:input,stdout:output)
        defer { stop(cli) }
        let commands = ["/open 1","/docs","/doc 1","/thread 1"] +
            (reply ? ["/reply Include the budget."] : []) + ["/quit",""]
        try input.fileHandleForWriting.write(contentsOf:Data(commands.joined(separator:"\n").utf8))
        try input.fileHandleForWriting.close()
        let data = try output.fileHandleForReading.readToEnd() ?? Data()
        cli.waitUntilExit()
        try #require(cli.terminationStatus == 0)
        let text = String(decoding:data,as:UTF8.self)
        try #require(!text.contains("  ! "))
        try #require(text.contains("› How long?"))
        try #require(text.contains("› Include the budget."))
        return text
    }
    var daemon = try await start()
    defer { stop(daemon) }
    try await Bridge.$clientEnvironment.withValue(vars) {
        var mac = RigState()
        try await mac.refresh()
        try await mac.seed()
        mac.question = "Open DEV-284"
        try await mac.ask()
        try await mac.select(try #require(mac.choices.first))
        try #require(mac.isFeature)
        try await mac.simulate()
        #expect(mac.simulation.int("total") == 6)
        try await mac.preview()
        try await mac.confirmPreview()
        let id = mac.body.str("documentId")
        let quote = "Retry server errors twice with exponential backoff."
        let block = try #require(mac.body.rows("blocks").first { $0.str("text") == quote })
        mac.comment = ["anchor":["blockId":block.str("id"),"from":0,"to":quote.count,"quote":quote],"message":"How long?"]
        try await mac.postComment()
        try await mac.inspect()
        let a = mac.suggestion.str("suggestionId"), thread = mac.discussion.str("threadId")
        let token = mac.suggestion.str("inspectionToken")
        let initialDigest = mac.body.str("digest"), oldContext = mac.context
        try #require(!a.isEmpty && !token.isEmpty && !initialDigest.isEmpty)
        mac.closeDocument()
        mac.next = "Check the delivery budget"
        mac.dirtyNote = true
        let work = mac.work, session = mac.session
        let incident = try #require(mac.items.first { $0.str("reference") == "INC-42" })
        try await mac.open(incident)
        #expect(mac.lab.obj("incident").int("p95Ms") == 2400)
        let ephemeral = QueueMetricOverlay()
        let metricScope = try #require(QueueMetricScope(mac))
        let began = ContinuousClock.now
        let view = ephemeral.begin(metricScope, at:began)
        let response = try await Bridge.transient(metricScope.request())
        ephemeral.receive(response, id:view, current:QueueMetricScope(mac))
        #expect(ephemeral.visible(in:metricScope) == 1387)
        #expect(ephemeral.visible(in:metricScope, at:began + .milliseconds(1200)) == nil)
        ephemeral.invalidate()
        #expect(mac.lab["metricMs"] == nil)
        mac.incident = "Still investigating."
        try await mac.saveFlow()
        let manual = mac.flow.str("draftId")
        #expect(mac.flow.str("revision") == "2")
        try await mac.preview()
        try await mac.confirmPreview()
        try #require(!mac.incident.isEmpty)
        #expect(mac.flow.str("draftId") != manual)
        let incidentSession = mac.session, update = mac.incident, updateID = mac.flow.str("draftId")

        stop(daemon)
        try #require(!fm.fileExists(atPath:store+"/local.sock"))
        daemon = try await start()
        mac = RigState()
        try await mac.refresh()
        try #require(mac.context != oldContext)
        let recoveredIncident = try #require(mac.items.first { $0.str("taskId") == incident.str("taskId") })
        try await mac.open(recoveredIncident,resume:incidentSession)
        #expect(mac.lab.isEmpty)
        #expect(mac.incident == update)
        #expect(mac.flow.str("draftId") == updateID)
        let recoveredFeature = try #require(mac.items.first { $0.str("taskId") == work.str("taskId") })
        try await mac.open(recoveredFeature,resume:session)
        #expect(mac.lab.isEmpty)
        #expect(mac.next == "Check the delivery budget")
        try await mac.readDocument(id)
        try await mac.readThread(thread)
        try await mac.inspect(a)
        try #require(mac.suggestion.str("suggestionId") == a)
        try #require(!mac.suggestion.str("inspectionToken").isEmpty)
        #expect(mac.suggestion.str("inspectionToken") != token)

        let replied = try studio(reply:true)
        #expect(replied.contains("Discussion    /    open    /    attached    /    v2"))
        do {
            try await mac.decide(true)
            Issue.record("Stale document change succeeded")
        } catch let err as RequestError {
            #expect(err.code == "STALE_REVISION")
        }
        try await mac.readDocument(id)
        #expect(mac.body.str("revision") == "1")
        #expect(mac.body.str("digest") == initialDigest)
        try await mac.readThread(thread)
        #expect(mac.discussion.str("threadRevision") == "2")
        try await mac.inspect()
        try #require(mac.suggestion.str("suggestionId") != a)
        let replacement = mac.suggestion.str("after")
        try #require(replacement.contains("6 seconds"))
        try await mac.decide(true)
        let acceptedDigest = mac.body.str("digest")
        try #require(!acceptedDigest.isEmpty && acceptedDigest != initialDigest)
        try await mac.readDocument(id)
        try await mac.readThread(thread)
        #expect(mac.body.str("revision") == "2")
        #expect(mac.body.str("digest") == acceptedDigest)
        #expect(mac.discussion.str("threadRevision") == "3")
        #expect(mac.discussion.str("status") == "open")
        #expect(mac.discussion.str("attachment") == "attached")
        #expect(mac.discussion.obj("anchor").str("quote") == replacement)
        let refreshed = try studio(reply:false)
        #expect(refreshed.contains("Webhook delivery guarantees    /    v2"))
        #expect(refreshed.contains("Discussion    /    open    /    attached    /    v3"))
        #expect(refreshed.contains(replacement))
    }
}

@Test @MainActor
func voiceHelpPreservesPromptAndSelection() {
    let mac = RigState()
    mac.question = "Check the retry budget"
    mac.choices = [["taskId":"earlier"]]
    mac.turn = "old"
    mac.showingVoiceHelp = true
    #expect(RigState.voiceCommand == "./rig start --voice")
    mac.showingVoiceHelp = false
    #expect(mac.question == "Check the retry budget")
    #expect(mac.choices.first?.str("taskId") == "earlier")
    #expect(mac.turn == "old")
    mac.clearPrompt()
    #expect(mac.question.isEmpty)
    #expect(mac.work.isEmpty)
    #expect(mac.session.isEmpty)
}

@Test @MainActor
func taskMenuUsesProjectScopeAndGatesLabTools() {
    let mac = RigState()
    mac.projects = [["id":"local","lab":false],["id":"relay","lab":true,"enabled":true]]
    mac.items = [["projectId":"local","taskId":"carrier","kind":"feature","reference":"DEV-284"],
                 ["projectId":"relay","taskId":"lab","kind":"feature","reference":"DEV-284"]]
    mac.activeProject = "local"
    #expect(mac.assistantTasks.map { $0.str("taskId") } == ["carrier"])
    mac.work = mac.items[0]
    #expect(!mac.relayTask)
    mac.work = mac.items[1]
    #expect(mac.relayTask)
    mac.projects[1]["enabled"] = false
    #expect(!mac.relayTask)
}
