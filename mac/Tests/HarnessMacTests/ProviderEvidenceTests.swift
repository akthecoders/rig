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
