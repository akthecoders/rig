import SwiftUI

// Only this definition can be selected for copying. A template identity,
// run token, goal, reason or task reference has no place in the format.
struct PlaybookStep:Codable,Equatable,Identifiable {
    enum Evidence:String,Codable,CaseIterable {
        case note, goal, journey
        var title:String {
            switch self {
            case .note: "Private note"
            case .goal: "Verified goal"
            case .journey: "Accepted journey stage"
            }
        }
    }
    enum Stage:String,Codable,CaseIterable {
        case ticket, diagnosis, questions, evidence, design, implementation, testing, critique, handover
    }
    let id:String
    var label = ""
    var prompt = ""
    var required = true
    var after:[String] = []
    var evidence:Evidence = .note
    var stage:Stage?

    var title:String { label.isEmpty ? "Untitled step" : label }
    var evidenceTitle:String { stage.map { evidence.title + " · " + $0.rawValue.capitalized } ?? evidence.title }
    var fields:Record {
        var row:Record = ["id":id,"label":label,"prompt":prompt,"required":required,"after":after,"evidence":evidence.rawValue]
        if let stage { row["stage"] = stage.rawValue }
        return row
    }
}

struct PlaybookDefinition:Codable,Equatable {
    var version = 1
    var name = ""
    var steps = [PlaybookStep(id:"step-1")]
    var fields:Record { ["version":version,"name":name,"steps":steps.map(\.fields)] }

    func number(_ id:String) -> String {
        guard let index = steps.firstIndex(where:{ $0.id == id }) else { return "Unknown step" }
        return "\(index + 1). " + steps[index].title
    }
    func dependents(of id:String) -> Set<String> {
        var found:Set<String> = [id]
        for _ in steps {
            let count = found.count
            for step in steps where !found.isDisjoint(with:step.after) { found.insert(step.id) }
            if found.count == count { break }
        }
        return found.subtracting([id])
    }
    // Keep identities stable as display order changes. Never silently
    // remove a prerequisite to make an edit appear valid.
    mutating func add() {
        guard steps.count < 12 else { return }
        let used = Set(steps.map(\.id))
        if let next = (1...12).first(where:{ !used.contains("step-\($0)") }) {
            steps.append(PlaybookStep(id:"step-\(next)"))
        }
    }
    mutating func move(_ id:String,by offset:Int) {
        guard [-1,1].contains(offset), let i = steps.firstIndex(where:{ $0.id == id }),
              steps.indices.contains(i + offset) else { return }
        steps.swapAt(i,i + offset)
    }
    mutating func remove(_ id:String) {
        guard steps.count > 1, !steps.contains(where:{ $0.after.contains(id) }) else { return }
        steps.removeAll { $0.id == id }
    }

    var issue:String? {
        guard version == 1, (1...12).contains(steps.count), Set(steps.map(\.id)).count == steps.count else {
            return "Use a version 1 playbook with 1 to 12 distinct steps."
        }
        guard validText(name,limit:80), steps.contains(where:\.required) else {
            return "Give the playbook a name of up to 80 characters and include a required step."
        }
        for (i,step) in steps.enumerated() {
            let prefix = "Step \(i + 1) "
            guard validText(step.label,limit:80),validText(step.prompt,limit:500) else {
                return prefix + "needs a label of up to 80 characters and a prompt of up to 500."
            }
            guard (step.stage != nil) == (step.evidence == .journey) else { return prefix + "needs a journey stage." }
            let blocked = dependents(of:step.id).union([step.id])
            guard Set(step.after).count == step.after.count, blocked.isDisjoint(with:step.after),
                  step.after.allSatisfy({ id in steps.contains { $0.id == id && (!step.required || $0.required) } })
            else { return prefix + "has a missing, repeated or circular dependency. Required steps need required prerequisites." }
        }
        return nil
    }
}

private func validText(_ value:String,limit:Int) -> Bool {
    (1...limit).contains(value.unicodeScalars.count) && value == value.trimmingCharacters(in:.whitespacesAndNewlines)
}
private func revisionNumber(_ revision:String) -> Bool {
    guard let number = UInt64(revision) else { return false }
    return number > 0 && String(number) == revision
}
private func decodePlaybook<T:Decodable>(_ type:T.Type,_ row:Record) throws -> T {
    try JSONDecoder().decode(type,from:JSONSerialization.data(withJSONObject:row))
}

struct PlaybookTemplate:Decodable,Equatable,Identifiable {
    let templateId,revision:String
    let definition:PlaybookDefinition
    var id:String { templateId }
    var pin:Record { ["templateId":templateId,"expectedRevision":revision] }
    var valid:Bool { teamUUID(templateId) && revisionNumber(revision) && definition.issue == nil }
}

struct PlaybookRun:Decodable {
    enum Status:String,Decodable { case open, complete, stopped }
    enum Decision:String { case record, skip, reopen }
    struct Goal:Decodable,Identifiable {
        let goalId,revision,outcome:String
        var id:String { goalId }
    }
    struct Progress:Decodable,Identifiable {
        enum State:String,Decodable {
            case ready,blocked,recorded,skipped,stale
            var name:String { self == .stale ? "Evidence changed" : rawValue.capitalized }
        }
        let stepId,detail:String
        let reason,goalId:String?
        let state:State
        let canRecord,canSkip,canReopen:Bool
        var id:String { stepId }
    }
    let runId,revision,reviewToken,templateId,templateRevision:String
    let status:Status
    let definition:PlaybookDefinition
    let progress:[Progress]
    let goals:[Goal]
    var pin:Record { ["runId":runId,"expectedRevision":revision,"reviewToken":reviewToken] }
    var valid:Bool {
        guard teamUUID(runId), teamUUID(templateId), revisionNumber(revision), revisionNumber(templateRevision),
              !reviewToken.isEmpty, definition.issue == nil,
              Set(goals.map(\.goalId)).count == goals.count,
              goals.allSatisfy({ teamUUID($0.goalId) && revisionNumber($0.revision) && !$0.outcome.isEmpty }),
              progress.map(\.stepId) == definition.steps.map(\.id) else { return false }
        return zip(progress,definition.steps).allSatisfy { row,step in
            !row.detail.isEmpty && (!row.canSkip || !step.required) &&
                (row.state != .stale || !row.canRecord) &&
                (row.goalId == nil || step.evidence == .goal)
        }
    }
    func decisionFields(stepId:String,decision:Decision,reason:String,goalId:String? = nil) -> Record? {
        guard valid, status != .stopped, validText(reason,limit:500),
              let row = progress.first(where:{ $0.stepId == stepId }),
              let step = definition.steps.first(where:{ $0.id == stepId }) else { return nil }
        switch decision {
        case .record: guard row.canRecord, row.state == .ready else { return nil }
        case .skip: guard row.canSkip, !step.required else { return nil }
        case .reopen: guard row.canReopen else { return nil }
        }
        var fields = pin.plus(["stepId":stepId,"decision":decision.rawValue,"reason":reason])
        if decision == .record, step.evidence == .goal {
            guard let goalId, goals.contains(where:{ $0.goalId == goalId }) else { return nil }
            fields["goalId"] = goalId
        } else if goalId != nil { return nil }
        return fields
    }
}

private struct PlaybookLibrary:Decodable {
    struct Archive:Decodable,Identifiable {
        let runId,name,revision,templateRevision:String
        let status:PlaybookRun.Status
        var id:String { runId }
        var valid:Bool { teamUUID(runId) && revisionNumber(revision) && revisionNumber(templateRevision) &&
            validText(name,limit:80) && status == .stopped }
    }
    let templates:[PlaybookTemplate]
    let run:PlaybookRun?
    let history:[Archive]
    init(_ reply:Record) throws {
        let library = try decodePlaybook(Self.self,reply)
        guard reply["run"] != nil, library.templates.count <= 12, library.templates.allSatisfy(\.valid),
              library.history.count <= 64, library.history.allSatisfy(\.valid),
              Set(library.history.map(\.id)).count == library.history.count, library.run?.status != .stopped,
              !library.history.contains(where:{ $0.id == library.run?.runId }),
              Set(library.templates.map(\.id)).count == library.templates.count, library.run?.valid != false
        else { throw BridgeError.failed }
        self = library
    }
}

private struct PlaybookEditor:View {
    @Binding var draft:PlaybookDefinition
    @State private var selected = ""
    var body:some View {
        VStack(alignment:.leading,spacing:12) {
            TextField("Playbook name",text:$draft.name).textFieldStyle(.roundedBorder)
            Text("Arrange the steps in reading order. Prerequisites determine when each step is ready. Keep labels and prompts neutral, without links, credentials or markup.")
                .font(.callout).foregroundStyle(.secondary)
            ForEach(draft.steps) { step in
                HStack {
                    Button {
                        selected = step.id
                    } label:{
                        Text(verbatim:draft.number(step.id)).multilineTextAlignment(.leading)
                    }.buttonStyle(.link)
                    Spacer()
                    Text(step.required ? "Required" : "Optional").font(.caption)
                    Button("Move up",systemImage:"arrow.up") { draft.move(step.id,by:-1) }
                        .labelStyle(.iconOnly).disabled(draft.steps.first?.id == step.id)
                    Button("Move down",systemImage:"arrow.down") { draft.move(step.id,by:1) }
                        .labelStyle(.iconOnly).disabled(draft.steps.last?.id == step.id)
                }
                if step.id == current {
                    edit(Binding(get:{
                        draft.steps.first(where:{ $0.id == step.id }) ?? step
                    },set:{ replacement in
                        if let i = draft.steps.firstIndex(where:{ $0.id == step.id }) { draft.steps[i] = replacement }
                    })).id(step.id)
                }
            }
            Button("Add step",systemImage:"plus") {
                draft.add()
                selected = draft.steps.last?.id ?? ""
            }.disabled(draft.steps.count >= 12).accessibilityIdentifier("rig.playbook.add")
            if let issue = draft.issue { Text(verbatim:issue).font(.callout).foregroundStyle(.secondary) }
        }
    }
    private var current:String {
        draft.steps.contains(where:{ $0.id == selected }) ? selected : draft.steps.first?.id ?? ""
    }

    private func edit(_ binding:Binding<PlaybookStep>) -> some View {
        let step = binding.wrappedValue
        let dependents = draft.dependents(of:step.id)
        return VStack(alignment:.leading,spacing:8) {
            TextField("Step label",text:binding.label)
            TextField("What should the reviewer check?",text:binding.prompt,axis:.vertical).lineLimit(2...6)
            Toggle("Required for completion",isOn:binding.required)
            Picker("Evidence",selection:Binding(get:{ binding.wrappedValue.evidence },set:{ evidence in
                binding.wrappedValue.evidence = evidence
                binding.wrappedValue.stage = evidence == .journey ? .ticket : nil
            })) {
                ForEach(PlaybookStep.Evidence.allCases,id:\.self) { item in
                    Text(verbatim:item.title).tag(item)
                }
            }
            if step.evidence == .journey {
                Picker("Stage",selection:Binding(get:{ binding.wrappedValue.stage ?? .ticket },
                                                  set:{ binding.wrappedValue.stage = $0 })) {
                    ForEach(PlaybookStep.Stage.allCases,id:\.self) { stage in
                        Text(verbatim:stage.rawValue.capitalized).tag(stage)
                    }
                }
            }
            if draft.steps.count > 1 {
                Text("Needs these steps first").fontWeight(.medium)
                ForEach(draft.steps.filter { $0.id != step.id }) { other in
                    let selected = step.after.contains(other.id)
                    Toggle(isOn:Binding(get:{ selected },set:{ include in
                        var links = binding.wrappedValue.after.filter { $0 != other.id }
                        if include { links.append(other.id) }
                        binding.wrappedValue.after = links
                    })) { Text(verbatim:draft.number(other.id)) }
                    .disabled(!selected && (dependents.contains(other.id) || step.required && !other.required))
                }
                if !dependents.isEmpty {
                    Text("Remove this prerequisite from other steps before deleting it.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                Button("Delete step",role:.destructive) { draft.remove(step.id) }.disabled(!dependents.isEmpty)
            }
        }.textFieldStyle(.roundedBorder).padding(12)
            .background(.secondary.opacity(0.06),in:RoundedRectangle(cornerRadius:10))
    }
}

private struct PlaybookSummary:View {
    let definition:PlaybookDefinition
    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            Text(verbatim:definition.name).font(.headline)
            ForEach(definition.steps) { step in
                VStack(alignment:.leading,spacing:4) {
                    Text(verbatim:definition.number(step.id)).fontWeight(.medium)
                    Text(verbatim:step.prompt)
                    Text(verbatim:(step.required ? "Required" : "Optional") + " · " + step.evidenceTitle)
                        .foregroundStyle(.secondary).font(.callout)
                    if !step.after.isEmpty {
                        Text(verbatim:"After " + step.after.map(definition.number).joined(separator:", "))
                            .foregroundStyle(.secondary).font(.callout)
                    }
                }
            }
            DisclosureGroup("Copy a neutral definition") {
                VStack(alignment:.leading,spacing:8) {
                    Text("Select and copy the version 1 JSON manually. Check the labels and prompts for private details. This leaves out progress, evidence and task IDs.")
                    if let data = try? JSONSerialization.data(withJSONObject:definition.fields,options:[.sortedKeys,.prettyPrinted,.withoutEscapingSlashes]) {
                        Text(verbatim:String(decoding:data,as:UTF8.self)).font(.caption.monospaced())
                            .textSelection(.enabled).fixedSize(horizontal:false,vertical:true)
                    }
                }.padding(.top,6)
            }.accessibilityIdentifier("rig.playbook.copy")
        }
    }
}

private struct PlaybookSessionView:View {
    let run:PlaybookRun
    @Binding var pending:Bool
    let refresh:() -> Void
    let decide:(Record) -> Void
    let stop:() -> Void
    @State private var stepId = ""
    @State private var decision = PlaybookRun.Decision.record
    @State private var reason = ""
    @State private var goal = ""
    @State private var confirming = false
    @State private var stopping = false
    @State private var panelEntity = UUID()

    private var checkPanel:@MainActor (AdaptiveClient) async throws -> Bool {
        let key = run.runId, revision = run.revision, token = run.reviewToken, status = run.status
        return { client in
            let reply = try await client.call("playbook.get",["runId":key],task:true)
            let live = try decodePlaybook(PlaybookRun.self,reply)
            return live.valid && live.status != .stopped && live.status == status &&
                live.runId == key && live.revision == revision && live.reviewToken == token
        }
    }
    private var selectedGoal:PlaybookRun.Goal? { run.goals.first { $0.goalId == goal } }
    private var progress:String {
        let required = run.definition.steps.filter(\.required)
        let recorded = Set(run.progress.filter { $0.state == .recorded }.map(\.stepId))
        let done = required.filter { recorded.contains($0.id) }.count
        return "\(done) of \(required.count) required steps recorded"
    }
    private var panelEvidence:PanelEvidence {
        let left = zip(run.definition.steps,run.progress).filter { step,row in step.required && row.state != .recorded }.count
        let state:PanelEvidence.State
        if pending { state = .pending }
        else if run.progress.contains(where:{ $0.state == .stale }) { state = .stale }
        else { state = run.status == .complete ? .complete : .open }
        return PanelEvidence(state:state,count:run.definition.steps.count,attention:left)
    }
    private func panelStatus(_ fact:PanelEvidence) -> String {
        let state = fact.state == .pending ? "Decision pending" :
            fact.state == .stale ? "Evidence changed" : run.status.rawValue.capitalized
        let total = fact.count == 1 ? "1 step" : "\(fact.count) steps"
        let left = fact.attention == 1 ? "1 required step left" : "\(fact.attention) required steps left"
        return state + " · " + total + " · " + left
    }
    private func select(_ id:String = "",_ verb:PlaybookRun.Decision = .record) {
        stepId = id
        decision = verb
        reason = ""
        goal = ""
        confirming = false
        stopping = false
        pending = !id.isEmpty
    }
    var body:some View {
        Panel {
            HStack {
                Label(run.status == .stopped ? "Stopped checklist" : "This session",systemImage:"list.bullet.clipboard").font(.headline)
                Spacer()
                if run.status != .stopped {
                    Button("Refresh evidence",action:refresh).disabled(!stepId.isEmpty || stopping)
                        .accessibilityIdentifier("rig.playbook.get")
                }
            }
            Text(verbatim:run.definition.name).font(.title3.bold())
            if run.status == .stopped {
                Text(verbatim:"Stopped · Template revision \(run.templateRevision) · \(progress)")
                    .font(.callout).foregroundStyle(.secondary)
                Text("Read only. Evidence is assessed against current references. These statuses can change after the checklist stops.")
            } else {
                let fact = panelEvidence
                Text(verbatim:"Template revision \(run.templateRevision) · \(progress)")
                    .font(.callout).foregroundStyle(.secondary)
                Text(verbatim:panelStatus(fact))
                    .font(.callout.bold()).panelVoiceEvidence(fact,entity:panelEntity,recheck:checkPanel)
                Text("This checklist keeps the version you started. Completion covers required steps only. Recording evidence runs no tests or external actions.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            ForEach(run.progress) { row in
                if let step = run.definition.steps.first(where:{ $0.id == row.stepId }) {
                    Divider()
                    progressRow(row,step)
                }
            }
            if run.status != .stopped, stepId.isEmpty {
                Divider()
                if stopping {
                    Text("Stop this checklist? No further decisions can be added. A new checklist starts with no recorded steps.")
                    HStack {
                        Button("Stop checklist",role:.destructive,action:stop).accessibilityIdentifier("rig.playbook.stop")
                        Button("Keep open") { select() }
                    }
                } else {
                    Button("Stop this checklist…") { stopping = true; pending = true }
                }
            }
        }
    }

    private func progressRow(_ row:PlaybookRun.Progress,_ step:PlaybookStep) -> some View {
        VStack(alignment:.leading,spacing:6) {
            HStack(alignment:.firstTextBaseline) {
                Text(verbatim:run.definition.number(row.stepId)).fontWeight(.semibold)
                Spacer()
                Text(verbatim:row.state.name).font(.callout.bold())
                    .foregroundStyle(row.state == .stale ? Color.orange : Color.primary)
            }
            if run.status != .stopped, let i = run.progress.firstIndex(where:{ $0.stepId == row.stepId }) {
                PanelDisclosure(page:.playbooks,title:"Step \(i+1) of \(run.progress.count) · Prompt",
                                fact:panelEvidence,entity:panelEntity,position:i+1) {
                    Text(verbatim:step.prompt)
                }.accessibilityIdentifier("rig.playbook.promptDisclosure")
            } else {
                Text(verbatim:step.prompt)
            }
            Text(verbatim:(step.required ? "Required" : "Optional") + " · " + step.evidenceTitle)
                .font(.callout).foregroundStyle(.secondary)
            if !step.after.isEmpty {
                Text(verbatim:"After " + step.after.map(run.definition.number).joined(separator:", "))
                    .font(.callout).foregroundStyle(.secondary)
            }
            Text(verbatim:row.detail).font(.callout)
            if let reason = row.reason {
                Text(row.state == .ready || row.state == .blocked ? "Last reopened because" : "Reason")
                    .font(.caption).foregroundStyle(.secondary)
                Text(verbatim:reason).textSelection(.enabled)
            }
            if let id = row.goalId {
                if let evidence = run.goals.first(where:{ $0.goalId == id }), row.state == .recorded {
                    goalDetails(evidence)
                } else {
                    Text(verbatim:"Recorded goal · " + id).font(.caption.monospaced())
                }
            }
            if run.status != .stopped, !stopping {
                if stepId == row.stepId {
                    decisionEditor(step)
                } else if stepId.isEmpty {
                    HStack {
                        if row.canRecord { Button("Record evidence…") { select(row.stepId,.record) } }
                        if row.canSkip { Button("Skip optional step…") { select(row.stepId,.skip) } }
                        if row.canReopen { Button("Reopen…") { select(row.stepId,.reopen) } }
                    }
                }
            }
        }.frame(maxWidth:.infinity,alignment:.leading)
    }

    private func goalDetails(_ evidence:PlaybookRun.Goal) -> some View {
        VStack(alignment:.leading,spacing:3) {
            Text(verbatim:evidence.outcome)
            Text(verbatim:"Goal \(evidence.goalId) · Revision \(evidence.revision)")
                .font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
        }
    }

    @ViewBuilder private func decisionEditor(_ step:PlaybookStep) -> some View {
        let input = run.decisionFields(stepId:step.id,decision:decision,reason:reason,goalId:goal.isEmpty ? nil : goal)
        VStack(alignment:.leading,spacing:9) {
            switch decision {
            case .record:
                if step.evidence == .goal {
                    if !confirming {
                        Picker("Verified goal",selection:$goal) {
                            Text("Select a goal from this session").tag("")
                            ForEach(run.goals) { item in
                                Text(verbatim:"\(item.outcome.prefix(80)) · \(item.goalId.prefix(8))").tag(item.goalId)
                            }
                        }
                    }
                    if let selectedGoal { goalDetails(selectedGoal) }
                    Text("Only verified goals from this session are eligible. Their evidence may include manual review.")
                        .font(.caption).foregroundStyle(.secondary)
                } else if let stage = step.stage {
                    Text(verbatim:"Use the current accepted \(stage.rawValue) stage and your reason.")
                } else {
                    Text("Describe what you checked. A note records your own observation.")
                }
            case .skip: Text("Explain why this optional step does not apply.")
            case .reopen:
                Text("Reopen this step and clear decisions on steps that depend on it.")
                let affected = run.definition.dependents(of:step.id)
                ForEach(run.progress.filter { affected.contains($0.stepId) && ($0.canReopen || $0.reason != nil) }) { item in
                    Text(verbatim:run.definition.number(item.stepId)).font(.callout)
                }
            }
            if confirming, let input {
                Text(verbatim:reason).fontWeight(.medium)
                HStack {
                    Button(decision == .record ? "Record this evidence" : decision == .skip ? "Skip this step" : "Reopen this step") {
                        decide(input)
                    }.buttonStyle(.borderedProminent).accessibilityIdentifier("rig.playbook.decide")
                    Button("Edit reason") { confirming = false }
                }
            } else {
                TextField("Specific reason, up to 500 characters",text:$reason,axis:.vertical)
                    .textFieldStyle(.roundedBorder).lineLimit(2...6).accessibilityIdentifier("rig.playbook.reason")
                Button("Review decision") { confirming = true }.disabled(input == nil)
            }
            Button("Cancel decision") { select() }
        }.padding(12).background(.secondary.opacity(0.06),in:RoundedRectangle(cornerRadius:10))
    }
}

private struct PlaybookScope:Hashable {
    let origin:[String]
    @MainActor init?(_ client:AdaptiveClient) {
        let m = client.model
        guard client.current, client.page == .playbooks, client.availablePages.contains(.playbooks),
              client.work, m.selected, m.source == client.project, m.taskRevision == client.revision,
              let p = privatePresentationProject(m.projects,id:m.source) else { return nil }
        origin = [m.profileID,m.context,m.source,m.work.str("workItemId"),m.work.str("taskId"),
                  m.session,client.revision,p.str("checkoutGeneration"),p.str("localRevision"),p.str("grantRevision")]
    }
}

struct PrivatePlaybooks:View {
    let client:AdaptiveClient
    var body:some View {
        if let scope = PlaybookScope(client) {
            PlaybookShelf(client:client,scope:scope).id(scope)
        } else {
            Text("Open Playbooks from an available private task.")
        }
    }
}

private struct PlaybookShelf:View {
    let client:AdaptiveClient
    let scope:PlaybookScope
    private enum Mode { case browse, editing, paste, review }
    @State private var mode = Mode.browse
    @State private var library:PlaybookLibrary?
    @State private var run:PlaybookRun?
    @State private var archive:PlaybookRun?
    @State private var selectedID = ""
    @State private var original:PlaybookTemplate?
    @State private var draft = PlaybookDefinition()
    @State private var raw = ""
    @State private var pending = false
    @State private var removing = false

    var body:some View {
        VStack(alignment:.leading,spacing:14) {
            if let library {
                if let archive {
                    Button("Back to playbooks") { reload() }
                    PlaybookSessionView(run:archive,pending:.constant(false),refresh:{},decide:{ _ in },stop:{})
                } else if mode == .browse {
                    if let run {
                        PlaybookSessionView(run:run,pending:$pending,refresh:{ inspect(run.runId) },
                            decide:{ change(.decide($0)) },stop:{ change(.stop(run)) })
                            .id(run.reviewToken).disabled(removing)
                    }
                    collection(library).disabled(pending)
                    if !library.history.isEmpty {
                        history(library.history).disabled(pending || removing)
                    }
                } else { editor }
            } else if !client.busy {
                Panel {
                    Text("Refresh the private list to see the current result before making further changes.")
                    Button("Refresh playbooks") { reload() }.accessibilityIdentifier("rig.playbook.list")
                }
            }
        }.onAppear { if library == nil { reload() } }
    }

    private func collection(_ library:PlaybookLibrary) -> some View {
        let templates = library.templates
        return Panel {
            Label("Private project templates", systemImage:"square.stack").font(.headline)
            Text("Use a reusable checklist for this task. Each session keeps its own progress. Templates contain instructions only and grant no access.")
                .font(.callout).foregroundStyle(.secondary)
            HStack {
                Button("New playbook") { edit() }.accessibilityIdentifier("rig.playbook.new")
                    .disabled(templates.count >= 12)
                Button("Paste definition") { clearEditor(); mode = .paste }.accessibilityIdentifier("rig.playbook.import")
                    .disabled(templates.count >= 12)
                Spacer()
                Button("Refresh list") { reload() }.accessibilityIdentifier("rig.playbook.list")
            }.disabled(removing)
            if templates.count >= 12 {
                Text("Remove a template before adding another. This project has 12 templates.").font(.callout)
            }
            if !templates.isEmpty {
                Picker("Review a template",selection:$selectedID) {
                    Text("Choose a saved version").tag("")
                    ForEach(templates) { item in
                        Text(verbatim:"\(item.definition.name) · Revision \(item.revision) · \(item.id.prefix(8))").tag(item.id)
                    }
                }.disabled(removing)
                if let item = templates.first(where:{ $0.id == selectedID }) {
                    PlaybookSummary(definition:item.definition).id(item.id)
                    templateControls(item,library)
                }
            }
        }
    }

    @ViewBuilder private func templateControls(_ item:PlaybookTemplate,_ library:PlaybookLibrary) -> some View {
        let incidentNeeded = !client.model.isIncident && item.definition.steps.contains { $0.required && $0.stage == .diagnosis }
        if removing {
            Text(verbatim:"Remove “\(item.definition.name)” from this project? Existing checklists keep their copies.")
            HStack {
                Button("Remove template",role:.destructive) { change(.remove(item)) }
                    .accessibilityIdentifier("rig.playbook.remove")
                Button("Keep template") { removing = false }
            }
        } else {
            if run != nil {
                Text("Stop the current checklist before starting another.").font(.callout)
            } else if incidentNeeded {
                Text("This template requires an incident diagnosis. Open an incident or adapt a copy for this task.").font(.callout)
            } else if library.history.count >= 64 {
                Text("This session has reached its limit of 64 checklists.").font(.callout)
            }
            HStack {
                Button("Start this version") { change(.start(item)) }.buttonStyle(.borderedProminent)
                    .disabled(run != nil || incidentNeeded || library.history.count >= 64)
                    .accessibilityIdentifier("rig.playbook.start")
                Button("Edit template") { edit(item) }
                Button("Adapt a copy") { edit(); draft = item.definition }
                    .disabled(library.templates.count >= 12).accessibilityIdentifier("rig.playbook.adapt")
                Spacer()
                Button("Remove…",role:.destructive) { removing = true }
            }
        }
    }

    private func history(_ entries:[PlaybookLibrary.Archive]) -> some View {
        Panel {
            DisclosureGroup("Stopped checklists in this session (\(entries.count))") {
                VStack(alignment:.leading,spacing:8) {
                    Text("Newest first. Open a checklist to inspect it read only.").font(.callout)
                    ForEach(entries) { entry in
                        HStack {
                            VStack(alignment:.leading) {
                                Text(verbatim:entry.name).fontWeight(.medium)
                                Text(verbatim:"Template revision \(entry.templateRevision) · Checklist \(entry.id.prefix(8))")
                                    .foregroundStyle(.secondary).font(.caption)
                            }
                            Spacer()
                            Button("Inspect") { inspect(entry.id,entry) }.accessibilityIdentifier("rig.playbook.history")
                        }
                    }
                }.padding(.top,8)
            }
        }
    }

    private var editor:some View {
        Panel {
            Text(verbatim:original.map { "Edit template · Revision " + $0.revision } ?? "New private template")
                .font(.headline)
            if mode == .review {
                Text("Review each instruction before saving to this project. Saving leaves existing checklists unchanged.")
                    .font(.callout).foregroundStyle(.secondary)
                PlaybookSummary(definition:draft)
                HStack {
                    Button(original == nil ? "Save template" : "Save new revision") {
                        change(.save(draft,original))
                    }.buttonStyle(.borderedProminent).accessibilityIdentifier("rig.playbook.save")
                    Button("Edit steps") { mode = .editing }
                    Spacer()
                    Button("Discard draft") { clearEditor() }
                }
            } else {
                if mode == .paste {
                    Text("Paste a version 1 definition as plain JSON, up to 48 KiB. Leave out private records, credentials, links and markup. Rig checks the text locally and shows the steps before saving.")
                        .font(.callout)
                    TextEditor(text:$raw).font(.body.monospaced()).frame(minHeight:180)
                        .accessibilityLabel("Playbook JSON")
                    if raw.utf8.count > 48 * 1024 { Text("Use at most 48 KiB.").foregroundStyle(.orange) }
                } else {
                    PlaybookEditor(draft:$draft)
                }
                HStack {
                    Button("Review definition") { preview() }.buttonStyle(.borderedProminent)
                        .disabled(mode == .paste ? !(1...48 * 1024).contains(raw.utf8.count) : draft.issue != nil)
                        .accessibilityIdentifier("rig.playbook.preview")
                    Button("Discard draft") { clearEditor() }
                }
            }
        }
    }

    private func clearEditor() {
        mode = .browse
        draft = PlaybookDefinition()
        raw = ""
        original = nil
    }
    private func edit(_ saved:PlaybookTemplate? = nil) {
        clearEditor()
        original = saved
        draft = saved?.definition ?? PlaybookDefinition()
        mode = .editing
    }
    private func requireCurrent() throws {
        guard PlaybookScope(client) == scope, !Task.isCancelled else { throw CancellationError() }
    }
    private func preview() {
        let form = mode
        let value = draft
        let pasted = raw
        let fields:Record
        switch form {
        case .paste:
            guard (1...48 * 1024).contains(pasted.utf8.count) else { return }
            // Preserve the original text for duplicate-key and format checks.
            fields = ["definition":pasted]
        case .editing:
            guard value.issue == nil else { return }
            fields = ["definition":value.fields]
        default: return
        }
        client.perform {
            try requireCurrent()
            let reply = try await client.call("playbook.preview",fields,task:true)
            try requireCurrent()
            guard form == mode, value == draft, pasted.utf8.elementsEqual(raw.utf8) else { throw CancellationError() }
            let reviewed = try decodePlaybook(PlaybookDefinition.self,reply.obj("definition"))
            guard reviewed.issue == nil, form == .paste || reviewed == value else { throw BridgeError.failed }
            draft = reviewed
            raw = ""
            mode = .review
        }
    }

    private func clearResults() {
        clearEditor()
        library = nil
        run = nil
        archive = nil
        pending = false
        removing = false
        selectedID = ""
    }
    private func readLibrary(select id:String = "") async throws {
        try requireCurrent()
        let reply = try await client.call("playbook.list",task:true)
        try requireCurrent()
        let next = try PlaybookLibrary(reply)
        run = next.run
        library = next
        if next.templates.contains(where:{ $0.id == id }) { selectedID = id }
    }
    private func reload() {
        client.perform {
            clearResults()
            try await readLibrary()
        }
    }
    private func inspect(_ id:String,_ entry:PlaybookLibrary.Archive? = nil) {
        client.perform {
            try requireCurrent()
            do {
                let reply = try await client.call("playbook.get",["runId":id],task:true)
                try requireCurrent()
                let view = try decodePlaybook(PlaybookRun.self,reply)
                guard view.valid, view.runId == id else { throw BridgeError.failed }
                if let entry {
                    guard entry.id == id, view.status == .stopped, view.templateRevision == entry.templateRevision,
                          view.revision == entry.revision, view.definition.name == entry.name else { throw BridgeError.failed }
                    archive = view
                } else {
                    guard run?.runId == id, view.status != .stopped, view.definition == run?.definition,
                          run?.templateRevision == view.templateRevision, run?.templateId == view.templateId
                    else { throw BridgeError.failed }
                    run = view
                }
            } catch {
                clearResults()
                throw error
            }
        }
    }

    private enum Change {
        case save(PlaybookDefinition,PlaybookTemplate?)
        case remove(PlaybookTemplate)
        case start(PlaybookTemplate)
        case decide(Record)
        case stop(PlaybookRun)
    }

    // Consume the displayed review before starting a write. A lost receipt
    // leaves only the explicit list read available, never a replay button.
    private func change(_ action:Change) {
        client.perform {
            try requireCurrent()
            guard let library, archive == nil else { throw CancellationError() }
            let task:Record = ["expectedTaskRevision":client.revision]
            var savedID = ""
            switch action {
            case .save(let value,let base):
                guard mode == .review, value == draft, value.issue == nil, original == base else { return }
                let fields = task.plus(base?.pin ?? [:]).plus(["definition":value.fields])
                clearResults()
                let reply = try await client.call("playbook.save",fields,task:true)
                let saved = try decodePlaybook(PlaybookTemplate.self,reply)
                guard saved.valid, saved.definition == value,
                      base == nil || saved.id == base?.id else { throw BridgeError.failed }
                savedID = saved.id
            case .remove(let item):
                guard removing, selectedID == item.id, library.templates.contains(item) else { return }
                clearResults()
                let reply = try await client.call("playbook.remove",task.plus(item.pin),task:true)
                guard reply.str("templateId") == item.id, reply.str("revision") == item.revision,
                      reply["removed"] as? Bool == true else { throw BridgeError.failed }
            case .start(let item):
                guard run == nil, selectedID == item.id, library.templates.contains(item) else { return }
                clearResults()
                let reply = try await client.call("playbook.start",task.plus(item.pin),task:true)
                let next = try decodePlaybook(PlaybookRun.self,reply)
                guard next.valid, next.status == .open, next.templateId == item.id, next.templateRevision == item.revision,
                      next.definition == item.definition else { throw BridgeError.failed }
            case .decide(let input):
                guard pending, let run, input.str("runId") == run.runId, input.str("expectedRevision") == run.revision,
                      input.str("reviewToken") == run.reviewToken else { return }
                clearResults()
                let reply = try await client.call("playbook.decide",task.plus(input),task:true)
                let next = try decodePlaybook(PlaybookRun.self,reply)
                guard next.valid, next.runId == run.runId, next.status != .stopped, next.revision != run.revision,
                      next.definition == run.definition else { throw BridgeError.failed }
            case .stop(let current):
                guard pending, current.reviewToken == run?.reviewToken, current.status != .stopped else { return }
                clearResults()
                let reply = try await client.call("playbook.stop",task.plus(current.pin),task:true)
                let next = try decodePlaybook(PlaybookRun.self,reply)
                guard next.valid, next.runId == current.runId, next.status == .stopped else { throw BridgeError.failed }
            }
            try await readLibrary(select:savedID)
        }
    }
}
