import Foundation
import Testing
@testable import HarnessMac

@Suite(.enabled(if: ProcessInfo.processInfo.environment["RIG_MAC_TEST"] == "1"))
@MainActor
struct WorkspaceAccessTests {
    // The request goes to the real disposable daemon. Delay only the reply
    // under test. Other clients, RPCs and user actions run normally.
    private func withHeldReply(_ operation: String,
                               start: @MainActor () -> Task<Void,Never>?,
                               during: @MainActor () async throws -> Void) async throws {
        var vars = Bridge.clientEnvironment
        let home = try #require(vars["HARNESS_HOME"])
        let original = try #require(vars["HARNESS_CLI"])
        let gate = home + "/hold.mjs"
        let release = home + "/release"
        let cli = String(decoding:try JSONEncoder().encode(original), as:UTF8.self)
        try """
        import {readFileSync, writeFileSync, existsSync} from 'node:fs'
        import {execFileSync} from 'node:child_process'
        import {setTimeout as delay} from 'node:timers/promises'
        const input = readFileSync(0)
        if (JSON.parse(input).operation !== '\(operation)') throw Error()
        const data = execFileSync(process.execPath, [\(cli), 'rpc'], {input})
        if (!JSON.parse(data).ok) throw Error()
        writeFileSync(process.env.HOME + '/ready','')
        for(let n=0;n<500 && !existsSync(process.env.HOME + '/release');n++) await delay(20)
        process.stdout.write(data)
        """.write(toFile:gate, atomically:true, encoding:.utf8)
        vars["HARNESS_CLI"] = gate
        let check = Bridge.$clientEnvironment.withValue(vars) { start() }
        do {
            defer { FileManager.default.createFile(atPath:release, contents:nil) }
            try await waitUntil { FileManager.default.fileExists(atPath:home + "/ready") }
            try await during()
        }
        await check?.value
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        for _ in 0..<250 {
            if condition() { return }
            try await Task.sleep(for:.milliseconds(20))
        }
        try #require(condition())
    }

    @Test func sameProjectSwitchAndPrivateDraft() async throws {
        try await withTimingProfile { model in
            let feature = try #require(model.assistantTasks.first { $0.str("reference") == "DEV-284" })
            let incident = try #require(model.assistantTasks.first { $0.str("reference") == "INC-42" })
            try await model.selectTask(feature)
            let context = model.context, session = model.session
            model.next = "Review the retry budget"
            model.edited(note:true)
            try await model.saveNote()
            let original = model.next
            model.next += " — practice note"
            model.edited(note:true)
            try await waitUntil { !model.dirtyNote && !model.busy }
            try #require(model.draft.obj("body").str("nextStep") == original + " — practice note")
            model.next += "x"
            model.edited(note:true)
            try await withHeldReply("project.get") {
                Task { @MainActor in await model.verifyAccess() }
            } during: {
                try await model.selectTask(incident)
            }
            #expect(model.notice.isEmpty)
            try #require(model.context == context && model.isIncident)
            try await model.selectTask(feature)
            #expect(model.session == session)
            #expect(model.next == original + " — practice notex")
            #expect(model.checkpoint.obj("checkpoint").str("nextStep") == original)
        }
    }

    @Test func editAndSwitchDuringAutosave() async throws {
        try await withTimingProfile { model in
            let feature = try #require(model.assistantTasks.first { $0.str("reference") == "DEV-284" })
            let incident = try #require(model.assistantTasks.first { $0.str("reference") == "INC-42" })
            try await model.selectTask(feature)
            let session = model.session
            model.edited(note:true)
            try await model.flush()
            #expect(model.draft.isEmpty && !model.dirtyNote)
            try await withHeldReply("work.saveDraft") {
                model.next = "Review the retry budget"
                model.edited(note:true)
                return nil
            } during: {
                #expect(model.busy && !model.runningAction)
                model.next += " — practice note"
                model.edited(note:true)
                model.run { try await model.selectTask(incident) }
                #expect(model.runningAction && model.isFeature)
            }
            try await waitUntil { !model.busy }
            try #require(model.isIncident && model.notice.isEmpty)
            try await model.selectTask(feature)
            #expect(model.session == session && model.next == "Review the retry budget — practice note")
            #expect(model.draft.str("revision") == "2")
        }
    }

    @Test func failedCurrentAccessCheckClearsWorkspace() async throws {
        try await withTimingProfile { model in
            try await model.selectTask(try #require(model.assistantTasks.first))
            var vars = Bridge.clientEnvironment
            vars.removeValue(forKey:"HARNESS_CLI")
            await Bridge.$clientEnvironment.withValue(vars) { await model.verifyAccess() }
            #expect(model.context.isEmpty && !model.selected && model.lab.isEmpty)
            #expect(model.notice.contains("Could not verify access"))
            try await model.inbox(state:"attention")
            #expect(model.inboxState == "attention" && !model.context.isEmpty)
            try await model.inbox(state:"all")
            #expect(model.assistantTasks.count == 2)
            // A well-formed but unknown handle is the daemon's expiry path.
            let expired = UUID().uuidString.lowercased()
            model.context = expired
            try await model.inbox()
            #expect(!model.context.isEmpty && model.context != expired && model.assistantTasks.count == 2)
        }
    }

    @Test func debouncedEditWaitsForReadAndLaterFlowEditsSurvive() async throws {
        try await withTimingProfile { model in
            let feature = try #require(model.assistantTasks.first { $0.str("reference") == "DEV-284" })
            try await model.selectTask(feature)
            model.next = "Keep through inbox refresh"
            model.edited(note:true)
            model.run {
                try await Task.sleep(for:.milliseconds(650))
                try await model.inbox()
            }
            try await waitUntil { !model.dirtyNote && !model.busy }
            #expect(model.draft.obj("body").str("nextStep") == model.next)

            try await withHeldReply("flow.saveDraft") {
                model.delay = 3
                model.edited()
                return nil
            } during: {
                model.delay = 4
                model.edited()
                try await Task.sleep(for:.milliseconds(650))
                #expect(model.dirtyFlow)
            }
            try await waitUntil { !model.dirtyFlow && !model.busy }
            #expect(model.notice.isEmpty)
            // A save returns only a receipt. Reopen the scoped session to
            // check the value the daemon actually stored.
            try await model.selectTask(feature)
            #expect(model.flow.str("revision") == "2" && model.delay == 4)
        }
    }

    @Test func revokedAccessClearsAndRefreshReacquiresContext() async throws {
        try await withTimingProfile { model in
            let feature = try #require(model.assistantTasks.first { $0.str("reference") == "DEV-284" })
            try await model.selectTask(feature)
            let context = model.context, session = model.session, project = model.source
            model.next = "Review the retry budgetx"
            model.edited(note:true)
            try await model.flush()
            let initial = try await model.rpc("project.get",project:project)
            let revoked = try await model.rpc("lab.access",["enabled":false,"expectedRevision":initial.str("grantRevision")],project:project)
            await model.verifyAccess()
            #expect(model.context.isEmpty && !model.selected && model.items.isEmpty)
            #expect(model.lab.isEmpty && model.notes.isEmpty && model.sessions.isEmpty)
            try await model.inbox()
            #expect(!model.context.isEmpty && context != model.context)
            #expect(model.projects.first?["enabled"] as? Bool == false)
            #expect(!model.selected && model.lab.isEmpty && model.assistantTasks.count == 2)
            try await model.rpc("lab.access",["enabled":true,"expectedRevision":revoked.str("grantRevision")],project:project)
            try await model.refresh()
            let fresh = try #require(model.assistantTasks.first { $0.str("reference") == "DEV-284" })
            try await model.selectTask(fresh)
            #expect(model.session != session && model.sessions.contains(session))
            try await model.open(fresh,resume:session)
            #expect(model.next == "Review the retry budgetx" && model.lab.isEmpty)
        }
    }
}
