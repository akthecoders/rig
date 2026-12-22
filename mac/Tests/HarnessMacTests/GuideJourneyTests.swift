import Foundation
import Testing
@testable import HarnessMac

@MainActor
@Suite struct GuideJourneyTests {
    let origin = "http://127.0.0.1:45673/"
    func html(_ body:String) -> Data { Data(("<html><body>" + body + "</body></html>").utf8) }

    @Test func structuralBoundariesSurviveProjection() throws {
        let start = try #require(GuidePageAddress(origin))
        for text in ["Batch 1<br/>2","Batch <b>1</b> <i>2</i>","Batch 1<b>2</b>"] {
            let data = html("<h1>"+text+"</h1><a href=\"/run\">"+text+"</a>")
            let page = try #require(GuideJourneyPage.parse(data,at:start))
            let projected = text.contains("1<b>") ? "Batch 12" : "Batch 1 2"
            #expect(page.headings == [projected])
            #expect(page.links.first?.label == projected)
        }
        for item in ["<h1>Next<br/>sign <em>in</em></h1>","<meta charset=\"utf-8\"/>",
                     "<a href=\"/a<meta charset=utf-8>b\">Join</a>"] {
            #expect(GuideJourneyPage.parse(html("<h1>Entry</h1>"+item),at:start) == nil)
        }
    }

    @Test func replayRequiresAnInputBoundToTheReviewedRoute() throws {
        let start = try #require(GuidePageAddress(origin))
        let page = try #require(GuideJourneyPage.parse(html("<h1>green</h1><a href=\"/catalog/red\">Open red</a>"),at:start))
        let link = try #require(page.links.first)
        let fixed = GuideJourneyVisit(from:GuideJourneyAddress(start),link:link,heading:"Ready",
                                      startHeadings:["green"],resultHeadings:["Ready","green"])
        for value in ["green","ed","RED"] {
            #expect(!GuideJourneyVisit.usesInput(value,in:[fixed]))
            #expect(GuideJourneyVisit.reviewed([fixed],value:value,replacement:value) == nil)
        }
        #expect(GuideJourneyVisit.reviewed([fixed],value:"",replacement:"")?.count == 1)
        #expect(GuideJourneyVisit.usesInput("red",in:[fixed]))
        let resultOnly = GuideJourneyVisit(from:start,link:link,heading:"Status green")
        #expect(GuideJourneyVisit.usesInput("green",in:[resultOnly]))
        #expect(GuideJourneyVisit.reviewed([resultOnly],value:"green",replacement:"green")?.count == 1)
    }

    @Test func keepOnlyTheConfirmedPartOfAStoppedJourney() throws {
        let start = try #require(GuidePageAddress(origin))
        let a = try #require(GuideJourneyPage.parse(html("<h1>Index</h1><a href=\"/status\">Status</a>"),at:start))
        let ab = try #require(a.links.first)
        let b = try #require(GuideJourneyPage.parse(html("<h1>Current</h1><a href=\"/details\">Details</a>"),at:ab.address))
        let bc = try #require(b.links.first)
        let visited = GuideJourneyVisit(from:GuideJourneyAddress(start),link:ab,heading:"Current",
                                        startHeadings:["Index"],resultHeadings:["Current"])
        let step = visited.step("sample")
        let later = GuideJourneyVisit(from:ab.address,link:bc,heading:"Done").step("sample")
        for body in ["<a href=\"/next\">Continue</a>", "<h1>Updated</h1><h2>Updated</h2>"] {
            let c = try #require(GuideJourneyPage.parse(html(body),at:bc.address))
            func keep(_ visits:[GuideJourneyVisit],_ replay:[GuideJourneyStep]?,_ previous:GuideJourneyAddress?,
                      _ target:GuideJourneyPage.Link) -> Bool {
                GuideJourneySession.canKeepPrefix(visits,on:c,target:target,previous:previous,replay:replay,input:"sample")
            }
            #expect(keep([visited],nil,ab.address,bc))
            #expect(keep([visited],[step,later],ab.address,bc))
            #expect(!keep([],nil,ab.address,bc))
            #expect(!keep([visited],[step],ab.address,bc))
            #expect(!keep([visited],[later,step],ab.address,bc))
            #expect(!keep([visited],nil,bc.address,bc))
            #expect(!keep([visited],nil,ab.address,ab))
            #expect(!keep([visited],nil,nil,bc))
        }
        let changed = try #require(GuideJourneyPage.parse(html("<h1>Changed</h1>"),at:ab.address))
        #expect(GuideJourneySession.canKeepPrefix([visited],on:b,target:nil,previous:nil,replay:[step,later],input:"sample"))
        #expect(!GuideJourneySession.canKeepPrefix([visited],on:changed,target:nil,previous:nil,replay:[step,later],input:"sample"))
    }

    @Test func replaceOnlyWholeReviewedInputsAndStopAtDrift() throws {
        let start = try #require(GuidePageAddress(origin))
        func index(_ color:String, label:String = "Open") throws -> GuideJourneyPage {
            try #require(GuideJourneyPage.parse(html("<h1>Index</h1><a href=\"/catalog/\(color)\">\(label) \(color)</a>"),at:start))
        }
        let red = try index("red")
        let link = try #require(red.links.first)
        let visit = GuideJourneyVisit(from:start,link:link,heading:"Status red")
        let step = visit.step("red")
        let blue = try index("blue")
        let next = try #require(blue.next(step,value:"blue"))
        #expect(next.address.journeyPath == "/catalog/blue")
        let planned = try #require(GuideJourneyVisit.reviewed([visit],value:"red",replacement:"blue"))
        #expect(planned[0].step("blue") == step)
        #expect(planned[0].heading == "Status blue")
        #expect(GuideJourneyVisit.reviewed([visit],value:"red",replacement:"../escape") == nil)
        #expect(GuideJourneyVisit.reviewed([visit,visit],value:"red",replacement:"red") == nil)
        let changed = try index("blue",label:"Inspect")
        #expect(changed.next(step,value:"blue") == nil)
        let good = try #require(GuideJourneyPage.parse(html("<h1>Status blue</h1>"),at:next.address))
        let drift = try #require(GuideJourneyPage.parse(html("<h1>Unavailable</h1>"),at:next.address))
        #expect(good.result(step,value:"blue") == "Status blue")
        #expect(drift.result(step,value:"blue") == nil)
        func canUseObservedPage(_ page:GuideJourneyPage,_ link:GuideJourneyPage.Link?,_ prior:Int,_ previous:Bool = true)->Bool {
            GuideJourneySession.canReviseWalk(page,target:link,hasPrevious:previous,completed:prior,remaining:0)
        }
        #expect(canUseObservedPage(drift,next,3))
        #expect(!canUseObservedPage(drift,next,4))
        #expect(!canUseObservedPage(drift,next,3,false))
        #expect(!canUseObservedPage(drift,link,3))
        #expect(canUseObservedPage(blue,nil,3))
        #expect(!canUseObservedPage(blue,nil,0))
        if let duplicate = GuideJourneyPage.parse(html("<h1>Changed</h1><h2>Changed</h2>"),at:next.address) {
            #expect(!canUseObservedPage(duplicate,next,3))
        }
        let source = GuideJourneyVisit(from:GuideJourneyAddress(start),link:link,heading:"Status red",startHeadings:["Index"])
        let expected = try #require(GuideJourneyVisit.reviewed([source],value:"red",replacement:"blue")?.first)
        #expect(expected.matchesStart(blue,value:"blue"))
        for headings in ["<h1>Other</h1>","<h1>Index</h1><h2>Added</h2>",""] {
            let linkOnly = html(headings+"<a href=\"/catalog/blue\">Open blue</a>")
            if let page = GuideJourneyPage.parse(linkOnly,at:start) {
                #expect(!expected.matchesStart(page,value:"blue"))
            }
        }
        let prior = GuideJourneyVisit(from:GuideJourneyAddress(start),link:link,heading:"Status red",resultHeadings:["Status red","Details"])
        let check = try #require(GuideJourneyVisit.reviewed([prior],value:"red",replacement:"blue")?.first)
        let same = try #require(GuideJourneyPage.parse(html("<h1>Status blue</h1><h2>Details</h2>"),at:next.address))
        #expect(check.matchesResult(same,value:"blue"))
        #expect(!check.matchesResult(good,value:"blue"))
        for extra in ["<h1>Status blue</h1><h2>Warning</h2><h2>Details</h2>",
                      "<h1>Details</h1><h2>Status blue</h2>",
                      "<h1>Status blue</h1><h2>Details</h2><h2>Details</h2>"] {
            let observed = try #require(GuideJourneyPage.parse(html(extra),at:next.address))
            #expect(!check.matchesResult(observed,value:"blue"))
        }
        let stopped = GuideJourneyOutline(changed,expectingHeading:false,expected:step,input:"blue",stopped:true)
        #expect(stopped.rows.allSatisfy { !$0.eligible })
    }

    @Test func filteringDoesNotChangeAmbiguityOrSendSourceHTMLToWebKit() throws {
        let address = try #require(GuidePageAddress(origin))
        let body = """
        <h1>North</h1><a href="/north">Details</a>
        <h2>South</h2><a href="/south">Details</a>
        <a href="/map">R&amp;D map</a>
        """
        let page = try #require(GuideJourneyPage.parse(html(body),at:address))
        let outline = GuideJourneyOutline(page,expectingHeading:false,expected:nil,input:"",stopped:false)
        let north = outline.visible("/north",eligibleOnly:false)
        #expect(north.count == 1)
        #expect(north.allSatisfy { !outline.rows[$0].eligible })
        #expect(outline.visible("/north",eligibleOnly:true).isEmpty)
        #expect(outline.visible("",eligibleOnly:true).count == 1)
        let rendered = String(decoding:outline.document(outline.visible("",eligibleOnly:false),id:UUID()),as:UTF8.self)
        #expect(rendered.contains("R&amp;D map"))
        #expect(!rendered.contains("href=\"/map"))
        #expect(!rendered.contains("127.0.0.1"))
        #expect(!rendered.contains("<script"))
    }

    @Test func noAuthenticationOrActiveContent() throws {
        let local = try #require(GuidePageAddress(origin))
        let index = "<h1>Shipment overview</h1><a href=\"/details\">View entries</a>"
        #expect(GuideJourneyPage.parse(html(index+"<p>Session metrics updated</p>"),at:local) != nil)
        for notice in ["Your session has expired","You’ve been signed out","Access <em>denied</em>",
                       "Permission has been revoked","Please log back in","Not authorised","Ｓｅｓｓｉｏｎ ended",
                       "You don’t have access","Your session timed-out","Your session is no longer active",
                       "You are no longer logged in","You are no longer signed in"] {
            #expect(GuideJourneyPage.parse(html(index+"<p>"+notice+"</p>"),at:local) == nil)
        }
        for element in ["<p>Use your passkey</p>","<p>One-time code</p>","<p>Session expired</p>","<p>Enter your PIN</p>",
            "<script>run()</script>","<input/>","<form></form>","<img src=\"/image\"/>",
            "<a href=\"https://docs.example.com/page\">Leave</a>","<a href=\"//example.com\">Leave</a>",
            "<a href=\"/go?next=two\">Go</a>","<h2>Sign <span>in</span></h2>",
            "<a href=\"/login\">Welcome</a>","<a href=\"/good\" onclick=\"run()\">Click</a>"] {
            #expect(GuideJourneyPage.parse(html("<h1>Index</h1>"+element),at:local) == nil)
        }
        func headers(_ fields:[String:String]) throws -> GuidePageReadBuffer? {
            let response = try #require(HTTPURLResponse(url:local.url,statusCode:200,httpVersion:"HTTP/1.1",
                headerFields:fields.merging(["Content-Type":"text/html"]) { _,v in v }))
            return GuidePageReadBuffer(response,for:local,journey:true)
        }
        let clean = ["Content-Length":"90","X-Document-Revision":"5"]
        #expect(try headers(clean) != nil)
        #expect(try headers([:]) == nil)
        #expect(try headers(["Content-Length":"090"]) == nil)
        for header in ["Set-Cookie","WWW-Authenticate","Location","Content-Disposition","Refresh","Alt-Svc",
                       "Link","Trailer","X-Session-Expired","X-aUTH-Required","X-Token","X-Access-Denied","X-SSO-Required"] {
            #expect(try headers(clean.merging([header:"test"]) { _,v in v }) == nil)
        }
    }

    @Test func httpsGrantAndResultAreExactAndSeparateFromLoopback() throws {
        let now = Date(), expiry = Int(now.timeIntervalSince1970 * 1000) + 180000
        let grant = UUID().uuidString.lowercased(), site = "https://docs.example.com"
        let input:Record = ["version":1,"enabled":true,"origin":site,"grantId":grant,"routes":["/","/catalog/red"],"expiresAt":expiry,"remainingReads":10]
        #expect(GuideJourneyPolicy.allowance(input) == 10)
        var exhausted = input
        exhausted["remainingReads"] = 0
        #expect(GuideJourneyPolicy.allowance(exhausted) == 0)
        #expect(GuideJourneyPolicy(exhausted,now:now) != nil)
        for value:Any? in [nil,true,-1,11,1.5] {
            var bad = input
            bad["remainingReads"] = value
            #expect(GuideJourneyPolicy(bad,now:now) == nil)
        }
        let policy = try #require(GuideJourneyPolicy(input,now:now))
        #expect(GuidePageAddress(site+"/") == nil)
        let address = try #require(GuideJourneyAddress(policy:policy,path:"/"))
        #expect(address.local == nil)
        #expect(address.destination("/unapproved") == nil)
        let bytes = html("<h1>Home</h1><a href=\"/catalog/red\">Open red</a>")
        let result:Record = ["version":1,"origin":site,"grantId":grant,"path":"/","expiresAt":expiry,"htmlBase64":bytes.base64EncodedString()]
        #expect(policy.html(result,at:address,now:now) == bytes)
        for (key,value) in [("grantId","another"),("origin",site+".invalid"),("path","/catalog/red"),("headers","extra")] {
            var changed = result
            changed[key] = value
            #expect(policy.html(changed,at:address,now:now) == nil)
        }
        #expect(policy.html(result,at:address,now:policy.expiry) == nil)
        var fresh = input
        fresh["grantId"] = UUID().uuidString.lowercased()
        let renewed = try #require(GuideJourneyPolicy(fresh))
        #expect(renewed.fingerprintScope == policy.fingerprintScope)
        fresh["routes"] = ["/","/catalog/red","/catalog/blue"]
        let expanded = try #require(GuideJourneyPolicy(fresh))
        #expect(expanded.fingerprintScope != policy.fingerprintScope)
        let tree = try #require(GuideJourneyPage.parse(bytes,at:address))
        let visit = GuideJourneyVisit(from:address,link:try #require(tree.links.first),heading:"Status red")
        #expect(GuideJourneyVisit.reviewed([visit],value:"red",replacement:"blue") == nil)
    }
}
