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

struct AdaptiveGoalsView: View {
    let c: AdaptiveClient
    @State private var saved = [Record]()
    @State private var goal: Record = [:]
    @State private var files = [Record]()
    @State private var outcome = ""
    @State private var check = "research"
    @State private var query = ""
    @State private var file = ""
    @State private var decisionNote = ""
    @State private var editing = false
    @State private var confirmStop = false
    @State private var report: Record = [:]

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
    private var custom: Record {
        var criterion: Record = ["type":check,"query":query.isEmpty ? outcome : query]
        if !file.isEmpty { criterion["sourceIds"] = [file] }
        return ["outcome":outcome,"criteria":[criterion]]
    }
    var body: some View {
        HStack {
            Menu("Saved goals") {
                AdaptiveRows(rows:saved) { g in
                    Button(g.str("outcome")+" · "+g.str("status")) {
                        c.perform { goal = try await c.call("goal.get",["goalId":g.str("goalId")],task:true); editing = false; decisionNote = ""; report = [:] }
                    }
                }
            }.disabled(saved.isEmpty)
            Button("New goal",systemImage:"plus") { goal = [:]; outcome = ""; query = ""; check = "research"; file = ""; editing = false; report = [:] }
            Spacer()
            Button("Refresh",systemImage:"arrow.clockwise") { c.perform { try await load() } }
        }
        if goal.isEmpty || editing {
            Panel {
                Text(editing ? "Revise outcome and criteria" : "What outcome do you need?").font(.headline)
                TextField("Desired outcome",text:$outcome,axis:.vertical).lineLimit(2...6)
                Picker("Criterion",selection:$check) {
                    Text("Find evidence for review").tag("research"); Text("Contains exact text").tag("contains")
                    Text("Excludes exact text").tag("absent"); Text("Human decision").tag("human")
                }
                TextField("Text or review question",text:$query)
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
                        if status == "paused" { Button("Resume") { mutate("resume") } }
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
                                file = (criterion["sourceIds"] as? [String])?.first ?? ""; editing = true
                            }.disabled(goal.rows("criteria").count != 1 || (goal.rows("criteria").first?["sourceIds"] as? [String] ?? []).count > 1 || goal.rows("criteria").first?["sourceKind"] != nil || goal.rows("criteria").first?["maxAgeSeconds"] != nil)
                            Button("Pause") { mutate("pause") }
                        }
                        Button("Stop",role:.destructive) { confirmStop = true }
                    }
                }
            }
            if !goal.rows("nodes").isEmpty {
                Panel {
                    Text("Proposed reads").font(.headline)
                    AdaptiveRows(rows:goal.rows("nodes")) { n in
                        Label(n.str("name")+" · "+String(n.int("bytes"))+" bytes · "+n.str("destination"),systemImage:"doc.text.magnifyingglass")
                    }
                }
            }
            AdaptiveRows(rows:goal.rows("results")) { row in
                Panel {
                    let index = goal.rows("results").firstIndex { $0.str("criterionId") == row.str("criterionId") } ?? 0
                    let criterion = goal.rows("criteria")[index]
                    Text(verbatim:criterion.str("query")).font(.headline)
                    Text(verbatim:row.str("status").capitalized+" · "+row.str("reason"))
                    AdaptiveRows(rows:row.rows("evidence")) { e in
                        Text(verbatim:e.str("name")+" · "+e.str("revision")+(e.int("line")>0 ? " · Line \(e.int("line"))" : "")).font(.caption.bold())
                        if !e.str("excerpt").isEmpty { Text(verbatim:e.str("excerpt")).font(.body.monospaced()).textSelection(.enabled) }
                    }
                    if ["human","research"].contains(criterion.str("type")) && !["paused","cancelled"].contains(goal.str("status")) {
                        TextField("Reason for your decision",text:$decisionNote,axis:.vertical)
                        HStack {
                            ForEach(["satisfied","disproved"],id:\.self) { verdict in
                                Button("Mark "+verdict) { mutate("decide",["criterionId":row.str("criterionId"),"reviewToken":goal.str("reviewToken"),"verdict":verdict,"reason":decisionNote]) }
                            }
                        }.disabled(decisionNote.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                    }
                }
            }
            Panel {
                Text("Goal report").font(.headline)
                Button("Preview report") { c.perform {
                    report = try await c.call("goal.report",["goalId":goal.str("goalId"),"expectedRevision":goal.str("revision")],task:true)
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
            }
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
