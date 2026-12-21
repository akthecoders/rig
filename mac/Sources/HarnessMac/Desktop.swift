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

private struct IncidentIntake: View {
    private struct Observation: Identifiable {
        let id, transition, reportedAt: String
        let receivedAt: Date

        init?(_ row: Record) {
            let fileId = row.str("fileId"), transition = row.str("transition"), reportedAt = row.str("reportedAt")
            guard !fileId.isEmpty, !transition.isEmpty, !reportedAt.isEmpty,
                  let receivedAt = row["receivedAt"] as? Int, receivedAt >= 0 else { return nil }
            id = fileId
            self.transition = transition
            self.reportedAt = reportedAt
            self.receivedAt = Date(timeIntervalSince1970: Double(receivedAt) / 1000)
        }
    }

    private let model: RigState
    private let scope: IncidentEvidenceScope
    @State private var refresh: UUID?
    @State private var status = ""
    @State private var expired: String?
    private let investigation: IncidentInvestigationSnapshot?
    private let invalidInvestigation: Bool
    private let summary: String
    private let assessment: Record
    private let hasDiagnosis: Bool
    private let gaps: [String]
    private let observations: [Observation]
    private let total: Int

    @MainActor init?(_ model: RigState) {
        let checkpoint = model.checkpoint
        let incoming = checkpoint.obj("incoming")
        guard let scope = IncidentEvidenceScope(model),
              let session = checkpoint.rows("sessions").first(where:{ $0.str("sessionId") == scope.session }),
              session["incomingAssignment"] as? Bool == true else { return nil }
        self.model = model
        self.scope = scope
        let snapshot = incoming["investigation"] == nil ? nil : IncidentInvestigationSnapshot(incoming.obj("investigation"))
        investigation = snapshot
        invalidInvestigation = incoming["investigation"] != nil && snapshot == nil
        let history = incoming.obj("providerHistory")
        assessment = history.obj("assessment")
        summary = incoming.str("summary")
        hasDiagnosis = session["hasResearch"] as? Bool == true
        gaps = incoming["gaps"] as? [String] ?? []
        observations = history.rows("observations").compactMap(Observation.init)
        total = history.int("total")
    }

    private func refreshEvidence() {
        guard refresh == nil, !model.busy, model.guide.foreground, scope == IncidentEvidenceScope(model) else { return }
        let request = UUID()
        refresh = request
        status = ""
        Task { @MainActor in
            let result = await scope.refresh(model,admit:{ refresh == request && model.guide.foreground })
            guard refresh == request else { return }
            refresh = nil
            if scope == IncidentEvidenceScope(model) { status = result }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack {
                Text("Incident intake").font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                if refresh != nil { ProgressView().controlSize(.small) }
                Button("Refresh evidence",systemImage:"arrow.clockwise",action:refreshEvidence)
                    .disabled(refresh != nil || model.busy)
                    .help("Review saved reports in this private session. Rig contacts no providers.")
                    .accessibilityIdentifier("rig.incident.refresh")
            }
            if !status.isEmpty {
                Text(verbatim:status).font(.callout).foregroundStyle(.secondary).accessibilityAddTraits(.updatesFrequently)
            }
            if invalidInvestigation {
                Text("Could not verify the incident timeline. Refresh evidence to check the saved reports.").foregroundStyle(.orange)
            } else if let investigation, expired == investigation.id || investigation.isExpired() {
                Text("Freshness labels expired. Refresh evidence to reassess the reports saved in this session.")
                    .foregroundStyle(.orange).accessibilityAddTraits(.updatesFrequently)
            } else {
                if let investigation {
                    IncidentReview(snapshot:investigation,model:model).id(investigation.id)
                }
                if investigation?.status != .unavailable { received }
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
            .privacySensitive().accessibilityIdentifier("rig.incident.intake")
            .onChange(of:scope) { _,_ in refresh = nil; status = ""; expired = nil }
            .onDisappear { refresh = nil }
            .task(id:investigation?.id) {
                guard let investigation, let deadline = investigation.expiry else { return }
                let delay = deadline.timeIntervalSinceNow
                if delay > 0 {
                    do { try await Task.sleep(for:.seconds(delay)) } catch { return }
                }
                if !Task.isCancelled { expired = investigation.id }
            }
    }

    @ViewBuilder private var received:some View {
            if !summary.isEmpty, summary != investigation?.summary {
                if hasDiagnosis { Text("Initial diagnosis").font(.headline) }
                Text(verbatim: summary).textSelection(.enabled)
                Text("Prepared from incoming records · Review required").font(.caption).foregroundStyle(.secondary)
            } else if investigation == nil, refresh == nil, status.isEmpty, observations.isEmpty {
                Text("Refresh evidence to review saved reports.").foregroundStyle(.secondary)
            }
            if !gaps.isEmpty {
                DisclosureGroup("Evidence gaps · \(gaps.count)") {
                    VStack(alignment: .leading, spacing: 5) {
                        ForEach(gaps.indices, id: \.self) { index in Text(verbatim: gaps[index]) }
                    }.textSelection(.enabled).padding(.vertical, 4)
                }
            }
            if !assessment.isEmpty {
                Text("Assessment of saved provider reports").font(.headline)
                Text(verbatim: assessment.str("summary")).textSelection(.enabled)
                let telemetry = assessment.obj("telemetry")
                if let trends = IncidentTrendSnapshot(telemetry) {
                    IncidentTrends(data:trends,scope:scope).id(trends).id(scope)
                } else if !telemetry.rows("trends").isEmpty {
                    Text("The received measurements could not be charted. Review the telemetry timeline.").font(.callout)
                }
                let timeline = telemetry.rows("timeline")
                if !timeline.isEmpty {
                    DisclosureGroup("Telemetry timeline") {
                        AdaptiveRows(rows:timeline) { row in
                            Text(verbatim:[row.str("at"),row.str("kind"),row.str("freshness"),row.str("summary")].joined(separator:" · "))
                                .font(.callout).textSelection(.enabled)
                        }
                    }
                }
                Text(verbatim: "Handoff · " + assessment.str("handoff")).textSelection(.enabled)
                ForEach(assessment["gaps"] as? [String] ?? [], id: \.self) { Text(verbatim: $0).font(.caption) }
            }
            if !observations.isEmpty {
                DisclosureGroup("Provider reports · \(total)") {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Newest receipt first. A later receipt can describe an earlier event.")
                        if observations.count < total { Text("Showing \(observations.count) of \(total) reports.") }
                        ForEach(observations) { item in
                            VStack(alignment: .leading, spacing: 3) {
                                Text(verbatim: item.transition).fontWeight(.semibold)
                                Text(verbatim: "Reported \(item.reportedAt)")
                                Text(verbatim: "Received \(item.receivedAt.formatted(.iso8601))")
                            }.accessibilityElement(children: .combine)
                        }
                    }.font(.callout).textSelection(.enabled).padding(.vertical, 4)
                }.accessibilityIdentifier("rig.incident.providerHistory")
            }
    }
}

struct TaskSuggestionSnapshot: Equatable {
    struct Hint: Equatable {
        let revision, suggestion, reason, nextStepId: String
        let expiry: Date

        init?(_ data: Record, scope: PersonalPresentationScope, now: Date) {
            guard data.int("version") == 1, data.str("taskRevision") == scope.taskRevision,
                  !data.str("preferenceRevision").isEmpty, !data.str("suggestion").isEmpty, !data.str("reason").isEmpty,
                  let milliseconds = data["expiresAt"] as? Double, milliseconds.isFinite else { return nil }
            expiry = Date(timeIntervalSince1970: milliseconds / 1000)
            guard expiry > now else { return nil }
            revision = data.str("preferenceRevision")
            suggestion = data.str("suggestion")
            reason = data.str("reason")
            nextStepId = data.str("nextStepId")
        }
    }

    let scope: PersonalPresentationScope
    let evidence, nextStep: Hint?
    let expirations: [Date]

    @MainActor init?(_ model: RigState, now: Date = .now) {
        let checkpoint = model.checkpoint
        guard let scope = PersonalPresentationScope(model), !scope.workItem.isEmpty, !scope.task.isEmpty, !scope.taskRevision.isEmpty,
              checkpoint.str("workItemId") == scope.workItem, checkpoint.str("taskId") == scope.task,
              checkpoint.str("taskRevision") == scope.taskRevision else { return nil }
        self.scope = scope
        evidence = Hint(checkpoint.obj("evidenceSuggestion"),scope:scope,now:now)
        let next = checkpoint.obj("nextStepSuggestion")
        nextStep = next.str("sessionId") == scope.session ? Hint(next,scope:scope,now:now) : nil
        expirations = [evidence?.expiry,nextStep?.expiry].compactMap { $0 }.sorted()
        guard !expirations.isEmpty else { return nil }
    }
}

private struct TaskSuggestions: View {
    let model: RigState
    let hints: TaskSuggestionSnapshot

    var body: some View {
        TimelineView(.explicit([Date.now] + hints.expirations)) { timeline in
            if PersonalPresentationScope(model) == hints.scope, model.sourceFiles.presentation.hintsVerified(model),
               let preference = model.sourceFiles.presentation.current(model) {
                VStack(alignment:.leading,spacing:12) {
                    if let hint = hints.evidence, preference.learning, preference.revision == hint.revision, timeline.date < hint.expiry {
                        description("Private evidence suggestion",hint)
                            .accessibilityIdentifier("rig.checkpoint.evidenceSuggestion")
                    }
                    if let hint = hints.nextStep, preference.nextStepLearning, preference.revision == hint.revision, timeline.date < hint.expiry {
                        description("Suggested next step",hint)
                            .accessibilityIdentifier("rig.checkpoint.nextStepSuggestion")
                        if !hint.nextStepId.isEmpty {
                            Button("Dismiss this suggestion for 30 days") {
                                model.run {
                                    try await model.sourceFiles.presentation.dismissNextStep(model,scope:hints.scope,hint:hint)
                                }
                            }.help("Hide this next-step pattern in this private project.")
                                .disabled(model.runningAction).accessibilityIdentifier("rig.checkpoint.dismissNextStep")
                        }
                    }
                }.privacySensitive()
            }
        }
    }

    private func description(_ title: String,_ hint: TaskSuggestionSnapshot.Hint) -> some View {
        VStack(alignment:.leading,spacing:5) {
            Text(title).font(.headline).accessibilityAddTraits(.isHeader)
            Text(verbatim:hint.suggestion)
            Text(verbatim:hint.reason).font(.caption).foregroundStyle(.secondary)
        }
    }
}

private struct RelatedTaskSheet: View {
    @Bindable var m: RigState
    let scope: RelatedTaskScope
    @Environment(\.dismiss) private var dismiss
    @State private var host = AdaptiveWindowReference()
    @State private var generation = UUID()
    @State private var objective = ""
    @State private var attempted = false
    @State private var submitted = false

    private func create() {
        let token = generation, text = objective
        guard !submitted, !m.busy, scope == RelatedTaskScope(m) else { return }
        attempted = true
        m.run {
            try await m.addRelatedTask(scope,objective:text,admit:{
                guard generation == token, text == objective, NSApp.isActive,
                      let window = host.window, window.isKeyWindow, window.isVisible,
                      window.occlusionState.contains(.visible), window.attachedSheet == nil else {
                    throw CancellationError()
                }
            },submitting:{ submitted = true })
        }
    }

    var body: some View {
        VStack(alignment:.leading,spacing:14) {
            Text("Add related task").font(.title2.bold())
            Text(verbatim:scope.name + " · " + scope.title).font(.headline)
            Text("Create a separate task under this work item. Rig saves pending drafts in the original session. The new task starts without copies of your drafts or documents. No checkout files change.")
                .foregroundStyle(.secondary)
            TextField("New task objective",text:$objective,axis:.vertical)
                .lineLimit(3...7).textFieldStyle(.roundedBorder)
                .disabled(m.busy || submitted)
            if submitted && !m.busy {
                Text("A request was sent. Refresh the task list and check for the new task before creating another one.")
            } else if !submitted && scope != RelatedTaskScope(m) {
                Text("The task changed. Close and review the current task first.")
            } else if objective.unicodeScalars.count > 2000 {
                Text("Keep the objective to 2,000 characters or fewer.")
            }
            if attempted && !m.notice.isEmpty { Text(verbatim:m.notice).foregroundStyle(.secondary) }
            HStack {
                Button(submitted ? "Close" : "Cancel",role:.cancel) { dismiss() }
                    .disabled(m.runningAction)
                Spacer()
                if m.runningAction { ProgressView().controlSize(.small) }
                Button("Create and open task",action:create)
                    .buttonStyle(.borderedProminent)
                    .disabled(m.busy || submitted || scope != RelatedTaskScope(m) ||
                              objective.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty ||
                              objective.unicodeScalars.count > 2000)
                    .accessibilityIdentifier("rig.task.addRelated")
            }
        }
        .padding(24).frame(width:480)
        .interactiveDismissDisabled(m.runningAction)
        .background(PrivateWindow(onWindow:{ host.window = $0 },onDeactivate:{ generation = UUID() }).accessibilityHidden(true))
        .onDisappear { generation = UUID() }
    }
}

struct WorkScreen: View {
    @Bindable var m: RigState
    let registerGuide: Bool
    @State private var related: RelatedTaskScope?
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
                    Text(m.work.taskDisplayTitle).font(.system(size:30,weight:.bold)).tracking(-0.8)
                        .accessibilityAddTraits(.isHeader).textSelection(.enabled)
                    let objective = m.checkpoint.obj("checkpoint").str("objective")
                    let overview = tab == "overview" && m.relayTask && m.isFeature ? m.lab.str("summary",objective) : objective
                    if !overview.isEmpty && overview != m.work.str("title") {
                        Text(overview).font(.system(size:15)).textSelection(.enabled).foregroundStyle(.secondary)
                    }
                    if let scope = RelatedTaskScope(m) {
                        Button("Add related task",systemImage:"plus") {
                            guard scope == RelatedTaskScope(m), m.guide.foreground, !m.busy else { return }
                            guard m.pendingTitle.isEmpty, m.question.isEmpty, !m.pendingDiscussion,
                                  m.webGuide.attachmentID == nil else {
                                m.notice = "Finish unsent messages or titles and close the attached browser first."
                                return
                            }
                            related = scope
                        }.disabled(m.busy)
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
        .sheet(item:$related) { scope in RelatedTaskSheet(m:m,scope:scope) }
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
        let presentation = m.sourceFiles.presentation
        let request = presentation.checkpointRequest(m)
        if let intake = IncidentIntake(m) {
            intake
            Divider()
        }
        if let hints = TaskSuggestionSnapshot(m) { TaskSuggestions(model:m,hints:hints) }
        HStack {
            Label("Checkpoint \(m.checkpoint.str("checkpointRevision","0"))",systemImage:"bookmark").font(.headline)
            Spacer()
            Text(m.dirtyNote ? "Unsaved changes" : m.draft.isEmpty ? "Private" : "Draft saved locally").foregroundStyle(.secondary)
        }.task(id:request) {
            guard let request else { return }
            while await presentation.refreshCheckpoint(m,request:request) {
                do { try await Task.sleep(for:.seconds(45)) } catch { return }
            }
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
