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
    @State private var reviewed:Plan?
    @State private var editingOutcome = false
    @State private var outcome:ImportedLessonOutcome?
    @State private var checkingOutcome = false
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
            if let reviewed {
                if let position, reviewed.steps.indices.contains(position) {
                    stepControls(reviewed,at:position)
                } else if editingOutcome {
                    ImportedLessonOutcomeEditor(plan:reviewed,pages:pages,previous:outcome,save:{ check in
                        guard current(), !working, position == nil, editingOutcome else { return }
                        outcome = check
                        editingOutcome = false
                    },cancel:{ editingOutcome = false })
                } else {
                    review(reviewed)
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
                            Picker("Use copy",selection:Binding(get:{ mapping[item.id] ?? "" },set:{ choices[item.id] = $0 })) {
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
                guard current(), let candidate else { return }
                reviewed = candidate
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

    @ViewBuilder private func review(_ plan:Plan) -> some View {
        Text("Review the exact highlights in order. Rig uses only these offline copies and leaves the saved procedure unchanged.")
            .font(.callout)
        ScrollView {
            VStack(alignment:.leading,spacing:9) {
                ForEach(plan.steps) { step in
                    description(step)
                    if let outcome, outcome.step == step.id {
                        resultDescription(outcome).padding(8).background(.quaternary,in:RoundedRectangle(cornerRadius:8))
                    }
                }
            }
        }.frame(maxHeight:175)
        HStack {
            Button("Use these pages once") { start(plan,at:nil,expected:nil) }
                .buttonStyle(.borderedProminent).accessibilityIdentifier("rig.imported.usePages")
            Button(outcome == nil ? "Add result check…" : "Edit result check…") { editingOutcome = true }
                .accessibilityIdentifier("rig.imported.outcome.edit")
            Button(outcome == nil ? "Edit choices" : "Edit pages and clear check") { outcome = nil; reviewed = nil }
        }.disabled(working || !current())
    }

    @ViewBuilder private func stepControls(_ plan:Plan,at index:Int) -> some View {
        let step = plan.steps[index]
        Text("Step \(index+1) of \(plan.steps.count) · Offline highlight only").font(.caption).foregroundStyle(.secondary)
        if checkingOutcome, let outcome {
            ScrollView { resultDescription(outcome) }.frame(maxHeight:104)
            Text("Check the whole label in the offline copy. This cannot verify a live change.").font(.callout)
            if let highlighted {
                Button(index+1 == plan.steps.count ? "Verify visible result and finish" : "Verify visible result and continue") {
                    start(plan,at:index,expected:highlighted)
                }.disabled(working || !current()).accessibilityIdentifier("rig.imported.outcome.verify")
            } else {
                Button("Show reviewed result") { start(plan,at:index,expected:nil) }
                    .buttonStyle(.borderedProminent).disabled(working || !current() || !canvas.ready)
                    .accessibilityIdentifier("rig.imported.outcome.show")
            }
        } else {
            ScrollView { description(step) }.frame(maxHeight:104).id(index)
            Text("Check the visible highlight before continuing. This verifies only the local display.").font(.callout)
            if let highlighted {
                let title = outcome?.step == index ? "Verify highlight and go to result" :
                    index+1 == plan.steps.count ? "Verify highlight and finish" : "Verify highlight and continue"
                Button(title) { start(plan,at:index,expected:highlighted) }
                    .disabled(working || !current()).accessibilityIdentifier("rig.imported.verifyMapped")
            } else {
                Button("Highlight reviewed target") { start(plan,at:index,expected:nil) }
                    .buttonStyle(.borderedProminent).disabled(working || !current() || !canvas.ready)
                    .accessibilityIdentifier("rig.imported.highlightMapped")
            }
        }
    }

    private func cancel() {
        generation = UUID()
        pending?.cancel()
        pending = nil
    }
    private func end(_ message:String) {
        cancel()
        stop(message)
    }

    private func start(_ plan:Plan,at index:Int?,expected:WebGuideImportedObservation?) {
        guard !working, !editingOutcome, reviewed == plan, position == index, highlighted == expected, current() else { return }
        let check = outcome, resultPhase = checkingOutcome
        let id = UUID()
        generation = id
        pending = Task { @MainActor in
            defer { if generation == id { pending = nil } }
            @MainActor func active() -> Bool {
                !Task.isCancelled && generation == id && current() && reviewed == plan &&
                    !editingOutcome && checkingOutcome == resultPhase && check == outcome &&
                    (!resultPhase || check != nil && check?.step == index) &&
                    check?.isCurrent(plan:plan,pages:pages) != false &&
                    position == index && highlighted == expected && plan.matches(steps:steps,pages:pages,origins:origins)
            }
            guard active(), await recheck(), active() else {
                if generation == id { end("The task, procedure or copies changed. Review them again.") }
                return
            }
            if let index {
                let step = plan.steps[index]
                let result = resultPhase ? check : nil
                let presentation = result?.presentation ?? step.presentation
                guard let page = visible(), page.id == (result?.pageID ?? step.pageID), page.presentation == presentation,
                      canvas.isShowing(page) else { end("The reviewed copy is no longer visible."); return }
                let permitted = { @MainActor in active() && visible()?.presentation == presentation }
                @MainActor func matches(_ seen:WebGuideImportedObservation) -> Bool {
                    result?.matches(plan:plan,pages:pages,observation:seen) ?? step.matches(seen,on:page)
                }
                if let expected {
                    guard matches(expected), expected.matches(canvas.observation,on:page),
                          await canvas.verify(expected,on:page,strictResult:resultPhase,permitted:permitted), permitted() else {
                        if generation == id { end("The reviewed display changed or is no longer visible. Replay stopped.") }
                        return
                    }
                    if !resultPhase, let check, check.step == index {
                        guard let copy = pages.first(where:{ $0.id == check.pageID && $0.presentation == check.presentation })
                        else { end("The result copy is missing. Replay stopped."); return }
                        highlighted = nil
                        checkingOutcome = true
                        present(copy)
                        return
                    }
                } else {
                    guard await canvas.highlight(result?.target ?? step.target,on:page,strictResult:resultPhase,permitted:permitted),
                          permitted(), let seen = canvas.observation, matches(seen) else {
                        if generation == id { end("The displayed target could not be verified. Replay stopped.") }
                        return
                    }
                    highlighted = seen
                    return
                }
            }
            let next = (index ?? -1) + 1
            guard plan.steps.indices.contains(next) else {
                let result = check == nil ? "" : " and one expected label"
                end("Verified \(plan.steps.count) visible highlights\(result) in offline copies. No site actions ran.")
                return
            }
            let step = plan.steps[next]
            guard let page = pages.first(where:{ $0.id == step.pageID && $0.presentation == step.presentation }) else {
                end("A reviewed copy is missing. Replay stopped.")
                return
            }
            highlighted = nil
            checkingOutcome = false
            position = next
            present(page)
        }
    }
}
