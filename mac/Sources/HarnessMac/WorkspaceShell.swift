import SwiftUI
import AppKit

// Keep the navigation surface local to this window. Changing scope filters
// choices only. Only selectTask/open can replace a task's daemon session.
private struct NavigationReview: Equatable {
    enum Source: String { case settings = "Settings", assistant = "Assistant" }
    let id: UUID
    let source: Source
    let target: GuideTarget
    let scope: GuideScope
    let projectSelection: String
    let taskTab: String
    let attachment: UUID?
    let page: WebGuidePage?
    let deadline: ContinuousClock.Instant
}

private struct SwitchContext: Equatable {
    let profile, context, project, session, tab: String
    let task: GuideScope?
    let attachment: UUID?
    let page: WebGuidePage?
    let home: Bool
}

private struct SwitchTab: Identifiable {
    let id, title: String
    let target: GuideTarget?
}

private struct AdaptiveSheet: Identifiable {
    let id = UUID()
    let client: AdaptiveClient
    var voiceProposal: VoiceCodeProposal? = nil
}

struct RigWorkspace: View {
    @State private var m: RigState
    @State private var voiceWork: VoiceWorkspaceSession
    @State private var commands: PrivateCommandSession
    @State private var home: Bool
    @State private var focus = false
    @State private var dark = true
    @State private var creationKind = "local"
    @State private var paused = false
    @State private var layout: AssistantLayout = .adaptive
    @State private var companion = false
    @State private var preferred = ""
    @State private var bootstrapped = false
    @State private var guiding = false
    @State private var importedTeaching: WebGuideImportScope?
    @State private var beginSiteJourney = false
    @State private var engineeringJourney = false
    @State private var adaptiveSheet: AdaptiveSheet?
    private var adaptive: AdaptiveClient? { adaptiveSheet?.client }
    @State private var adaptiveHost = AdaptiveWindowReference()
    @State private var settings = false
    @State private var settingsSection: String?
    @State private var teamConnection: TeamConnectionScope?
    @State private var knowledge:KnowledgeSession?
    @State private var navigationReview: NavigationReview?
    @State private var switchContext: SwitchContext?
    @State private var displayedSwitch: WorkspaceSwitch?
    @State private var displayedProjectID: String?
    @State private var switchChoice = ""
    @State private var focusRequest: UUID?
    @FocusState private var search: Bool
    @Environment(\.accessibilityReduceMotion) private var reduced
    @Environment(\.scenePhase) private var phase
    private let launchTarget: TaskWindowTarget?
    private var canGuide: Bool { !home && GuideScope(model:m) != nil }
    private var canAttachFixture: Bool { canGuide && m.capabilities.contains("macWebGuide.v1") }
    private var connectionAvailable: Bool {
        !voiceWork.presented && !commands.presented && !guiding && !settings && adaptive == nil &&
            importedTeaching == nil && navigationReview == nil && switchContext == nil
    }
    private var switchInTask: Bool { canGuide && companion && (m.activeProject.isEmpty || m.activeProject == m.source) }

    private var currentSwitchContext: SwitchContext {
        SwitchContext(profile: m.profileID, context: m.context, project: m.activeProject, session: m.session,
                      tab: m.taskTab, task: GuideScope(model: m), attachment: m.webGuide.attachmentID,
                      page: m.webGuide.presentedPage, home: home)
    }

    private func dismissSwitch() {
        switchContext = nil
        displayedSwitch = nil
        displayedProjectID = nil
        switchChoice = ""
        m.workspaceSwitch = nil
        m.switchProjectID = nil
    }

    private func dismissNavigation() {
        dismissSwitch()
        navigationReview = nil
        m.navigationProposal = nil
    }

    private func openVoiceWork() {
        guard knowledge == nil, importedTeaching == nil, !commands.presented, !voiceWork.presented,
              adaptive == nil, !settings, m.webGuide.attachmentID == nil else { return }
        dismissNavigation()
        voiceWork.present()
    }

    private func openCommands() {
        guard knowledge == nil, importedTeaching == nil, !voiceWork.presented, !commands.presented, !settings,
              adaptive == nil, m.webGuide.attachmentID == nil else { return }
        dismissNavigation()
        commands.present()
    }

    private func applyVoiceView(_ outcome: Record) {
        if let request = outcome["verifiedPanel"] as? CommandPanelRequest {
            guard outcome.count == 1, phase == .active,
                  !voiceWork.presented, !commands.presented, m.workVoice.idle,
                  !m.workVoice.microphoneOn, !m.workVoice.conversing,
                  adaptive == nil, knowledge == nil, teamConnection == nil,
                  importedTeaching == nil, !settings, !engineeringJourney, !m.legacy, !m.making,
                  m.choiceTask.isEmpty, m.proposed.isEmpty, navigationReview == nil,
                  m.navigationProposal == nil, m.workspaceSwitch == nil,
                  let host = adaptiveHost.window, request.window == ObjectIdentifier(host),
                  NSApp.keyWindow === host, host.attachedSheet == nil,
                  adaptiveSelection == request.selection,
                  request == CommandPanelRequest(request.page,model:m,workspace:!home) else {
                m.notice = "The workspace changed. Request the panel again."
                return
            }
            if request.page == .knowledge || request.page == .discovery {
                // Both command sessions revoke Guide on entry. Close its idle
                // bar only after verifying this handoff, before the sheet gate.
                guiding = false
                openKnowledge(tools:request.page == .discovery)
                if knowledge == nil { m.notice = "The panel is unavailable. Return to the private workspace and try again." }
                return
            }
            if let section = request.page.settingsSection {
                settingsSection = section
                openSettings()
                return
            }
            if request.page == .journey {
                m.voice.cancel()
                m.guide.revoke()
                engineeringJourney = true
                return
            }
            if request.page == .teaching || request.page == .siteJourney {
                guard let scope = WebGuideImportScope(model:m) else {
                    m.notice = "Open a private task before teaching a browser procedure."
                    return
                }
                openTeaching(scope,site:request.page == .siteJourney)
                return
            }
            guard let page = request.page.adaptive else { return }
            m.voice.cancel()
            m.guide.revoke()
            adaptiveSheet = AdaptiveSheet(client:AdaptiveClient(m,project:request.selection.project,
                                                                work:request.selection.work,initial:page,host:host,
                                                                guidance:voiceWork.takePanelGuidance(for:request)))
            return
        }
        if let desired = outcome["focusMode"] as? Bool, !home, m.selected, m.body.isEmpty {
            focus = desired
            voiceWork.screen.taskFocus = desired
        }
        if outcome["home"] as? Bool == true { home = true; companion = false }
        else if outcome["workspace"] as? Bool == true { showWorkspace() }
    }

    private func askRig() {
        guard importedTeaching == nil, !commands.presented else { return }
        if voiceWork.presented { voiceWork.end(close: true) }
        guard m.body.isEmpty else { m.notice = "Finish the document review and return to the workspace to use Ask Rig."; return }
        guard !m.context.isEmpty else { m.notice = "Refresh the inbox to connect Ask Rig to this workspace."; return }
        guard !m.runningAction else { m.notice = "A request is in progress. Choose Ask Rig when it finishes."; return }
        if !home { companion = true }
        focusRequest = UUID()
    }

    private func escapeWorkspace() -> Bool {
        if commands.presented { commands.close(restoreFocus:true); return true }
        if importedTeaching != nil { importedTeaching = nil; return true }
        if voiceWork.presented { voiceWork.end(close: true, restoreFocus:true); return true }
        if !m.voice.idle || m.voice.conversing || !m.guide.voice.idle {
            m.voice.cancel()
            m.guide.revoke()
            dismissNavigation()
            return true
        }
        if navigationReview != nil || m.workspaceSwitch != nil { dismissNavigation(); return true }
        if m.guide.grant != nil || m.guide.highlighted != nil { m.guide.revoke(); return true }
        return false
    }

    private var orderedTabs: [SwitchTab] {
        if m.webGuide.attachmentID != nil {
            return WebGuideRoute.allCases.map { SwitchTab(id: $0.rawValue, title: $0.label, target: GuideTarget(rawValue: "attached." + $0.rawValue)) }
        }
        var tabs = [SwitchTab(id: "overview", title: m.relayTask ? (m.isFeature ? "Behavior" : "Incident") : "Checkpoint",
                              target: m.relayTask ? (m.isIncident ? .signals : nil) : .checkpoint)]
        if m.relayTask { tabs.append(SwitchTab(id: "checkpoint", title: "Checkpoint", target: .checkpoint)) }
        tabs.append(SwitchTab(id: "documents", title: "Documents", target: .documents))
        if m.relayTask { tabs.append(SwitchTab(id: "sources", title: "Lab sources", target: .sources)) }
        tabs.append(SwitchTab(id: "files", title: "Files", target: .files))
        tabs.append(SwitchTab(id: "activity", title: "Activity", target: .activity))
        return tabs
    }

    private var selectedTab: String? {
        m.webGuide.attachmentID == nil ? m.taskTab : m.webGuide.presentedPage?.route.rawValue
    }

    private func visibleTab(_ tab: SwitchTab) -> Bool {
        guard let target = tab.target, m.guide.canReview(target) else { return false }
        if let route = target.webRoute { return canAttachFixture && m.webGuide.isVisible(route) }
        return true
    }

    private func proposeTab(_ tab: SwitchTab) {
        guard let scope = GuideScope(model: m), let target = tab.target, switchInTask, !m.busy,
              m.workspaceSwitch != nil, switchContext == currentSwitchContext,
              m.guide.foreground, tab.id != selectedTab, visibleTab(tab) else {
            dismissSwitch()
            m.notice = "The visible tabs changed. Ask again in this task window."
            return
        }
        dismissSwitch()
        m.navigationProposal = AssistantNavigationProposal(id: UUID(), target: target, scope: scope, page: m.webGuide.presentedPage)
    }

    private func presentSwitch(_ request: WorkspaceSwitch) {
        guard m.workspaceSwitch == request else { return }
        if switchContext != nil, displayedSwitch == request, displayedProjectID == m.switchProjectID { return }
        guard m.switchPage == m.webGuide.presentedPage, m.webGuide.attachmentID == nil || m.switchPage != nil,
              m.guide.foreground, !settings, phase == .active, !m.context.isEmpty else {
            dismissSwitch()
            m.notice = "Return to the connected workspace window and ask again."
            return
        }
        m.voice.cancel()
        m.guide.revoke()
        navigationReview = nil
        m.navigationProposal = nil
        switchContext = currentSwitchContext
        displayedSwitch = request
        displayedProjectID = m.switchProjectID
        switchChoice = request == .project ? m.switchProjectID ?? "" : ""
        if request == .project && switchChoice.isEmpty {
            let current = m.activeProject.isEmpty ? m.source : m.activeProject
            let others = availableProjects.filter { $0.str("id") != current }
            if others.count == 1 { switchChoice = others[0].str("id") }
        }
        guard switchInTask, request == .nextTab || request == .previousTab else { return }
        let tabs = orderedTabs
        if let index = tabs.firstIndex(where: { $0.id == selectedTab }), tabs.count > 1 {
            let step = request == .nextTab ? 1 : -1
            for distance in 1..<tabs.count {
                let candidate = tabs[(index + step * distance + tabs.count) % tabs.count]
                if visibleTab(candidate) { proposeTab(candidate); return }
            }
        }
    }

    private var availableProjects: [Record] {
        m.projects.filter { $0["available"] as? Bool == true && $0["detached"] as? Bool != true }
    }

    private func openProject(_ project: Record, reviewed: Bool, enterWorkspace:Bool = true) {
        let id = project.str("id"), prior = currentSwitchContext
        guard !id.isEmpty, !m.busy, !reviewed || (switchContext == prior && m.workspaceSwitch == .project) else { return }
        func current() -> Bool {
            prior == currentSwitchContext && m.guide.foreground &&
                (!reviewed || (m.workspaceSwitch == .project && switchContext == prior && switchChoice == id &&
                               displayedProjectID == m.switchProjectID && (displayedProjectID == nil || displayedProjectID == id)))
        }
        m.run {
            guard current() else { return }
            if !m.pendingTitle.isEmpty || !m.question.isEmpty {
                m.notice = "Finish the unsent title or Assistant message before opening another project."
                return
            }
            try await m.leave()
            guard current() else { return }
            let fresh: Record
            do { fresh = try await m.rpc("project.get", project: id) }
            catch { m.notice = "Could not verify the selected project. Refresh the project list and try again."; return }
            guard current() else { return }
            guard fresh.str("id") == id, fresh.str("name") == project.str("name"),
                  fresh.str("authority") == project.str("authority"), fresh.str("checkoutGeneration") == project.str("checkoutGeneration"),
                  fresh.str("grantRevision") == project.str("grantRevision"), fresh.str("localRevision") == project.str("localRevision"),
                  fresh["available"] as? Bool == true, fresh["detached"] as? Bool != true,
                  fresh["lab"] as? Bool != true || fresh["enabled"] as? Bool == true else {
                dismissSwitch()
                m.notice = "The selected project changed. Refresh the project list and choose it again."
                return
            }
            guard !m.dirtyNote, !m.dirtyFlow, !m.sourceFiles.hasPendingChanges, !m.pendingDiscussion,
                  m.pendingTitle.isEmpty, m.question.isEmpty else {
                m.notice = "Save your latest changes, then open the project again."
                return
            }
            dismissNavigation()
            if m.selected && m.source != id { m.resetTask() }
            m.activeProject = id
            if enterWorkspace { showWorkspace() }
        }
    }

    @ViewBuilder private func switchPanel(_ request: WorkspaceSwitch) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(request == .project ? "Choose a project" : switchInTask ? "Choose a visible tab" : "Open a local task to navigate its tabs")
                    .font(.headline)
                Spacer()
                Button("Cancel") { dismissSwitch() }
            }
            if request == .project {
                let current = m.activeProject.isEmpty ? m.source : m.activeProject
                let options = availableProjects.filter { $0.str("id") != current }
                if let requested = m.switchProjectID {
                    if let project = availableProjects.first(where: { $0.str("id") == requested }) {
                        HStack {
                            Text(project.str("name")).fontWeight(.semibold)
                            Button("Open this project") { openProject(project, reviewed: true) }
                                .disabled(m.busy || switchChoice != requested)
                        }
                    } else {
                        Text("The requested project is unavailable. Refresh your project list and ask again.")
                    }
                } else if options.isEmpty {
                    Text("There are no other available projects.")
                    Button("Manage projects…") { dismissSwitch(); m.legacy = true }
                } else {
                    HStack {
                        Picker("Project", selection: $switchChoice) {
                            Text("Select a project").tag("")
                            ForEach(options.map { ($0.str("id"), $0.str("name")) }, id: \.0) { id, name in Text(name).tag(id) }
                        }.frame(maxWidth: 360)
                        Button("Open selected project") {
                            if let project = options.first(where: { $0.str("id") == switchChoice }) { openProject(project, reviewed: true) }
                        }.disabled(switchChoice.isEmpty || m.busy)
                    }
                }
            } else if switchInTask {
                let choices = orderedTabs.filter { $0.id != selectedTab && visibleTab($0) }
                if choices.isEmpty { Text("No other registered tab is visible. Scroll the task tabs into view and ask again.") }
                else {
                    HStack {
                        Picker("Tab", selection: $switchChoice) {
                            Text("Select a tab").tag("")
                            ForEach(choices) { tab in Text(tab.title).tag(tab.id) }
                        }.frame(maxWidth: 360)
                        Button("Review navigation") {
                            if let tab = choices.first(where: { $0.id == switchChoice }) { proposeTab(tab) }
                        }.disabled(switchChoice.isEmpty || m.busy)
                    }
                }
            } else {
                let local = Set(availableProjects.filter { $0.str("authority") == "local" }.map { $0.str("id") })
                let tasks = m.assistantTasks.filter { local.contains($0.str("projectId")) }
                if let scope = GuideScope(model: m), m.activeProject.isEmpty || m.activeProject == scope.project {
                    Button("Show current task and Ask Rig") {
                        guard switchContext == currentSwitchContext, scope == GuideScope(model: m) else { return }
                        dismissSwitch(); showWorkspace(); askRig()
                    }
                }
                if !tasks.isEmpty {
                    HStack {
                        Picker("Task", selection: $switchChoice) {
                            Text("Select a task").tag("")
                            ForEach(tasks.map { ($0.str("taskId"), $0.taskDisplayTitle, $0.str("projectName")) }, id: \.0) { id, title, name in
                                Text(name + " · " + title).tag(id)
                            }
                        }.frame(maxWidth: 420)
                        Button("Open selected task") {
                            guard !m.busy, m.guide.foreground, switchContext == currentSwitchContext,
                                  let item = tasks.first(where: { $0.str("taskId") == switchChoice }) else { return }
                            dismissSwitch(); enter(item, false)
                        }.disabled(switchChoice.isEmpty || m.busy)
                    }
                } else {
                    Text("Choose a local project and open or create a task.")
                    Button("Choose a project") { dismissSwitch(); m.switchPage = m.webGuide.presentedPage; m.workspaceSwitch = .project }
                    if !local.isEmpty { Button("Create work…") { dismissSwitch(); create("local") } }
                }
            }
        }.padding(.horizontal, 28).padding(.vertical, 10).background(.thinMaterial)
            .accessibilityIdentifier("rig.workspace.switchReview")
    }

    private func reviewSettingsTarget(_ target: GuideTarget) -> Bool {
        guard canGuide, let scope = GuideScope(model: m), !m.busy else { return false }
        if let route = target.webRoute, !m.webGuide.isVisible(route) { return false }
        dismissNavigation()
        stageNavigation(target, scope: scope, source: .settings, id: UUID())
        return true
    }

    private func stageNavigation(_ target: GuideTarget, scope: GuideScope, source: NavigationReview.Source, id: UUID) {
        m.voice.cancel()
        m.guide.revoke()
        navigationReview = NavigationReview(id: id, source: source, target: target, scope: scope,
                                          projectSelection: m.activeProject, taskTab: m.taskTab,
                                          attachment: m.webGuide.attachmentID, page: m.webGuide.presentedPage,
                                          deadline: .now + .seconds(20))
        guiding = true
    }

    private func reviewAssistantNavigation(_ proposal: AssistantNavigationProposal) {
        guard m.navigationProposal == proposal, navigationReview?.id != proposal.id else { return }
        m.voice.cancel()
        func decline(_ message: String) {
            dismissNavigation()
            m.answer = message
        }
        guard phase == .active, m.guide.foreground, !settings else {
            decline("Return to the task window and ask again.")
            return
        }
        guard canGuide, companion, GuideScope(model: m) == proposal.scope,
              m.webGuide.presentedPage == proposal.page, m.webGuide.attachmentID == nil || proposal.page != nil,
              m.activeProject.isEmpty || m.activeProject == proposal.scope.project else {
            decline("Open a local task, then choose Ask Rig to request navigation.")
            return
        }
        if let route = proposal.target.webRoute {
            guard canAttachFixture, m.webGuide.isVisible(route) else {
                decline("Open the offline browser in this task window, then ask again.")
                return
            }
        } else if m.webGuide.attachmentID != nil {
            decline("Close the offline browser to show the task controls, then ask again.")
            return
        }
        guard m.guide.canReview(proposal.target) else {
            decline("Show the \(proposal.target.label) control in this task window, then ask again.")
            return
        }
        stageNavigation(proposal.target, scope: proposal.scope, source: .assistant, id: proposal.id)
    }

    private func confirmNavigation(_ proposal: NavigationReview, mode: GuideMode) {
        guard navigationReview == proposal else { return }
        let assistantCurrent = proposal.source == .settings || (companion && m.navigationProposal?.id == proposal.id)
        let attached = proposal.attachment != nil ? m.webGuide : nil
        let routeCurrent = proposal.target.webRoute.map { canAttachFixture && attached?.isVisible($0) == true } ?? (attached == nil)
        guard !settings, phase == .active, assistantCurrent, ContinuousClock.now < proposal.deadline,
              canGuide, !m.busy, m.guide.canReview(proposal.target), GuideScope(model: m) == proposal.scope,
              m.activeProject == proposal.projectSelection, m.taskTab == proposal.taskTab,
              m.webGuide.attachmentID == proposal.attachment, m.webGuide.presentedPage == proposal.page, routeCurrent else {
            dismissNavigation()
            m.notice = "The window or control changed. Return to the visible target and request navigation again."
            return
        }
        m.voice.cancel()
        dismissNavigation()
        m.guide.open(mode: mode, scope: proposal.scope, additionalTargets: attached == nil ? [] : [proposal.target],
                     only: proposal.target)
        m.guide.submit(target: proposal.target, scope: proposal.scope, model: m, attached: attached)
    }

    private func refreshVoiceSettings() async {
        await m.voice.check()
        await m.guide.voice.check()
    }

    private var adaptiveSelection: AdaptiveSelection? {
        AdaptiveSelection(projects:m.projects,filter:m.activeProject,taskProject:!home && m.selected ? m.source : nil)
    }

    private func closeAdaptive() {
        adaptive?.close()
        adaptiveSheet = nil
    }

    private func openVoiceProposal() {
        guard adaptive == nil, importedTeaching == nil, !settings, !commands.presented,
              !home, let selection = adaptiveSelection, selection.work, selection.project == m.source,
              let host = adaptiveHost.window, NSApp.keyWindow === host, host.attachedSheet == nil,
              let proposal = voiceWork.takeProposal() else { return }
        let client = AdaptiveClient(m,project:selection.project,work:true,initial:.delivery,host:host)
        adaptiveSheet = AdaptiveSheet(client:client,voiceProposal:proposal)
    }

    private func openSettings() {
        dismissNavigation()
        m.voice.cancel()
        m.guide.revoke()
        settings = true
    }

    private func openTeaching(_ scope:WebGuideImportScope,site:Bool) {
        guard canAttachFixture, m.guide.foreground, !m.busy, m.webGuide.attachmentID == nil,
              WebGuideImportScope(model:m) == scope else { return }
        dismissNavigation()
        m.guide.revoke()
        if voiceWork.presented { voiceWork.end(close:true) }
        m.voice.cancel()
        guiding = false
        companion = false
        beginSiteJourney = site
        importedTeaching = scope
    }

    private func openKnowledge(tools:Bool) {
        guard connectionAvailable, knowledge == nil, teamConnection == nil, !m.busy,
              m.guide.foreground, m.webGuide.attachmentID == nil, let selection = adaptiveSelection,
              m.capabilities.contains(tools ? "toolCatalog.v1" : "onboarding.v1") else { return }
        m.voice.cancel()
        m.guide.revoke()
        knowledge = KnowledgeSession(m,selection:selection,tools:tools)
    }

    init(model: RigState = RigState(), assistant: Bool = true, target: TaskWindowTarget? = nil) {
        _m = State(initialValue:model)
        let voice = VoiceWorkspaceSession(model)
        _voiceWork = State(initialValue:voice)
        _commands = State(initialValue:PrivateCommandSession(voice))
        _home = State(initialValue:assistant)
        launchTarget = target
    }

    private func create(_ kind: String) {
        creationKind = kind
        if m.projects.isEmpty { m.legacy = true } else { m.making = true }
    }
    private func enter(_ item: Record, _ fromAnswer: Bool) {
        m.run {
            if fromAnswer { try await m.select(item,explicitStart:false) }
            else { try await m.selectTask(item,explicitStart:false) }
            if m.choiceTask.isEmpty { showWorkspace() }
        }
    }
    private func showWorkspace() {
        home = false
        if !m.selected { focus = false }
    }
    private func showAssistant() {
        m.run {
            try await m.leave()
            try await m.inbox(state:"all")
            try await m.refreshBriefing()
            companion = false
            home = true
            search = true
        }
    }
    private var preferenceKey: String { "Rig.preferredProject." + m.profileID }
    private func savePreferredProject() {
        guard !m.profileID.isEmpty else { return }
        preferred = preferred == m.activeProject ? "" : m.activeProject
        if preferred.isEmpty { UserDefaults.standard.removeObject(forKey:preferenceKey) }
        else { UserDefaults.standard.set(preferred,forKey:preferenceKey) }
    }
    private func launch() async throws {
        if m.context.isEmpty { try await m.refresh() }
        guard !bootstrapped else { return }
        bootstrapped = true
        preferred = m.profileID.isEmpty ? "" : UserDefaults.standard.string(forKey:preferenceKey) ?? ""
        if let launchTarget {
            guard let item = m.items.first(where:{
                $0.str("projectId") == launchTarget.project && $0.str("workItemId") == launchTarget.work &&
                    $0.str("taskId") == launchTarget.task
            }) else {
                throw RequestError(code:"TASK_MISSING",reason:"This task is no longer available in this profile.")
            }
            m.activeProject = launchTarget.project
            if let id = launchTarget.session { try await m.open(item,resume:id) }
            else { try await m.selectTask(item,explicitStart:false) }
        } else if !preferred.isEmpty && !m.selected && m.projects.contains(where:{ $0.str("id") == preferred }) {
            m.activeProject = preferred
            home = false
        }
    }

    private func endPrivateWork() {
        commands.close()
        voiceWork.end(close: true)
    }

    private var content: some View {
        VStack(spacing:0) {
            if !m.notice.isEmpty {
                HStack {
                    Label(m.notice,systemImage:"exclamationmark.triangle").foregroundStyle(.orange)
                    Spacer()
                    if m.context.isEmpty {
                        Button("Refresh inbox") { m.run { try await m.inbox() } }
                    }
                    Button("Dismiss") { m.notice = "" }
                }.padding()
            }
            if !m.body.isEmpty {
                workspaceTools
                ReviewScreen(m:m).disabled(m.runningAction)
            } else {
                toolbar.disabled(m.runningAction || importedTeaching != nil)
                workspaceTools
                if let request = m.workspaceSwitch, displayedSwitch == request, displayedProjectID == m.switchProjectID, switchContext != nil {
                    switchPanel(request)
                }
                if guiding && canGuide && navigationReview == nil {
                    NativeGuideBar(model:m,attached: m.webGuide.attachmentID != nil,close:{
                        m.guide.revoke()
                        guiding = false
                    })
                }
                if !settings, let proposal = navigationReview {
                    HStack(spacing: 12) {
                        Label("\(proposal.source.rawValue) suggests \(proposal.target.label)", systemImage: "location.viewfinder")
                        Spacer()
                        Button("Guide · Highlight once") { confirmNavigation(proposal, mode: .guide) }.disabled(m.busy)
                            .accessibilityIdentifier("rig.workspace.guideOnce")
                        Button("Act · Open once") { confirmNavigation(proposal, mode: .act) }
                            .buttonStyle(.borderedProminent).disabled(m.busy)
                            .accessibilityIdentifier("rig.workspace.actOnce")
                        Button("Cancel") { dismissNavigation() }
                    }.padding(.horizontal, 28).padding(.vertical, 8).background(.thinMaterial)
                }
                if home {
                    if !m.activeProject.isEmpty && !voiceWork.presented && !commands.presented && !guiding && !settings {
                        IncidentNotifications(model:m)
                    }
                    AssistantScreen(m:m, paused:paused || reduced || phase != .active, search:$search,
                                    create:create, enter:enter, browse:showWorkspace,
                                    openProject:{ openProject($0,reviewed:false) },layout:layout,configure:openSettings)
                } else {
                    HSplitView {
                        Group {
                            if let importedTeaching, importedTeaching == WebGuideImportScope(model: m) {
                                WebGuideImportedTeaching(model: m, scope: importedTeaching, close: { self.importedTeaching = nil },
                                                         beginSiteJourney:beginSiteJourney)
                            } else if canAttachFixture && m.webGuide.attachmentID != nil {
                                GuidedFixtureTab(model:m)
                            } else {
                                VStack(spacing:0) {
                                    if !voiceWork.presented && !commands.presented && !guiding {
                                        IncidentNotifications(model:m)
                                    }
                                    Desktop(m:m,focus:focus,registerGuide:canGuide && (guiding || companion || voiceWork.presented || commands.presented),enter:enter,create:create)
                                        .disabled(m.runningAction)
                                }
                            }
                        }.frame(minWidth:companion ? 500 : nil)
                        if companion {
                            VStack(spacing:0) {
                                HStack {
                                    Spacer()
                                    Button("Close Companion",systemImage:"xmark") { companion = false }
                                        .labelStyle(.iconOnly).buttonStyle(.plain).padding(12)
                                }
                                AssistantScreen(m:m,paused:paused || reduced || phase != .active,search:$search,
                                                create:create,enter:enter,browse:showWorkspace,
                                                openProject:{ openProject($0,reviewed:false) },compact:true,configure:openSettings)
                                    .environment(\.colorScheme,.dark)
                            }.frame(minWidth:300,idealWidth:335,maxWidth:420)
                                .background(Color(red:0.045,green:0.065,blue:0.11))
                        }
                    }
                }
            }
        }
        .frame(minWidth:840,minHeight:590)
        .background(WorkspaceBackdrop(home:home && m.body.isEmpty))
        .background(WorkspaceKeys(ask: askRig, work: openVoiceWork, commands: openCommands, escape: escapeWorkspace).accessibilityHidden(true))
        .background(PrivateWindow(onWindow:{ adaptiveHost.window = $0; m.guide.bindWindow($0); voiceWork.screen.bind($0) },onDeactivate:{
            if !settings || navigationReview?.source == .assistant { dismissNavigation() }
            if m.webGuide.localSite { m.webGuide.detach() }
            endPrivateWork()
            m.voice.cancel()
            m.guide.revoke()
        }).accessibilityHidden(true))
        .preferredColorScheme(home || dark ? .dark : .light)
        .tint(home || dark ? Color(red:0.56,green:0.77,blue:1) : .rig)
        .safeAreaInset(edge:.top,spacing:0) {
            if let code = ProcessInfo.processInfo.environment["RIG_ACCESS_REVIEW_MARK"],
               code.utf8.count == 6, code.utf8.allSatisfy({ (48...57).contains($0) }) {
                Text(verbatim:"Access review · " + code)
                    .font(.headline.monospacedDigit())
                    .frame(maxWidth:.infinity).padding(.vertical,5)
                    .background(.regularMaterial)
            }
        }
        .navigationTitle("Rig")
        .onAppear {
            m.webGuide.onInvalidation = { [weak guide = m.guide] in guide?.revoke("The attached tab changed.") }
            m.run { try await launch() }
        }
        .onDisappear {
            endPrivateWork()
            dismissNavigation()
            m.guide.revoke()
            m.webGuide.detach()
            m.webGuide.onInvalidation = nil
        }
    }

    private func expireGuide() async {
        guard let proposal = navigationReview else { return }
        do { try await ContinuousClock().sleep(until: proposal.deadline, tolerance: .zero) } catch { return }
        if navigationReview == proposal { dismissNavigation() }
    }

    // Keep the right discussion column and split-pane source editor clear.
    // For the fixture chart, first try the full prompt in another corner.
    // Only shorten a scrollable prompt when its review controls are absent.
    private func promptPlacement(_ size:CGSize, chart:CGRect?) -> (alignment:Alignment, height:CGFloat?) {
        if !m.body.isEmpty || (!home && !focus && m.taskTab == "files") { return (.topLeading,nil) }
        guard let chart, chart.intersects(CGRect(origin:.zero,size:size)) else { return (.topTrailing,nil) }
        let width:CGFloat = commands.presented ? 420 : 430
        let height:CGFloat = commands.presented ? 560 : 440
        let above = chart.minY - 18, below = size.height - chart.maxY - 18
        if above >= height || size.width - chart.maxX >= width + 18 { return (.topTrailing,nil) }
        if chart.minX >= width + 18 { return (.topLeading,nil) }
        if below >= height { return (.bottomTrailing,nil) }
        let compact = commands.presented ? commands.review.isEmpty : voiceWork.stage == .running && voiceWork.review.isEmpty
        let available = max(above,below)
        guard compact, available >= (commands.presented ? 310 : 230) else { return (.topTrailing,nil) }
        return (above >= below ? .topTrailing : .bottomTrailing,available)
    }

    private var activeContent: some View {
        content
        .environment(\.voiceScreen, voiceWork.screen)
        .disabled(voiceWork.presented || commands.presented)
        .accessibilityHidden(voiceWork.presented || commands.presented)
        .overlayPreferenceValue(VoiceChartAnchor.self) { anchor in
            if commands.presented || voiceWork.presented {
                GeometryReader { proxy in
                    let placement = promptPlacement(proxy.size,chart:anchor.map { proxy[$0] })
                    ZStack(alignment:placement.alignment) {
                        Color.black.opacity(0.16).contentShape(Rectangle()).onTapGesture {}.accessibilityHidden(true)
                        Group {
                            if commands.presented {
                                PrivateCommands(session:commands, workspace:{ !home }, navigate:applyVoiceView)
                            } else {
                                VoiceWorkspace(session: voiceWork, workspace: { !home }, navigate: applyVoiceView,
                                               openEditor: openVoiceProposal)
                            }
                        }
                        .voicePanelCover(voiceWork.screen)
                        .frame(maxHeight:placement.height)
                        .padding(14)
                    }
                }
            }
        }
        .task { await refreshVoiceSettings() }
        .onChange(of: m.voice.revision) { old, new in
            if old != nil && old != new { m.modelRouteChanged() }
        }
        .onChange(of: m.navigationProposal) { _, proposal in
            if proposal == nil, navigationReview?.source == .assistant {
                navigationReview = nil
            }
        }
        .task(id: m.busy ? nil : m.navigationProposal?.id) {
            // The foreground request temporarily disables the task controls.
            // Let their AppKit markers update before checking actual visibility.
            await Task.yield()
            if !Task.isCancelled, !m.busy, let proposal = m.navigationProposal {
                reviewAssistantNavigation(proposal)
            }
        }
        .task(id: m.busy ? nil : m.workspaceSwitch.map { [$0.rawValue, m.switchProjectID ?? ""] }) {
            await Task.yield()
            if !Task.isCancelled, !m.busy, let request = m.workspaceSwitch { presentSwitch(request) }
        }
        .onChange(of: m.workspaceSwitch) { _, request in
            if request == nil { switchContext = nil; displayedSwitch = nil; displayedProjectID = nil; switchChoice = "" }
        }
        .task(id: focusRequest) {
            guard focusRequest != nil else { return }
            await Task.yield()
            if !Task.isCancelled, m.guide.foreground, home || companion { search = true }
        }
        .task(id: navigationReview?.deadline) { await expireGuide() }
        .task(id:[m.context,m.activeProject]) {
            m.briefing = []; m.briefingSummary = ""
            guard !m.context.isEmpty else { return }
            do { try await m.refreshBriefing() }
            catch { if !Task.isCancelled { m.handle(error) } }
        }
        .task(id:m.source) {
            while m.selected && !Task.isCancelled {
                do { try await Task.sleep(for:.seconds(10)) } catch { break }
                await m.verifyAccess()
            }
        }
    }

    private var observedContent: some View {
        activeContent
        .onChange(of:phase) { _,value in
            if value == .active {
                Task {
                    if m.selected { await m.verifyAccess() }
                    await refreshVoiceSettings()
                }
            } else {
                endPrivateWork()
                if value == .background || !NSApp.isActive { closeAdaptive() }
                dismissNavigation()
                m.guide.revoke()
            }
        }
        .onChange(of:voiceWork.location) { _,_ in voiceWork.scopeChanged(); commands.scopeChanged() }
        .onChange(of:m.context) { _,_ in
            voiceWork.scopeChanged()
            closeAdaptive()
            if m.context.isEmpty { home = true; focus = false }
        }
        .onChange(of:m.activeProject) { _,_ in closeAdaptive(); dismissNavigation(); m.clearPrompt(); m.guide.revoke() }
        .onChange(of:m.session) { _,value in
            closeAdaptive()
            if !value.isEmpty, !m.activeProject.isEmpty, m.activeProject != m.source { m.activeProject = m.source }
            if !value.isEmpty && !voiceWork.presented && !commands.presented { home = false }
            companion = false
        }
        .onChange(of:m.body.str("generation")) { _,_ in m.voice.cancel(); m.guide.revoke() }
        .onChange(of:GuideScope(model:m)) { _,_ in
            if m.webGuide.localSite { m.webGuide.detach() }
            dismissNavigation(); m.guide.revoke()
        }
        .onChange(of: WebGuideImportScope(model: m)) { _, scope in
            if importedTeaching != scope { importedTeaching = nil }
        }
        .onChange(of:m.taskRevision) { _,_ in closeAdaptive() }
        .onChange(of:m.taskTab) { _,_ in dismissNavigation(); m.guide.revoke() }
        .onChange(of:focus) { _,value in
            voiceWork.screen.taskFocus = value
            dismissNavigation(); m.guide.revoke()
        }
        .onChange(of:companion) { _,_ in dismissNavigation(); m.guide.revoke() }
        .onChange(of:m.webGuide.committedNavigationTicket) { _,_ in if navigationReview != nil || switchContext != nil { dismissNavigation() } }
        .onChange(of:m.webGuide.attachmentID) { _,_ in dismissNavigation(); m.guide.revoke() }
        .onChange(of:home) { _,value in
            dismissNavigation()
            m.guide.revoke()
            if value { m.webGuide.detach(); guiding = false; importedTeaching = nil }
        }
        .onKeyPress(.escape) {
            escapeWorkspace() ? .handled : .ignored
        }
        .onReceive(NotificationCenter.default.publisher(for:NSApplication.didResignActiveNotification)) { _ in
            endPrivateWork()
            if m.webGuide.localSite { m.webGuide.detach() }
            closeAdaptive()
        }
        .onReceive(NotificationCenter.default.publisher(for:NSWindow.didBecomeKeyNotification)) { notification in
            guard let adaptive, let window = notification.object as? NSWindow else { return }
            if adaptive.owns(window) { adaptive.keyChanged(window) }
            else { closeAdaptive() }
        }
        .onReceive(NotificationCenter.default.publisher(for:NSWindow.didMiniaturizeNotification)) { notification in
            if let window = notification.object as? NSWindow, adaptive?.owns(window) == true { closeAdaptive() }
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.willSleepNotification)) { _ in
            endPrivateWork()
            if m.webGuide.localSite { m.webGuide.detach() }
            closeAdaptive()
            dismissNavigation()
            m.guide.revoke()
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.screensDidSleepNotification)) { _ in
            endPrivateWork()
            if m.webGuide.localSite { m.webGuide.detach() }
            closeAdaptive()
            dismissNavigation()
            m.guide.revoke()
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.sessionDidResignActiveNotification)) { _ in
            endPrivateWork()
            if m.webGuide.localSite { m.webGuide.detach() }
            closeAdaptive()
            dismissNavigation()
            m.guide.revoke()
        }
    }

    var body: some View {
        @Bindable var state = m
        observedContent
        .sheet(item:$adaptiveSheet) { sheet in
            if let proposal = sheet.voiceProposal {
                VoiceCodeEditor(client:sheet.client,proposal:proposal,close:closeAdaptive)
            } else {
                AdaptiveWorkspace(client:sheet.client)
            }
        }
        .sheet(isPresented: $settings, onDismiss: { settingsSection = nil; Task { await refreshVoiceSettings() } }) {
            NativeSettingsSheet(onReview:reviewSettingsTarget,initialSection:settingsSection)
        }
        .sheet(isPresented:$engineeringJourney) {
            EngineeringJourneyView(m:m,investigation:m.sourceFiles.proposal)
        }
        .onChange(of:currentSwitchContext) { _,_ in engineeringJourney = false }
        .sheet(item:$teamConnection) { scope in
            TeamConnection(model:m,scope:scope,available:{ teamConnection?.id == scope.id && connectionAvailable })
        }
        .sheet(item:$knowledge) { session in
            KnowledgePanel(client:session,available:{
                knowledge === session && connectionAvailable && adaptiveSelection == session.selection
            })
        }
        .sheet(isPresented:Binding(get:{ !m.choiceTask.isEmpty },set:{ if !$0 { m.dismissSessionChoices() } })) {
            sessionPicker
        }
        .sheet(isPresented:$state.making) { CreateWork(m:m,kind:creationKind) }
        .sheet(isPresented:$state.legacy,onDismiss:{
            m.run { if m.selected { try await m.inbox() } else { try await m.refresh() } }
        }) {
            VStack {
                Workbench()
                Button("Close",role:.cancel) { m.legacy = false }.padding()
            }.frame(width:830,height:590)
        }
        .sheet(isPresented:Binding(get:{ !m.proposed.isEmpty },set:{ if !$0 { m.proposed = [:] } })){
            PreviewScreen(m:m)
        }
    }

    private var sessionPicker: some View {
        VStack(alignment:.leading,spacing:14) {
            Label(m.choiceTask.str("projectName"),systemImage:"folder").foregroundStyle(.secondary)
            Text(m.choiceTask.taskDisplayTitle).font(.title2.bold())
            if !m.sessionChoices.isEmpty {
                Text("Choose a session to resume").font(.headline)
                ScrollView {
                    VStack(alignment:.leading,spacing:8) {
                        ForEach(m.sessionChoices.map { ($0.str("sessionId"), $0) },id:\.0) { id,row in
                            Button { openSession(id) } label: {
                                HStack {
                                    Text("Session \(id.prefix(8))").fontWeight(.medium)
                                    if row["hasDraft"] as? Bool == true { Text("Private draft").foregroundStyle(.secondary) }
                                    if let stamp = row["opened"] as? Double {
                                        Spacer()
                                        Text(Date(timeIntervalSince1970:stamp/1000),style:.date).foregroundStyle(.secondary)
                                        Text(Date(timeIntervalSince1970:stamp/1000),style:.time).foregroundStyle(.secondary)
                                    }
                                }.frame(maxWidth:.infinity,alignment:.leading)
                            }
                        }
                    }
                }.frame(maxHeight:250)
            }
            if !m.notice.isEmpty { Text(m.notice).foregroundStyle(.orange) }
            HStack {
                Button("Cancel",role:.cancel) { m.dismissSessionChoices() }
                Spacer()
                Button(m.sessionChoices.isEmpty ? "Start session" : "Start new session") { openSession(nil) }
                    .buttonStyle(.borderedProminent)
            }
        }.padding(25).frame(width:500).disabled(m.runningAction).interactiveDismissDisabled(m.runningAction)
    }
    private func openSession(_ id: String?) {
        let item = m.choiceTask
        m.run { try await m.open(item,resume:id); showWorkspace() }
    }

    private var workspaceTools: some View {
        HStack(spacing: 12) {
            Button("Ask Rig", systemImage: "sparkles", action: askRig)
                .disabled(importedTeaching != nil)
                .buttonStyle(.borderedProminent)
                .help("Focus Ask Rig in this window (⇧⌘J)")
                .accessibilityHint("Focus the Assistant prompt in this window")
                .accessibilityIdentifier("rig.workspace.askRig")
            Button("Work by voice", systemImage: "waveform", action: openVoiceWork)
                .disabled(importedTeaching != nil || m.webGuide.attachmentID != nil)
                .help("Open the local voice workspace in this window (⇧⌘L)")
                .accessibilityHint("Review what voice can do before enabling the microphone")
                .accessibilityIdentifier("rig.workspace.workByVoice")
            if m.capabilities.contains("assistantCommands.v1") {
                Button("Private commands", systemImage:"command", action:openCommands)
                    .disabled(importedTeaching != nil || m.busy || m.webGuide.attachmentID != nil)
                    .help("Type a private command in this window (⇧⌘K)")
                    .accessibilityHint("Use local commands without speech or Chat. Press Shift Command K.")
                    .accessibilityIdentifier("rig.workspace.privateCommands")
            }
            if Bridge.clientEnvironment["RIG_MAC_PRACTICE"] == "1" {
                Text("Voice practice").font(.caption.weight(.semibold))
            }
            if canGuide && importedTeaching == nil {
                Button(guiding ? "Close Guide & Act" : "Guide & Act", systemImage: "location.viewfinder") {
                    if guiding { dismissNavigation(); m.guide.revoke() }
                    guiding.toggle()
                }
                .disabled(m.runningAction)
                .help("Guide highlights a control in this window. Act can open one view.")
                .accessibilityHint(guiding ? "Close guidance and end navigation access" : "Choose whether to highlight a control or open one view")
            }
            if canAttachFixture && importedTeaching == nil {
                let attached = m.webGuide.attachmentID != nil
                Button(attached ? (m.webGuide.localSite ? "Close local site" : "Close offline browser") : "Open offline browser", systemImage: "macwindow") {
                    m.guide.revoke()
                    if m.webGuide.attachmentID != nil { m.webGuide.detach() }
                    else { m.webGuide.attach(); guiding = true }
                }
                .disabled(m.runningAction)
                .help("Browse the built-in overview, history and sample logs.")
                .accessibilityHint(attached ? "Detach the sample pages and return to the task" : "Open the built-in sample pages in this window")
                if !attached {
                    Menu {
                        Button("Attach local test site") {
                            m.guide.revoke()
                            m.webGuide.attach(localSite:true)
                            guiding = true
                        }
                        if let scope = WebGuideImportScope(model: m) {
                            Button("Teach from local pages…") {
                                openTeaching(scope,site:false)
                            }
                        }
                        Text("Serves three synthetic pages on this Mac while attached.")
                    } label: { Label("Browser options",systemImage:"ellipsis.circle") }
                    .menuStyle(.borderlessButton).labelStyle(.iconOnly).fixedSize()
                    .accessibilityLabel("Browser attachment options").disabled(m.runningAction)
                }
            }
            Spacer(minLength: 0)
            if canGuide && importedTeaching == nil {
                ViewThatFits(in: .horizontal) {
                    Text(m.webGuide.attachmentID == nil ? "Guide highlights controls. Act opens one view." : (m.webGuide.localSite ? "Local test site · Loopback only" : "Offline sample pages · Overview, history and logs"))
                        .font(.caption).foregroundStyle(.secondary).fixedSize()
                    Color.clear.frame(width: 0, height: 0)
                }
            }
        }
        .labelStyle(.titleAndIcon)
        .buttonStyle(.bordered)
        .padding(.horizontal, 32)
        .padding(.bottom, 10)
    }

    private var toolbar: some View {
        HStack(spacing:19) {
            Button {
                if home { showWorkspace() } else { showAssistant() }
            } label: {
                HStack(spacing:8) {
                    Image(systemName:"square.3.layers.3d").symbolRenderingMode(.hierarchical)
                        .font(.system(size:24,weight:.bold)).foregroundStyle(.tint)
                    Text("Rig").font(.system(size:21,weight:.bold))
                }
            }.accessibilityLabel(home ? "Open workspace" : "Open Rig Assistant")
            Divider().frame(height:19)
            Menu {
                Picker("Project scope",selection:Binding(get:{ m.activeProject },set:{ id in
                    guard id != m.activeProject, !m.busy else { return }
                    if id.isEmpty {
                        guard m.pendingTitle.isEmpty, m.question.isEmpty else {
                            m.notice = "Finish the unsent title or Assistant message before changing project scope."
                            return
                        }
                        m.activeProject = ""
                        return
                    }
                    if let project = availableProjects.first(where:{ $0.str("id") == id }) {
                        openProject(project,reviewed:false,enterWorkspace:false)
                    }
                })) {
                    Text("All projects").tag("")
                    ForEach(Array(availableProjects.enumerated()),id:\.offset) { _, project in
                        Text(project.str("name") + (project["lab"] as? Bool == true ? " · Lab" : "")).tag(project.str("id"))
                    }
                }.pickerStyle(.inline)
                Divider()
                ForEach(availableProjects.map { ($0.str("id"), $0.str("name")) },id:\.0) { id,name in
                    Button("Open \(name) workspace",systemImage:"arrow.up.right.square") {
                        if let project = availableProjects.first(where: { $0.str("id") == id }) { openProject(project, reviewed: false) }
                    }
                }
                if !m.activeProject.isEmpty && !m.profileID.isEmpty {
                    Button(preferred == m.activeProject ? "Clear preferred project" : "Open this project at launch",
                           systemImage:"pin",action:savePreferredProject)
                }
                Button("Manage projects…",systemImage:"folder.badge.gearshape") { m.legacy = true }
                if m.capabilities.contains("serviceRecovery.v1") {
                    Button("Team connection…",systemImage:"network") {
                        guard teamConnection == nil, connectionAvailable, m.guide.foreground,
                              let keys = TeamConnectionScope.current(m) else { return }
                        teamConnection = TeamConnectionScope(keys:keys)
                    }.disabled(!connectionAvailable || TeamConnectionScope.current(m) == nil)
                        .accessibilityIdentifier("rig.teamConnection.open")
                }
                Button("Refresh inbox",systemImage:"arrow.clockwise") {
                    m.run { try await m.inbox(); try await m.refreshBriefing() }
                }
                if !m.projects.contains(where:{ $0["lab"] as? Bool == true }) {
                    Button("Create fictional Relay lab",systemImage:"flask") { m.run { try await m.seed() } }
                        .disabled(m.context.isEmpty)
                }
            } label: {
                Label(String((m.projects.first { $0.str("id") == m.activeProject }?.str("name") ?? "All projects").prefix(26)),systemImage:"folder")
                    .lineLimit(1).fontWeight(.semibold)
            }.menuStyle(.borderlessButton).fixedSize().accessibilityLabel("Project scope and management")
            Spacer()
            if m.busy { ProgressView().controlSize(.small).accessibilityLabel("Updating workspace") }
            if m.capabilities.contains("research.v1"), let selection = adaptiveSelection {
                Menu {
                    ForEach(AdaptivePage.allCases.filter { p in
                        m.capabilities.contains(p.capability) && (p == .research || (p == .context ? !selection.project.isEmpty : selection.work))
                    }) { p in
                        Button(p.rawValue,systemImage:p.icon) {
                            guard adaptiveSelection == selection, let host = adaptiveHost.window else { return }
                            m.voice.cancel(); m.guide.revoke()
                            adaptiveSheet = AdaptiveSheet(client:AdaptiveClient(m,project:selection.project,work:selection.work,initial:p,host:host))
                        }
                    }
                } label: { Label("Investigate",systemImage:"scope") }
                    .menuStyle(.borderlessButton).fixedSize().help("Research and investigate work")
            }
            if m.capabilities.contains("onboarding.v1"), adaptiveSelection != nil {
                Menu {
                    Button("Add knowledge…",systemImage:"books.vertical") { openKnowledge(tools:false) }
                        .accessibilityIdentifier("rig.knowledge.open")
                    if m.capabilities.contains("toolCatalog.v1") {
                        Button("Discover tools…",systemImage:"wrench.and.screwdriver") { openKnowledge(tools:true) }
                            .accessibilityIdentifier("rig.discovery.open")
                    }
                } label: { Label("Knowledge",systemImage:"books.vertical") }
                .menuStyle(.borderlessButton).fixedSize().help("Add knowledge or review device tools")
                .disabled(!connectionAvailable || m.busy || m.webGuide.attachmentID != nil || teamConnection != nil)
            }
            Button("Settings", systemImage: "gearshape", action: openSettings).labelStyle(.iconOnly).help("Rig Settings")
            if home {
                Menu {
                    Picker("Assistant layout",selection:$layout) {
                        ForEach(AssistantLayout.allCases) { item in Text(item.rawValue.capitalized).tag(item) }
                    }
                } label: { Label(layout.rawValue.capitalized,systemImage:"rectangle.3.group") }
                    .menuStyle(.borderlessButton).fixedSize().accessibilityLabel("Assistant layout")
                if !reduced {
                    Button(paused ? "Play motion" : "Pause motion",systemImage:paused ? "play" : "pause"){paused.toggle()}
                        .labelStyle(.iconOnly).help(paused ? "Play motion" : "Pause motion")
                }
                Menu {
                    ForEach(m.recentRequests,id:\.self) { text in
                        Button(text) { m.clearPrompt();m.question = text;search = true }
                    }
                    Divider()
                    Button("Clear recent requests") { m.forgetRequests() }
                } label:{ Label("Recent requests",systemImage:"clock.arrow.circlepath") }
                    .labelStyle(.iconOnly).menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                    .help("Recall a request in this project scope").disabled(m.recentRequests.isEmpty)
                NavigationButton(action:showWorkspace) {
                    HStack { Text("Workspace"); Image(systemName:"arrow.right") }
                        .padding(.vertical,8).padding(.horizontal,15)
                        .overlay(RoundedRectangle(cornerRadius:11).stroke(.white.opacity(0.18)))
                }.keyboardShortcut("2",modifiers:[.command,.shift])
            } else {
                Button("Assistant",systemImage:"magnifyingglass",action:showAssistant)
                    .keyboardShortcut("k").help("Open Assistant and search tasks")
                Button(dark ? "Use light appearance" : "Use dark appearance",systemImage:dark ? "sun.max" : "moon"){
                    dark.toggle()
                }.labelStyle(.iconOnly).help("Toggle workspace appearance")
                if m.selected {
                    Button("Open task in new window",systemImage:"macwindow.badge.plus") {
                        TaskWindowController.present(TaskWindowTarget(item:m.work,session:m.session))
                    }.labelStyle(.iconOnly).help("Open task in new window")
                    Button(focus ? "Show side panels" : "Focus on task",systemImage:focus ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right") { focus.toggle() }
                        .keyboardShortcut("f",modifiers:[.command,.shift]).labelStyle(.iconOnly).help("Toggle task focus")
                }
                Button { create("local") } label: {
                    Label("New work",systemImage:"plus").fontWeight(.semibold)
                        .foregroundStyle(.white).padding(.vertical,9).padding(.horizontal,14)
                        .background(Color(red:0.13,green:0.14,blue:0.24),in:RoundedRectangle(cornerRadius:10))
                }.keyboardShortcut("n",modifiers:[.command,.shift])
            }
        }.buttonStyle(.plain).font(.system(size:14)).padding(.horizontal,32).frame(height:canGuide ? 56 : 74)
    }
}

// Only this key window handles its shortcuts. Ordinary text, other modifiers,
// sheet events and Escape outside an active voice/navigation operation pass through.
private struct WorkspaceKeys: NSViewRepresentable {
    let ask: () -> Void
    let work: () -> Void
    let commands: () -> Void
    let escape: () -> Bool

    final class KeyView: NSView {
        var ask: () -> Void = {}
        var work: () -> Void = {}
        var commands: () -> Void = {}
        var escape: () -> Bool = { false }
        private var monitor: Any?

        func disconnect() {
            if let monitor { NSEvent.removeMonitor(monitor) }
            monitor = nil
        }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            disconnect()
            guard window != nil else { return }
            monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
                guard let self, let window = self.window, window === NSApp.keyWindow, window.isKeyWindow, NSApp.isActive,
                      event.window == nil || event.window === window,
                      window.attachedSheet == nil, !window.isMiniaturized else { return event }
                let modifiers = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
                if modifiers == [.command, .shift] {
                    switch event.charactersIgnoringModifiers?.lowercased() {
                    case "j": if !event.isARepeat { ask() }; return nil
                    case "k": if !event.isARepeat { commands() }; return nil
                    case "l": if !event.isARepeat { work() }; return nil
                    default: break
                    }
                }
                if modifiers.isEmpty, event.keyCode == 53, escape() { return nil }
                return event
            }
        }
    }
    func makeNSView(context: Context) -> KeyView { KeyView() }
    func updateNSView(_ view: KeyView, context: Context) { view.ask = ask; view.work = work; view.commands = commands; view.escape = escape }
    static func dismantleNSView(_ view: KeyView, coordinator: ()) { view.disconnect() }
}

// Opt out before any private task, document or transient view is mounted.
// Reopening Rig starts from an empty model and re-reads the authorized inbox.
struct PrivateWindow: NSViewRepresentable {
    var onWindow: (NSWindow?) -> Void = { _ in }
    var onDeactivate: () -> Void = {}
    final class GuardView: NSView {
        var onWindow: (NSWindow?) -> Void = { _ in }
        var onDeactivate: () -> Void = {}
        override func viewWillMove(toWindow window:NSWindow?) {
            let center = NotificationCenter.default
            center.removeObserver(self)
            if self.window != nil { onDeactivate() }
            onWindow(window)
            window?.isRestorable = false
            window?.invalidateRestorableState()
            if let window {
                center.addObserver(self,selector:#selector(deactivate),name:NSWindow.didResignKeyNotification,object:window)
                center.addObserver(self,selector:#selector(deactivate),name:NSWindow.willCloseNotification,object:window)
                center.addObserver(self,selector:#selector(deactivate),name:NSWindow.willMiniaturizeNotification,object:window)
                center.addObserver(self,selector:#selector(deactivate),name:NSWindow.willBeginSheetNotification,object:window)
                center.addObserver(self,selector:#selector(occlusionChanged),name:NSWindow.didChangeOcclusionStateNotification,object:window)
                center.addObserver(self,selector:#selector(deactivate),name:NSApplication.willResignActiveNotification,object:nil)
            }
            super.viewWillMove(toWindow:window)
        }
        @objc private func deactivate() { onDeactivate() }
        @objc private func occlusionChanged() {
            if window?.occlusionState.contains(.visible) != true { onDeactivate() }
        }
    }
    func makeNSView(context:Context) -> GuardView {
        let view = GuardView()
        view.onWindow = onWindow
        view.onDeactivate = onDeactivate
        return view
    }
    func updateNSView(_ nsView:GuardView,context:Context) {
        nsView.onWindow = onWindow
        nsView.onDeactivate = onDeactivate
    }
}

struct WorkspaceBackdrop: View {
    let home: Bool
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let night = scheme == .dark
        ZStack {
            if home {
                RadialGradient(colors:[Color(red:0.065,green:0.10,blue:0.19),Color(red:0.035,green:0.05,blue:0.083)],
                               center:UnitPoint(x:0.5,y:0.3),startRadius:0,endRadius:510)
            } else {
                LinearGradient(colors:night ? [Color(red:0.095,green:0.11,blue:0.19),Color(red:0.055,green:0.065,blue:0.105)] :
                    [Color(red:0.94,green:0.95,blue:0.985),Color(red:0.87,green:0.94,blue:0.99),Color(red:0.9,green:0.89,blue:0.99)],
                    startPoint:.topLeading,endPoint:.bottomTrailing)
            }
            Canvas { ctx,size in
                if home {
                    for i in 0..<550 {
                        let x = Double((i * 7937) % 997)/997, y = Double((i * i * 47) % 991)/991
                        let dot = CGRect(x:x*size.width,y:y*size.height,width:1.1,height:1.1)
                        ctx.fill(Path(ellipseIn:dot),with:.color(.cyan.opacity(0.14)))
                    }
                } else {
                    var dots = Path()
                    for x in stride(from:0,to:Int(size.width),by:16) {
                        for y in stride(from:0,to:Int(size.height),by:16) {
                            dots.addEllipse(in:CGRect(x:CGFloat(x),y:CGFloat(y),width:1.25,height:1.25))
                        }
                    }
                    ctx.fill(dots,with:.color(.secondary.opacity(0.13)))
                }
            }
        }.ignoresSafeArea().allowsHitTesting(false).accessibilityHidden(true)
    }
}
