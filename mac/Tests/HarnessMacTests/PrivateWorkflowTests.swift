import Foundation
import Testing
@testable import HarnessMac

struct PrivateWorkflowTests {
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
