import Foundation
import Testing
@testable import HarnessMac

@Suite struct ForgeMapReviewTests {
    @Test func sourceControlBindsEveryReviewToTheExactMapAndObservation() throws {
        let repo = UUID().uuidString, head = UUID().uuidString, base = UUID().uuidString
        let tag = String(repeating:"1",count:40), prior = String(repeating:"2",count:40), moved = String(repeating:"3",count:40)
        let now = Date(), ms = Int(now.timeIntervalSince1970 * 1000)
        let local:Record = ["checkedAt":ms-2000,"commit":tag,"branch":"main"]
        let remote:Record = ["repositorySourceId":repo,"ref":"updates","commit":prior]
        let record:Record = ["id":repo,"name":"Library","kind":"repo","mode":"snapshot","checkout":local,"tracking":["id":"watch","status":"ready"]]
        let service:Record = ["id":head,"name":"Requests","kind":"service","mode":"reference","remote":remote]
        let other:Record = ["id":base,"name":"Release","kind":"service","mode":"reference"]
        let map:Record = ["generation":4,"sources":[record,service,other]]
        let source:Record = ["sourceId":repo,"repository":"sample/library","repoId":"41","accountId":"17","base":"main","head":"updates",
                             "baseServiceId":base,"headServiceId":head,"baseCommit":tag,"headCommit":prior,"local":local,
                             "paths":["/repos/sample/library","/repos/sample/library/git/ref/heads/main","/repos/sample/library/git/ref/heads/updates"]]
        let payload:Record = ["version":1,"available":true,"reviewId":UUID().uuidString,"origin":"http://127.0.0.1:45677",
                            "organization":"Sample","subject":"Mika","generation":4,"sources":[source],"expiresAt":ms+50000]
        let review = try ForgeMapReview(payload,map:map,now:now)
        #expect(review.matches(map))
        #expect(!review.matches(map.plus(["generation":5])))
        #expect(!review.matches(map.plus(["sources":[record,other]])))
        #expect(!review.matches(map.plus(["sources":[record,service.plus(["remote":remote.plus(["commit":moved])]),other]])))
        #expect(review.matches(map.plus(["sources":[record.plus(["tracking":["id":"watch","status":"ready","checkedAt":ms]]),service,other]])))
        for change:Record in [["origin":"http://unknown.example"],["expiresAt":ms],["expiresAt":ms+61000],
                              ["sources":[source.plus(["paths":["/repos/wrong/library"]])]],["sources":[source,source]]] {
            #expect(throws:Error.self) { try ForgeMapReview(payload.plus(change),map:map,now:now) }
        }
        let row:Record = ["sourceId":repo,"revision":["baseCommit":tag,"headCommit":moved],"baseMoved":false,"headMoved":true,"status":"moved","observedAt":ms]
        let proposal:Record = ["repositorySourceId":repo,"sourceId":head,"observedAt":ms,"ref":"updates","commit":moved,"previousCommit":prior]
        let first:Record = ["repositorySourceId":repo,"sourceId":base,"observedAt":ms,"ref":"refs/heads/main","commit":tag]
        let observation:Record = ["version":1,"generation":4,"rows":[row],"proposals":[first,proposal],"expiresAt":ms+50000,"previewId":UUID().uuidString]
        let changes = try review.observation(observation)
        #expect(changes.affected == [repo])
        #expect(changes.changes.count == 2)
        for change:Record in [["rows":[row.plus(["status":"matched"])]],["generation":5],["rows":[row.plus(["sourceId":base])]],
                              ["proposals":[proposal.plus(["previousCommit":tag])]],["retryAfterSeconds":3]] {
            #expect(throws:Error.self) { try review.observation(observation.plus(change)) }
        }
        for status in ["rate_limited","unavailable"] {
            let skipped:Record = ["sourceId":repo,"status":status]
            let result:Record = ["version":1,"generation":4,"rows":[skipped],"proposals":[Record](),"expiresAt":ms+50000]
            #expect(try review.observation(result).changes.isEmpty)
            #expect(throws:Error.self) { try review.observation(result.plus(["previewId":UUID().uuidString])) }
        }
    }
}

@Suite struct ProjectPairingTests {
    @Test func referencesRequireExactLocalCheckoutAndSession() throws {
        func id() -> String { UUID().uuidString.lowercased() }
        let profile = id(), project = id(), repo = id(), service = id()
        let target = ["taskId":id(),"workItemId":id(),"sessionId":id()]
        let instance = String(repeating:"1",count:64)
        let sources:[Record] = [
            ["kind":"repo","sourceId":repo,"checkoutInstance":instance],
            ["kind":"service","sourceId":service]
        ]
        let local:[Record] = [
            ["id":repo,"name":"Same","kind":"repo","mode":"snapshot","checkout":["instance":instance]],
            ["id":service,"name":"Same","kind":"service","mode":"reference"]
        ]
        let map:Record = ["generation":4,"sources":local]
        let raw:Record = ["version":1,"profileId":profile,"projectId":project,"generation":4,
                          "checkoutGeneration":"2","sources":sources,"validForMs":5000,
                          "journey":target.merging(["projectId":project]){a,_ in a}]
        func check(_ changes:Record = [:]) throws -> ProjectPairingReference {
            try ProjectPairingReference(raw.merging(changes){_,value in value},map:map,profileID:profile,
                projectID:project,checkoutGeneration:"2",target:target)
        }
        #expect(try check().sources.map(\.id) == [repo,service])
        let changes:[Record] = [["profileId":id()],["projectId":id()],["generation":3],["validForMs":60001],
            ["unexpected":"data"],["journey":target],["sources":[sources[0],sources[0]]],
            ["sources":[["kind":"repo","sourceId":repo,"checkoutInstance":String(repeating:"a",count:64)]]]]
        for change in changes {
            #expect(throws: (any Error).self) { try check(change) }
        }
        #expect(throws: (any Error).self) {
            try ProjectPairingReference(raw,map:map,profileID:profile,projectID:project,
                checkoutGeneration:"2",target:target,began:Date().addingTimeInterval(-8))
        }
    }
}
