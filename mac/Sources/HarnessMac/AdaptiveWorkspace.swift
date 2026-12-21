import AppKit
import SwiftUI

enum AdaptivePage: String, Identifiable, CaseIterable {
    case goals = "Goals", context = "Project map", research = "Research", skills = "Private skills", delivery = "Delivery review"
    var id: Self { self }
    var icon: String {
        switch self {
        case .goals: "scope"
        case .context: "point.3.connected.trianglepath.dotted"
        case .research: "text.magnifyingglass"
        case .skills: "person.crop.square"
        case .delivery: "checklist"
        }
    }
    var capability: String {
        switch self {
        case .goals: "adaptiveGoals.v1"
        case .context: "projectContext.v1"
        case .research: "research.v1"
        case .skills: "skills.v1"
        case .delivery: "delivery.v1"
        }
    }
}

struct AdaptiveSelection: Equatable {
    let project: String
    let work: Bool
    let generation: String

    init?(projects:[Record], filter:String, taskProject:String?) {
        let taskScope = taskProject.flatMap { filter.isEmpty || $0 == filter ? $0 : nil }
        work = taskScope != nil
        project = taskScope ?? filter
        if project.isEmpty {
            // Only an explicit all-projects view may ask for profile-wide research.
            guard taskProject == nil else { return nil }
            generation = ""
        } else {
            guard let info = privatePresentationProject(projects,id:project) else { return nil }
            generation = info.str("checkoutGeneration")
        }
    }
}

@MainActor
final class AdaptiveWindowReference {
    weak var window: NSWindow?
}

@MainActor @Observable
final class AdaptiveClient: Identifiable {
    let model: RigState
    let project: String
    let work: Bool
    let revision: String
    let title: String
    private let stamp: [String]
    let initial: AdaptivePage
    @ObservationIgnored private weak var host: NSWindow?
    @ObservationIgnored private var pending: Task<Void,Never>?
    @ObservationIgnored weak var folderPanel: NSOpenPanel?
    private var keyID: ObjectIdentifier?
    private var active = true
    var busy = false
    var message = ""
    var invalid = false

    init(_ model: RigState, project: String, work: Bool, initial: AdaptivePage, host: NSWindow) {
        self.initial = initial
        self.host = host
        keyID = NSApp.keyWindow.map(ObjectIdentifier.init)
        self.model = model
        self.project = project
        self.work = work
        revision = model.taskRevision
        title = model.projects.first { $0.str("id") == project }?.str("name") ?? "All private projects"
        stamp = Self.scope(model)
    }

    private static func scope(_ m: RigState) -> [String] {
        [m.context,m.activeProject,m.source,m.work.str("workItemId"),m.work.str("taskId"),m.session,m.taskRevision]
    }

    // Key focus can move from the workspace to its adaptive sheet and then
    // to an attached chooser or confirmation without changing the workspace.
    func owns(_ window: NSWindow?) -> Bool {
        var candidate = window
        while let next = candidate {
            if next === host { return true }
            candidate = next.sheetParent ?? next.parent
        }
        return false
    }

    func keyChanged(_ window:NSWindow?) {
        keyID = window.map(ObjectIdentifier.init)
    }

    var current: Bool {
        active && keyID != nil && !invalid && stamp == Self.scope(model) && NSApp.isActive &&
            host?.isVisible == true && host?.isMiniaturized == false && owns(NSApp.keyWindow)
    }
    func close() {
        active = false
        pending?.cancel()
        pending = nil
        folderPanel?.cancel(nil)
        folderPanel = nil
        message = ""
    }

    func call(_ op: String, _ fields: Record = [:], task: Bool = false) async throws -> Record {
        guard current, !task || work && project == model.source && model.selected else { throw CancellationError() }
        let result = try await model.rpc(op, fields, project: project.isEmpty ? nil : project, scoped: task)
        guard current, !Task.isCancelled else { throw CancellationError() }
        return result
    }

    func perform(_ action: @escaping @MainActor () async throws -> Void) {
        guard current, !busy else { return }
        busy = true
        message = ""
        pending = Task {
            defer { busy = false; pending = nil }
            guard current, !Task.isCancelled else { return }
            do { try await action() }
            catch is CancellationError {}
            catch {
                guard current else { return }
                message = error.localizedDescription
                if let denial = error as? RequestError,
                   ["ACCESS_DENIED","INVALID_CONTEXT","NOT_AVAILABLE","UNAUTHORIZED"].contains(denial.code) {
                    invalid = true
                }
            }
        }
    }
}

struct AdaptiveWorkspace: View {
    let client: AdaptiveClient
    @State private var page: AdaptivePage
    @Environment(\.dismiss) private var dismiss
    init(client: AdaptiveClient) {
        self.client = client
        _page = State(initialValue:client.initial)
    }

    var body: some View {
        VStack(alignment:.leading,spacing:13) {
            HStack {
                VStack(alignment:.leading) {
                    Label(page.rawValue,systemImage:page.icon).font(.title2.bold())
                    Text(verbatim:client.current ? (client.work ? client.title+" · "+client.model.work.str("title") : client.title) : "")
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if client.busy { ProgressView().controlSize(.small) }
                Button("Close") { client.close(); dismiss() }.keyboardShortcut(.cancelAction)
            }
            Picker("Workspace view", selection:$page) {
                ForEach(AdaptivePage.allCases.filter { p in
                    client.model.capabilities.contains(p.capability) && (p == .research || (p == .context ? !client.project.isEmpty : client.work))
                }) { p in Text(p.rawValue).tag(p) }
            }.pickerStyle(.segmented).labelsHidden().disabled(client.busy)
            if client.current && !client.message.isEmpty { Text(verbatim:client.message).foregroundStyle(.orange).accessibilityAddTraits(.updatesFrequently) }
            Divider()
            if client.current && !client.invalid {
                ScrollView {
                    VStack(alignment:.leading,spacing:15) {
                        switch page {
                        case .goals: AdaptiveGoalsView(c:client)
                        case .context: AdaptiveMapView(c:client)
                        case .research: AdaptiveResearchView(c:client)
                        case .skills: AdaptiveSkillsView(c:client)
                        case .delivery: AdaptiveDeliveryView(c:client)
                        }
                    }.frame(maxWidth:.infinity,alignment:.leading).padding(2)
                }.disabled(client.busy)
            } else {
                ContentUnavailableView("Reopen this view from the current workspace",systemImage:"lock")
            }
        }.padding(22).frame(minWidth:610,idealWidth:770,minHeight:465,idealHeight:630)
        .privacySensitive()
        .onDisappear { client.close() }
    }
}

struct AdaptiveRows<Content: View>: View {
    let rows: [Record]
    @ViewBuilder let content: (Record) -> Content
    var body: some View {
        ForEach(Array(rows.enumerated()),id:\.offset) { _,row in content(row) }
    }
}

// This is an ephemeral display for one goal revision, separate from the
// reviewed read plan, its authorization and its evidence.
struct GoalOptionReview: Identifiable {
    let id = UUID()
    let goalId, revision, reviewToken, status: String
    let checks: [Record]
    let sources: [String]
    let token: String
    let expiry: Date

    static func available(_ goal:Record) -> Bool {
        ["open","partial","blocked","preview"].contains(goal.str("status")) &&
            !goal.str("goalId").isEmpty && !goal.str("revision").isEmpty && !goal.str("reviewToken").isEmpty
    }
    func current(_ goal:Record, now:Date = .now) -> Bool {
        Self.available(goal) && goal.str("goalId") == goalId && goal.str("revision") == revision &&
            goal.str("reviewToken") == reviewToken && expiry > now
    }
    init(_ result:Record, goal:Record, compared:Bool, now:Date = .now) throws {
        let catalog = result.obj("catalog")
        guard result.int("version") == 1, let ms = result["expiresAt"] as? Double, ms > 0,
              ms <= 9_007_199_254_740_991, ms.rounded() == ms,
              let checks = result["checks"] as? [Record], let sources = catalog["sources"] as? [String],
              !catalog.str("status").isEmpty, checks.allSatisfy({ row in
                  let number = row.int("number")
                  return number > 0 && number <= goal.rows("criteria").count && !row.str("advice").isEmpty &&
                      row["skills"] is [Record] && row["connectors"] is [Record] && (compared || row.rows("connectors").isEmpty)
              }) else { throw BridgeError.failed }
        self.checks = checks
        self.sources = sources
        status = catalog.str("status")
        token = compared ? "" : catalog.str("token")
        goalId = result.str("goalId")
        revision = result.str("revision")
        reviewToken = result.str("reviewToken")
        expiry = Date(timeIntervalSince1970:ms/1000)
        guard current(goal,now:now), token.isEmpty || (!sources.isEmpty && sources.allSatisfy({ !$0.isEmpty })) else {
            throw RequestError(code:"STALE_REVISION",reason:"Refresh this goal before finding options again.")
        }
    }
}

private struct GoalOptionsView: View {
    let c: AdaptiveClient
    @Binding var goal: Record
    @State private var review: GoalOptionReview?

    private func find(comparing previous:GoalOptionReview? = nil) {
        guard c.current, !c.busy, GoalOptionReview.available(goal) else { return }
        var fields: Record = ["goalId":goal.str("goalId"),"expectedRevision":goal.str("revision"),"reviewToken":goal.str("reviewToken")]
        if let previous {
            guard review?.id == previous.id, previous.current(goal), !previous.token.isEmpty else { review = nil; return }
            fields["connectorToken"] = previous.token
        }
        review = nil
        c.perform {
            guard goal.str("goalId") == fields.str("goalId"), goal.str("revision") == fields.str("expectedRevision"),
                  goal.str("reviewToken") == fields.str("reviewToken"), previous?.current(goal) != false else { return }
            let response = try await c.call("goal.options",fields,task:true)
            let result = try GoalOptionReview(response,goal:goal,compared:previous != nil)
            if let previous {
                guard previous.current(goal), previous.sources == result.sources else {
                    throw RequestError(code:"STALE_REVISION",reason:"Refresh this goal before comparing sources again.")
                }
            }
            review = result
        }
    }
    private func check(_ item: Record) -> some View {
        let checks = goal.rows("criteria"), index = item.int("number") - 1
        return VStack(alignment:.leading,spacing:6) {
            if checks.indices.contains(index) {
                Text(verbatim:"Check "+String(index+1)+" · "+checks[index].str("query")).bold()
            }
            Text(verbatim:item.str("advice"))
            AdaptiveRows(rows:item.rows("skills")) { skill in
                Text(verbatim:skill.str("title")+" · Approved revision "+skill.str("revision"))
                if let required = skill["requires"] as? [String], !required.isEmpty { Text(verbatim:"Requires · "+required.joined(separator:", ")) }
                if let excluded = skill["excludes"] as? [String], !excluded.isEmpty { Text(verbatim:"Excludes · "+excluded.joined(separator:", ")) }
            }
            AdaptiveRows(rows:item.rows("connectors")) { option in
                Text(verbatim:option.str("source")+" · "+option.str("name")+" · "+option.str("kind"))
            }
        }
    }
    var body: some View {
        Panel {
            HStack {
                Text("Options for open checks").font(.headline)
                Spacer()
                Button("Find options") { find() }.accessibilityIdentifier("rig.goal.findOptions")
            }
            Text("Suggestions run no tools, grant no access and add no evidence. Recheck conditions and current controls in Private skills before using a procedure.")
                .font(.callout).foregroundStyle(.secondary)
            if let review, review.current(goal) {
                Text(verbatim:"MCP catalog · "+review.status.replacingOccurrences(of:"_",with:" "))
                if !review.sources.isEmpty { Text(verbatim:"MCP servers · "+review.sources.joined(separator:", ")) }
                if !review.token.isEmpty {
                    Text("Request metadata from these servers and compare names locally. Your goal text stays in Rig.")
                    Button("Compare MCP names") { find(comparing:review) }.accessibilityIdentifier("rig.goal.compareMCPNames")
                }
                if review.checks.isEmpty { Text("There are no open checks to compare.") }
                AdaptiveRows(rows:review.checks) { row in check(row) }
            }
        }
        .task(id:review?.id) {
            guard let shown = review else { return }
            do { try await Task.sleep(for:.seconds(max(0,shown.expiry.timeIntervalSinceNow))) } catch { return }
            if review?.id == shown.id { review = nil }
        }
        .onChange(of:c.busy) { _,busy in if busy { review = nil } }
        .onDisappear { review = nil }
    }
}

struct AdaptiveGoalsView: View {
    private struct RequirementReview {
        let name, outcome: String
        let brief: Record
        let criteria: [Record]
        let omitted: Int
        let replacing: (id: String, revision: String)?
    }

    let c: AdaptiveClient
    @State private var saved = [Record]()
    @State private var goal: Record = [:]
    @State private var files = [Record]()
    @State private var outcome = ""
    @State private var check = "research"
    @State private var comparePassages = false
    @State private var query = ""
    @State private var file = ""
    @State private var decisionNote = ""
    @State private var editing = false
    @State private var confirmStop = false
    @State private var report: Record = [:]
    @State private var requirementFile = ""
    @State private var requirementReview: RequirementReview?

    private var requirements: [Record] {
        files.filter { ["ticket", "contract", "decision"].contains($0.str("kind")) && $0["conflict"] as? Bool == false }
    }

    private func load() async throws {
        report = [:]
        saved = try await c.call("goal.list",task:true).rows("goals")
        files = try await c.call("file.list",task:true).rows("files")
        if !goal.isEmpty { goal = try await c.call("goal.get",["goalId":goal.str("goalId")],task:true) }
    }
    private func mutate(_ verb:String, _ extra:Record = [:]) {
        let fields = ["goalId":goal.str("goalId"),"expectedRevision":goal.str("revision")].plus(extra)
        c.perform {
            goal = try await c.call("goal."+verb,fields,task:true)
            editing = false
            try await load()
        }
    }

    private func newGoal(from fileId: String = "") {
        goal = [:]; outcome = ""; query = ""; check = "research"; file = ""; comparePassages = false
        editing = false; report = [:]; decisionNote = ""; requirementReview = nil
        requirementFile = requirements.contains(where: { $0.str("fileId") == fileId }) ? fileId : ""
    }

    private func previewRequirement(_ fileId: String, replacing: Bool = false) {
        guard requirements.contains(where: { $0.str("fileId") == fileId }) else { return }
        let selected: (id: String, revision: String)? = replacing ? (goal.str("goalId"), goal.str("revision")) : nil
        guard !replacing || goal.str("status") == "stale" && goal.obj("brief").str("fileId") == fileId else { return }
        c.perform {
            requirementReview = nil
            let result = try await c.call("goal.brief", ["fileId": fileId], task: true)
            let brief = result.obj("brief"), criteria = result.rows("criteria")
            guard result.int("version") == 1, brief.str("fileId") == fileId, !brief.str("revision").isEmpty, !brief.str("draftRevision").isEmpty,
                  !brief.str("baseDigest").isEmpty, !result.str("name").isEmpty, !result.str("outcome").isEmpty,
                  !criteria.isEmpty, criteria.allSatisfy({ criterion in
                      criterion.str("type") == "research" && criterion["crossCheck"] as? Bool == true && !criterion.str("query").isEmpty
                  }) else { throw BridgeError.failed }
            requirementReview = RequirementReview(name: result.str("name"), outcome: result.str("outcome"),
                brief: brief, criteria: criteria, omitted: result.int("omitted"), replacing: selected)
        }
    }

    private func confirmRequirement(_ review: RequirementReview) {
        c.perform {
            var fields: Record = ["brief": review.brief, "outcome": review.outcome, "criteria": review.criteria]
            if let replacing = review.replacing {
                guard goal.str("goalId") == replacing.id, goal.str("revision") == replacing.revision,
                      goal.str("status") == "stale" else { throw BridgeError.failed }
                fields = fields.plus(["goalId": replacing.id, "expectedRevision": replacing.revision])
                goal = try await c.call("goal.revise", fields, task: true)
            } else {
                guard goal.isEmpty, requirementFile == review.brief.str("fileId") else { throw BridgeError.failed }
                goal = try await c.call("goal.open", fields.plus(["expectedTaskRevision": c.revision]), task: true)
            }
            requirementReview = nil
            try await load()
        }
    }

    private func requirementPanel(_ review: RequirementReview) -> some View {
        Panel {
            Text(review.replacing == nil ? "Review requirement and proposed checks" : "Review updated requirement and checks").font(.headline)
            Text(verbatim: "\(review.name) · Snapshot \(review.brief.str("revision")) · Draft \(review.brief.str("draftRevision"))")
                .font(.caption).foregroundStyle(.secondary)
            Text(verbatim: review.outcome).textSelection(.enabled)
            if review.replacing != nil {
                let current = goal.rows("criteria")
                DisclosureGroup("Current checks · \(current.count)") {
                    AdaptiveRows(rows: current) { criterion in Text(verbatim: criterion.str("query")) }
                }
                Text("Saving replaces these \(current.count) current checks with the \(review.criteria.count) proposed checks below.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            AdaptiveRows(rows: review.criteria) { criterion in
                Label(criterion.str("query"), systemImage: "magnifyingglass").textSelection(.enabled)
            }
            Text("Each check looks for supporting passages outside the requirement snapshot.").font(.callout).foregroundStyle(.secondary)
            if review.omitted > 0 {
                Text("Additional requirement points to review · \(review.omitted)").font(.callout).foregroundStyle(.secondary)
            }
            HStack {
                Button(review.replacing == nil ? "Open reviewed goal" : "Revise with reviewed checks") { confirmRequirement(review) }
                    .buttonStyle(.borderedProminent)
                Button("Cancel") { requirementReview = nil }
            }
        }
    }
    private var custom: Record {
        var criterion: Record = ["type":check,"query":query.isEmpty ? outcome : query]
        if !file.isEmpty { criterion["sourceIds"] = [file] }
        else if check == "research" && comparePassages { criterion["crossCheck"] = true }
        return ["outcome":outcome,"criteria":[criterion]]
    }
    var body: some View {
        HStack {
            Menu("Saved goals") {
                AdaptiveRows(rows:saved) { g in
                    Button(g.str("outcome")+" · "+g.str("status")) {
                        c.perform {
                            requirementReview = nil
                            goal = try await c.call("goal.get",["goalId":g.str("goalId")],task:true)
                            editing = false; decisionNote = ""; report = [:]
                        }
                    }
                }
            }.disabled(saved.isEmpty)
            Button("New goal",systemImage:"plus") { newGoal() }
            Spacer()
            Button("Refresh",systemImage:"arrow.clockwise") { c.perform { requirementReview = nil; try await load() } }
        }
        if let requirementReview {
            requirementPanel(requirementReview)
        } else if goal.isEmpty || editing {
            if !editing, !requirements.isEmpty {
                Panel {
                    Text("Start from a requirement snapshot").font(.headline)
                    Picker("Requirement", selection: $requirementFile) {
                        Text("Choose a saved requirement").tag("")
                        AdaptiveRows(rows: requirements) { source in Text(verbatim: source.str("name")).tag(source.str("fileId")) }
                    }
                    Button("Review suggested checks") { previewRequirement(requirementFile) }.disabled(requirementFile.isEmpty)
                }
            }
            Panel {
                Text(editing ? "Revise outcome and criteria" : "What outcome do you need?").font(.headline)
                TextField("Desired outcome",text:$outcome,axis:.vertical).lineLimit(2...6)
                Picker("Criterion",selection:$check) {
                    Text("Find evidence for review").tag("research"); Text("Contains exact text").tag("contains")
                    Text("Excludes exact text").tag("absent"); Text("Human decision").tag("human")
                }
                TextField("Text or review question",text:$query)
                if check == "research" && file.isEmpty { Toggle("Look for a second distinct passage", isOn:$comparePassages) }
                Picker("Source coverage",selection:$file) {
                    Text("Available snapshots").tag("")
                    AdaptiveRows(rows:files) { f in Text(verbatim:f.str("name")).tag(f.str("fileId")) }
                }
                HStack {
                    Button(editing ? "Save revised criterion" : "Open goal") {
                        if editing { mutate("revise",custom) }
                        else { c.perform {
                            goal = try await c.call("goal.open",custom.plus(["expectedTaskRevision":c.revision]),task:true)
                            try await load()
                        } }
                    }.buttonStyle(.borderedProminent).disabled(outcome.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                    if editing { Button("Cancel") { editing = false } }
                }
            }
        } else {
            Panel {
                Text(verbatim:goal.str("outcome")).font(.title3.bold())
                Text(verbatim:goal.str("status").capitalized+" · Revision "+goal.str("revision")).foregroundStyle(.tint)
                Text(verbatim:goal.str("reason"))
                let budget = goal.obj("budget")
                Text("\(budget.int("spentCalls")) of \(budget.int("calls")) reads · \(budget.int("spentBytes")) of \(budget.int("bytes")) bytes").font(.caption)
                let status = goal.str("status")
                if status != "cancelled" {
                    HStack {
                        if status == "stale" {
                            let previous = goal.obj("brief").str("fileId")
                            if requirements.contains(where: { $0.str("fileId") == previous }) {
                                Button("Review updated requirement") { previewRequirement(previous, replacing: true) }
                            }
                            Button("Start a new goal") { newGoal(from: previous) }
                        } else if status == "paused" { Button("Resume") { mutate("resume") } }
                        else {
                            if !goal.str("previewId").isEmpty {
                                Button("Run reviewed reads") { mutate("start",["previewId":goal.str("previewId")]) }.buttonStyle(.borderedProminent)
                            } else if !goal.rows("nodes").isEmpty {
                                Button("Preview reads") { mutate("preview") }.buttonStyle(.borderedProminent)
                            }
                            Button("Revise") {
                                outcome = goal.str("outcome")
                                let criterion = goal.rows("criteria").first ?? [:]
                                check = criterion.str("type","research"); query = criterion.str("query")
                                comparePassages = criterion["crossCheck"] as? Bool == true
                                file = (criterion["sourceIds"] as? [String])?.first ?? ""; editing = true
                            }.disabled(!goal.obj("brief").isEmpty || goal.rows("criteria").count != 1 || (goal.rows("criteria").first?["sourceIds"] as? [String] ?? []).count > 1 || goal.rows("criteria").first?["sourceKind"] != nil || goal.rows("criteria").first?["maxAgeSeconds"] != nil)
                            Button("Pause") { mutate("pause") }
                        }
                        Button("Stop",role:.destructive) { confirmStop = true }
                    }
                }
            }
            if GoalOptionReview.available(goal) {
                GoalOptionsView(c:c,goal:$goal).id([goal.str("goalId"),goal.str("revision"),goal.str("reviewToken")])
            }
            if !goal.obj("brief").isEmpty, !goal.rows("criteria").isEmpty {
                Panel {
                    Text("Reviewed requirement checks").font(.headline)
                    AdaptiveRows(rows: goal.rows("criteria")) { criterion in Text(verbatim: criterion.str("query")) }
                }
            }
            if goal.str("status") != "stale", !goal.rows("nodes").isEmpty {
                Panel {
                    Text("Proposed reads").font(.headline)
                    AdaptiveRows(rows:goal.rows("nodes")) { n in
                        Label(n.str("name")+" · "+String(n.int("bytes"))+" bytes · "+n.str("destination"),systemImage:"doc.text.magnifyingglass")
                    }
                }
            }
            ForEach(Array(goal.rows("results").enumerated()), id: \.offset) { index, row in
                let criteria = goal.rows("criteria")
                if goal.str("status") != "stale", criteria.indices.contains(index) {
                    let criterion = criteria[index]
                    Panel {
                        Text(verbatim:"Check \(index+1) · "+criterion.str("query")).font(.headline)
                        if criterion.int("after") > 0 { Text("Requires check \(criterion.int("after"))").font(.caption) }
                        Text(verbatim:row.str("status").capitalized+" · "+row.str("reason"))
                        AdaptiveRows(rows:row.rows("evidence")) { e in
                            Text(verbatim:e.str("name")+" · "+e.str("revision")+(e.int("line")>0 ? " · Line \(e.int("line"))" : "")).font(.caption.bold())
                            if !e.str("excerpt").isEmpty { Text(verbatim:e.str("excerpt")).font(.body.monospaced()).textSelection(.enabled) }
                        }
                        if row["waiting"] as? Bool != true && ["human","research"].contains(criterion.str("type")) && !["paused","cancelled"].contains(goal.str("status")) {
                            TextField("Reason for your decision",text:$decisionNote,axis:.vertical)
                            HStack {
                                ForEach(["satisfied","disproved"],id:\.self) { verdict in
                                    Button("Mark "+verdict) { mutate("decide",["criterionId":row.str("criterionId"),"reviewToken":goal.str("reviewToken"),"verdict":verdict,"reason":decisionNote]) }
                                }
                            }.disabled(decisionNote.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                        }
                    }
                }
            }
            Panel {
                Text("Goal report").font(.headline)
                Button("Preview report") { c.perform {
                    report = try await c.call("goal.report",["goalId":goal.str("goalId"),"expectedRevision":goal.str("revision")],task:true)
                } }
                Button("Preview design document") { c.perform {
                    report = try await c.call("goal.report",["goalId":goal.str("goalId"),"expectedRevision":goal.str("revision"),"format":"design"],task:true)
                } }
                if !report.isEmpty {
                    Text(verbatim:report.str("title")).bold()
                    AdaptiveRows(rows:report.rows("blocks")) { b in Text(verbatim:b.str("text")).textSelection(.enabled) }
                    Button("Create private document") { c.perform {
                        let created = try await c.call("document.create",["expectedRevision":"0","previewId":report.str("previewId"),
                                                                         "previewDigest":report.str("previewDigest")],task:true)
                        report = [:]
                        try await c.model.loadDocuments()
                        c.message = "Saved private document "+String(created.str("documentId").prefix(8))+" in this task."
                    } }.buttonStyle(.borderedProminent)
                }
            }.disabled(goal.str("status") == "stale")
            DisclosureGroup("Plan history") {
                AdaptiveRows(rows:goal.rows("history")) { event in
                    Text("Revision "+event.str("revision")+" · "+event.str("operation")+" · "+String((event["added"] as? [String])?.count ?? 0)+" added")
                }
            }
        }
        Color.clear.frame(height:0).onAppear { c.perform { try await load() } }
            .confirmationDialog("Stop this goal?",isPresented:$confirmStop) { Button("Stop goal",role:.destructive) { mutate("stop") } }
    }
}
