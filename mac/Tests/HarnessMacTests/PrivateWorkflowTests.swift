import Foundation
import Testing
@testable import HarnessMac

struct PrivateWorkflowTests {
    @Test func connectedComparisonBindsTheAdvertisedRouteAndExactEscapedLength() {
        let limits:Record = ["version":2,"candidate":12000,"combined":24000]
        let status:Record = ["pairDestination":"Fixture","chat":true,"chatLocal":false,"connectedComparison":limits]
        let extended = SourceComparisonPolicy(status:status)
        let compact = SourceComparisonPolicy(status:["pairDestination":"Fixture","chat":true])
        let short = String(repeating:"a",count:5969)
        #expect(extended.version(original:"x",candidate:short) == 1)
        #expect(compact.version(original:"x",candidate:short) == 1)
        #expect(extended.version(original:"x",candidate:short+"y") == 2)
        #expect(compact.version(original:"x",candidate:short+"y") == nil)
        let doubleUnits = String(repeating:"😀",count:6000)
        #expect(extended.version(original:"x",candidate:doubleUnits) == 2)
        #expect(extended.version(original:"x",candidate:doubleUnits+"z") == nil)
        let escaped = String(repeating:"\"",count:10000)
        let base = String(repeating:"x",count:3970)
        #expect(extended.version(original:base,candidate:escaped) == 2)
        #expect(extended.version(original:base+"z",candidate:escaped) == nil)
        var missing = status
        missing.removeValue(forKey:"chatLocal")
        let invalid:[Record] = [missing,status.plus(["chatLocal":0]),status.plus(["chatLocal":true]),
            status.plus(["chat":false]),status.plus(["pairDestination":" "]),
            status.plus(["connectedComparison":NSNull()]),
            status.plus(["connectedComparison":limits.plus(["additional":true])]),
            status.plus(["connectedComparison":limits.plus(["version":1])])]
        for item in invalid {
            #expect(SourceComparisonPolicy(status:item).version(original:"x",candidate:"y") == nil)
        }
    }

    @Test func teamReportClearsOnDismissalExpiryAndLossOfForeground() throws {
        let request = try #require(TeamConnectionRequest("20"))
        let heading = "Two successful opens since the interruption"
        let lines = ["3 successful opens and 1 interrupted in 4 recent samples.",
                     "This client keeps up to 64 observations over five minutes. A minute between samples resets the history.",
                     "Most recent request took 1 ms.","The interruption included 1 failed request.",
                     "First successful open after 10 ms.","Second successful open after 20 ms.",
                     "Selected interval 20 ms. The observed interval fits this limit.",
                     "Intervals include time between requests. They do not measure server downtime, data loss or failover."]
        let reply:Record = ["version":1,"source":"sync/open","heading":heading,"lines":lines]
        #expect(TeamConnectionReport(reply,request:request)?.heading == heading)
        #expect(TeamConnectionReport(reply.plus(["heading":"No authenticated samples yet"]),request:request) == nil)
        #expect(TeamConnectionReport(reply.plus(["journal":["should never appear"]]),request:request) == nil)
        for (at,value) in [(0,"2 successful opens and 1 interrupted in 4 recent samples."),
                           (4,"First successful open after 23 ms."),(5,"Second successful open after 21 ms."),
                           (6,"Selected interval 19 ms. The observed interval fits this limit.")] {
            var altered = lines
            altered[at] = value
            #expect(TeamConnectionReport(reply.plus(["lines":altered]),request:request) == nil)
        }
        var state = TeamConnectionDisplay()
        let now = ContinuousClock.now, first = state.begin(now:now)
        #expect(first == now + .seconds(30))
        state.receive(reply,request:request,until:first,foreground:true,now:first - .seconds(1))
        #expect(state.report?.heading == heading)
        state.clear()
        state.receive(reply,request:request,until:first,foreground:true,now:first - .milliseconds(20))
        #expect(state.report == nil && state.deadline == nil)
        let second = state.begin(now:first)
        state.receive(reply,request:request,until:first,foreground:true,now:first)
        #expect(state.report == nil && state.deadline == second)
        state.receive(reply,request:request,until:second,foreground:true,now:second)
        #expect(state.report == nil && state.deadline == nil)
        let last = state.begin(now:second)
        state.receive(reply,request:request,until:last,foreground:false,now:second)
        #expect(state.report == nil && state.deadline == nil)
    }

    @Test func runnerEvidencePreservesLegacyAndBlocksPartialOrContradictoryReports() throws {
        let attempt:Record = ["requestedAt":100,"state":"unknown"]
        let base:Record = ["attempt":attempt,"executionAllowed":false,"applicationAllowed":false]
        #expect(try !RunnerRuntime(base).blocked)
        let reported:Record = ["version":1,"runId":UUID().uuidString.lowercased(),"requestedAt":100,"startedAt":130,
            "status":"reported","stoppedAt":500,"elapsedMs":370,"stopReason":"completed","cleanedAt":550,
            "usage":["steps":3,"outputBytes":50,"peakMemoryBytes":200,"peakProcesses":2],"issues":[String](),"message":"Reported."]
        let stopped = base.plus(["runtimeEvidence":reported])
        #expect(try !RunnerRuntime(stopped).blocked)
        let cancelled = base.plus(["attempt":attempt.plus(["state":"cancelled"])])
        #expect(try RunnerRuntime(cancelled).blocked)
        #expect(try RunnerRuntime(cancelled.plus(["runtimeEvidence":reported])).blocked)
        let save:Record = ["issues":["save_required"],"message":"Supplement received."]
        let supplement = stopped.plus(["runtimeBlock":save])
        let pending = try RunnerRuntime(supplement)
        #expect(pending.blocked && pending.explanationLines.contains { $0.contains("supplemental") })
        let reasons = ["runtime_reused","check_before_runtime_start","reported_steps_below_completed_checks","unknown_source_label"]
        let disputed = try RunnerRuntime(supplement.plus(["attemptHistory":["status":"conflict","reasons":reasons] as Record]))
        #expect(disputed.blocked && disputed.historyBlocked)
        #expect(disputed.blockingGuidance.contains("Do not retry"))
        let details = disputed.explanationLines.joined(separator:" ")
        #expect(details.contains("another attempt") && details.contains("predates") && details.contains("step count"))
        #expect(!details.contains("supplemental") && !details.contains("unknown_source_label"))
        for bad:Record in [["elapsedMs":1],["requestedAt":101],["issues":["a private note"]]] {
            #expect(throws:BridgeError.self) { try RunnerRuntime(base.plus(["runtimeEvidence":reported.plus(bad)])) }
        }
    }

    @Test func importedVoiceOnlyOrientsOrHighlights() {
        #expect(ImportedPageCommand(" Where   am I? ") == .location)
        #expect(ImportedPageCommand("What’s next?") == .nextStep)
        #expect(ImportedPageCommand("highlight this step") == .highlight)
        #expect(ImportedPageCommand("Stop the replay.") == .stopReplay)
        for input in ["", "save", "approve", "click the button", "read this code", "highlight this step and send", "what's next? open this link"] {
            #expect(ImportedPageCommand(input) == nil)
        }
        let answer = ImportedPageAnswer.step(1, 2, .button, .ambiguous).text
        #expect(answer.contains("Step 1 of 2") && answer.contains("More than one"))
        #expect(!answer.contains("ask to highlight"))
    }

    @Test func suppliedReceiptPreservesBytesAndCannotBeChangedAfterReview() {
        let raw = "{\"epoch\":1,\"epoch\":2,\"label\":\"e\u{301}\"}\n"
        let fixture = SuppliedRunnerHandoff(text:raw)
        #expect(fixture.withinLimit && fixture.matches(fixture.fields))
        #expect(!fixture.matches(["handoffText":raw.precomposedStringWithCanonicalMapping]))
        #expect(!fixture.matches(["handoffText":String(raw.dropLast())]))
        #expect(SuppliedRunnerHandoff(text:"").fields.isEmpty)
        let edge = String(repeating:"é",count:2048)
        #expect(SuppliedRunnerHandoff(text:edge).withinLimit)
        #expect(!SuppliedRunnerHandoff(text:edge+"a").withinLimit)
    }

    @Test func repeatedServicesShareOneSelection() throws {
        func step(_ service:FixtureLogQuery.Service, _ level:FixtureLogQuery.Level) -> FixtureStep {
            FixtureStep(route:.logs,query:.init(service:service,level:level,revised:false),outcome:"logs.matches.v1")
        }
        let steps = [step(.routing,.warning),step(.identity,.error),step(.routing,.info)]
        let template = FixtureTemplate(templateId:"a",name:"Stored example",revision:"1",steps:steps,history:[])
        var replay = try #require(FixtureReplay(template:template))
        #expect(replay.reusesCurrentService)
        replay.chooseService(.media)
        #expect(replay.service == .media)
        let advanced = replay.advance()
        #expect(advanced && replay.service == .identity)
        let finished = replay.advance()
        #expect(finished && replay.service == .media)
        #expect(replay.query(revised:true)?.level == .info)
    }

    @Test func renewalRequiresAFutureTimeAndNewObservations() throws {
        let lesson: Record = [
            "title":"Inspect rows","intent":"Read the queue","expiresAt": 1000.0,
            "parameters":[["name":"count","type":"integer"]],
            "steps":[["action":"read","instruction":"Read rows","control":"rows","controlRevision":"v1",
                      "parameterNames":["count"],"expectedOutcome":"found"] as Record],
            "demonstration":["taskKind":"feature","facts":["attached"],"values":["count":3],
                             "controls":["rows":"v1"],"observedOutcomes":["rows":"found"]] as Record
        ]
        var edit = SkillCorrection(lesson)
        let now = Date(timeIntervalSince1970:60)
        edit.steps[0].control = "table"
        edit.steps[0].revision = "v2"
        edit.steps[0].observed = "v2"
        #expect(edit.candidate(now:now) == nil)
        edit.renew = true
        edit.newExpiry = now
        #expect(edit.candidate(now:now) == nil)
        edit.newExpiry = now.addingTimeInterval(3600)
        edit.steps[0].outcome = "changed"
        #expect(edit.candidate(now:now) == nil)
        edit.steps[0].expected = "changed"
        let result = try #require(edit.candidate(now:now))
        let demo = result.obj("demonstration")
        #expect(demo.obj("values").int("count") == 3)
        #expect(demo.obj("controls").str("table") == "v2" && demo.obj("controls")["rows"] == nil)
        #expect(demo.obj("observedOutcomes").str("table") == "changed" && demo.obj("observedOutcomes")["rows"] == nil)
        #expect(result.rows("steps").first?["parameterNames"] as? [String] == ["count"])
    }
}
