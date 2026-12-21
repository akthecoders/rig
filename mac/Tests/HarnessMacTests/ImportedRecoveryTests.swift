import Foundation
import Testing
@testable import HarnessMac

struct ImportedRecoveryTests {
    private func page(_ body: String) throws -> WebGuideImportedPage {
        try WebGuideImportedPage.parse(Data("<html><body>\(body)</body></html>".utf8)).named("orders")
    }

    @Test func lessonPreflightRequiresEachPageAndRestartsAfterReplacingCompletedSteps() throws {
        let a=try page("<button id='orders'>Orders</button><button id='stock'>Stock</button>")
        let b=try page("<button id='stock'>Stock</button><button id='orders'>Order list</button>")
        let rows=WebGuideOutlineReview(previous:a.targets,page:b).rows
        #expect(rows.map(\.state) == [.replacement,.exact])
        let next=try page("<button id='approve'>Review</button>").named("queue")
        let one=try #require(a.targets.first)
        let two=try #require(next.targets.first)
        let anchor=WebGuideImportedAnchor(pageID:a.id,target:one)
        let other=WebGuideImportedAnchor(pageID:next.id,target:two)
        let lesson=WebGuideLessonReview(steps:[anchor,other,other],pages:[b],previous:[a.id:a.targets])
        #expect(lesson.rows.map(\.state) == [.replacement,.missingPage,.missingPage])
        #expect(lesson.missingPageIDs == ["queue"])
        #expect(lesson.exactCount == 0)
        #expect(lesson.restartRequired(at:1,replacing:[a.id]))
        #expect(!lesson.restartRequired(at:1,replacing:[next.id]))
        let restored=WebGuideLessonReview(steps:[anchor,other],pages:[a,next])
        #expect(restored.exactCount == 2)
        let duplicate=try page("<button>Orders</button><button>Orders</button>")
        let match=WebGuideOutlineReview(previous:duplicate.targets,page:a)
        #expect(match.rows.filter { $0.state == .ambiguous }.count == 2)
    }

    @Test func importRequiresConsistentVisibleAndAccessibleLabels() throws {
        let original = try page("<button id='run'>Checks passed</button>")
        let expected = WebGuideImportedAnchor(pageID:original.id,target:try #require(original.targets.first))
        for tag in ["button","a","h2"] {
            let changed=try page("<h1>Review</h1><\(tag) id='run' aria-label='Checks passed'>Checks failed</\(tag)>")
            #expect(expected.resolve(in:[changed]) == nil)
            #expect(!changed.targets.map(\.label).contains("Checks passed"))
            #expect(String(decoding:changed.document,as:UTF8.self).contains("Checks failed"))
        }
        let masked=try page("""
        <h1>Review</h1>
        <section aria-label='Checks passed'><h2>Checks failed</h2></section>
        <button aria-label='Open'>Open<span aria-hidden='true'> and submit</span></button>
        <button aria-label='Saved'>Saved\(String(repeating:"x",count:400))</button>
        <button aria-label='Details'>  Details  </button>
        <button aria-label='Refresh'><svg aria-hidden='true' viewBox='0 0 12 12'><path d='M5 2'></path></svg></button>
        """)
        let labels=masked.targets.map(\.label)
        #expect(!labels.contains("Checks passed"))
        #expect(!labels.contains("Open") && !labels.contains("Saved"))
        #expect(labels.contains("Details") && labels.contains("Refresh"))
        let compact = try WebGuideImportedPage.parse(Data("<!doctype html>\n<html><body><button aria-label='Next'></button></body></html>".utf8))
        #expect(compact.targets.map(\.label) == ["Next"])
    }

    @Test func aTaughtTargetCannotMatchATruncatedPrefix() throws {
        let old = try page("<button id='save'>Save</button>")
        let anchor = WebGuideImportedAnchor(pageID:old.id,target:try #require(old.targets.first))
        let changed = try page("<button id='save'>Save" + String(repeating:" ",count:170) + "<span>for later</span></button>")
        let nested = try page("<button id='save'>Save<br/>for later</button>")
        for copy in [changed,nested] {
            #expect(anchor.resolve(in:[copy]) == nil)
            #expect(copy.targets.first?.label == "Save for later")
        }
        // Tidy HTML can collapse ordinary whitespace before projection.
        let long = try page("<button id='save'>Save" + String(repeating:"\u{00a0}",count:4097) +
                            "<span>for later</span></button><button>Cancel</button>")
        #expect(anchor.resolve(in:[long]) == nil)
        #expect(long.targets.map(\.label) == ["Cancel"])
    }

    @Test func changedLabelSuggestsOnlyAfterComparingTheOldControl() throws {
        let old = try page("<button id='orders'>Orders</button>")
        let original = try #require(old.targets.first)
        let key = WebGuideImportedAnchor(pageID:old.id,target:original)
        let changed = try page("<button id='orders'>Order list</button>")
        let new = try #require(changed.targets.first)
        #expect(key.resolve(in:[old]) == original)
        #expect(key.resolve(in:[changed]) == nil)
        #expect(key.recovery(in:[changed]) == .missing)
        #expect(key.recovery(in:[changed],previous:old.targets) == .replacement(new))
        for body in ["<button id='orders'>Purchases</button><button id='other'>Orders</button>",
                     "<button id='orders'>Orders</button><button id='orders'>Customers</button>",
                     "<button>Orders</button><button>Orders</button>"] {
            let ambiguous = try page(body)
            #expect(key.recovery(in:[ambiguous],previous:old.targets) == .ambiguous)
            #expect(key.resolve(in:[ambiguous]) == nil)
        }
        let role = try page("<h2 id='orders'>Orders</h2>")
        #expect(key.recovery(in:[role],previous:old.targets) == .missing)
        #expect(key.recovery(in:[old,old]) == .ambiguous)
        let encoded = try JSONEncoder().encode(key)
        #expect(!String(decoding:encoded,as:UTF8.self).contains("Orders"))
    }

    @Test func reloadingAnIdenticalPageInvalidatesTheHighlight() throws {
        let body = "<button id='orders'>Orders</button>"
        let first = try page(body), second = try page(body)
        let target = try #require(first.targets.first)
        let observation = WebGuideImportedObservation(page:first,target:target)
        #expect(observation.matches(observation,on:first))
        #expect(!observation.matches(nil,on:first))
        #expect(!observation.matches(observation,on:second))
        #expect(!observation.matches(WebGuideImportedObservation(page:first,target:target),on:first))
    }
}

extension ImportedRecoveryTests {
    @Test func differentCopiesNeedExactTargetsAndAStableOneToOneMapping() throws {
        let body = "<button id='orders'>Orders</button><button id='stock'>Stock</button>"
        let a = try page(body), b = try page(body).named("warehouse")
        let copy = try page("<button id='stock'>Stock</button><button id='orders'>Orders</button>").named("updates")
        let duplicate = try page("<button id='orders'>Orders</button><button id='orders'>Orders</button>").named("duplicate")
        let missing = try page("<button id='orders'>Orders</button>").named("partial")
        let steps = [WebGuideImportedAnchor(pageID:a.id,target:a.targets[0]),
                     WebGuideImportedAnchor(pageID:b.id,target:b.targets[0]),
                     WebGuideImportedAnchor(pageID:a.id,target:a.targets[1])]
        let pages = [copy,b,duplicate,missing]
        let choices = ImportedLessonPlan.choices(steps:steps,pages:pages)
        #expect(choices.first?.eligible == ["updates","warehouse"])
        #expect(choices.first?.missing == ["partial"])
        #expect(choices.first?.ambiguous == ["duplicate"])
        #expect(ImportedLessonPlan.canAssign(choices))
        #expect(!ImportedLessonPlan.canAssign(ImportedLessonPlan.choices(steps:steps,pages:[copy])))
        for bad in [["orders":"updates"],["orders":"updates","warehouse":"updates"],
                    ["orders":"partial","warehouse":"updates"],["orders":"duplicate","warehouse":"updates"]] {
            #expect(ImportedLessonPlan(steps:steps,pageMap:bad,pages:pages) == nil)
        }
        let origins = ["updates":try #require(GuidePageAddress("http://127.0.0.1:4782/"))]
        let plan = try #require(ImportedLessonPlan(steps:steps,pageMap:["orders":"updates","warehouse":"warehouse"],
                                                  pages:pages,origins:origins))
        #expect(plan.matches(steps:steps,pages:pages,origins:origins))
        #expect(!plan.matches(steps:steps,pages:pages))
        #expect(!plan.matches(steps:steps,pages:[a]+pages,origins:origins))
        let recreated = try page("<button id='stock'>Stock</button><button id='orders'>Orders</button>").named("updates")
        #expect(!plan.matches(steps:steps,pages:[recreated,b,duplicate,missing],origins:origins))
        let observed = WebGuideImportedObservation(page:copy,target:copy.targets[1])
        #expect(plan.steps[0].matches(observed,on:copy))
        #expect(!plan.steps[0].matches(observed,on:recreated))
        #expect(!plan.steps[2].matches(observed,on:copy))
        #expect(!plan.steps[0].matches(nil,on:copy))
    }
}

extension ImportedRecoveryTests {
    @MainActor @Test func multiStepReplayBindsEachResultUntilTheFinalDisplayCheck() async throws {
        let input = try page("<button id='count'>Count</button><button id='review'>Review</button>")
        let report = try page("<h2 id='limit'>Capacity ready</h2><h2 id='total'>Count verified</h2>").named("state")
        let pages = [input,report]
        let first = WebGuideImportedAnchor(pageID:input.id,target:input.targets[0])
        let last = WebGuideImportedAnchor(pageID:input.id,target:input.targets[1])
        let sequence = [first,first,last]
        let plan = try #require(ImportedLessonPlan(steps:sequence,pageMap:["orders":"orders"],pages:pages))
        func result(_ step:Int,_ index:Int) throws -> ImportedLessonOutcome {
            let target = report.targets[index]
            let value = ImportedLessonOutcome.evaluate(plan:plan,pages:pages,step:step,pageID:report.id,
                targetID:target.id,expected:target.label)
            guard case .ready(let outcome) = value else { throw NSError(domain:"Preflight",code:step) }
            return outcome
        }
        let start = try result(0,0), end = try result(2,1), repeated = try result(1,0)
        let checks = try #require(ImportedLessonChecks(plan:plan,pages:pages,outcomes:[end,start]))
        #expect(checks.uncovered == [1])
        #expect(checks.visits.map(\.step.id) == [0,0,1,2,2])
        #expect(checks.visits.compactMap(\.result) == [start,end])
        #expect(ImportedLessonChecks(plan:plan,pages:pages,outcomes:[start,start]) == nil)
        #expect(ImportedLessonChecks(plan:plan,pages:pages,outcomes:[start,repeated]) == nil)
        let missing = try page("<h2 id='limit'>Capacity ready</h2>").named("state")
        #expect(ImportedLessonChecks(plan:plan,pages:[input,missing],outcomes:[start,end]) == nil)
        let visit = checks.visits[1]
        let observed = WebGuideImportedObservation(page:report,target:report.targets[0])
        for fault in ["none","review","hidden","replaced","after","scrolled","preview"] {
            var visible:WebGuideImportedObservation? = observed
            var order:[String] = []
            let verified = await visit.recheckDisplay(observed,advancing:fault != "preview",current:{visible},recheck:{
                order.append("review")
                if fault == "hidden" { visible = nil }
                if fault == "replaced" { visible = WebGuideImportedObservation(page:report,target:report.targets[0]) }
                return fault != "review"
            },inspect:{ strict in
                order.append(strict ? "result":"highlight")
                if fault == "after" { visible = nil }
                return fault != "scrolled"
            })
            #expect(verified == (fault == "none" || fault == "preview"))
            let ended = ["review","hidden","replaced"].contains(fault)
            #expect(order == (ended ? ["review"]:["review",fault == "preview" ? "highlight":"result"]))
        }
        let renamed = try page("<button id='count'>Check totals</button><button id='review'>Review</button>")
        let correction = WebGuideLessonReview(steps:sequence,pages:[renamed],previous:[input.id:input.targets])
        let replacement = WebGuideImportedAnchor(pageID:renamed.id,target:renamed.targets[0])
        #expect(correction.correcting(first,with:replacement,in:[renamed]) == [replacement,replacement,last])
        #expect(correction.correcting(first,with:last,in:[renamed]) == nil)
        #expect(correction.correcting(first,with:replacement,in:[input]) == nil)
    }

    @Test func outcomeIsIndependentAndRequiresTheExactVisibleCopy() throws {
        let original = try page("<button>Inspect backlog</button>")
        let report = try page("<h2>Queue healthy</h2>").named("state")
        let duplicate = try page("<h2 id='one'>OK</h2><h2 id='two'>OK</h2>").named("twice")
        let copies = [original,report,duplicate]
        let step = WebGuideImportedAnchor(pageID:original.id,target:original.targets[0])
        let plan = try #require(ImportedLessonPlan(steps:[step],pageMap:["orders":"orders"],pages:copies))
        func evaluate(_ copy:WebGuideImportedPage,_ expected:String) -> ImportedLessonOutcome.Preflight {
            ImportedLessonOutcome.evaluate(plan:plan,pages:copies,step:0,pageID:copy.id,targetID:copy.targets[0].id,expected:expected)
        }
        #expect(evaluate(original,"Inspect backlog") == .sameTarget)
        #expect(evaluate(duplicate,"OK") == .ambiguous)
        #expect(evaluate(report,"Queue Healthy") == .mismatch)
        #expect(evaluate(report,"Queue healthy ") == .mismatch)
        #expect(evaluate(report,"Queue\nhealthy") == .invalidLabel)
        #expect(evaluate(report,"private key") == .invalidLabel)
        guard case .ready(let check) = evaluate(report,"Queue healthy") else {
            Issue.record("The distinct, exact status should be eligible")
            return
        }
        let observed = WebGuideImportedObservation(page:report,target:report.targets[0])
        #expect(check.matches(plan:plan,pages:copies,observation:observed))
        #expect(!check.matches(plan:plan,pages:copies,observation:nil))
        let replacement = try page("<h2>Queue healthy</h2>").named("state")
        #expect(!check.matches(plan:plan,pages:[original,replacement,duplicate],observation:observed))
    }
}
