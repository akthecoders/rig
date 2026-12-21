import SwiftUI

// A page substitution is an input to one offline replay. It never becomes
// a new anchor and it cannot repair a missing or ambiguous target.
struct ImportedLessonPlan: Equatable {
    typealias Page = WebGuideImportedPage
    typealias Anchor = WebGuideImportedAnchor
    typealias Origins = [String:GuidePageAddress]

    struct Copies: Equatable {
        let presentations:[String:UUID]
        let origins:Origins

        init?(_ pages:[Page], origins:Origins) {
            let ids = Set(pages.map(\.id))
            guard (1...Page.pageLimit).contains(pages.count), ids.count == pages.count,
                  ids.allSatisfy(Page.isPageID), Set(pages.map(\.presentation)).count == pages.count,
                  Set(origins.keys).isSubset(of:ids) else { return nil }
            presentations = Dictionary(uniqueKeysWithValues:pages.map { ($0.id,$0.presentation) })
            self.origins = origins
        }
    }

    struct Choice:Identifiable {
        let id:String
        var eligible:[String] = []
        var missing:[String] = []
        var ambiguous:[String] = []
    }

    struct Step:Equatable, Identifiable {
        let id:Int
        let source:Anchor
        let pageID, title:String
        let presentation:UUID
        let origin:GuidePageAddress?
        let target:Page.Target

        func matches(_ observation:WebGuideImportedObservation?, on page:Page) -> Bool {
            guard let observation, page.id == pageID, page.presentation == presentation,
                  observation.target == target, observation.matches(observation,on:page) else { return false }
            return true
        }
    }

    let copies:Copies
    let pageMap:[String:String]
    let steps:[Step]

    static func choices(steps:[Anchor], pages:[Page]) -> [Choice] {
        Set(steps.map(\.pageID)).sorted().map { key in
            let required = steps.filter { $0.pageID == key }
            var choice = Choice(id:key)
            for page in pages {
                let matches = required.map { $0.match(in:page.targets) }
                if matches.contains(.ambiguous) { choice.ambiguous.append(page.id) }
                else if matches.contains(.missing) { choice.missing.append(page.id) }
                else { choice.eligible.append(page.id) }
            }
            return choice
        }
    }

    // Check whether *any* distinct assignment is possible before asking
    // someone to choose. Never use the search to select copies for them.
    static func canAssign(_ choices:[Choice]) -> Bool {
        guard (1...8).contains(choices.count) else { return false }
        let ordered = choices.sorted { $0.eligible.count < $1.eligible.count }
        func possible(_ index:Int,_ used:Set<String>) -> Bool {
            if index == ordered.count { return true }
            return ordered[index].eligible.contains { id in
                !used.contains(id) && possible(index+1,used.union([id]))
            }
        }
        return possible(0,[])
    }

    init?(steps:[Anchor], pageMap:[String:String], pages:[Page], origins:Origins = [:]) {
        guard (1...8).contains(steps.count), let copies = Copies(pages,origins:origins),
              Set(pageMap.keys) == Set(steps.map(\.pageID)), pageMap.keys.allSatisfy(Page.isPageID),
              Set(pageMap.values).count == pageMap.count else { return nil }
        var resolved:[Step] = []
        for (index,step) in steps.enumerated() {
            guard let id = pageMap[step.pageID], let page = pages.first(where:{ $0.id == id }),
                  case .exact(let target) = step.match(in:page.targets) else { return nil }
            resolved.append(Step(id:index,source:step,pageID:id,title:page.title,presentation:page.presentation,
                                 origin:origins[id],target:target))
        }
        self.copies = copies
        self.pageMap = pageMap
        self.steps = resolved
    }

    func matches(steps:[Anchor], pages:[Page], origins:Origins = [:]) -> Bool {
        Self(steps:steps,pageMap:pageMap,pages:pages,origins:origins) == self
    }
}

struct ImportedLessonReplay: View {
    typealias Plan = ImportedLessonPlan
    typealias Checks = ImportedLessonChecks
    let name, revision:String
    let steps:[Plan.Anchor]
    let pages:[Plan.Page]
    let origins:Plan.Origins
    let canvas:WebGuideImportedCanvas
    let current:@MainActor () -> Bool
    let recheck:@MainActor () async -> Bool
    let present:@MainActor (Plan.Page) -> Void
    let visible:@MainActor () -> Plan.Page?
    let stop:@MainActor (String) -> Void

    @State private var choices:[String:String] = [:]
    @State private var reviewed:Checks?
    @State private var editingOutcome = false
    // A visit is either the highlight or its separate result check.
    @State private var position:Int?
    @State private var highlighted:WebGuideImportedObservation?
    @State private var pending:Task<Void,Never>?
    @State private var generation = UUID()

    private var options:[Plan.Choice] { Plan.choices(steps:steps,pages:pages) }
    private var mapping:[String:String] {
        var result = choices
        for item in options where result[item.id] == nil && item.eligible.contains(item.id) {
            result[item.id] = item.id
        }
        return result
    }
    private var candidate:Plan? { Plan(steps:steps,pageMap:mapping,pages:pages,origins:origins) }
    private var working:Bool { pending != nil }

    var body:some View {
        VStack(alignment:.leading,spacing:8) {
            HStack {
                Text(verbatim:name+" · Revision "+revision).font(.headline).lineLimit(2)
                Spacer()
                if working { ProgressView().controlSize(.small) }
                Button("Stop") { end("One-time replay stopped.") }
                    .accessibilityIdentifier("rig.imported.stopMapped")
            }
            if let draft = reviewed {
                if let position, draft.visits.indices.contains(position) {
                    stepControls(draft,at:position)
                } else if editingOutcome {
                    ImportedLessonOutcomeEditor(review:draft,pages:pages,save:{ updated in
                        guard current(), !working, position == nil, editingOutcome, reviewed == draft,
                              updated.plan == draft.plan, updated.isCurrent(steps:steps,pages:pages,origins:origins) else { return }
                        reviewed = updated
                        editingOutcome = false
                    },cancel:{ editingOutcome = false })
                } else {
                    review(draft)
                }
            } else {
                editor
            }
        }.frame(maxWidth:.infinity,alignment:.leading)
        .privacySensitive()
        .onDisappear { cancel() }
    }

    @ViewBuilder private var editor:some View {
        let available = options
        let possible = Plan.canAssign(available)
        let chosen = mapping.values.filter { !$0.isEmpty }
        if possible {
            Text("Choose one reviewed copy for each saved page. This applies to every step on that page for one replay only.")
                .font(.callout).foregroundStyle(.secondary)
        } else {
            Text("There is no distinct matching copy for every saved page. Stop and import the missing copies or review the original procedure.")
                .font(.callout).foregroundStyle(.orange)
        }
        ScrollView {
            VStack(alignment:.leading,spacing:10) {
                ForEach(available) { item in
                    VStack(alignment:.leading,spacing:4) {
                        Text(verbatim:"Saved page · "+item.id).fontWeight(.semibold)
                        if !item.ambiguous.isEmpty {
                            Text(verbatim:"Ambiguous targets on "+item.ambiguous.joined(separator:", ")).foregroundStyle(.orange)
                        }
                        if !item.missing.isEmpty {
                            Text(verbatim:"Missing targets on "+item.missing.joined(separator:", ")).foregroundStyle(.secondary)
                        }
                        if !possible {
                            Text(verbatim:item.eligible.isEmpty ? "No eligible copy." : "Eligible copies · "+item.eligible.joined(separator:", "))
                        } else if item.eligible == [item.id] {
                            Text("Using the saved page ID. No other copy matches every step.")
                        } else {
                            Picker("Use copy",selection:Binding(get:{ mapping[item.id] ?? "" },set:{ id in
                                guard current(), !working, reviewed == nil else { return }
                                choices[item.id] = id
                            })) {
                                if !item.eligible.contains(item.id) { Text("Choose a copy").tag("") }
                                ForEach(pages.filter { item.eligible.contains($0.id) }) { page in
                                    Text(verbatim:page.id+" · "+page.title).tag(page.id)
                                }
                            }
                        }
                    }.font(.callout)
                }
            }.frame(maxWidth:.infinity,alignment:.leading)
        }.frame(maxHeight:175)
        if possible, Set(chosen).count != chosen.count {
            Text("Choose a different copy for each saved page.").foregroundStyle(.orange)
        }
        if possible {
            Button("Review resolved steps") {
                guard current(), !working, reviewed == nil, let candidate else { return }
                reviewed = Checks(plan:candidate,pages:pages)
            }.disabled(candidate == nil || !current()).accessibilityIdentifier("rig.imported.reviewPages")
        }
    }

    private func description(_ step:Plan.Step) -> some View {
        VStack(alignment:.leading,spacing:3) {
            Text(verbatim:"\(step.id+1). "+step.target.role.rawValue+" · "+step.target.label).fontWeight(.medium)
            Text(verbatim:"Saved "+step.source.pageID+" → "+step.pageID+" · "+step.title)
            Text(verbatim:"Target fingerprint · "+String(step.target.fingerprint.prefix(12)))
                .font(.caption.monospaced()).foregroundStyle(.secondary)
            Text(verbatim:step.origin.map { "Offline copy of "+$0.url.absoluteString } ?? "Imported local file")
                .font(.caption.monospaced()).foregroundStyle(.secondary)
        }.frame(maxWidth:.infinity,alignment:.leading).font(.callout).textSelection(.enabled)
    }

    private func resultDescription(_ result:ImportedLessonOutcome) -> some View {
        VStack(alignment:.leading,spacing:3) {
            Text(verbatim:"After step \(result.step+1) · Check "+result.target.role.rawValue).fontWeight(.medium)
            Text(verbatim:"Expected exactly · "+result.target.label)
            Text(verbatim:"Result page · "+result.pageID+" · "+result.title)
            Text(verbatim:result.origin.map { "Offline copy of "+$0.url.absoluteString } ?? "Imported local file")
                .font(.caption.monospaced()).foregroundStyle(.secondary)
        }.frame(maxWidth:.infinity,alignment:.leading).font(.callout)
    }

    @ViewBuilder private func review(_ draft:Checks) -> some View {
        let plan = draft.plan
        let uncovered = draft.uncovered
        Text("Review the exact highlights in order. Rig uses only these offline copies and leaves the saved procedure unchanged.")
            .font(.callout)
        Text("Steps with result checks · \(draft.outcomes.count) of \(plan.steps.count)").font(.callout.bold())
        if !uncovered.isEmpty {
            let label = uncovered.count == 1 ? "Highlight only · Step " : "Highlight only · Steps "
            Text(verbatim:label+uncovered.map { String($0+1) }.joined(separator:", ")).font(.callout).foregroundStyle(.secondary)
        }
        ScrollView {
            VStack(alignment:.leading,spacing:9) {
                ForEach(plan.steps) { step in
                    description(step)
                    if let outcome = draft.outcomes[step.id] {
                        resultDescription(outcome).padding(8).background(.quaternary,in:RoundedRectangle(cornerRadius:8))
                    }
                }
            }
        }.frame(maxHeight:175)
        HStack {
            Button("Use these pages once") { start(draft,at:nil,expected:nil) }
                .buttonStyle(.borderedProminent).accessibilityIdentifier("rig.imported.usePages")
            Button(draft.outcomes.isEmpty ? "Add result check…" : "Add or edit checks…") {
                guard !working, position == nil, reviewed == draft, current() else { return }
                editingOutcome = true
            }.accessibilityIdentifier("rig.imported.outcome.edit")
            Button(draft.outcomes.isEmpty ? "Edit choices" : "Edit pages and clear checks") {
                guard !working, position == nil, reviewed == draft, current() else { return }
                reviewed = nil
            }
        }.disabled(working || !current())
    }

    @ViewBuilder private func stepControls(_ run:Checks,at index:Int) -> some View {
        let visit = run.visits[index]
        let step = visit.step
        let last = index+1 == run.visits.count
        Text("Step \(step.id+1) of \(run.plan.steps.count) · Offline display only").font(.caption).foregroundStyle(.secondary)
        if let outcome = visit.result {
            ScrollView { resultDescription(outcome) }.frame(maxHeight:104)
            Text("Check the whole label in the offline copy. This cannot verify a live change.").font(.callout)
            if let highlighted {
                Button(last ? "Verify visible result and finish" : "Verify visible result and continue") {
                    start(run,at:index,expected:highlighted)
                }.disabled(working || !current()).accessibilityIdentifier("rig.imported.outcome.verify")
            } else {
                Button("Show reviewed result") { start(run,at:index,expected:nil) }
                    .buttonStyle(.borderedProminent).disabled(working || !current() || !canvas.ready)
                    .accessibilityIdentifier("rig.imported.outcome.show")
            }
        } else {
            ScrollView { description(step) }.frame(maxHeight:104).id(index)
            Text("Check the visible highlight before continuing. This verifies only the local display.").font(.callout)
            if let highlighted {
                let title = run.outcomes[step.id] != nil ? "Verify highlight and go to result" :
                    last ? "Verify highlight and finish" : "Verify highlight and continue"
                Button(title) { start(run,at:index,expected:highlighted) }
                    .disabled(working || !current()).accessibilityIdentifier("rig.imported.verifyMapped")
            } else {
                Button("Highlight reviewed target") { start(run,at:index,expected:nil) }
                    .buttonStyle(.borderedProminent).disabled(working || !current() || !canvas.ready)
                    .accessibilityIdentifier("rig.imported.highlightMapped")
            }
        }
    }

    private func cancel() {
        generation = UUID()
        pending?.cancel()
        pending = nil
        position = nil
        highlighted = nil
        reviewed = nil
        editingOutcome = false
        choices = [:]
    }
    private func end(_ message:String) {
        cancel()
        stop(message)
    }

    private func start(_ run:Checks,at index:Int?,expected:WebGuideImportedObservation?) {
        guard !working, !editingOutcome, reviewed == run, position == index, highlighted == expected, current(),
              index.map({ run.visits.indices.contains($0) }) ?? (expected == nil) else { return }
        let id = UUID()
        generation = id
        pending = Task { @MainActor in
            defer { if generation == id { pending = nil } }
            @MainActor func active() -> Bool {
                !Task.isCancelled && generation == id && current() && reviewed == run && !editingOutcome &&
                    position == index && highlighted == expected && run.isCurrent(steps:steps,pages:pages,origins:origins)
            }
            guard active(), await recheck(), active() else {
                if generation == id { end("The task, procedure or copies changed. Review them again.") }
                return
            }
            if let index {
                let visit = run.visits[index], result = visit.result
                guard let page = visible(), page.id == visit.pageID, page.presentation == visit.presentation,
                      canvas.isShowing(page) else { end("The reviewed copy is no longer visible."); return }
                let permitted = { @MainActor in
                    active() && visible()?.id == visit.pageID && visible()?.presentation == visit.presentation && canvas.isShowing(page)
                }
                @MainActor func matches(_ seen:WebGuideImportedObservation) -> Bool {
                    result?.matches(plan:run.plan,pages:pages,observation:seen) ?? visit.step.matches(seen,on:page)
                }
                let seen:WebGuideImportedObservation
                if let expected {
                    // Keep the result mutation observer armed through the
                    // task and template checks. Strict verification consumes it.
                    guard matches(expected), expected.matches(canvas.observation,on:page),
                          await canvas.verify(expected,on:page,permitted:permitted) else {
                        if generation == id { end("The reviewed display changed or is no longer visible. Replay stopped.") }
                        return
                    }
                    seen = expected
                } else {
                    guard await canvas.highlight(result?.target ?? visit.step.target,on:page,strictResult:result != nil,permitted:permitted),
                          permitted(), let shown = canvas.observation, matches(shown) else {
                        if generation == id { end("The displayed target could not be verified. Replay stopped.") }
                        return
                    }
                    seen = shown
                }
                guard await visit.recheckDisplay(seen,advancing:expected != nil,
                    current:{ permitted() ? canvas.observation : nil },recheck:recheck,
                    inspect:{ strict in await canvas.verify(seen,on:page,strictResult:strict,permitted:permitted) }),
                    permitted(), seen.matches(canvas.observation,on:page) else {
                    if generation == id { end("The procedure, task or displayed target changed. Replay stopped.") }
                    return
                }
                if expected == nil {
                    highlighted = seen
                    return
                }
            }
            let next = (index ?? -1) + 1
            guard run.visits.indices.contains(next) else {
                let count = run.plan.steps.count
                let highlights = count == 1 ? "one visible highlight" : "\(count) visible highlights"
                let result = run.outcomes.count == 1 ? "one expected label" : "\(run.outcomes.count) expected labels"
                end("Verified \(highlights) and \(result) in offline copies. No site actions ran.")
                return
            }
            let visit = run.visits[next]
            guard let page = pages.first(where:{ $0.id == visit.pageID && $0.presentation == visit.presentation }) else {
                end("A reviewed copy is missing. Replay stopped.")
                return
            }
            highlighted = nil
            position = next
            present(page)
        }
    }
}
