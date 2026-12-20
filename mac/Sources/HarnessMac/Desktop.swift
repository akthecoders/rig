import SwiftUI

private struct SectionName: View {
    let text:String
    init(_ text:String) { self.text = text }
    var body: some View {
        Text(text.uppercased()).tracking(1.7).font(.system(size:11,weight:.semibold))
            .foregroundStyle(.secondary).accessibilityAddTraits(.isHeader)
    }
}

struct Desktop: View {
    @Bindable var m: RigState
    let focus: Bool
    let registerGuide: Bool
    let enter: (Record,Bool)->Void
    let create: (String)->Void
    var body: some View {
        GeometryReader { size in
            let wide = size.size.width >= 1150
            HStack(alignment:.top,spacing:24) {
                if !focus { sidebar.frame(width:wide ? 242:199) }
                if m.selected {
                    WorkScreen(m:m,registerGuide:registerGuide).id(m.session).frame(maxWidth:.infinity)
                    if wide && !focus { activity.frame(width:214) }
                } else {
                    VStack(alignment:.leading,spacing:18) {
                        SectionName("Workspace")
                        Text("Choose your work").font(.largeTitle.bold())
                        Text("Open a task to return to its saved checkpoint and documents.").foregroundStyle(.secondary)
                        HStack {
                            Button("Start new work",systemImage:"plus") { create("local") }.buttonStyle(.borderedProminent)
                            Button("Manage projects",systemImage:"folder") { m.legacy = true }
                        }
                    }.frame(maxWidth:.infinity,alignment:.leading).padding(32)
                        .background(.background,in:RoundedRectangle(cornerRadius:23))
                        .padding(.top,12)
                }
            }
            .padding(.horizontal,wide ? 30:18)
        }
    }
    private var sidebar: some View {
        VStack(alignment:.leading,spacing:14) {
            HStack {
                SectionName("Workspace")
                Spacer()
                Button("New work",systemImage:"plus"){create("local")}.buttonStyle(.plain).labelStyle(.iconOnly)
            }
            Picker("Open work",selection:Binding(get:{m.inboxState},set:{ value in
                m.run { try await m.inbox(state:value) }
            })) {
                Text("All open work").tag("all")
                Text("Needs attention").tag("attention")
                Text("Unseen changes").tag("unreviewed")
            }.labelsHidden().accessibilityLabel("Open work").disabled(m.context.isEmpty)
            if m.hasResolutionView { ResolutionPanel(m:m) }
            if m.capabilities.contains("macTeamBoard.v1") { ManagedTeamPanel(m: m) }
            ScrollView {
                let items = m.assistantTasks
                LazyVStack(alignment:.leading,spacing:8) {
                    if items.isEmpty { Text("No matching tasks").foregroundStyle(.secondary) }
                    ForEach(items.indices,id:\.self) { index in
                        let item = items[index]
                        WorkChoice(item:item,active:item.str("projectId") == m.source && item.str("taskId") == m.work.str("taskId"),
                                   lab:m.isLabProject(item.str("projectId"))) { enter(item,false) }
                            .contextMenu {
                                Button("Open in New Window") {
                                    let same = m.selected && item.str("projectId") == m.source &&
                                        item.str("workItemId") == m.work.str("workItemId") && item.str("taskId") == m.work.str("taskId")
                                    TaskWindowController.present(TaskWindowTarget(item:item,session:same ? m.session : nil))
                                }
                            }
                    }
                }.padding(1)
            }
            Divider()
            Button("Manage projects",systemImage:"folder.badge.gearshape"){ m.legacy = true }
            Button("Refresh inbox",systemImage:"arrow.clockwise"){ m.run { try await m.inbox() } }
                .keyboardShortcut("r")
        }.buttonStyle(.plain).padding(.vertical,30)
    }
    private var activity: some View {
        ScrollView {
            TaskActivityContent(m:m).padding(.vertical,30)
        }
    }
}

private struct TaskActivityContent: View {
    let m: RigState
    var body: some View {
        VStack(alignment:.leading,spacing:19) {
            SectionName("Activity")
            if !m.simulation.isEmpty { entry("flask","Simulation",m.simulation.str("summary")) }
            entry("bookmark","Checkpoint "+m.checkpoint.str("checkpointRevision","0"),
                  m.dirtyNote ? "Editing privately" : m.draft.isEmpty ? "Current session":"Private draft saved")
            if !m.flow.isEmpty { entry("pencil.line","Workflow draft","Revision "+m.flow.str("revision")) }
            ForEach(Array(m.documents.enumerated()),id:\.offset) { _, doc in
                NavigationButton {
                    m.run { try await m.leave();try await m.readDocument(doc.str("documentId")) }
                } label:{ entry("doc.text",doc.str("title"),"Revision "+doc.str("revision")) }.buttonStyle(.plain)
            }
            Divider().padding(.vertical,6)
            SectionName("Sources")
            entry("folder",m.work.str("projectName"),m.isLab ? "Fictional lab":"Local project")
            if !m.lab.isEmpty {
                let rows = m.lab.rows("observations")
                ForEach(rows.indices,id:\.self) { i in
                    let row = rows[i]
                    let subject = row.str("id"), revision = row.str("revision")
                    entry("link",row.str("source").capitalized,subject == revision ? subject : subject+" · v"+revision)
                }
            }
            if !m.checkpoint.str("contextSummary").isEmpty {
                Text(verbatim:m.checkpoint.str("contextSummary")).textSelection(.enabled)
                    .font(.caption).foregroundStyle(.secondary)
            }
        }.frame(maxWidth:.infinity,alignment:.leading)
    }
    private func entry(_ icon:String,_ title:String,_ detail:String) -> some View {
        HStack(alignment:.top,spacing:13) {
            Image(systemName:icon).foregroundStyle(.tint).frame(width:16)
            VStack(alignment:.leading,spacing:5) {
                Text(title).fontWeight(.medium)
                Text(detail).font(.caption).foregroundStyle(.secondary)
            }
        }.accessibilityElement(children:.combine)
    }
}

struct WorkScreen: View {
    @Bindable var m: RigState
    let registerGuide: Bool
    private var tab: String {
        get { m.taskTab }
        nonmutating set { m.taskTab = newValue }
    }
    @Environment(\.colorScheme) private var scheme
    private var activeTabColor: Color { scheme == .dark ? Color(red:0.68,green:0.69,blue:1) : .rig }
    private var primary: String { m.relayTask ? (m.isFeature ? "Behavior" : "Incident") : "Checkpoint" }
    private var showCheckpoint: Bool { tab == "checkpoint" || (tab == "overview" && !m.relayTask) }
    var body: some View {
        ScrollView {
            VStack(spacing:20) {
                VStack(alignment:.leading,spacing:16) {
                    header
                    Text(m.work.str("title")).font(.system(size:30,weight:.bold)).tracking(-0.8)
                        .accessibilityAddTraits(.isHeader).textSelection(.enabled)
                    let objective = m.checkpoint.obj("checkpoint").str("objective")
                    let overview = tab == "overview" && m.relayTask && m.isFeature ? m.lab.str("summary",objective) : objective
                    if !overview.isEmpty && overview != m.work.str("title") {
                        Text(overview).font(.system(size:15)).textSelection(.enabled).foregroundStyle(.secondary)
                    }
                    ScrollView(.horizontal,showsIndicators:false) {
                        HStack(spacing:7) {
                            section("overview",primary,m.relayTask ? "slider.horizontal.3":"bookmark",
                                    target:m.relayTask ? (m.isIncident ? .signals : nil) : .checkpoint)
                            if m.relayTask { section("checkpoint","Checkpoint","bookmark",target:.checkpoint) }
                            section("documents","Documents","doc.text",target:.documents)
                            if m.relayTask { section("sources","Lab sources","link",target:.sources) }
                            section("files","Files","folder",target:.files)
                            if m.capabilities.contains("macGuide.v1") {
                                section("activity","Activity","clock",target:.activity)
                            }
                        }
                    }
                    Divider().padding(.top,-16)
                    if showCheckpoint { checkpoint }
                    else if tab == "documents" { documents }
                    else if tab == "sources" { LabDiscoveryPanel(m:m) }
                    else if tab == "files" { SourceFilesView(model:m,state:m.sourceFiles) }
                    else if tab == "activity" { TaskActivityContent(m:m) }
                    else if m.relayTask && m.isFeature { RetryPanel(m:m) }
                    else if m.relayTask && m.isIncident { IncidentPanel(m:m) }
                }.padding(26).frame(maxWidth:.infinity,alignment:.leading)
                    .background {
                        RoundedRectangle(cornerRadius:23).fill(.background)
                            .shadow(color:.black.opacity(0.07),radius:12,y:8)
                    }
                    .overlay(RoundedRectangle(cornerRadius:23).stroke(.secondary.opacity(0.18)))
                if !showCheckpoint { nextStep }
            }.frame(maxWidth:870).padding(.vertical,14).padding(.horizontal,6).frame(maxWidth:.infinity)
        }
    }
    private var header: some View {
        HStack(spacing:10) {
            WorkGlyph(kind:m.kind)
            Text(m.kind.capitalized).fontWeight(.semibold).foregroundStyle(.tint)
            Text([m.work.str("projectName"),m.work.str("reference")].filter{!$0.isEmpty}.joined(separator:" · "))
                .font(.caption.monospaced()).lineLimit(1).foregroundStyle(.secondary)
            Spacer()
            Menu {
                Button("New session") { m.run { try await m.open(m.work) } }
                if !m.sessions.isEmpty {
                    Section("Other sessions") {
                        ForEach(m.sessions,id:\.self) { id in
                            Button("Resume session \(id.prefix(8))"){m.run {try await m.open(m.work,resume:id)}}
                        }
                    }
                }
            } label: { Label("Sessions",systemImage:"clock.arrow.circlepath") }.fixedSize()
        }
    }
    private func section(_ id:String,_ name:String,_ icon:String,target:GuideTarget? = nil) -> some View {
        NavigationButton {
            if tab == "files" && id != tab && m.sourceFiles.hasPendingChanges {
                m.run { try await m.sourceFiles.flush(m); tab = id }
            } else { tab = id }
        } label:{
            Label(name,systemImage:icon).fontWeight(.semibold).padding(.vertical,12).padding(.horizontal,6)
                .foregroundStyle(tab == id ? activeTabColor : Color.secondary)
                .overlay(alignment:.bottom){ Rectangle().fill(activeTabColor).frame(height:2).opacity(tab == id ? 1:0) }
        }.buttonStyle(.plain).accessibilityAddTraits(tab == id ? .isSelected : [])
            // Register AppKit controls only while this window shows Guide.
            .guideControl(registerGuide ? target : nil,model:m,activate:{
                guard !m.busy, !m.dirtyNote, !m.dirtyFlow, !m.sourceFiles.hasPendingChanges else { return false }
                tab = id
                return true
            },verify:{ tab == id })
    }
    @ViewBuilder private var checkpoint: some View {
        HStack {
            Label("Checkpoint \(m.checkpoint.str("checkpointRevision","0"))",systemImage:"bookmark").font(.headline)
            Spacer()
            Text(m.dirtyNote ? "Unsaved changes" : m.draft.isEmpty ? "Private" : "Draft saved locally").foregroundStyle(.secondary)
        }
        if m.noteChoices.isEmpty { CheckpointEditor(m:m) }
        else { chooseNote }
        if !m.checkpoint.str("contextSummary").isEmpty {
            Divider()
            Text(verbatim:m.checkpoint.str("contextSummary")).textSelection(.enabled)
        }
        if let token = m.checkpoint["reviewToken"] as? String, m.checkpoint["unreviewed"] as? Bool == true {
            Button("Mark updates seen") { m.run { try await m.markUpdatesSeen(token) } }
                .disabled(m.dirtyNote || !m.conflict.isEmpty)
        }
    }
    @ViewBuilder private var documents: some View {
        SectionName("Design documents")
        ForEach(Array(m.documents.enumerated()),id:\.offset) { _, doc in
            NavigationButton {
                m.run { try await m.flush();try await m.readDocument(doc.str("documentId")) }
            } label: {
                Text("\(doc.str("title"))    ·    Revision \(doc.str("revision"))")
            }
        }
        HStack {
            TextField("New document title",text:$m.pendingTitle)
            Button("Create document") {
                m.run { try await m.newDocument(["title":m.pendingTitle]);m.pendingTitle = "" }
            }.disabled(m.pendingTitle.isEmpty)
        }
    }
    private var nextStep: some View {
        VStack(alignment:.leading,spacing:10) {
            if !m.noteChoices.isEmpty {
                chooseNote
            } else if !m.conflict.isEmpty {
                Button("Review checkpoint conflict") { tab = "checkpoint" }
            } else {
                HStack(spacing:12) {
                    Image(systemName:"pencil").foregroundStyle(.tint)
                    TextField("Write the next step…",text:Binding(get:{m.notes["nextStep"] ?? ""},set:{
                        m.notes["nextStep"] = $0;m.edited(note:true)
                    }),axis:.vertical).textFieldStyle(.plain).lineLimit(1...4)
                        .accessibilityLabel("Private next step")
                    Button { m.run { try await m.saveNote() } } label:{
                        Image(systemName:"arrow.up").fontWeight(.bold).frame(width:26,height:27)
                    }.accessibilityLabel("Save checkpoint").help("Save checkpoint")
                        .buttonStyle(.borderedProminent).keyboardShortcut("s")
                        .disabled(!m.dirtyNote && m.draft.isEmpty)
                }.padding(13).background(.background.opacity(0.86),in:RoundedRectangle(cornerRadius:17))
            }
            HStack {
                Text("Private checkpoint · "+m.work.str("projectName"))
                Spacer()
                Text(m.dirtyNote ? "Editing" : m.draft.isEmpty ? "Local session":"Draft saved locally")
            }.font(.caption).foregroundStyle(.secondary).padding(.horizontal,8)
        }.padding(.horizontal,12)
    }
    private var chooseNote: some View {
        VStack(alignment:.leading,spacing:8) {
            Text("Choose a private checkpoint draft").font(.headline)
            ForEach(m.noteChoices.map { ($0.str("draftId"),$0) },id:\.0) { id,note in
                Button("Draft \(id.prefix(8)) · revision \(note.str("revision")) · base \(note.str("baseRevision"))") {
                    m.run { try await m.chooseNote(note) }
                }
                let next = note.obj("body").str("nextStep")
                if !next.isEmpty { Text(next).lineLimit(2).foregroundStyle(.secondary) }
            }
        }
    }
}
