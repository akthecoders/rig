import Foundation
import Testing
@testable import HarnessMac

@Suite struct ProviderEvidenceTests {
    @Test func readingIntervalsWithholdConflictingValues() throws {
        let first:Record = ["at":"2026-01-01T01:02:03.000001Z","epochMs":1234,"freshness":"recent",
                            "value":710,"fileIds":["sample"],"readingId":"one","samples":13]
        let other = first.plus(["at":"2026-01-01T01:02:03.000002Z","freshness":"conflict","interval":"overlap"])
        func snapshot(_ points:[Record]) -> IncidentTrendSnapshot? {
            let series:Record = ["windowSeconds":60,"metric":"latency","label":"p95 (ms)","points":points,"omitted":0]
            return IncidentTrendSnapshot(["trends":[series],"omittedTrends":0])
        }
        let points = try #require(snapshot([first,other])?.series.first?.points)
        #expect(points.count == 2)
        #expect(points[0].value == 710 && points[0].samples == 13)
        #expect(points[1].value == nil && points[1].samples == nil)
        #expect(points[1].at != points[0].at)
        #expect(snapshot([first,other.plus(["epochMs":1200])]) == nil)
        #expect(snapshot([first.plus(["freshness":"future"])])?.series.first?.maximum == nil)
    }

    @Test func reviewedResourceIsBoundToTurnEndpointTimeAndDescriptor() throws {
        let now = Date(timeIntervalSince1970:99)
        let source:Record = ["source":"books","endpoint":"http://127.0.0.1:4777/mcp","protocol":"current"]
        let common:Record = ["version":1,"turnId":"turn","expiresAt":105000,"sources":[source]]
        let review = try ResearchResourceList(common.plus(["connectorToken":UUID().uuidString]),turn:"turn",now:now)
        let item = source.plus(["resourceToken":UUID().uuidString,"name":"Policy","mimeType":"text/markdown"])
        let rows = common.plus(["resources":[item],"omittedResources":0])
        let catalog = try ResearchResourceList(rows,turn:"turn",reviewed:review,now:now)
        let selected = try #require(catalog.resources.first)
        let descriptor = item.plus(["version":1,"turnId":"turn","expiresAt":105000,"observedAt":98000,
            "stamp":String(repeating:"a",count:64),"status":"matched","limited":false,
            "passages":[["line":4,"endLine":5,"text":"Two attempts."] as Record]])
        let part = try ResearchResourceExcerpt(descriptor,turn:"turn",choice:selected,now:now)
        #expect(part.passages.first?.line == 4)
        #expect(throws:BridgeError.self) { try ResearchResourceList(rows.plus(["expiresAt":205000]),turn:"turn",reviewed:review,now:now) }
        #expect(throws:BridgeError.self) { try ResearchResourceList(rows,turn:"other",reviewed:review,now:now) }
        #expect(throws:BridgeError.self) { try ResearchResourceExcerpt(descriptor.plus(["endpoint":"http://127.0.0.1:4788/mcp"]),turn:"turn",choice:selected,now:now) }
        #expect(throws:BridgeError.self) { try ResearchResourceExcerpt(descriptor,turn:"turn",choice:selected,now:now.addingTimeInterval(6)) }
    }

    @Test func correlationAcceptsOnlySavedAndScopedSources() throws {
        let original:Record = ["fileId":"p","kind":"decision","name":"policy.json","revision":"3",
            "draftRevision":"0","baseDigest":"abc","hasDraft":false,"conflict":false,"changed":false]
        let policy = try #require(DeliveryCorrelationSource(original))
        let pipeline = try #require(DeliveryCorrelationSource(original.plus(["fileId":"j","kind":"ci","name":"jobs.json"])))
        var chosen = DeliveryCorrelationSelection()
        chosen.policy = policy
        chosen.pipeline = pipeline
        let grant = ["grantId":"local","grantRevision":"8"]
        let bundle:Record = ["taskRevision":"2","bundleDigest":"digest","files":[["source":grant]]]
        let draft:Record = ["status":"reviewed","deliveryId":"test","revision":"1","bundle":bundle]
        let fields = try #require(chosen.fields(draft:draft,taskRevision:"2",available:[policy,pipeline]))
        #expect(fields.str("pipelineFileId") == "j")
        #expect(chosen.fields(draft:draft,taskRevision:"2",available:[policy]) == nil)
        #expect(DeliveryCorrelationSource(original.plus(["hasDraft":true])) == nil)
        let next = try #require(DeliveryCorrelationSource(original.plus(["draftRevision":"2"])))
        #expect(chosen.fields(draft:draft,taskRevision:"2",available:[next,pipeline]) == nil)
        func cite(_ id:String) -> Record {
            ["fileId":id,"source": ["routeId":"snapshot.v1","grantId":"local","grantRevision":"8",
                                   "revision":"3","evidenceId":"snapshot-v1:" + id + ":current:abc:0"]]
        }
        let citations:Record = ["policy":cite("p"),"pipeline":cite("j"),"metrics":[Record]()]
        let result:Record = ["schemaVersion":3,"verification":"supplied_snapshots_only","deliveryId":"test",
            "revision":"1","bundleDigest":"digest","executionAllowed":false,"applicationAllowed":false,"effects":[],
            "ci":["status":"partial","origin":"supplied_snapshot","coverageComplete":false] as Record,
            "release":["status":"unobserved","origin":"supplied_snapshot"],
            "forge":["status":"unobserved","submissionAllowed":false] as Record,"citations":citations]
        #expect(chosen.accepts(result,draft:draft,session:"current"))
        #expect(!chosen.accepts(result,draft:draft,session:"sibling"))
        #expect(!chosen.accepts(result.plus(["applicationAllowed":true]),draft:draft,session:"current"))
    }
}

extension ProviderEvidenceTests {
    @Test func directReadsBindExactProviderTenantAndRevision() throws {
        let date = Date(timeIntervalSince1970:1_780_000_000)
        let start = Int(date.timeIntervalSince1970*1000)
        for (provider,project,tenant,path) in [
            ("github_issue","grove/daylist","","/repos/grove/daylist/issues/7"),
            ("github_pull","grove/daylist","","/repos/grove/daylist/pulls/7"),
            ("gitlab_issue","20","","/api/v4/projects/20/issues/7"),
            ("jira_issue","OPS","example","/rest/api/3/issue/OPS-7")
        ] {
            let target = try #require(DirectResearchTarget(provider:provider,port:"4578",project:project,number:"7",tenant:tenant))
            #expect(target.endpoint == "http://127.0.0.1:4578"+path)
            let common:Record = ["target":target.fields,"version":1,"endpoint":target.endpoint,
                                 "turnId":"question","expiresAt":start+55_000]
            let proposal = common.plus(["directToken":UUID().uuidString,"fields":["title","description","record_state"]])
            #expect(throws:BridgeError.self) { try DirectResearchReview(proposal.plus(["fields":["title"]]),turn:"question",target:target,now:date) }
            let preview = try DirectResearchReview(proposal,turn:"question",target:target,now:date)
            let fields = try #require(preview.readFields(now:date))
            #expect(Set(fields.keys) == ["turnId","directToken"])
            #expect(preview.readFields(now:date.addingTimeInterval(55)) == nil)
            let reply = common.plus(["recordId":"100","observedAt":start-1500,"updatedAt":"2026-01-02T07:12:01.001012Z",
                "stamp":String(repeating:"b",count:64),"status":"matched","limited":false,
                "passages":[["line":3,"endLine":3,"text":"A line of evidence."] as Record]])
            let view = try DirectResearchExcerpt(reply,review:preview,now:date)
            #expect(view.recordID == "100" && view.passages.first?.line == 3)
            let state = provider == "gitlab_issue" ? "opened" : provider == "jira_issue" ? "in_progress" : "open"
            let lifecycle = reply.plus(["recordState":state,"drift":"updated","changeNote":"New observation"])
            let current = try DirectResearchExcerpt(lifecycle,review:preview,now:date)
            #expect(current.recordState == state)
            for override:Record in [["recordState":"resolved"],["status":"limited","passages":[Record](),"limited":true,"drift":"older"]] {
                #expect(throws:BridgeError.self) { try DirectResearchExcerpt(lifecycle.plus(override),review:preview,now:date) }
            }
            for changed:Record in [["turnId":"other"],["endpoint":target.endpoint+"1"],["expiresAt":start+59_000],
                ["target":target.fields.plus(["tenant":"other"])],["status":"no_match"],["updatedAt":"2126-06-20T00:00:00Z"]] {
                #expect(throws:BridgeError.self) { try DirectResearchExcerpt(reply.plus(changed),review:preview,now:date) }
            }
        }
        #expect(DirectResearchTarget(provider:"github_issue",port:"80",project:"grove/daylist",number:"7") == nil)
        #expect(DirectResearchTarget(provider:"jira_issue",port:"4578",project:"OPS",number:"7",tenant:"example.com") == nil)
        #expect(DirectResearchTarget(provider:"gitlab_issue",port:"4578",project:"20",number:"7#") == nil)
    }
}

extension ProviderEvidenceTests {
    @Test func rankedSourceIsOnlyAnEditableFormShortcut() throws {
        let item:Record = ["id":"tickets","reason":"Exact reference","match":"reference","number":7,
                           "port":4000,"provider":"jira_issue","project":"OPS","tenant":"blue"]
        let shortcut = try #require(DirectResearchSuggestion(item))
        #expect(shortcut.number == "7")
        #expect(shortcut.tenant == "blue")
        #expect(DirectResearchSuggestion(item.plus(["tenant":"other/path"])) == nil)
        #expect(DirectResearchSuggestion(item.plus(["number":true])) == nil)
        #expect(DirectResearchSuggestion(item.plus(["match":"provider"])) == nil)
        var manual = item
        manual.removeValue(forKey:"number")
        #expect(DirectResearchSuggestion(manual)?.number.isEmpty == true)
    }

    @Test func historyPinsTheBuildLinkToTheLatestCompleteAttempt() throws {
        let first:Record = ["attempt":1,"status":"completed","conclusion":"failure","pages":1,"totalCount":1,
                            "suppliedTestedBases":1,"startedAt":10,"updatedAt":20]
        let last = first.plus(["attempt":2,"conclusion":"success","startedAt":30,"updatedAt":40])
        let build:Record = ["origin":"supplied_snapshot","id":"pkg2","jobId":"22","attempt":2,
                            "status":"reported_match","observedAt":50,"completedAt":39]
        let row:Record = ["schemaVersion":2,"source":"github_actions","origin":"supplied_snapshot","status":"completed",
                          "conclusion":"success","attempt":2,"runId":"101","workflowId":"9","totalCount":2,
                          "suppliedTestedBases":2,"pages":2,"history":[first,last],"build":build]
        let run = try #require(GitHubActionsSnapshot(row))
        #expect(run.history.first?.result == "failure")
        #expect(run.history.last?.result == "success")
        #expect(GitHubActionsSnapshot(row.plus(["history":[last]])) == nil)
        #expect(GitHubActionsSnapshot(row.plus(["totalCount":1])) == nil)
        #expect(GitHubActionsSnapshot(row.plus(["build":build.plus(["attempt":1])])) == nil)
        #expect(GitHubActionsSnapshot(row.plus(["schemaVersion":1])) == nil)
    }
}

extension ProviderEvidenceTests {
    @Test func handoffRequiresTheSpokenPanelAndNoOtherAction() throws {
        let request = "Please open delivery review panel."
        let action:Record = ["version":1,"phase":"display_requested","automaticRetry":false]
        let packet:Record = ["summary":"Opening the delivery review panel.",
                             "display":["kind":"adaptive","page":"delivery"],"action":action]
        let page = try #require(CommandPanelRequest.validatedPage(packet,text:request))
        #expect(page == .delivery)
        for (word,destination) in [("knowledge","knowledge"),("tool discovery","discovery")] {
            let msg:Record = ["summary":"Opening the panel.","display":["kind":"adaptive","page":destination],"action":action]
            let direct = try #require(CommandPanelRequest.validatedPage(msg,text:"open "+word+" panel"))
            #expect(direct.adaptive == nil)
            #expect(CommandPanelRequest.validatedPage(msg,text:request) == nil)
        }
        #expect(CommandPanelRequest.validatedPage(packet,text:"open research panel") == nil)
        #expect(CommandPanelRequest.validatedPage(packet,text:"open delivery review panel and approve") == nil)
        for bad:Record in [["review":"Confirm"],["permit":"other"],["tab":"overview"],
                           ["action":action.plus(["operation":"delivery.review"])],
                           ["action":action.plus(["automaticRetry":true])],
                           ["display":["kind":"adaptive","page":"delivery","selection":"first"]]] {
            #expect(CommandPanelRequest.validatedPage(packet.plus(bad),text:request) == nil)
        }
    }
}
