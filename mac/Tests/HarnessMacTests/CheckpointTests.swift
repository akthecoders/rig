import Foundation
import Testing
@testable import HarnessMac

@MainActor
struct CheckpointTests {
    @Test(.enabled(if: ProcessInfo.processInfo.environment["RIG_MAC_TEST"] == "1"))
    func preservesBothSidesOnConcurrentEdits() async throws {
        let env = ProcessInfo.processInfo.environment
        let node = try #require(env["HARNESS_NODE"])
        let root = env["RIG_TEST_CHECKOUT"] ?? URL(fileURLWithPath:#filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().path
        let home = "/private/tmp/rig-notes-\(UUID().uuidString)"
        let fm = FileManager.default
        try fm.createDirectory(atPath:home,withIntermediateDirectories:false,attributes:[.posixPermissions:0o700])
        defer { try? fm.removeItem(atPath:home) }
        let vars = ["HARNESS_HOME":home, "HOME":home, "HARNESS_NODE":node, "HARNESS_CLI":root + "/src/cli.ts",
                    "PATH":env["PATH"] ?? "/usr/bin:/bin", "TMPDIR":home]
        let daemon = Process()
        daemon.executableURL = URL(fileURLWithPath:node)
        daemon.arguments = [root + "/src/daemon.ts"]
        daemon.environment = vars
        daemon.currentDirectoryURL = URL(fileURLWithPath:root)
        try daemon.run()
        defer {
            if daemon.isRunning { daemon.terminate() }
            daemon.waitUntilExit()
        }
        for _ in 0..<100 {
            if fm.fileExists(atPath:home + "/local.sock") { break }
            try await Task.sleep(for:.milliseconds(50))
        }
        try #require(daemon.isRunning && fm.fileExists(atPath:home + "/local.sock"))
        try await Bridge.$clientEnvironment.withValue(vars) {
            let left = RigState(), right = RigState()
            try await left.refresh()
            try await left.seed()
            let item = try #require(left.items.first { $0.str("reference") == "DEV-284" })
            try await left.open(item)
            try await right.refresh()
            try await right.open(item)
            left.next = "Read metrics"
            left.notes["blocker"] = "No sample"
            left.notes["unresolved"] = "Impact on retries"
            left.dirtyNote = true
            try await left.flush()
            let session = left.session
            let id = left.draft.str("draftId")
            let ci = try await left.consult("work","ci")
            #expect(ci.contains("integration"))
            #expect(left.checkpoint.str("contextSummary").contains("PR-71"))
            #expect(left.checkpoint["unreviewed"] as? Bool == true)
            try await left.markUpdatesSeen(left.checkpoint.str("reviewToken"))
            #expect(left.checkpoint["unreviewed"] as? Bool == false)
            #expect(left.draft.str("draftId") == id)
            #expect(left.next == "Read metrics")
            right.next = "Check rollout"
            right.notes["failedApproaches"] = "Longer timeout"
            right.notes["objective"] = "Test backoff"
            right.dirtyNote = true
            try await right.saveNote()
            try await left.saveNote()
            #expect(left.conflict["collisions"] as? [String] == ["nextStep"])
            #expect(left.conflict.obj("latest").str("failedApproaches") == "Longer timeout")
            #expect(left.conflict.obj("base").str("nextStep") == "")
            #expect(left.next == "Read metrics")

            // The conflicting draft also survives an explicit reopen.
            try await left.open(item,resume:session)
            #expect(left.draft.str("draftId") == id)
            #expect(left.conflict.str("head") == "1")
            right.notes["objective"] = "Inspect retries"
            right.dirtyNote = true
            try await right.saveNote()
            try await left.mergeNote(prefer:"latest")
            #expect(left.conflict.str("head") == "2")
            #expect(left.next == "Read metrics")
            try await left.mergeNote(prefer:"latest")
            #expect(left.conflict.isEmpty)
            #expect(left.draft.str("draftId") == id)
            #expect(left.checkpoint.str("checkpointRevision") == "2")
            #expect(left.notePatch.isEmpty)
            try await left.saveNote()
            let saved = try await right.rpc("work.get",scoped:true)
            #expect(saved.str("checkpointRevision") == "3")
            #expect(saved.rows("drafts").isEmpty)
            #expect(saved["checkpoint"] as? [String:String] == [
                "nextStep":"Check rollout", "objective":"Inspect retries", "blocker":"No sample",
                "failedApproaches":"Longer timeout", "unresolved":"Impact on retries"
            ])
        }
    }
}
