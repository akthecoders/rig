import Foundation
import Testing
@testable import HarnessMac

struct IncidentNotificationTests {
    @Test func visibleProjectAndCurrentEvidenceLimitEveryIncidentUpdate() throws {
        func id()->String { UUID().uuidString.lowercased() }
        let now = 1_800_000_000_000, project = id(), digest = String(repeating:"f",count:64)
        let note:Record = ["summary":"Check the source window.","fileIds":[id()]]
        let change = note.plus(["change":"received","freshness":"unknown","kind":"pager"])
        let item:Record = ["workItemId":id(),"taskId":id(),"sessionId":id(),"basis":digest,"status":"unknown",
                           "receivedAt":now-1000,"unread":1,"total":1,"changes":[change],"nextChecks":[note],
                           "omittedChanges":0,"validUntil":now+3000]
        let report:Record = ["version":1,"projectId":project,"asOf":now,"validForMs":5000,"omitted":0,"unavailable":0,
                             "basis":digest,"updates":[item],"validUntil":now+3000]
        let snapshot = try #require(IncidentNotificationSnapshot(report,project:project))
        let started = ContinuousClock.now, wall = Date(timeIntervalSince1970:Double(now)/1000)
        let lease = IncidentNotificationLease(snapshot,started:started)
        #expect(lease.valid(at:started + .milliseconds(2999),wall:wall.addingTimeInterval(2.999)))
        #expect(!lease.valid(at:started + .seconds(3),wall:wall))
        #expect(!lease.valid(at:started,wall:wall.addingTimeInterval(3)))
        #expect(!lease.valid(at:started,wall:wall.addingTimeInterval(-1)))
        #expect(IncidentNotificationSnapshot(report,project:id()) == nil)
        for changed: Record in [["validForMs":5001],["validForMs":0],["unavailable":8],["updates":[item,item]],
                               ["updates":[item.plus(["total":0])]],["validUntil":now+4000],
                               ["updates":[item.plus(["changes":[change.plus(["fileIds":["bad"]])]])]],
                               ["updates":[item.plus(["changes":[change.plus(["fileIds":[id()]])]])]]] {
            #expect(IncidentNotificationSnapshot(report.plus(changed),project:project) == nil)
        }
        let empty = report.filter{ $0.key != "validUntil" }.plus(["updates":[Record](),"unavailable":1,"omitted":2])
        #expect(IncidentNotificationSnapshot(empty,project:project)?.unavailable == 1)
    }
}
