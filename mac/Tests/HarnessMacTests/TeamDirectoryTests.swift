import Foundation
import Testing
@testable import HarnessMac

struct TeamDirectoryTests {
    @Test func publicationReferencesExpandWhenTeamsOrKeysCollide() {
        let first = "0a12cdef-0000-4000-9000-000000000001"
        let second = "0a12cdef-0000-4000-9000-000000000002"
        let source = UUID().uuidString.lowercased()
        let audience = TeamKnowledgeAudience(version:1,level:"team",purpose:"practice",teamId:second)
        let unique = TeamPublicationReference(id:first,source:source,revision:"3",audience:audience,
                                               ids:[first],teams:[second],line:2)
        #expect(unique.summary == "Publication 0a12cdef · Team 0a12cdef · practice · Revision 3 · Line 2")
        #expect(unique.details.contains(first) && unique.details.contains(source) && unique.details.contains(second))
        let shared = TeamPublicationReference(id:first,source:source,revision:"3",audience:audience,
                                               ids:[first,second],teams:[first,second],line:2)
        #expect(shared.summary.contains(first) && shared.summary.contains(second))
    }

    @Test @MainActor func sharedBoardRetiresPendingAudio() {
        let model = RigState()
        let pending = model.voice.generation
        model.prepareForTeamBoard()
        #expect(model.voice.generation != pending)
        #expect(!model.voice.conversing)
    }

    @Test func researchBindsEveryScopeToAnUnchangedBoard() throws {
        func id()->String { UUID().uuidString.lowercased() }
        let context = id(), project = id(), incarnation = id(), turn = ManagedResearchTurn(id:id(),scope:.team)
        let start = ContinuousClock.now
        let pin = ManagedResearchPin(context:context,project:project,stamp:incarnation+":1:2",revision:"0")
        func read(_ replace:Record = [:], authority:Record = [:], elapsed:Int = 0, prior:String? = nil) throws -> ManagedResearchReply {
            let view:Record = ["contextId":context,"scopeId":project,"incarnation":incarnation,"policyVersion":"1",
                               "visibilityVersion":"2","validForMs":1200,"generation":"0"]
            let projection:Record = ["turnId":turn.id,"checkedAt":1,"validForMs":1200,"managedView":view.merging(authority){ _,new in new },
                "status":"partial","checked":["Team"],"scope":"team","nextScope":"organization","canWiden":true,"truncated":false,
                "reason":"Compare current excerpts","answer":["kind":"abstain","citations":[]] as Record,"compareScopes":true,
                "results":[["tier":"team","revision":"1","title":"A","projectName":"X","excerpt":"Team revision."]],
                "coverage":["private","team"].map{ ["scope":$0,"matches":1,"conflict":false,"truncated":false] as Record }]
            let data = try JSONSerialization.data(withJSONObject:["result":projection.merging(replace){ _,new in new }])
            _ = try pin.expiry(data,turn:turn,checking:false,sent:start,now:start + .milliseconds(elapsed))
            return try ManagedResearchReply.read(data,scope:.team,replacing:prior)
        }
        #expect(try read(elapsed:1199).coverage?.count == 2)
        #expect(throws:(any Error).self) { try read(elapsed:1200) }
        #expect(throws:(any Error).self) { try read(["turnId":id()]) }
        #expect(throws:(any Error).self) { try read(prior:turn.id) }
        #expect(throws:(any Error).self) { try read(["scope":"organization"]) }
        #expect(throws:(any Error).self) { try read(["coverage":[]]) }
        #expect(throws:(any Error).self) { try read(authority:["visibilityVersion":"3"]) }
        #expect(throws:(any Error).self) { try read(authority:["incarnation":id()]) }
        #expect(throws:(any Error).self) { try read(authority:["generation":"1"]) }
        #expect(throws:(any Error).self) { try read(["answer":["kind":"passage","text":"X","citations":[2]] as Record]) }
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
    // Use the actual private and short-lived managed transports before
    // the fixture withdraws access. No decoded text leaves the process.
    let seed = try await Bridge.managedResearch(context:context,project:project,turn:nil,action:.ask("worksheet"))
    let first = try ManagedResearchReply.read(seed,scope:.personal)
    try #require(!first.results.isEmpty)
    var previous = ManagedResearchTurn(id:first.turnId,scope:.personal)
    var pin: ManagedResearchPin?
    for target in [ManagedResearchScope.team, .organization, .connected, .connected] {
        let action:ManagedResearchAction = previous.scope == .connected ? .ask("INC-42 latency") : .widen(target == .connected ? .relay : nil)
        let sent = ContinuousClock.now
        let data = try await Bridge.managedResearch(context:context,project:project,turn:previous,action:action)
        let reply = try ManagedResearchReply.read(data,scope:target,replacing:previous.id)
        previous = ManagedResearchTurn(id:reply.turnId,scope:target)
        if pin == nil {
            let result = try #require((JSONSerialization.jsonObject(with:data) as? Record)?.obj("result"))
            let proof = result.obj("managedView")
            let stamp = ["incarnation","policyVersion","visibilityVersion"].map{ proof.str($0) }.joined(separator:":")
            pin = ManagedResearchPin(context:context,project:project,stamp:stamp,revision:proof.str("generation"))
        }
        let proof = try #require(pin)
        _ = try proof.expiry(data,turn:previous,checking:false,sent:sent)
        _ = try await proof.check(previous)
        if case .ask = action { try #require(!reply.results.isEmpty) }
    }
    _ = try await Bridge.managedResearch(context:context,project:project,turn:previous,action:.stop)
    // No board body crosses the barrier, even for an assertion failure.
    let denied = (try? await Bridge.managedDirectory(context:context)) == nil
    try #require(denied)
    let deniedAgain = (try? await Bridge.managedBoard(context:context,project:project)) == nil
    try #require(deniedAgain)
    #expect(!model.voice.conversing)
}
