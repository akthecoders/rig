import AppKit

// Only a literal command and a matching, display-only daemon response
// can produce this in-memory handoff. It carries no sheet contents.
struct CommandPanelRequest: Equatable {
    enum Page:String {
        case research, delivery, goals, playbooks, context, skills, knowledge, discovery
        case journey, teaching, siteJourney
        case settings, settingsRoutes, settingsProviders, settingsConnectors, settingsRecords, settingsIntake,
             settingsDiagnostics, settingsAssistant
        var settingsSection: String? {
            switch self {
            case .settings: ""
            case .settingsRoutes: "routes"
            case .settingsProviders: "providers"
            case .settingsConnectors: "connectors"
            case .settingsRecords: "records"
            case .settingsIntake: "intake"
            case .settingsDiagnostics: "diagnostics"
            case .settingsAssistant: "assistant"
            default: nil
            }
        }
        var adaptive:AdaptivePage? { AdaptivePage.allCases.first { $0.panelID == rawValue } }
        func available(in capabilities:Set<String>) -> Bool {
            if settingsSection != nil { return true }
            switch self {
            case .knowledge: return capabilities.contains("onboarding.v1")
            case .discovery: return capabilities.contains("toolCatalog.v1")
            case .journey: return capabilities.contains("adaptiveAssistant.v1")
            case .teaching, .siteJourney: return capabilities.isSuperset(of:["macGuide.v1","macWebGuide.v1"])
            default:
                guard let adaptive else { return false }
                return capabilities.contains("research.v1") && capabilities.contains(adaptive.capability)
            }
        }
    }
    let page:Page
    let selection:AdaptiveSelection
    let window:ObjectIdentifier
    private let basis:[String]

    static func requestedPage(_ text:String) -> Page? {
        let command = VoiceWorkspaceSession.replayCommand(text)
        guard let prefix = command.range(of:#"^(?:open|go to|goto|take me to|switch to) (?:the )?"#,options:.regularExpression)
        else { return nil }
        return switch String(command[prefix.upperBound...]) {
        case "research panel": .research
        case "delivery review panel": .delivery
        case "goals panel": .goals
        case "playbooks panel": .playbooks
        case "project map panel","project map","repository map","repository map panel","repo map","project knowledge": .context
        case "private skills panel": .skills
        case "knowledge panel","knowledge","knowledge library","onboarding","onboarding panel": .knowledge
        case "tool discovery panel","tool discovery","tool catalog","tools","tools panel": .discovery
        case "settings","settings panel","rig settings": .settings
        case "model settings","model routing","model routes","voice settings","audio settings": .settingsRoutes
        case "providers","provider settings": .settingsProviders
        case "mcp settings","mcp sources","m c p settings","m c p sources","connector settings": .settingsConnectors
        case "research source settings","private research sources","research sources": .settingsRecords
        case "intake settings","task and page intake": .settingsIntake
        case "settings diagnostics","diagnostics": .settingsDiagnostics
        case "settings assistant": .settingsAssistant
        case "engineering journey","engineering journey panel": .journey
        case "browser teaching","local teaching","teach from local pages": .teaching
        case "browser journey","site journey","test site journey": .siteJourney
        default: nil
        }
    }

    static func validatedPage(_ reply:Record, text:String) -> Page? {
        let display = reply.obj("display"), action = reply.obj("action")
        guard Set(reply.keys) == ["summary","display","action"],
              !reply.str("summary").trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,
              Set(display.keys) == ["kind","page"], display.str("kind") == "adaptive",
              Set(action.keys).isSubset(of:["version","phase","automaticRetry","verifyInClient"]),
              let version = action["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1,
              action.str("phase") == "display_requested",
              let retry = action["automaticRetry"] as? NSNumber, CFGetTypeID(retry) == CFBooleanGetTypeID(), !retry.boolValue,
              let page = requestedPage(text) else { return nil }
        if action["verifyInClient"] != nil || page.settingsSection != nil || page == .journey || page == .teaching || page == .siteJourney {
            guard let verify = action["verifyInClient"] as? NSNumber, CFGetTypeID(verify) == CFBooleanGetTypeID(),
                  verify.boolValue else { return nil }
        }
        return display.str("page") == page.rawValue ? page : nil
    }

    @MainActor init?(_ page:Page, model m:RigState, workspace:Bool) {
        guard NSApp.isActive, let host = NSApp.keyWindow, host.isVisible, !host.isMiniaturized,
              host.attachedSheet == nil, host.sheetParent == nil, m.guide.foreground, !m.busy,
              !m.context.isEmpty, !m.profileID.isEmpty, m.body.isEmpty, m.webGuide.attachmentID == nil,
              m.pendingTitle.isEmpty, m.question.isEmpty, !m.pendingDiscussion, !m.dirtyNote, !m.dirtyFlow,
              !m.sourceFiles.hasPendingChanges, !m.sourceFiles.checking,
              page.available(in:m.capabilities),
              let selection = AdaptiveSelection(projects:m.projects,filter:m.activeProject,
                                                taskProject:workspace && m.selected ? m.source : nil),
              selection.work == (workspace && m.selected),
              page == .research || page == .knowledge || page == .discovery || page.settingsSection != nil ||
                (page == .context ? !selection.project.isEmpty : selection.work)
        else { return nil }
        let project = m.projects.first { $0.str("id") == selection.project }
        self.page = page
        self.selection = selection
        window = ObjectIdentifier(host)
        basis = [m.profileID,m.context,String(workspace),m.activeProject,m.source,m.session,m.taskTab,
                 m.work.str("workItemId"),m.work.str("taskId"),m.taskRevision,
                 project?.str("localRevision") ?? "",project?.str("grantRevision") ?? ""]
    }
}

extension RigState {
    func clearVoiceWork() async {
        let previous = workVoiceStream
        workVoiceStream = UUID().uuidString.lowercased()
        pendingVoiceSessions = []
        if !context.isEmpty { _ = try? await rpc("assistant.endDrive", ["stream":previous]) }
    }

    func driveVoice(_ text:String, workspace:Bool, generation:UUID,
                    observe:(() -> VoiceScreenObservation?)? = nil) async throws -> Record {
        guard let revision = workVoice.revision else { throw CancellationError() }
        let chat = workVoice.activeWorkChat, code = workVoice.activeWorkCode
        return try await voiceTurn(text, workspace:workspace, revision:revision, workChat:chat, workCode:code, observe:observe) {
            self.workVoice.conversing && self.workVoice.generation == generation &&
            self.workVoice.revision == revision && self.workVoice.activeWorkChat == chat && self.workVoice.activeWorkCode == code &&
            self.workVoice.admitsWorkChat(chat) && self.workVoice.admitsWorkCode(code) && self.guide.foreground
        }
    }

    // Explicit command input and foreground voice share only workspace
    // validation and presentation. A model reply is always display data.
    func voiceTurn(_ text:String, workspace:Bool, revision:String, workChat:WorkChatRoute? = nil, workCode:WorkChatRoute? = nil,
                   typed:PrivateCommandSession? = nil, observe:(() -> VoiceScreenObservation?)? = nil,
                   active:() -> Bool) async throws -> Record {
        let stream = typed?.stream ?? workVoiceStream, originalProfile = profileID
        if let typed {
            guard typed.model === self, typed.presented, capabilities.contains("assistantCommands.v1"),
                  !workVoice.conversing, observe != nil, revision.isEmpty, workChat == nil, workCode == nil
            else { throw CancellationError() }
        }
        func stop(_ reason:String) async -> Record {
            if let typed {
                if typed.stream == stream { typed.clear(reason) }
            } else if workVoiceStream == stream { await clearVoiceWork() }
            return ["summary":reason]
        }
        let originalProject = activeProject, originalTask = session, panel = taskTab, initialContext = context
        let panelIntent = CommandPanelRequest.requestedPage(text)
        let panelRequest = panelIntent.flatMap { CommandPanelRequest($0,model:self,workspace:workspace) }
        if observe != nil, !body.isEmpty, !textMode {
            guard active() else { throw CancellationError() }
            guard await editor.flushed() else {
                return await stop("Finish the open edit or comment in the document first.")
            }
        }
        let initialScreen = observe?()
        // A visible document is a normal panel denial. Let the daemon retire
        // the previous challenge while preserving any unsaved proposal. Never
        // request a panel if the editor cannot attest to the document on screen.
        if panelIntent != nil, !body.isEmpty, initialScreen?.surface != "document" || initialScreen?.document == nil {
            return await stop("Close the document before opening a panel.")
        }
        guard observe == nil || initialScreen != nil else {
            return await stop("Wait for the local view to finish loading, close any dialog or protected view, and bring this Rig window forward.")
        }
        func check(_ original:Bool = true) throws {
            try Task.checkCancellation()
            guard active(), originalProfile == profileID, stream == (typed?.stream ?? workVoiceStream),
                  !profileID.isEmpty, !context.isEmpty, !busy,
                  observe != nil || body.isEmpty,
                  !original || (originalProject == activeProject && originalTask == session &&
                                taskTab == panel && initialContext == context && observe?() == initialScreen) else { throw CancellationError() }
        }
        func verifyProject(_ id:String, against prior:Record? = nil) async throws -> Record {
            let fresh = try await rpc("project.get",project:id)
            guard let project = prior ?? projects.first(where:{$0.str("id") == id}),
                  fresh.str("id") == id, fresh.str("name") == project.str("name"), fresh.str("authority") == "local",
                  fresh["available"] as? Bool == true, fresh["detached"] as? Bool != true,
                  fresh["lab"] as? Bool != true || fresh["enabled"] as? Bool == true,
                  ["checkoutGeneration","grantRevision","localRevision"].allSatisfy({ fresh.str($0) == project.str($0) })
            else { throw RequestError(code:"STALE_REVISION",reason:"Project access changed. Refresh your workspace.") }
            return fresh
        }
        try check()
        guard pendingTitle.isEmpty, question.isEmpty, !pendingDiscussion, !dirtyNote, !dirtyFlow,
              !sourceFiles.hasPendingChanges, webGuide.attachmentID == nil else {
            return await stop(question.isEmpty ? "Finish the open draft or close the attached browser first." :
                              "Finish or clear the pending Ask Rig prompt first.")
        }
        // Home can retain a session for a later return. It has no active task
        // editor, so a Home command must not gain that session's write scope.
        let taskVisible = selected && (workspace || initialScreen?.surface == "document")
        guard !taskVisible || activeProject.isEmpty || activeProject == source else {
            return ["summary":"The task and project filter differ. Select the task’s project first."]
        }
        let project = taskVisible ? source : activeProject
        let binding = [stream, revision, workChat?.approval ?? "", workCode?.approval ?? "",
                       initialContext, project, originalTask, panel, String(workspace), originalProject,
                       source, taskKeys.str("workItemId"), taskKeys.str("taskId"), taskRevision]
        let choices = typed?.choices ?? pendingVoiceSessions
        if panelIntent != nil, !choices.isEmpty {
            return ["summary":"Choose a session or clear this conversation before opening a panel."]
        }
        if let typed { typed.choices = [] } else { pendingVoiceSessions = [] }
        if !choices.isEmpty {
            let command = text.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber }).map(String.init)
            if command.count == 3, ["open","resume","select"].contains(command[0]), command[1] == "session" {
                let numbers = ["one","two","three","four","five","six","seven","eight","nine","ten"]
                let number = numbers.firstIndex(of:command[2]).map { $0+1 } ?? Int(command[2]) ?? 0
                guard choices.first?["binding"] as? [String] == binding,
                      choices.first?["view"] as? VoiceScreenObservation == initialScreen,
                      number > 0 && number <= choices.count else { return ["summary":"Refresh the session choices by asking to resume that task again."] }
                let choice = choices[number-1]
                let item = choice.obj("item")
                let previous = choice.obj("destination")
                _ = try await verifyProject(item.str("projectId"),against:previous)
                try check()
                try await open(item,resume:choice.str("sessionId"),admit:{ try check() })
                _ = try await verifyProject(item.str("projectId"),against:previous)
                try check(false)
                guard session == choice.str("sessionId"), source == item.str("projectId"),
                      work.str("workItemId") == item.str("workItemId"), work.str("taskId") == item.str("taskId")
                else { throw CancellationError() }
                activeProject = source
                return ["summary":"Resumed session \(number) for "+item.taskDisplayTitle+".","workspace":true]
            }
        }
        var fields:Record = ["stream":stream,"panel":taskVisible ? panel : "overview","workspace":workspace]
        if typed == nil { fields["revision"] = revision }
        if let workChat {
            guard workChat.revision == revision, workVoice.activeWorkChat == workChat, workVoice.admitsWorkChat(workChat)
            else { throw CancellationError() }
            fields["workChatApproval"] = workChat.approval
        }
        if let workCode {
            guard workCode.revision == revision, workVoice.activeWorkCode == workCode, workVoice.admitsWorkCode(workCode)
            else { throw CancellationError() }
            fields["workCodeApproval"] = workCode.approval
        }
        if taskVisible { fields["focus"] = target }
        if let initialScreen { fields["screen"] = initialScreen.fields }
        let filter:String? = project.isEmpty ? nil : project
        var response:Record
        func takeDraftFlag(_ reply:inout Record) throws -> Bool {
            guard let flag = reply.removeValue(forKey:"unsavedProposal") else { return false }
            guard let value = flag as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID(), value.boolValue
            else { throw BridgeError.failed }
            return true
        }
        if let typed, let initialScreen {
            func command(_ request:String) async throws -> Record {
                try await rpc("assistant.command", fields.plus(["text":request]), project:filter)
            }
            if try typed.checkReview(initialScreen, workspace:workspace) {
                // After idle expiry, drop the old challenge and all ordinals
                // before interpreting any new input in this exact view.
                var cleared = try await command("dismiss private command choices")
                try check()
                guard typed.sameLocation, capabilities.contains("assistantCommands.v1"), !workVoice.conversing,
                      cleared["detail"] == nil,
                      try takeDraftFlag(&cleared),
                      VoiceWorkspaceSession.listSummary(cleared,matching:"Private command choices closed.") != nil
                else { return await stop("The previous draft could not be verified. Start a new request.") }
            }
            response = try await command(text)
            guard response["workChatAnswer"] == nil, response["workCodeAnswer"] == nil else { throw BridgeError.failed }
        } else {
            guard typed == nil else { throw BridgeError.failed }
            response = try await rpc("assistant.drive", fields.plus(["text":text]), project:filter)
        }
        try check()
        // Presentation metadata is never a navigation or approval token.
        // Native switches consult the daemon on each turn.
        let hasDraft = try takeDraftFlag(&response)
        if response.obj("display").str("kind") == "adaptive" {
            guard !hasDraft, let initialScreen, let destination = CommandPanelRequest.validatedPage(response,text:text)
            else { throw BridgeError.failed }
            guard let request = panelRequest, destination == request.page,
                  request.selection.project == project, request.selection.work == taskVisible,
                  initialScreen.surface == (taskVisible ? "task" : workspace ? "project" : "home"),
                  request == CommandPanelRequest(request.page,model:self,workspace:workspace)
            else { return await stop("This panel is unavailable here. Check the current private workspace.") }
            // Opening a sheet must never call leave(), which can save edits.
            if project.isEmpty {
                _ = try await rpc("inbox.list",["limit":1])
            } else {
                let fresh = try await verifyProject(project)
                guard fresh["lab"] as? Bool == false else { throw CancellationError() }
            }
            try check()
            if taskVisible {
                let fresh = try await rpc("work.get",scoped:true)
                try check()
                guard fresh.str("workItemId") == taskKeys.str("workItemId"),
                      fresh.str("taskId") == taskKeys.str("taskId"), fresh.str("taskRevision") == taskRevision,
                      fresh.rows("sessions").contains(where:{ $0.str("sessionId") == originalTask })
                else { throw CancellationError() }
            }
            guard request == CommandPanelRequest(request.page,model:self,workspace:workspace)
            else { throw CancellationError() }
            return ["verifiedPanel":request]
        }
        if panelIntent != nil {
            // A denial can offer guidance, never a different display, a
            // confirmation, or another kind of action.
            guard let message = VoiceWorkspaceSession.listSummary(response) else { throw BridgeError.failed }
            return ["summary":message]
        }
        if let flag = response.removeValue(forKey:"observedTrend") {
            guard let flag = flag as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID(), flag.boolValue,
                  taskVisible, let initialScreen, initialScreen.trend != nil,
                  initialScreen.chart == nil, initialScreen.controls.contains(VoiceControl.incidentChart.rawValue),
                  let summary = VoiceWorkspaceSession.listSummary(response) else { throw BridgeError.failed }
            try await verifyVoiceReplay(initialScreen)
            try check()
            return ["summary":summary,"detail":response.str("detail"),"verifiedTrend":initialScreen]
        }
        // The only action associated with a draft response is displaying
        // Files. Keep the handoff typed and local to this live voice turn.
        if response["codeProposal"] != nil {
            let connected = response["workCodeAnswer"] as? Bool == true
            let action = response.obj("action")
            guard typed == nil, taskVisible, initialScreen != nil,
                  Set(response.keys).isSubset(of:["summary","detail","tab","action","codeProposal","workCodeAnswer"]),
                  action.str("phase") == "display_requested", action["automaticRetry"] as? Bool == false,
                  action["proposalId"] == nil, action["operation"] == nil, action["receiptId"] == nil,
                  response.str("tab") == "files", !response.str("summary").isEmpty, !response.str("detail").isEmpty,
                  let copy = VoiceCodeProposal(response.obj("codeProposal"),model:self,connected:connected,route:workCode)
            else { throw BridgeError.failed }
            response = ["summary":response.str("summary"),"detail":response.str("detail"),"tab":"files",
                        "workCodeAnswer":connected,"codeProposal":copy]
        }
        if response["workCodeAnswer"] as? Bool == true {
            // A connected proposal can show the Files tab. Drop all other
            // navigation and action fields before interpreting the result.
            guard workCode != nil, taskVisible, !response.str("summary").isEmpty,
                  response["workChatAnswer"] == nil, response["permit"] == nil,
                  response["review"] == nil, response["refresh"] == nil,
                  response["tab"] == nil || response.str("tab") == "files" else { throw BridgeError.failed }
            var proposal:Record = ["summary":response.str("summary"), "detail":response.str("detail"), "workCodeAnswer":true]
            if response.str("tab") == "files" { proposal["tab"] = "files" }
            if let copy = response["codeProposal"] as? VoiceCodeProposal { proposal["codeProposal"] = copy }
            response = proposal
        }
        if response["workChatAnswer"] as? Bool == true {
            guard workChat != nil, !response.str("summary").isEmpty else { throw BridgeError.failed }
            return ["summary":response.str("summary"), "detail":response.str("detail"), "workChatAnswer":true]
        }
        if let chart = initialScreen?.chart, response["review"] == nil, response["permit"] == nil {
            try await verifyDisplayedChart(chart)
            try check()
        }
        if !response.str("permit").isEmpty {
            // A fresh second request gets normal durable receipt tracking. Never
            // retry on timeout, or interpret a recovered receipt as a new grant.
            let confirmation = fields.plus(["permit":response.str("permit")])
            if let typed {
                try typed.admitPermit(response, text:text)
                response = try await rpc("assistant.commandConfirm", confirmation, project:filter)
            } else {
                response = try await rpc("assistant.voiceConfirm", confirmation, project:filter)
            }
            try check()
            guard response["workCodeAnswer"] == nil else { throw BridgeError.failed }
            if response["recovered"] as? Bool == true {
                return await stop("The change has a receipt. Check the current workspace before continuing.")
            }
            if let typed { try typed.verifyReceipt(response) }
        }
        if let destination = response["selectProject"] as? String {
            try await leave()
            try check()
            if response["reloadProjects"] as? Bool == true { try await refresh() }
            try check(false)
            _ = try await verifyProject(destination)
            try check(false)
            if selected && source != destination { resetTask() }
            activeProject = destination
        } else if let requested = response["selectTask"] as? Record {
            try await inbox(state:"all")
            try check()
            let id = requested.str("projectId")
            guard let item = items.first(where: { row in
                ["projectId","taskId","workItemId"].allSatisfy { !requested.str($0).isEmpty && row.str($0) == requested.str($0) }
            }) else { throw BridgeError.failed }
            let destination = try await verifyProject(id)
            try check()
            var offered: [Record]?
            if requested["sessionId"] != nil {
                let intakeID = requested.str("sessionId")
                guard !intakeID.isEmpty, destination["lab"] as? Bool == false else { throw BridgeError.failed }
                let scope: Record = ["workItemId":item.str("workItemId"),"taskId":item.str("taskId"),"sessionId":intakeID]
                let intake = try await rpc("work.get",scope,project:id)
                try check()
                guard intake.obj("incoming").str("sessionId") == intakeID,
                      intake.rows("sessions").contains(where: { $0.str("sessionId") == intakeID }),
                      intake.str("taskId") == item.str("taskId"), intake.str("workItemId") == item.str("workItemId") else {
                    throw RequestError(code:"STALE_REVISION",reason:"The original intake session changed. List assignments again.")
                }
                try await open(item,resume:intakeID,intake:intake,admit:{ try check() })
            } else {
                offered = try await openOrOfferSessions(item,explicitStart:true,preferExisting:true,admit:{ try check() })
            }
            _ = try await verifyProject(id,against:destination)
            try check(offered != nil)
            if let offered {
                let choices = Array(offered.prefix(10))
                guard !choices.isEmpty else { throw BridgeError.failed }
                var basis:Record = ["binding":binding,"item":item,"destination":destination]
                if let initialScreen { basis["view"] = initialScreen }
                let sessions = choices.map { basis.plus(["sessionId":$0.str("sessionId")]) }
                if let typed { typed.choices = sessions } else { pendingVoiceSessions = sessions }
                let detail = choices.enumerated().map { index, row in
                    let opened = (row["opened"] as? Double).map {
                        " · " + Date(timeIntervalSince1970:$0/1000).formatted(date:.abbreviated,time:.standard)
                    } ?? ""
                    return "Session \(index+1)" + opened + (row["incomingAssignment"] as? Bool == true ? " · original assignment" : "") +
                        (row["hasDraft"] as? Bool == true ? " · local draft" : "")
                }.joined(separator:"\n")
                let action = typed == nil ? "Say" : "Type"
                return ["summary":"Choose one of \(choices.count) recent sessions, newest first. \(action) resume session one, or another number.",
                        "detail":item.str("projectName") + " · " + item.taskDisplayTitle + "\n" + detail]
            }
            guard selected, source == id, work.str("taskId") == requested.str("taskId") else { throw BridgeError.failed }
            activeProject = id
        } else {
            if let display = response["display"] as? Record, initialScreen != nil {
                guard taskVisible, !project.isEmpty else { throw BridgeError.failed }
                _ = try await verifyProject(project)
                try check()
                try await leave()
                try check()
                try await displayVoiceSelection(display, admit: { try check() })
                response["workspace"] = true
            } else if response["refresh"] as? Bool == true && taskVisible {
                if let doc = initialScreen?.document {
                    try await leave()
                    try check()
                    var selection:Record = ["kind":"document","documentId":doc.id]
                    if let thread = initialScreen?.thread {
                        selection["kind"] = "thread"
                        selection["threadId"] = thread.id
                    }
                    try await displayVoiceSelection(selection, refreshing:true, admit: { try check() })
                } else {
                    try await open(work, resume:session)
                    try check(false)
                }
            }
            if let tab = response["tab"] as? String, response["display"] == nil || initialScreen == nil {
                guard taskVisible, ["overview","checkpoint","documents","files","sources","activity"].contains(tab),
                      tab != "sources" || relayTask, tab != "activity" || capabilities.contains("macGuide.v1") else { throw BridgeError.failed }
                if !body.isEmpty && tab != "documents" {
                    try await leave()
                    try check()
                    closeDocument()
                }
                taskTab = tab == "checkpoint" && !relayTask ? "overview" : tab
                response["workspace"] = true
            }
        }
        if response["home"] as? Bool == true, !body.isEmpty {
            try await leave()
            try check()
            closeDocument()
        }
        try check(false)
        if typed != nil, hasDraft, !response.str("review").isEmpty { response["unsavedProposal"] = true }
        return response
    }

    private func verifyDisplayedChart(_ chart:VoiceScreenObservation.Chart) async throws {
        let report = try await rpc("assistant.chart",scoped:true)
        guard report["synthetic"] as? Bool == true, VoiceScreenObservation.Chart(report) == chart else {
            throw RequestError(code:"STALE_REVISION",reason:"The displayed incident sample changed. Read the current evidence before asking again.")
        }
    }

    // A replay verifies current read authority without dispatching another command.
    func verifyVoiceReplay(_ screen:VoiceScreenObservation) async throws {
        let denied = RequestError(code:"STALE_REVISION",reason:"The workspace changed.")
        let taskVisible = selected && (screen.surface == "task" || screen.surface == "document")
        let project = taskVisible ? source : activeProject
        if !project.isEmpty {
            let row = try await rpc("project.get",project:project)
            guard let known = projects.first(where:{ $0.str("id") == project }),
                  row["available"] as? Bool == true, row["detached"] as? Bool != true, row.str("authority") == "local",
                  row["lab"] as? Bool != true || row["enabled"] as? Bool == true,
                  ["id","checkoutGeneration","grantRevision","localRevision"].allSatisfy({ row.str($0) == known.str($0) }) else { throw denied }
        } else {
            // This read rejects a revoked context even on an empty Home screen.
            _ = try await rpc("inbox.list",["limit":1])
        }
        if taskVisible {
            let fresh = try await rpc("work.get",scoped:true)
            guard fresh.str("taskRevision") == taskRevision else { throw denied }
            if let trend = screen.trend {
                guard trend.scope == IncidentEvidenceScope(self), let shown = trend.snapshot(checkpoint),
                      trend.snapshot(fresh) == shown else {
                    throw RequestError(code:"STALE_REVISION",reason:"The reported windows changed. Refresh evidence and select the window again.")
                }
            }
        } else if screen.trend != nil {
            throw denied
        }
        if let chart = screen.chart { try await verifyDisplayedChart(chart) }
        if let file = screen.file {
            let live = try await rpc("file.open",["fileId":file.item.id],scoped:true)
            guard live.str("revision") == file.item.revision, live.str("draftRevision") == file.draftRevision,
                  live["conflict"] as? Bool == false else { throw denied }
        }
        if let document = screen.document {
            var ids:Record = ["documentId":document.id]
            let live = try await rpc("document.get",ids,scoped:true)
            guard live.str("documentId") == document.id, live.str("headRevision") == document.revision,
                  live.str("revision") == document.revision, live["sourcesCurrent"] as? Bool != false else { throw denied }
            if let draft = screen.documentDraft {
                let row = try await rpc("document.getDraft",ids.plus(["draftId":draft.id]),scoped:true)
                guard row.str("documentId") == document.id, row.str("draftId") == draft.id,
                      row.str("revision") == draft.revision, row.str("baseRevision") == document.revision,
                      row["sourcesCurrent"] as? Bool != false else { throw denied }
            }
            if let thread = screen.thread {
                ids["threadId"] = thread.id
                let row = try await rpc("thread.get",ids,scoped:true)
                guard row.str("threadId") == thread.id, row.str("threadRevision") == thread.revision else { throw denied }
                if let suggestion = screen.suggestion {
                    guard row.str("pendingSuggestionId") == suggestion.id else { throw denied }
                    let entry = try await rpc("suggestion.get",ids.plus(["suggestionId":suggestion.id]),scoped:true)
                    guard entry.str("documentId") == document.id, entry.str("threadId") == thread.id,
                          entry.str("suggestionId") == suggestion.id, entry.str("threadRevision") == thread.revision,
                          entry.str("revision") == document.revision, entry.str("suggestionRevision") == suggestion.revision,
                          entry.str("state") == "pending" else { throw denied }
                }
            }
        }
    }

    private func displayVoiceSelection(_ display:Record, refreshing:Bool = false, admit:() throws -> Void) async throws {
        let kind = display.str("kind")
        let keys:[String]
        var versions:[String] = []
        switch kind {
        case "file", "fileDiff": keys = ["fileId"]; versions = ["revision","draftRevision"]
        case "document": keys = display["draftId"] == nil ? ["documentId"] : ["documentId","draftId"]; versions = display["draftId"] == nil ? ["revision"] : ["revision","draftRevision"]
        case "thread": keys = ["documentId","threadId"]; versions = ["revision","threadRevision"]
        case "suggestion": keys = ["documentId","threadId","suggestionId"]; versions = ["revision","threadRevision","suggestionRevision"]
        case "closeDocument": keys = []
        default: throw BridgeError.failed
        }
        if refreshing { versions = [] }
        guard Set(display.keys) == Set(keys + versions + ["kind"]), versions.allSatisfy({ key in
            let value = display.str(key)
            guard let n = UInt64(value), String(n) == value else { return false }
            return n > 0 || (key == "draftRevision" && ["file","fileDiff"].contains(kind))
        }), keys.allSatisfy({
            let id = display.str($0)
            return UUID(uuidString:id)?.uuidString.lowercased() == id
        }) else { throw BridgeError.failed }
        switch kind {
        case "closeDocument":
            try admit()
            closeDocument()
            taskTab = "documents"
        case "file", "fileDiff":
            try await sourceFiles.voiceOpen(self, id:display.str("fileId"), comparison:kind == "fileDiff",
                                            revision:display.str("revision"), draftRevision:display.str("draftRevision"), admit:admit)
            closeDocument()
            taskTab = "files"
        default:
            let id = display.str("documentId"), scope:Record = ["documentId":id]
            let doc = try await rpc("document.get",scope,scoped:true)
            let stale = RequestError(code:"STALE_REVISION",reason:"The selection changed. Open it again to review the current version.")
            guard doc.str("documentId") == id, doc.str("headRevision") == doc.str("revision"),
                  doc["sourcesCurrent"] as? Bool != false, refreshing || doc.str("revision") == display.str("revision") else { throw stale }
            let wantedDraft = refreshing ? draftBody.str("draftId") : display.str("draftId")
            let drafts = doc.rows("drafts").filter { $0.str("sessionId") == session }
            let match = drafts.first { $0.str("draftId") == wantedDraft }
            if !wantedDraft.isEmpty && !refreshing && match == nil { throw stale }
            var draft:Record = [:]
            if let item = match {
                draft = try await rpc("document.getDraft",scope.plus(["draftId":wantedDraft]),scoped:true)
                guard draft.str("draftId") == wantedDraft, draft.str("documentId") == id,
                      draft.str("revision") == item.str("revision"), draft.str("baseRevision") == doc.str("revision"),
                      draft["sourcesCurrent"] as? Bool != false, refreshing || draft.str("revision") == display.str("draftRevision") else { throw stale }
            }
            var list:[Record] = [], page = scope, cursors = Set<String>()
            repeat {
                let result = try await rpc("thread.list",page,scoped:true)
                try admit()
                list += result.rows("threads")
                guard let next = result["nextCursor"] as? String else { break }
                guard !next.isEmpty, cursors.insert(next).inserted else { throw BridgeError.failed }
                page["cursor"] = next
            } while list.count < 100
            let tid = display.str("threadId")
            var thread:Record = [:], inspected:Record = [:]
            if !tid.isEmpty {
                let ids = scope.plus(["threadId":tid])
                thread = try await rpc("thread.get",ids,scoped:true)
                guard thread.str("threadId") == tid, refreshing || thread.str("threadRevision") == display.str("threadRevision") else { throw stale }
                if !list.contains(where: { $0.str("threadId") == tid }) { list.append(thread) }
                let sid = display.str("suggestionId")
                if !sid.isEmpty {
                    inspected = try await rpc("suggestion.get",ids.plus(["suggestionId":sid]),scoped:true)
                    guard inspected.str("suggestionId") == sid, inspected.str("documentId") == id,
                          inspected.str("threadId") == tid, inspected.str("revision") == doc.str("revision"),
                          inspected.str("threadRevision") == thread.str("threadRevision"), inspected.str("state") == "pending",
                          inspected.str("suggestionRevision") == display.str("suggestionRevision") else { throw stale }
                }
            }
            try admit()
            closeDocument()
            taskTab = "documents"
            body = doc.plus(["generation":UUID().uuidString])
            draftBody = draft
            threads = list
            discussion = thread
            suggestion = inspected
            replacement = inspected.str("after")
        }
    }
}
