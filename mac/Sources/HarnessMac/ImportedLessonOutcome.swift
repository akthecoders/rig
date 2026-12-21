import SwiftUI

// The typed expectation is compared locally, byte for byte, and discarded.
// Only the matching projection from this one set of copies is carried forward.
struct ImportedLessonOutcome: Equatable {
    typealias Plan = ImportedLessonPlan
    enum Preflight: Equatable {
        case ready(ImportedLessonOutcome)
        case invalidLabel, missing, sameTarget, ambiguous, mismatch
    }

    private let plan:Plan
    let step:Int
    let pageID, title:String
    let presentation:UUID
    let target:Plan.Page.Target
    var origin:GuidePageAddress? { plan.copies.origins[pageID] }

    private static func plain(_ text:String) -> Bool {
        let allowed = CharacterSet.letters.union(.nonBaseCharacters).union(.decimalDigits)
            .union(CharacterSet(charactersIn:" .,:_+-!?()/%"))
        return (1...120).contains(text.utf16.count) && text.unicodeScalars.allSatisfy(allowed.contains) &&
            text.rangeOfCharacter(from:.alphanumerics) != nil &&
            text.range(of:#"(?i)password|passphrase|credential|secret|token|bearer|authorization|cookie|api[ _-]?key|private[ _-]?key|[a-z0-9_-]{32,}|[0-9]{12,}"#,
                       options:.regularExpression) == nil
    }

    static func evaluate(plan:Plan, pages:[Plan.Page], step:Int, pageID:String,
                         targetID:String, expected:String) -> Preflight {
        guard plan.steps.indices.contains(step), plan.copies == Plan.Copies(pages,origins:plan.copies.origins),
              let page = pages.first(where:{ $0.id == pageID }),
              let target = page.targets.first(where:{ $0.id == targetID }) else { return .missing }
        let taught = plan.steps[step]
        guard pageID != taught.pageID || targetID != taught.target.id else { return .sameTarget }
        let anchor = Plan.Anchor(pageID:pageID,target:target)
        guard anchor.resolve(in:pages) == target,
              page.targets.filter({ $0.role == target.role && $0.label == target.label }).count == 1
        else { return .ambiguous }
        guard plain(expected) else { return .invalidLabel }
        guard target.label.utf8.elementsEqual(expected.utf8) else { return .mismatch }
        return .ready(Self(plan:plan,step:step,pageID:pageID,title:page.title,
                           presentation:page.presentation,target:target))
    }

    func isCurrent(plan:Plan, pages:[Plan.Page]) -> Bool {
        self.plan == plan && Self.evaluate(plan:plan,pages:pages,step:step,pageID:pageID,
                                           targetID:target.id,expected:target.label) == .ready(self)
    }

    func matches(plan:Plan, pages:[Plan.Page], observation:WebGuideImportedObservation?) -> Bool {
        guard isCurrent(plan:plan,pages:pages), let observation, observation.target == target,
              observation.target.label.utf8.elementsEqual(target.label.utf8),
              let page = pages.first(where:{ $0.id == pageID && $0.presentation == presentation })
        else { return false }
        return observation.matches(observation,on:page)
    }
}

// One immutable review for this set of copies. The replay cursor advances
// through the visits in order, including a separate visit for each result.
struct ImportedLessonChecks: Equatable {
    typealias Plan = ImportedLessonPlan
    typealias Check = ImportedLessonOutcome
    struct Visit: Equatable {
        let step:Plan.Step
        let result:Check?
        var pageID:String { result?.pageID ?? step.pageID }
        var presentation:UUID { result?.presentation ?? step.presentation }

        // A scroll during the asynchronous authority check need not replace
        // the observation. Inspect the actual display again before advancing.
        @MainActor func recheckDisplay(_ seen:WebGuideImportedObservation, advancing:Bool,
                                       current:@MainActor () -> WebGuideImportedObservation?,
                                       recheck:@MainActor () async -> Bool,
                                       inspect:@MainActor (Bool) async -> Bool) async -> Bool {
            guard seen.pageID == pageID, seen.presentation == presentation,
                  seen.target == (result?.target ?? step.target),
                  !Task.isCancelled, current() == seen,
                  await recheck(), !Task.isCancelled, current() == seen,
                  await inspect(advancing && result != nil) else { return false }
            return !Task.isCancelled && current() == seen
        }
    }

    let plan:Plan
    let outcomes:[Int:Check]
    let visits:[Visit]
    var uncovered:[Int] { plan.steps.indices.filter { outcomes[$0] == nil } }

    init?(plan:Plan, pages:[Plan.Page], outcomes:[Check] = []) {
        guard outcomes.count <= plan.steps.count,
              plan.matches(steps:plan.steps.map(\.source),pages:pages,origins:plan.copies.origins) else { return nil }
        var byStep:[Int:Check] = [:]
        var assigned = Set<Plan.Anchor>()
        for result in outcomes {
            guard byStep[result.step] == nil, result.isCurrent(plan:plan,pages:pages),
                  assigned.insert(Plan.Anchor(pageID:result.pageID,target:result.target)).inserted else { return nil }
            byStep[result.step] = result
        }
        var visits:[Visit] = []
        for step in plan.steps {
            visits.append(Visit(step:step,result:nil))
            if let check = byStep[step.id] { visits.append(Visit(step:step,result:check)) }
        }
        self.plan = plan
        self.outcomes = byStep
        self.visits = visits
    }

    func updating(step:Int, with check:Check?, pages:[Plan.Page]) -> Self? {
        guard check?.step == step || check == nil && outcomes[step] != nil else { return nil }
        var next = outcomes
        next[step] = check
        return Self(plan:plan,pages:pages,outcomes:Array(next.values))
    }

    func isCurrent(steps:[Plan.Anchor], pages:[Plan.Page], origins:Plan.Origins) -> Bool {
        plan.matches(steps:steps,pages:pages,origins:origins) &&
            outcomes.values.allSatisfy { $0.isCurrent(plan:plan,pages:pages) }
    }
}

struct ImportedLessonOutcomeEditor: View {
    typealias Plan = ImportedLessonPlan
    typealias Check = ImportedLessonOutcome
    let review:ImportedLessonChecks
    let pages:[Plan.Page]
    let save:(ImportedLessonChecks) -> Void
    let cancel:() -> Void
    @State private var step = -1
    @State private var pageID = ""
    @State private var targetID = ""
    @State private var expected = ""
    @State private var overflow = false

    private var plan:Plan { review.plan }
    private var previous:Check? { review.outcomes[step] }
    private var page:Plan.Page? { pages.first { $0.id == pageID } }
    private var preflight:Check.Preflight {
        Check.evaluate(plan:plan,pages:pages,step:step,pageID:pageID,targetID:targetID,expected:expected)
    }
    private var result:ImportedLessonChecks? {
        if case .ready(let result) = preflight, !overflow {
            return review.updating(step:step,with:result,pages:pages)
        }
        return nil
    }

    private func select(_ next:Int) {
        guard next != step else { return }
        step = next
        let saved = review.outcomes[next]
        pageID = saved?.pageID ?? ""
        targetID = saved?.target.id ?? ""
        expected = saved?.target.label ?? ""
        overflow = false
    }

    var body:some View {
        Text("Choose a step and a separate expected result").font(.headline)
        ScrollView {
            VStack(alignment:.leading,spacing:8) {
                Picker("After step",selection:Binding(get:{ step },set:select)) {
                    Text("Choose a step").tag(-1)
                    ForEach(plan.steps) { step in
                        let action = review.outcomes[step.id] == nil ? "Add" : "Edit"
                        Text(verbatim:"\(step.id+1). "+action+" · "+step.pageID+" · "+step.target.label).tag(step.id)
                    }
                }.accessibilityIdentifier("rig.imported.outcome.step")
                Picker("Result page",selection:Binding(get:{ pageID },set:{ id in
                    if id != pageID { pageID = id; targetID = ""; expected = ""; overflow = false }
                })) {
                    Text("Choose a reviewed copy").tag("")
                    ForEach(pages) { copy in Text(verbatim:copy.id+" · "+copy.title).tag(copy.id) }
                }.accessibilityIdentifier("rig.imported.outcome.page")
                if let page {
                    Picker("Result control",selection:Binding(get:{ targetID },set:{ id in
                        if id != targetID { targetID = id; expected = ""; overflow = false }
                    })) {
                        Text("Choose a different target").tag("")
                        ForEach(page.targets) { target in
                            Text(verbatim:target.role.rawValue+" · "+target.label).tag(target.id)
                        }
                    }.accessibilityIdentifier("rig.imported.outcome.target")
                    if let target = page.targets.first(where:{ $0.id == targetID }) {
                        Text(verbatim:"Projected label · "+target.label).fontWeight(.medium)
                        Text("Enter the exact short label you expect in this copy. Do not enter or paste sensitive information. Only this replay uses it.")
                            .foregroundStyle(.secondary)
                        TextField("Expected label",text:Binding(get:{ expected },set:{
                            overflow = $0.utf16.count > 120
                            expected = overflow ? "" : $0
                        })).autocorrectionDisabled().accessibilityIdentifier("rig.imported.outcome.expected")
                    }
                }
                if !targetID.isEmpty, step >= 0 { feedback }
            }.font(.callout).frame(maxWidth:.infinity,alignment:.leading)
        }.frame(maxHeight:205)
        HStack {
            Button(previous == nil ? "Add check" : "Update check") {
                if let result { save(result) }
            }.disabled(result == nil).accessibilityIdentifier("rig.imported.outcome.add")
            if previous != nil {
                Button("Remove check") {
                    if let updated = review.updating(step:step,with:nil,pages:pages) { save(updated) }
                }.accessibilityIdentifier("rig.imported.outcome.remove")
            }
            Button("Cancel",action:cancel).accessibilityIdentifier("rig.imported.outcome.cancel")
        }
        .onAppear {
            if review.outcomes.count == 1, let prior = review.outcomes.keys.first { select(prior) }
        }
        .onDisappear { expected = "" }
    }

    @ViewBuilder private var feedback:some View {
        switch preflight {
        case .ready(let check):
            if let other = review.outcomes.values.first(where:{ $0.step != step && $0.pageID == check.pageID && $0.target == check.target }) {
                Text("Step \(other.step+1) already uses this result. Choose a different result.").foregroundStyle(.orange)
            } else {
                Text("Exact label match in the copy. Verify the display during replay.").foregroundStyle(.secondary)
            }
        case .missing: Text("This result is unavailable.").foregroundStyle(.orange)
        case .sameTarget: Text("Choose a separate result from the step highlight.").foregroundStyle(.orange)
        case .ambiguous: Text("Ambiguous result. Choose a unique control.").foregroundStyle(.orange)
        case .invalidLabel: Text("Use a plain, non-sensitive label of up to 120 characters.").foregroundStyle(.secondary)
        case .mismatch: Text("The projected label differs. Check case, punctuation and spacing.").foregroundStyle(.orange)
        }
    }
}
