import Foundation
import Testing
@testable import HarnessMac

struct TeamDirectoryTests {
    @Test @MainActor func sharedBoardRetiresPendingAudio() {
        let model = RigState()
        let pending = model.voice.generation
        model.prepareForTeamBoard()
        #expect(model.voice.generation != pending)
        #expect(!model.voice.conversing)
    }

    @Test func onlyCurrentDirectoryCanRender() throws {
        let context = UUID().uuidString.lowercased(), start = ContinuousClock.now
        let row = ["projectId": UUID().uuidString.lowercased(), "shareLabel": "Waymark"]
        func receive(_ scope: String = "directory", contextID: String? = nil, ttl: Int = 1200,
                     count: Int = 1, elapsed: Int = 0) throws -> [TeamProject] {
            let view: Record = ["contextId": contextID ?? context, "scopeId": scope,
                                "incarnation": UUID().uuidString.lowercased(), "policyVersion": "1",
                                "visibilityVersion": "1", "validForMs": ttl]
            let result: Record = ["projects": Array(repeating: row, count: count),
                                  "validForMs": ttl, "managedView": view]
            let data = try JSONSerialization.data(withJSONObject: ["result": result])
            return try ManagedDirectory.read(data, context: context, sent: start, now: start + .milliseconds(elapsed)).projects
        }
        #expect(try receive(elapsed: 1199).first?.shareLabel == "Waymark")
        #expect(throws: (any Error).self) { try receive(elapsed: 1200) }
        #expect(throws: (any Error).self) { try receive(ttl: 5001) }
        #expect(throws: (any Error).self) { try receive(count: 2) }
        #expect(throws: (any Error).self) { try receive("other") }
        #expect(throws: (any Error).self) { try receive(contextID: "other") }
    }
}

// Paired only with test/central-setup.test.ts in a new, local fixture profile.
// The test coordinator withdraws access while the second view is in flight.
@Test(.enabled(if:ProcessInfo.processInfo.environment["RIG_MANAGED_BRIDGE"]=="1"))
@MainActor
func heldManagedDirectoryAndRevokedReopen() async throws {
    let env = Bridge.clientEnvironment
    let home = try #require(env["HARNESS_HOME"])
    let context = try #require(env["RIG_FIXTURE_CONTEXT"])
    let project = try #require(env["RIG_FIXTURE_PROJECT"])
    try #require(home.wholeMatch(of:/\/private\/tmp\/rig-https-[A-Za-z0-9]+\/\.rig\/team-[0-9a-f]{16}/) != nil)
    // Foundation normalizes the system alias /private/tmp to /tmp on macOS.
    let resolved = URL(fileURLWithPath:home).resolvingSymlinksInPath().path
    try #require(resolved == home || resolved == String(home.dropFirst("/private".count)))
    let model = RigState()
    let oldAudio = model.voice.generation
    model.prepareForTeamBoard()
    try #require(model.voice.generation != oldAudio)
    func checkBoard() async throws {
        let response = try await Bridge.managedBoard(context:context,project:project)
        let result = try #require((JSONSerialization.jsonObject(with:response) as? Record)?.obj("result"))
        let exact = result.obj("managedView").str("scopeId") == project &&
            result.rows("tasks").contains { $0.str("title") == "Investigate release timing" }
        try #require(exact)
    }
    try await checkBoard()
    // No board body crosses the barrier, even for an assertion failure.
    let denied = (try? await Bridge.managedDirectory(context:context)) == nil
    try #require(denied)
    let deniedAgain = (try? await Bridge.managedBoard(context:context,project:project)) == nil
    try #require(deniedAgain)
    #expect(!model.voice.conversing)
}
