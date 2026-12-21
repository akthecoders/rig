import Foundation
import Testing
@testable import HarnessMac

@MainActor
@Suite struct GuidePageReadTests {
    @Test func exactReviewRequired() throws {
        let valid = "http://127.0.0.1:4782/v1/metrics.html"
        let address = try #require(GuidePageAddress(valid))
        for invalid in ["https://127.0.0.1:4782/", "http://localhost:4782/", "http://127.0.0.1:4782",
                        "http://127.0.0.1:04782/", "http://127.0.0.1:80/", "http://127.0.0.1:4782//page",
                        "http://me@127.0.0.1:4782/", valid + "?x",valid + "#p",valid + "/..",valid + "/%20page"] {
            #expect(GuidePageAddress(invalid) == nil)
        }
        #expect(address.request.httpMethod == "GET")
        #expect(!address.request.httpShouldHandleCookies)
        #expect(GuidePageAddress.configuration.httpCookieStorage == nil)
        #expect(GuidePageAddress.configuration.urlCredentialStorage == nil)
        let consent = GuidePageReadConsent(previous:address)
        consent.prepare()
        let shown = try #require(consent.review)
        #expect(!consent.confirmed)
        consent.read(shown,permitted:{true}) { _,_ in Issue.record("A read needs confirmation.") }
        #expect(!consent.loading)
        consent.confirmed = true
        consent.input = valid + "2"
        #expect(consent.review == nil && !consent.confirmed)
        consent.prepare()
        consent.revoke()
        consent.input = valid
        consent.prepare()
        #expect(consent.review == nil)
    }

    @Test func rejectTruncatedAndOversizePages() throws {
        let whereTo = try #require(GuidePageAddress("http://127.0.0.1:4782/"))
        func response(_ fields:[String:String]) -> GuidePageReadBuffer? {
            let url = HTTPURLResponse(url:whereTo.url,statusCode:200,httpVersion:"HTTP/1.1",
                headerFields:["Content-Type":"text/html"].merging(fields) { _,field in field })!
            return GuidePageReadBuffer(url,for:whereTo)
        }
        var fixed = try #require(response(["Content-Length":"4"]))
        let checked0 = fixed.append(Data("Hi".utf8))
        #expect(checked0)
        #expect(fixed.complete == nil)
        let checked1 = fixed.append(Data("!!".utf8))
        #expect(checked1)
        #expect(fixed.complete == Data("Hi!!".utf8))
        let checked2 = !fixed.append(Data([0]))
        #expect(checked2)
        #expect(fixed.complete == nil)
        var streamed = try #require(response(["Transfer-Encoding":"chunked"]))
        let checked3 = streamed.append(Data(count:WebGuideImportedPage.byteLimit))
        #expect(checked3)
        let checked4 = !streamed.append(Data([0]))
        #expect(checked4)
        #expect(streamed.complete == nil)
        for fields in [["Content-Type":"text/html;charset=iso-8859-1"],["Content-Type":"text/plain"],
                       ["Content-Encoding":"gzip"],["Content-Length":"262145"],["Refresh":"0; url=/other"]] {
            #expect(response(fields) == nil)
        }
    }

    @Test(.enabled(if:ProcessInfo.processInfo.environment["RIG_GUIDE_PAGE_FIXTURE"] != nil))
    func fetchFreshProjection() async throws {
        let port = try #require(ProcessInfo.processInfo.environment["RIG_GUIDE_PAGE_FIXTURE"].flatMap(Int.init))
        let base = "http://127.0.0.1:\(port)"
        func start(_ path:String) throws -> (GuidePageReadConsent,GuidePageReadConsent.Review) {
            let address:GuidePageAddress = try #require(GuidePageAddress(base+path))
            let value = GuidePageReadConsent(previous:address)
            value.prepare()
            let reviewed = try #require(value.review)
            value.confirmed = true
            return (value,reviewed)
        }
        func read(_ path:String) async throws -> WebGuideImportedPage? {
            let (consent,review) = try start(path)
            var selected:WebGuideImportedPage?
            consent.read(review,permitted:{true}) { _,page in selected = page }
            consent.read(review,permitted:{true}) { _,_ in Issue.record("Repeated read under a consumed review") }
            for _ in 0..<220 where consent.loading { try await Task.sleep(for:.milliseconds(50)) }
            #expect(!consent.loading && consent.review == nil)
            if path == "/one", selected == nil { Issue.record("No projection. \(consent.notice)") }
            return selected
        }
        let page = try #require(try await read("/one"))
        #expect(page.targets.contains { $0.role == .heading && $0.label == "Monitor" })
        let body = String(decoding:page.document,as:UTF8.self)
        #expect(!body.contains("example.invalid") && !body.contains("private-field") && !body.contains("<script>"))
        let revised = try #require(try await read("/one"))
        #expect(revised.targets != page.targets)
        for path in ["/redirect","/login","/partial","/unsupported","/large"] {
            let stopped = try await read(path)
            #expect(stopped == nil)
        }
        let (pending,review) = try start("/slow")
        pending.read(review,permitted:{true}) { _,_ in Issue.record("Revoked read reached the view.") }
        try await Task.sleep(for:.milliseconds(100))
        pending.revoke()
        try await Task.sleep(for:.milliseconds(450))
        #expect(!pending.loading)
    }

    @Test func incidentReviewCannotDropOneSideOfAConflict() throws {
        let row:Record = ["state":"latest","freshness":"recent","receivedAt":900,"reportedAt":"2026-01-15T10:45:35Z",
                          "kind":"metrics","summary":"Different values at the same time.","conflict":true,"late":true,"fileIds":["a","b"]]
        let note:Record = ["summary":"Verify the measurement.","fileIds":["a","b"]]
        let fields:Record = ["version":1,"total":2,"asOf":1000,"validUntil":1050,"status":"conflict",
                "basis":String(repeating:"a",count:64),"summary":"Review the two windows.",
                "changes":[],"nextChecks":[note],"timeline":[row]]
        let review = try #require(IncidentInvestigationSnapshot(fields))
        #expect(review.isExpired(at:Date(timeIntervalSince1970:1.1)))
        #expect(!review.isExpired(at:Date(timeIntervalSince1970:1.0)))
        #expect(IncidentInvestigationSnapshot(fields.plus(["total":1])) == nil)
        #expect(IncidentInvestigationSnapshot(fields.plus(["timeline":[row.plus(["fileIds":["a","a"]])]])) == nil)
        #expect(IncidentInvestigationSnapshot(fields.plus(["nextChecks":[note.plus(["fileIds":["x"]])]])) == nil)
    }
}
