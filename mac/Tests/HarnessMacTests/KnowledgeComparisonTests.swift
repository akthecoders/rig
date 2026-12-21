import Foundation
import Testing
@testable import HarnessMac

@MainActor
@Suite struct KnowledgeComparisonTests {
    @Test func compareOnlyExactReviewedFieldsOnce() throws {
        let selections:[Record] = [["sectionId":"a","line":2],["sectionId":"b","line":5]]
        let sections:[Record] = [
            ["sectionId":"a","heading":"Catalog","facts":[["factId":"f1","quote":"Owner: Support","line":2],
                                                               ["factId":"f0","quote":"Status: Pending","line":3]] as [Record]],
            ["sectionId":"b","heading":"Events","facts":[["factId":"f2","quote":"Storage: Queue","line":5]] as [Record]]
        ]
        let original:Record = [
            "source":["expired":false,"sourceId":"src","revision":"2","reviewedFactIds":["f1","f2"]] as Record,
            "comparison":["enabled":true,"choices":selections] as Record,"index":["sections":sections],
            "validUntil":0,"snapshot":"s1"
        ]
        let candidate = try #require(KnowledgeComparison(original))
        let query = "Where do events go?"
        let passage:[Record] = [["line":2,"text":"Catalog\nOwner: Support","sent":true],
                                ["line":5,"text":"Events\nStorage: Queue","sent":true]]
        let endpoint:Record = ["revision":"r","destination":"http://127.0.0.1:8421/","model":"review"]
        let preview:Record = ["previewId":UUID().uuidString,"version":1,"snapshot":"s1","query":query,"route":endpoint,
                              "sections":passage,"target":1,"validUntil":0]
        func inspect(_ row:Record) -> KnowledgeComparison.Review? {
            candidate.review(row,question:query,section:"b")
        }
        let reviewed = try #require(inspect(preview))
        #expect(inspect(preview.plus(["sections":Array(passage.reversed())])) == nil)
        #expect(inspect(preview.plus(["snapshot":"s2"])) == nil)
        #expect(inspect(preview.plus(["target":true])) == nil)
        #expect(inspect(preview.plus(["route":endpoint.plus(["destination":"file:///"])])) == nil)
        #expect(inspect(preview.plus(["sections":[passage[0].plus(["sent":false]),passage[1]]])) == nil)
        let result:Record = ["version":1,"snapshot":"s1","validUntil":0,"firstMatch":NSNull(),"targetLine":5,"reused":0,
            "count":2,"changedSearch":false,"overlap":["rank":1,"tied":2,"uniqueFirst":false] as Record,
            "similarity":["rank":1,"tied":1,"uniqueFirst":true] as Record]
        #expect(candidate.outcome(result,for:reviewed)?.similarity.uniqueFirst == true)
        #expect(candidate.outcome(result.plus(["targetLine":2]),for:reviewed) == nil)
        #expect(candidate.outcome(result.plus(["reused":1]),for:reviewed) == nil)
        #expect(candidate.outcome(result.plus(["similarity":["rank":1,"tied":2,"uniqueFirst":true] as Record]),for:reviewed) == nil)
    }
}
