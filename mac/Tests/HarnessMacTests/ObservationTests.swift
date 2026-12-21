import Foundation
import Testing
@testable import HarnessMac

struct ObservationTests {
    @Test func connectorPauseGuidanceAndOneSelectedPage() throws {
        let prefix = "A local connector is rate limited. "
        func reason(_ value:String) -> String? {
            connectorPauseMessage(RequestError(code:"CONNECTOR_RATE_LIMIT",reason:value))
        }
        for duration in ["1 second","120 seconds","3599 seconds","1 hour"] {
            let text = prefix + "Wait at least \(duration) before reviewing the source again."
            #expect(reason(text + " (research.directRead)") == text)
        }
        let ready = prefix + "Review the source again when ready."
        #expect(reason(ready) == ready)
        #expect(reason(ready + "\nprivate") == reason("unknown"))
        #expect(reason(ready + " (file.open)") == reason("unknown"))
        #expect(connectorPauseMessage(RequestError(code:"ACCESS_DENIED",reason:ready)) == nil)
        let target = try #require(DirectResearchTarget(provider:"confluence_page",port:"7812",project:"42",number:"317",tenant:"example"))
        #expect(target.endpoint == "http://127.0.0.1:7812/rig/v1/confluence/example/spaces/42/pages/317")
        #expect(target.fields.str("tenant") == "example")
        for space in ["0","042","space","42/others"] {
            #expect(DirectResearchTarget(provider:"confluence_page",port:"7812",project:space,number:"317",tenant:"example") == nil)
        }
    }

    @Test func exactMetricTargetsAndSamples() throws {
        let target = try #require(PrometheusTarget(port:"7812",metric:"queue_depth",rangeSeconds:300,
                                                  labels:["service":"route","environment":"test","instance":"n1:9100"]))
        let time = 1_800_000_000_000, basis = String(repeating:"a",count:64)
        let token = UUID().uuidString.lowercased()
        let query:Record = ["version":1,"from":time-300000,"to":time,"expression":target.expression,
                            "endpoint":target.endpoint(to:time),"target":target.fields]
        let prompt = query.plus(["basis":basis,"metricToken":token,"expiresAt":time+60000])
        let review = try PrometheusReview(prompt,target:target,basis:basis,now:time)
        #expect(review.readFields(now:time+59999)?.str("metricToken") == token)
        #expect(review.readFields(now:time+60000) == nil)
        #expect(throws:BridgeError.self) { try PrometheusReview(prompt.plus(["endpoint":"http://localhost/"]),target:target,basis:basis,now:time) }
        #expect(throws:BridgeError.self) { try PrometheusReview(prompt.plus(["basis":"other"]),target:target,basis:basis,now:time) }
        let points:[Record] = [210000,110000,0].map{ ["at":time-$0,"value":"12.30"] }
        let reading:Record = ["version":1,"stamp":basis,"status":"reported","points":points,"gaps":[String](),
                              "reason":"Local relay","observedAt":time,"omitted":0]
        let reply:Record = ["version":1,"basis":basis,"expiresAt":time+60000,"query":query,"reading":reading]
        #expect(try PrometheusReading(reply,review:review,now:time).points.count == 3)
        for changed:Record in [["query":query.plus(["to":time+1])],["metricToken":token],
                               ["reading":reading.plus(["points":Array(points.reversed())])],
                               ["reading":reading.plus(["status":"limited"])],["expiresAt":time+60001]] {
            #expect(throws:BridgeError.self) { try PrometheusReading(reply.plus(changed),review:review,now:time) }
        }
    }

    @Test func reportedZeroIsDistinctFromMissingLogEvidence() throws {
        let target = try #require(LokiTarget(port:"7812",category:"error",rangeSeconds:300,
            labels:["service":"route","environment":"test"]))
        let time = 1_800_000_000_000, basis = String(repeating:"a",count:64), token = UUID().uuidString.lowercased()
        let query:Record = ["version":1,"from":time-300000,"to":time,"expression":target.expression,
                            "endpoint":target.endpoint(to:time),"target":target.fields]
        let approval = query.plus(["basis":basis,"logToken":token,"expiresAt":time+60000])
        let review = try LokiReview(approval,target:target,basis:basis,now:time)
        #expect(review.readFields(now:time+1)?.str("logToken") == token)
        #expect(review.readFields(now:time+60000) == nil)
        #expect(throws:BridgeError.self) { try LokiReview(approval.plus(["metricToken":token]),target:target,basis:basis,now:time) }
        let noData:Record = ["version":1,"observedAt":time,"reason":"No series was reported. The count is unknown.",
                             "stamp":basis,"status":"unknown"]
        let envelope:Record = ["version":1,"query":query,"basis":basis,"expiresAt":time+60000]
        let zero = noData.plus(["status":"reported","reason":"Count supplied.","count":0])
        func count(_ reading:Record) throws -> Int? {
            try LokiReading(envelope.plus(["reading":reading]),review:review,now:time).count
        }
        #expect(try count(noData) == nil)
        #expect(try count(zero) == 0)
        for row in [noData.plus(["count":0]),zero.plus(["count":true]),zero.plus(["count":-1]),zero.plus(["streams":[]])] {
            #expect(throws:BridgeError.self) { try count(row) }
        }
    }

    @Test func suppliedPullComparisonRemainsBoundToBothSelectedSnapshots() throws {
        let original:Record = ["fileId":"p","kind":"decision","name":"policy.json","revision":"3",
            "draftRevision":"0","baseDigest":"abc","hasDraft":false,"conflict":false,"changed":false]
        let policy = try #require(DeliveryCorrelationSource(original))
        let pipeline = try #require(DeliveryCorrelationSource(original.plus(["fileId":"j","kind":"ci","name":"jobs.json"])))
        let project = "mirage/writer", delivery = UUID().uuidString.lowercased(), proof = UUID().uuidString.lowercased()
        let digest = String(repeating:"c",count:64)
        let grant = ["grantId":"local","grantRevision":"8"]
        let baseDigest = String(repeating:"b",count:64), headDigest = String(repeating:"d",count:64)
        let bundle:Record = ["baseDigest":baseDigest,"headDigest":headDigest,"taskRevision":"2","bundleDigest":digest,"format":"private-text-patch.v1","repository":project,
                             "files":[["source":grant]],"base":"main","head":"test"]
        let draft:Record = ["status":"reviewed","actionMode":"local_review_only","deliveryId":delivery,"revision":"2","bundle":bundle,
                            "proof":["type":"private_review","proofId":proof,"bundleDigest":digest,"current":true] as Record]
        let patch = try #require(SelectedCheckoutPatch(draft,taskRevision:"2",generation:"1"))
        func selection(_ choice:DeliveryCorrelationSource)->PullReadbackInput {
            PullReadbackInput(patch:patch,policy:choice,pipeline:pipeline,session:"current")
        }
        let input = selection(policy)
        let time = 1_800_000_000_000, now = Date(timeIntervalSince1970:Double(time)/1000)
        let token = UUID().uuidString.lowercased()
        func cite(_ id:String) -> Record {
            ["fileId":id,"source":["routeId":"snapshot.v1","grantId":"local","grantRevision":"8",
                                    "revision":"3","evidenceId":"snapshot-v1:" + id + ":current:abc:0"]]
        }
        let answer:Record = ["version":1,"deliveryId":delivery,"revision":"2","proofId":proof,"branchPolicyFileId":"p",
            "pipelineFileId":"j","expiresAt":time+60000,"citations":["policy":cite("p"),"pipeline":cite("j")],
            "target":["provider":"github_pull","port":7812,"project":project,"number":15] as Record,
            "endpoint":"http://127.0.0.1:7812/repos/mirage/writer/pulls/15"]
        let branch = answer.plus(["target":["provider":"github_branch_protection","port":7812,"project":project,"branch":"main"] as Record,
            "endpoint":"http://127.0.0.1:7812/repos/mirage/writer/branches/main/protection"])
        let branchRequest = branch.plus(["branchToken":token])
        let tips:Record = ["origin":"supplied_snapshot","source":"branch_ref","status":"reported_match",
                           "baseObservedAt":time-4000,"headObservedAt":time-3000]
        let target:Record = ["provider":"github","accountId":"1","repoId":"2","pullRequestId":"15","repository":project,
            "base":"main","head":"test","baseDigest":baseDigest,"headDigest":headDigest,
            "baseCommit":String(repeating:"c",count:40),"headCommit":String(repeating:"d",count:40)]
        let unit = ["name":"unit","status":"reported_passed"]
        let ci:Record = ["origin":"supplied_snapshot","coverageComplete":true,"status":"reported_pass","observedAt":time-5000,
                         "checks":[unit],"target":target,"branchTips":tips]
        let report:Record = ["schemaVersion":3,"verification":"supplied_snapshots_only","executionAllowed":false,
            "applicationAllowed":false,"effects":[String](),"deliveryId":delivery,"revision":"2","bundleDigest":digest,
            "citations":answer.obj("citations"),"ci":ci]
        let checked = input.withBranchEvidence(report,draft:draft,now:now)
        let valid = try BranchReadbackReview(branchRequest,input:checked,port:7812,now:now)
        #expect(valid.readFields(checked,now:now)?.str("branchToken") == token)
        #expect(valid.readFields(input,now:now) == nil)
        #expect(valid.readFields(checked,now:now.addingTimeInterval(60)) == nil)
        #expect(throws:BridgeError.self) { try BranchReadbackReview(branchRequest,input:input,port:7812,now:now) }
        let ambiguous = [unit,["name":"UNIT","status":"reported_passed"]]
        for change:Record in [["schemaVersion":2],["ci":ci.plus(["branchTips":Record()])],
                              ["ci":ci.plus(["observedAt":time-1])],["ci":ci.plus(["checks":ambiguous])],
                              ["ci":ci.plus(["branchTips":tips.plus(["headObservedAt":time+1])])]] {
            let unsafe = input.withBranchEvidence(report.plus(change),draft:draft,now:now)
            #expect(unsafe.branchEvidence == nil)
        }
        let observation:Record = ["version":1,"origin":"supplied_relay","reason":"Supplied","effects":[String](),
            "status":"names_match","ciStatus":"reported_pass","reviewedCount":1,"observedAt":time-3000,"baseMoved":false,
            "strict":true,"origins":"reported_apps","reportedCount":1,"missingCount":0,"additionalCount":0,
            "protectionRevisionVerified":false,"originsVerified":false,"effectiveRulesVerified":false,
            "submissionAllowed":false,"applicationAllowed":false,"executionAllowed":false,"retryAllowed":false]
        func verifyBranch(_ values:Record) throws -> String {
            try BranchReadbackResult(branch.plus(["observation":observation.plus(values)]),input:checked,review:valid,now:now).status
        }
        #expect(try verifyBranch([:]) == "names_match")
        for change:Record in [["observedAt":time-3001],["reviewedCount":2,"reportedCount":2],
                              ["ciStatus":"needs_review"],["baseMoved":true],["executionAllowed":true]] {
            #expect(throws:BridgeError.self) { try verifyBranch(change) }
        }
        let actions = answer.plus(["target":["provider":"github_actions","port":7812,"project":project,
            "runId":"12","workflowId":"34","attempt":1] as Record,"endpoint":"http://127.0.0.1:7812/repos/mirage/writer/actions/runs/12"])
        let permission = try ActionsReadbackReview(actions.plus(["actionsToken":token]),input:input,port:7812,now:now)
        #expect(permission.readFields(input,now:now)?.str("actionsToken") == token)
        #expect(permission.readFields(input,now:now.addingTimeInterval(60)) == nil)
        let latest:Record = ["version":1,"origin":"supplied_relay","status":"rerun","ciStatus":"reported_pass",
            "reason":"One more attempt.","reviewedAttempt":1,"reviewedStatus":"completed","reviewedConclusion":"success",
            "reviewedUpdatedAt":time-10000,"reviewedJobs":1,"submissionAllowed":false,"retryAllowed":false,
            "applicationAllowed":false,"executionAllowed":false,"effects":[String](),"observedAt":time,
            "attempt":2,"runStatus":"completed","conclusion":"failure","startedAt":time-5000,"updatedAt":time-1,
            "refsMatch":true,"baseMoved":false,"headMoved":false]
        func check(_ observation:Record) throws -> String {
            try ActionsReadbackResult(actions.plus(["observation":observation]),input:input,review:permission,now:now).status
        }
        #expect(try check(latest) == "rerun")
        for fields:Record in [["status":"reported_match"],["reviewedAttempt":2],["retryAllowed":true],
                              ["executionAllowed":true],["updatedAt":time+1],["extra":"ref"]] {
            #expect(throws:BridgeError.self) { try check(latest.plus(fields)) }
        }
        let prompt = answer.plus(["pullToken":token])
        let review = try PullReadbackReview(prompt,input:input,port:7812,now:now)
        #expect(review.readFields(input,now:now)?.str("pullToken") == token)
        let changed = try #require(DeliveryCorrelationSource(original.plus(["draftRevision":"2"])))
        #expect(review.readFields(selection(changed),now:now) == nil)
        #expect(throws:BridgeError.self) { try PullReadbackReview(prompt,input:input,port:7813,now:now) }
        let seen:Record = ["version":1,"origin":"supplied_relay","ciStatus":"reported_pass","status":"reported_match",
            "rollback":"not_observed","submissionAllowed":false,"retryAllowed":false,"applicationAllowed":false,
            "executionAllowed":false,"effects":[String](),"observedAt":time,"updatedAt":time-1,
            "refsMatch":true,"baseMoved":false,"headMoved":false,"protectionMatches":true,"titleMatches":true,"bodyMatches":true]
        let response = answer.plus(["observation":seen])
        #expect(try PullReadbackResult(response,input:input,review:review,now:now).comparisons.count == 6)
        for changed:Record in [["proofId":"other"],["expiresAt":time+59999],["pullToken":token],
                               ["observation":seen.plus(["effects":["write"]])],["observation":seen.plus(["headMoved":true])]] {
            #expect(throws:BridgeError.self) { try PullReadbackResult(response.plus(changed),input:input,review:review,now:now) }
        }
    }
}
