import SwiftUI

// Keep the goal and evidence references that were on screen when the
// engineer began editing. A refresh cannot silently rebase a form.
struct GoalReviewBasis: Equatable {
    let id, revision, token: String
    init?(_ goal: Record) {
        id = goal.str("goalId")
        revision = goal.str("revision")
        token = goal.str("reviewToken")
        guard !id.isEmpty, !revision.isEmpty, !token.isEmpty else { return nil }
    }
    var fields: Record { ["goalId":id,"expectedRevision":revision,"reviewToken":token] }
}

struct GoalCheckDraft: Identifiable {
    let id = UUID()
    var type = "research"
    var query = ""
    var after = 0
    var compare = false
    var kind = ""
    var age = ""
    var sources = [String]()

    init() {}
    init?(_ row: Record) {
        // Refuse a lossy edit if the daemon introduced new policy fields.
        guard Set(row.keys).isSubset(of:["type","query","after","crossCheck","sourceKind","sourceIds","maxAgeSeconds"]),
              ["research","contains","absent","human"].contains(row.str("type")),
              row["sourceIds"] == nil || row["sourceIds"] is [String],
              row["after"] == nil || row.int("after") > 0,
              row["sourceKind"] == nil || !row.str("sourceKind").isEmpty,
              row["crossCheck"] == nil || row["crossCheck"] as? Bool == true else { return nil }
        type = row.str("type")
        query = row.str("query")
        after = row.int("after")
        compare = row["crossCheck"] as? Bool == true
        kind = row.str("sourceKind")
        if row["maxAgeSeconds"] != nil { age = String(row.int("maxAgeSeconds")) }
        sources = row["sourceIds"] as? [String] ?? []
    }

    var fields: Record {
        var row: Record = ["type":type,"query":query]
        if after > 0 { row["after"] = after }
        if compare && type == "research" { row["crossCheck"] = true }
        if !kind.isEmpty { row["sourceKind"] = kind }
        if !age.isEmpty { row["maxAgeSeconds"] = Int(age) }
        if !sources.isEmpty { row["sourceIds"] = sources }
        return row
    }

    var issue: String? {
        if query.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || query.unicodeScalars.count > 2000 {
            return "Enter a question or exact text of up to 2,000 characters."
        }
        if !age.isEmpty && !(1...2592000).contains(Int(age) ?? 0) { return "Use 1 to 2,592,000 seconds or leave the age blank." }
        if !kind.isEmpty && (kind.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || kind.unicodeScalars.count > 60) {
            return "Enter a source kind of up to 60 characters or leave it blank."
        }
        return nil
    }
}

struct GoalCriteriaDraft {
    let basis: GoalReviewBasis?
    let canPlan: Bool
    var outcome = ""
    var automatic = true
    var checks = [GoalCheckDraft()]
    var calls = "12"
    var bytes = "2097152"

    init() { basis = nil; canPlan = true }
    init?(revising goal: Record) {
        let rows = goal.rows("criteria")
        guard let pin = GoalReviewBasis(goal), goal.obj("intake").isEmpty,
              !["paused","stale","cancelled"].contains(goal.str("status")),
              let planned = goal["automaticCriteria"] as? Bool, (1...6).contains(rows.count) else { return nil }
        basis = pin
        canPlan = planned
        automatic = planned
        outcome = goal.str("outcome")
        checks = rows.compactMap(GoalCheckDraft.init)
        guard checks.count == rows.count, checks.enumerated().allSatisfy({ $0.element.after <= $0.offset }) else { return nil }
    }

    func canRemove(_ number:Int) -> Bool {
        checks.count > 1 && checks.indices.contains(number-1) && !checks.contains(where:{ $0.after == number })
    }
    mutating func remove(_ number:Int) {
        guard canRemove(number) else { return }
        checks.remove(at:number-1)
        for i in checks.indices where checks[i].after > number { checks[i].after -= 1 }
    }

    var issue: String? {
        if outcome.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || outcome.unicodeScalars.count > 2000 {
            return "Describe an outcome in up to 2,000 characters."
        }
        if !automatic {
            for (i,check) in checks.enumerated() {
                if let problem = check.issue { return "Check \(i+1) · "+problem }
            }
        }
        if basis == nil && (!(1...12).contains(Int(calls) ?? 0) || !(1...2097152).contains(Int(bytes) ?? 0)) {
            return "Choose 1 to 12 reads and 1 to 2,097,152 bytes."
        }
        return nil
    }

    func fields(taskRevision:String) -> Record? {
        guard issue == nil, !automatic || canPlan else { return nil }
        var values:Record = ["outcome":outcome]
        if !automatic { values["criteria"] = checks.map(\.fields) }
        if let basis { return values.plus(basis.fields) }
        guard let calls = Int(calls), let bytes = Int(bytes) else { return nil }
        values["budget"] = ["calls":calls,"bytes":bytes]
        values["expectedTaskRevision"] = taskRevision
        return values
    }
}

private struct GoalCheckEditor: View {
    @Binding var check: GoalCheckDraft
    let number: Int
    let files: [Record]
    let removable: Bool
    let remove: () -> Void

    private func chosen(_ id:String) -> Binding<Bool> {
        Binding(get:{ check.sources.contains(id) },set:{ include in
            if !include { check.sources.removeAll { $0 == id } }
            else if check.sources.count < 24 && !check.sources.contains(id) { check.sources.append(id) }
        })
    }
    private var outside: [String] {
        check.sources.filter { id in !files.contains(where:{ $0.str("fileId") == id }) }
    }
    private var sources: some View {
        DisclosureGroup(check.sources.isEmpty ? "Source coverage · All eligible snapshots" :
                        "Source coverage · \(check.sources.count) selected") {
            VStack(alignment:.leading,spacing:8) {
                Text("Select up to 24 specific snapshots. With none selected, all eligible sources can be considered.")
                    .font(.caption)
                TextField("Limit to source kind, such as logs or metrics",text:$check.kind)
                TextField("Maximum evidence age in seconds",text:$check.age)
                if !outside.isEmpty {
                    Text("These selected references are outside the current file list. They remain selected until you remove them.")
                    ForEach(outside,id:\.self) { id in
                        Toggle(isOn:chosen(id)) { Text(verbatim:id).textSelection(.enabled) }
                    }
                }
                AdaptiveRows(rows:files) { row in
                    let id = row.str("fileId")
                    Toggle(isOn:chosen(id)) { Text(verbatim:row.str("name")+" · "+row.str("kind")) }
                        .disabled(check.sources.count >= 24 && !check.sources.contains(id))
                }
            }.toggleStyle(.checkbox).padding(.top,6)
        }
    }

    var body: some View {
        VStack(alignment:.leading,spacing:9) {
            HStack {
                Text("Check \(number)").font(.headline)
                Spacer()
                Button("Remove check",action:remove).disabled(!removable)
                    .help("Keep at least one check. Remove its dependencies first.")
            }
            Picker("Criterion",selection:$check.type) {
                Text("Find evidence for review").tag("research")
                Text("Contains exact text").tag("contains")
                Text("Excludes exact text").tag("absent")
                Text("Human decision").tag("human")
            }
            TextField("Text or review question",text:$check.query,axis:.vertical).lineLimit(1...6)
            if number > 1 {
                Picker("Start after",selection:$check.after) {
                    Text("No prerequisite").tag(0)
                    ForEach(1..<number,id:\.self) { prior in Text("Check \(prior) is satisfied").tag(prior) }
                }
            }
            if check.type == "research" { Toggle("Look for a second distinct passage",isOn:$check.compare) }
            sources
            if !check.kind.isEmpty || !check.age.isEmpty {
                Text(verbatim:[check.kind,check.age.isEmpty ? "" : "Max age "+check.age+" seconds"].filter{ !$0.isEmpty }.joined(separator:" · "))
                    .font(.caption)
            }
        }
    }
}

struct GoalCriteriaEditor: View {
    @Binding var draft: GoalCriteriaDraft
    let files: [Record]
    let save: (GoalCriteriaDraft) -> Void
    let cancel: () -> Void

    var body: some View {
        Panel {
            Text(draft.basis == nil ? "What outcome do you need?" : "Revise outcome and checks").font(.headline)
            TextField("Desired outcome",text:$draft.outcome,axis:.vertical).lineLimit(2...6)
            if draft.canPlan {
                Toggle("Plan checks from the outcome",isOn:$draft.automatic)
                if draft.automatic {
                    Text("Use “then only if confirmed” to require the preceding check. Turn off automatic planning to specify individual checks.")
                        .font(.callout).foregroundStyle(.secondary)
                } else if draft.basis != nil {
                    Text("Saving specific checks ends automatic planning for this goal. Source kinds will match literally.")
                        .font(.callout)
                }
            }
            if !draft.automatic {
                ForEach($draft.checks) { $check in
                    if let index = draft.checks.firstIndex(where:{ $0.id == check.id }) {
                        Divider()
                        GoalCheckEditor(check:$check,number:index+1,files:files,removable:draft.canRemove(index+1)) {
                            draft.remove(index+1)
                        }
                    }
                }
                Button("Add check",systemImage:"plus") { draft.checks.append(GoalCheckDraft()) }
                    .disabled(draft.checks.count >= 6)
                Text("Changing the outcome alone keeps these checks. Review their wording and coverage before saving.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            if draft.basis == nil {
                DisclosureGroup("Read budget") {
                    TextField("Maximum reads",text:$draft.calls)
                    TextField("Maximum bytes",text:$draft.bytes)
                }
            } else {
                Text("The existing budget stays in effect. A revision cancels the previous read preview. Changed checks require fresh evidence.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            if let issue = draft.issue { Text(verbatim:issue).font(.caption) }
            HStack {
                Button(draft.basis == nil ? "Open goal" : "Save revised goal") { save(draft) }
                    .buttonStyle(.borderedProminent).disabled(draft.issue != nil)
                    .accessibilityIdentifier("rig.goal.saveChecks")
                if draft.basis != nil { Button("Cancel",action:cancel) }
            }
        }
    }
}

struct GoalDecisionEditor: View {
    let decide: (String,String) -> Void
    @State private var reason = ""
    var body: some View {
        TextField("Reason for your decision",text:$reason,axis:.vertical)
        HStack {
            ForEach(["satisfied","disproved"],id:\.self) { verdict in
                Button("Mark "+verdict) { decide(verdict,reason) }
            }
        }.disabled(reason.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || reason.unicodeScalars.count > 600)
    }
}
