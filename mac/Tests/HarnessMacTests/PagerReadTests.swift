import Foundation
import Testing
@testable import HarnessMac

struct PagerReadTests {
    @Test func distinguishTransitionTimesAndRejectMismatchedEffects() throws {
        let target = try #require(PagerTarget(port:"7812",serviceId:"PSVC1",incidentId:"PINC2",instance:"ops"))
        let basis = String(repeating:"a",count:64)
        let now = 1767225603000, then = "2026-01-01T00:00:01.000000001Z"
        let original:Record = ["firstReportedAt":"2026-01-01T00:00:00Z","reportedAt":then,
                               "reportedStatus":"acknowledged","receivedAt":now-1000]
        let envelope:Record = original.plus(["version":1,"basis":basis,"target":target.fields,
                                             "endpoint":target.endpoint,"expiresAt":now+50000])
        let reply = envelope.plus(["pagerToken":UUID().uuidString.lowercased()])
        let review = try PagerReview(reply,target:target,basis:basis,now:now)
        #expect(review.readFields(now:now) != nil)
        #expect(review.readFields(now:now+50000) == nil)
        let wrong = try #require(PagerTarget(port:"7812",serviceId:"PSVC1",incidentId:"PINC2"))
        #expect(throws:BridgeError.self) { try PagerReview(reply,target:wrong,basis:basis,now:now) }
        let common:Record = original.plus(["version":1,"origin":"supplied_relay","effects":[],"reason":"Test report",
              "acknowledgementAllowed":false,"resolutionAllowed":false,"retryAllowed":false])
        let newer = ["changedAt":"2026-01-01T00:00:01.000000002Z","providerStatus":"resolved","status":"newer"]
        func read(_ delta:Record) throws -> String {
            let observation = common.merging(delta) { _,new in new }
            return try PagerReading(envelope.plus(["observation":observation]),review:review,now:now).status
        }
        var report:Record = newer
        report["observedAt"] = now
        #expect(try read(report) == "newer")
        report["changedAt"] = then
        #expect(throws:BridgeError.self) { try read(report) }
        report["status"] = "conflict"
        #expect(try read(report) == "conflict")
        report["acknowledgementAllowed"] = 0
        #expect(throws:BridgeError.self) { try read(report) }
        #expect(try read(["status":"unknown"]) == "unknown")
        #expect(throws:BridgeError.self) { try read(["status":"unknown","providerStatus":"resolved"]) }
    }
}
