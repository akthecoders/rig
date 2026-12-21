import Foundation
import Testing
@testable import HarnessMac

@MainActor
@Suite struct DeliveryOperatorReferenceTests {
    @Test func onlyCurrentExactSelectionCanDisplayAnIdentifierOnlyReference() throws {
        func id() -> String { UUID().uuidString.lowercased() }
        let profile = id(), project = id(), work = id(), task = id(), session = id(), delivery = id(), proof = id()
        let scope = ["projectId":project, "workItemId":work, "taskId":task, "sessionId":session, "deliveryId":delivery]
        let review = ["proofId":proof, "expectedTaskRevision":"2", "expectedRevision":"3"]
        let ref:Record = ["profileId":profile,"scope":scope,"review":review]
        let record:Record = ["deliveryId":delivery,"proof":["current":true,"proofId":proof] as Record,
                             "bundle":["taskRevision":"2","summary":"withheld-data"],
                             "revision":"3","status":"reviewed","operatorReference":ref]
        func display(_ selection:Record, revision:String = "2") -> String? {
            DeliveryOperatorReference.text(selection,profileID:profile,projectID:project,work:scope,
                                           sessionID:session,taskRevision:revision)
        }
        let value = try #require(display(record))
        let json = try #require(JSONSerialization.jsonObject(with:Data(value.utf8)) as? NSDictionary)
        #expect(json.isEqual(to:ref))
        #expect(!value.contains("withheld-data"))
        #expect(display(record,revision:"4") == nil)
        #expect(display(record.plus(["revision":"4"])) == nil)
        #expect(display(record.plus(["reviewedChecks":["expiresAt":1]])) == nil)
        #expect(display(record.plus(["evidenceBlock":true])) == nil)
        #expect(display(record.plus(["operatorReference":ref.plus(["profileId":id()])])) == nil)
        #expect(display(record.plus(["operatorReference":ref.plus(["note":"withheld-data"])])) == nil)
        #expect(display(record.plus(["operatorReference":ref.plus(["scope":(scope as Record).plus(["taskId":id()])])])) == nil)
        #expect(display(record.plus(["proof":["current":false,"proofId":proof] as Record])) == nil)
    }
}
