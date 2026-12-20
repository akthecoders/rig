import Foundation
import Testing
@testable import HarnessMac

@Test func substitutionsBelongToOneDemonstratedService() throws {
    func log(_ service: FixtureLogQuery.Service, revised: Bool = false) -> FixtureStep {
        FixtureStep(route: .logs, query: FixtureLogQuery(service: service, level: .error, revised: revised),
                    outcome: revised ? "logs.empty.v2" : "logs.matches.v1")
    }
    let template = FixtureTemplate(templateId: "fiction", name: "Routing", revision: "1",
        steps: [log(.routing), FixtureStep(route: .history, query: nil, outcome: "history.v1"),
                log(.routing), log(.identity)], history: [])
    var replay = try #require(FixtureReplay(template: template))
    #expect(replay.reusesCurrentService)
    replay.chooseService(.media)
    #expect(replay.query(revised: false)?.level == .error)
    #expect(replay.query(revised: false)?.service == .media)
    let alternate = FixtureReplayObservation(replay: replay, observed: log(.media, revised: true), navigationTicket: UUID())
    #expect(!alternate.matchesDemonstratedQuery)
    let reachedHistory = replay.advance(acceptingUnexpectedResult: true)
    #expect(reachedHistory)
    #expect(replay.acceptedUnexpectedResult)
    #expect(replay.query(revised: false) == nil)
    replay.chooseService(.identity)
    let reachedRouting = replay.advance()
    #expect(reachedRouting)
    #expect(replay.query(revised: true)?.service == .media)
    #expect(!replay.reusesCurrentService)
    replay.chooseService(.routing)
    let same = FixtureReplayObservation(replay: replay, observed: log(.routing, revised: true), navigationTicket: UUID())
    #expect(same.matchesDemonstratedQuery)
    let reachedIdentity = replay.advance()
    #expect(reachedIdentity)
    #expect(replay.query(revised: false)?.service == .identity)
    let hasMore = replay.advance()
    #expect(!hasMore)
    #expect(replay.template == template)
    #expect(FixtureReplay(template: template)?.service == .routing)
}

@Test(.enabled(if: ProcessInfo.processInfo.environment["HARNESS_NODE"] != nil))
func modelCancellationReapsThePrivateCLI() async throws {
    let node = try #require(ProcessInfo.processInfo.environment["HARNESS_NODE"])
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    defer { try? FileManager.default.removeItem(at: root) }
    let path = root.appendingPathComponent("provider-fixture.mjs")
    let started = root.appendingPathComponent("started")
    try """
    import { writeFileSync } from 'node:fs';
    if (process.argv[3] === 'code') {
        writeFileSync(process.env.HOME + '/started', String(process.pid));
        setTimeout(() => process.exit(2), 6000);
    } else {
        process.stdout.write('ready');
    }
    """.write(to: path, atomically: true, encoding: .utf8)
    let config = ["HARNESS_NODE": node, "HARNESS_CLI": path.path, "HOME": root.path]
    try await Bridge.$clientEnvironment.withValue(config) {
        let pending = Task { try await Bridge.transport(Data(repeating: 65, count: 248000), voice: "code") }
        defer { pending.cancel() }
        for _ in 0..<250 where !FileManager.default.fileExists(atPath: started.path) {
            try await Task.sleep(for: .milliseconds(10))
        }
        let pid = try #require(Int32(String(contentsOf: started, encoding: .utf8)))
        let start = ContinuousClock.now
        pending.cancel()
        do {
            _ = try await pending.value
            Issue.record("Cancelled transport returned a response.")
        } catch is CancellationError {}
        #expect(start.duration(to: .now) < .seconds(3))
        #expect(kill(pid, 0) == -1)
        let reply = try await Bridge.transport(Data("{}".utf8), voice: "status")
        #expect(String(decoding: reply, as: UTF8.self) == "ready")
    }
}
