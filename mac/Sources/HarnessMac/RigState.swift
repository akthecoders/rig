import SwiftUI
import Foundation
import Darwin

enum WorkspaceSwitch: String, Equatable {
    case project, tab, nextTab, previousTab
}
struct AssistantNavigationProposal: Equatable {
    let id: UUID
    let target: GuideTarget
    let scope: GuideScope
    let page: WebGuidePage?
}

typealias Record = [String: Any]
extension Dictionary where Key == String, Value == Any {
    func str(_ key: String, _ fallback: String = "") -> String { self[key] as? String ?? fallback }
    func obj(_ key: String) -> Record { self[key] as? Record ?? [:] }
    func rows(_ key: String) -> [Record] { self[key] as? [Record] ?? [] }
    func int(_ key: String) -> Int { self[key] as? Int ?? 0 }
    func plus(_ extra: Record) -> Record { merging(extra) { _, new in new } }
    var taskDisplayTitle: String {
        let number = int("taskNumber")
        return number > 0 ? str("title") + " · Task \(number)" : str("title")
    }
}

// Model requests and goal option reads can be interrupted. Keep RPC writes
// on the ordinary receipt path. Register launch and cancellation
// under one lock so leaving the view cannot race a late launch. Pipe I/O and
// waiting for exit always happen outside the lock, on the worker.
private final class InterruptibleCLIInvocation: @unchecked Sendable {
    private let lock = NSLock()
    private var child: Process?
    private var cancelled = false

    func launch(_ process: Process) throws {
        try lock.withLock {
            guard !cancelled else { throw CancellationError() }
            try process.run()
            child = process
        }
    }

    func stop() {
        lock.withLock {
            cancelled = true
            if let child, child.isRunning { child.terminate() }
            child = nil
        }
    }
}

extension Bridge {
    @TaskLocal static var clientEnvironment = ProcessInfo.processInfo.environment

    static func transport(_ input: Data, voice: String? = nil, revision: String? = nil, cancellableRead: Bool = false) async throws -> Data {
        guard input.count <= (voice == "transcribe" ? 960044 : 262144),
              revision == nil || voice != nil && UUID(uuidString: revision ?? "")?.uuidString.lowercased() == revision else {
            throw BridgeError.failed
        }
        let env = clientEnvironment
        let invocation = voice != nil || cancellableRead ? InterruptibleCLIInvocation() : nil
        let perform: @Sendable () throws -> Data = {
            guard let source = env["HARNESS_CLI"], source.hasPrefix("/"),
                  let node = env["HARNESS_NODE"], node.hasPrefix("/") else { throw BridgeError.setup }
            let process = Process(), stdin = Pipe(), stdout = Pipe()
            process.executableURL = URL(fileURLWithPath: node)
            process.arguments = voice.map { [source,"voice",$0] + (revision.map { [$0] } ?? []) } ?? [source, "rpc"]
            process.environment = env.filter { ["HOME", "PATH", "HARNESS_HOME", "TMPDIR", "LANG"].contains($0.key) }
            process.standardInput = stdin
            process.standardOutput = stdout
            process.standardError = FileHandle.nullDevice
            if let invocation {
                // A cancelled child can close stdin during the request write.
                guard fcntl(stdin.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1) == 0 else { throw BridgeError.failed }
                try invocation.launch(process)
            } else {
                try process.run()
            }
            defer {
                if let invocation {
                    invocation.stop()
                    process.waitUntilExit()
                } else if process.isRunning {
                    process.terminate()
                }
            }
            try stdin.fileHandleForWriting.write(contentsOf: input)
            try stdin.fileHandleForWriting.close()
            var data = Data()
            while let chunk = try stdout.fileHandleForReading.read(upToCount: 65536), !chunk.isEmpty {
                guard data.count + chunk.count <= (voice == "speak" ? 8388608 : 1048576) else { throw BridgeError.failed }
                data.append(chunk)
            }
            process.waitUntilExit()
            if voice == "rewrite", process.terminationReason == .exit, process.terminationStatus == 65 {
                throw RequestError(code:"VOICE_OUTPUT",reason:"The model did not return one usable line. No proposal was saved. Enter your wording manually.")
            }
            guard !data.isEmpty, voice == nil || process.terminationStatus == 0 else { throw BridgeError.failed }
            return data
        }
        guard let invocation else { return try await Task.detached(priority: .userInitiated, operation: perform).value }
        return try await withTaskCancellationHandler {
            try Task.checkCancellation()
            do {
                let data = try await Task.detached(priority: .userInitiated, operation: perform).value
                try Task.checkCancellation()
                return data
            } catch {
                try Task.checkCancellation()
                throw error
            }
        } onCancel: {
            invocation.stop()
        }
    }
}

struct RequestError: LocalizedError {
    let code: String
    let reason: String
    var errorDescription: String? { reason }
}

private struct ChatProject: Equatable {
    let id, checkout, grant, revision: String
    let lab: Bool

    init?(_ info: Record) {
        guard info.str("authority") == "local", info["detached"] as? Bool == false,
              info["available"] as? Bool == true, let fixture = info["lab"] as? Bool,
              !fixture || info["enabled"] as? Bool == true else { return nil }
        id = info.str("id")
        checkout = info.str("checkoutGeneration")
        grant = info.str("grantRevision")
        revision = info.str("localRevision")
        lab = fixture
    }
}

struct RelatedTaskScope: Identifiable, Equatable {
    let id, context, profile, filter, project, name, workItem, task, taskRevision, tab: String
    let title, revision: String
    private let authority: ChatProject

    @MainActor init?(_ m: RigState) {
        guard m.selected, !m.context.isEmpty, !m.profileID.isEmpty,
              m.activeProject.isEmpty || m.activeProject == m.source,
              let row = privatePresentationProject(m.projects,id:m.source),
              let authority = ChatProject(row), !authority.checkout.isEmpty,
              !m.work.str("workItemId").isEmpty, !m.work.str("taskId").isEmpty,
              !m.work.str("workRevision").isEmpty else { return nil }
        id = m.session
        context = m.context
        profile = m.profileID
        filter = m.activeProject
        project = m.source
        name = row.str("name")
        workItem = m.work.str("workItemId")
        task = m.work.str("taskId")
        taskRevision = m.taskRevision
        tab = m.taskTab
        title = m.work.taskDisplayTitle
        revision = m.work.str("workRevision")
        self.authority = authority
    }

    func matchesProject(_ row: Record) -> Bool {
        row.str("name") == name && ChatProject(row) == authority
    }

    func input(_ objective: String) -> Record {
        ["workItemId":workItem,"objective":objective,"expectedRevision":revision,"target":"checkout",
         "relatedTo":["taskId":task,"sessionId":id,"checkoutGeneration":authority.checkout]]
    }

    @MainActor func matchesSelection(_ m: RigState) -> Bool {
        guard let now = Self(m) else { return false }
        // Creating a sibling advances the work revision and gives a
        // formerly unnumbered source task its own display number.
        return now.id == id && now.context == context && now.profile == profile && now.filter == filter &&
            now.authority == authority && now.name == name && now.workItem == workItem &&
            now.task == task && now.taskRevision == taskRevision && now.tab == tab
    }
}

private struct ChatFocus: Equatable {
    let project: ChatProject
    let context, profile, scope, workItem, task, session, taskRevision, checkpointRevision, panel: String
    let attachment, page: UUID?

    func matches(_ snapshot: Record) -> Bool {
        snapshot.str("workItemId") == workItem && snapshot.str("taskId") == task &&
            snapshot.str("taskRevision") == taskRevision && snapshot.str("checkpointRevision") == checkpointRevision &&
            snapshot.rows("sessions").contains { $0.str("sessionId") == session }
    }
}

private enum ChatHistoryScope: Equatable {
    case plain
    case workspace(ChatFocus)
    case checkpoint(ChatFocus)
}

@MainActor @Observable
final class RigState {
    var context = ""
    private(set) var capabilities = Set<String>()
    private(set) var profileID = ""
    var projects = [Record]()
    var items = [Record]()
    var inboxState = "all"
    var hasResolutionView = false
    var choices = [Record]()
    var lastPrompt = ""
    var question = ""
    private(set) var answerDetails:[String] = []
    var answer = "" { didSet { answerDetails = [] } }
    var turn = ""
    private var requests: [(scope:String, text:String)] = []
    var recentRequests: [String] { requests.filter { $0.scope == activeProject }.map { $0.text } }
    func forgetRequests() { requests.removeAll() }
    static let voiceCommand = "./rig start --voice"
    var showingVoiceHelp = false
    let voice = NativeVoice()
    let workVoice = NativeVoice()
    var workVoiceStream = UUID().uuidString.lowercased()
    var pendingVoiceSessions = [Record]()
    var inference = false
    var answerFallbackModel: String?
    var briefing = [Record]()
    var briefingSummary = ""
    var taskTab = "overview"
    var sessionChoices = [Record]()
    var choiceTask: Record = [:]
    var noteChoices = [Record]()
    let sourceFiles = SourceFileState()
    let guide = NativeGuideSession()
    var navigationProposal: AssistantNavigationProposal?
    var workspaceSwitch: WorkspaceSwitch? {
        didSet { if workspaceSwitch == nil { switchPage = nil } }
    }
    var switchPage: WebGuidePage?
    var switchProjectID: String?
    let webGuide = WebGuideSession()
    private var turns = [[String:String]]()
    private var turnRevision: String?
    private var conversationGeneration = UUID()
    private var historyScope: ChatHistoryScope?
    private var answerRevision: String?
    private var includesTranscribedWords = false
    private var transcriptRevision: String?
    var notice = ""
    var activeProject = ""
    private var foreground: Task<Void, Never>?
    var runningAction: Bool { foreground != nil }
    private var backgroundSave: Task<Void, Error>?
    var busy: Bool { runningAction || backgroundSave != nil }
    var making = false
    var legacy = false
    var work: Record = [:]
    var session = ""
    var checkpoint: Record = [:] {
        didSet {
            if oldValue.str("checkpointRevision") != checkpoint.str("checkpointRevision") {
                invalidateCheckpointSharing()
            }
        }
    }
    static let noteFields = ["nextStep", "objective", "blocker", "failedApproaches", "unresolved"]
    var notes: [String:String] = [:]
    var next: String {
        get { notes["nextStep"] ?? "" }
        set { notes["nextStep"] = newValue }
    }
    var dirtyNote = false
    var dirtyFlow = false
    var draft: Record = [:]
    var flow: Record = [:]
    var simulation: Record = [:]
    var lab: Record = [:]
    var sessions = [String]()
    var documents = [Record]()
    var mode = "exponential"
    var delay = 2
    var incident = ""
    var alternative = ""
    var proposed: Record = [:]
    var pendingTitle = ""
    var body: Record = [:]
    var draftBody: Record = [:]
    var threads = [Record]()
    var discussion: Record = [:]
    var suggestion: Record = [:]
    var comment: Record = [:]
    var reply = ""
    var replacement = ""
    var textMode = false
    var confirmRevision = false
    var commitCandidate: (id:String, revision:String, generation:String)?
    var history = [Record]()
    var previous: Record = [:]
    var showHistory = false
    var conflict: Record = [:]
    let editor = EditorLink()
    private var autoSave: Task<Void, Never>?
    private var epoch = 0
    private var recentSessions = [[String]:String]()
    private var requireFreshChoice = Set<[String]>()

    var selected: Bool { !session.isEmpty }
    var source: String { work.str("projectId") }
    var taskKeys: Record { ["workItemId":work.str("workItemId"), "taskId":work.str("taskId")] }
    var target: Record { taskKeys.plus(["sessionId":session]) }
    var taskRevision: String { work.str("taskRevision","1") }
    var kind: String { work.str("kind") }
    var isFeature: Bool { kind == "feature" }
    var isIncident: Bool { kind == "incident" }
    func isLabProject(_ id: String) -> Bool { projects.first { $0.str("id") == id }?["lab"] as? Bool == true }
    var isLab: Bool { isLabProject(source) }
    var relayTask: Bool {
        isLab && projects.first { $0.str("id") == source }?["enabled"] as? Bool == true &&
            ((isFeature && work.str("reference") == "DEV-284") || (isIncident && work.str("reference") == "INC-42"))
    }
    var assistantTasks: [Record] {
        items.filter { !$0.str("taskId").isEmpty && (activeProject.isEmpty || $0.str("projectId") == activeProject) }
    }
    var currentFlow: Record { isFeature ? ["mode":mode,"delay":delay,"alternative":alternative] : ["text":incident] }

    @discardableResult
    func rpc(_ operation: String, _ input: Record = [:], project: String? = nil, scoped: Bool = false) async throws -> Record {
        var fields = scoped ? input.plus(target) : input
        if operation != "project.list" { fields["contextId"] = context }
        var wire: Record = ["operation":operation,"input":fields]
        if let id = scoped ? source : project { wire["projectId"] = id }
        let generation = epoch
        let encoded = try JSONSerialization.data(withJSONObject: wire, options:.withoutEscapingSlashes)
        let refreshPreferences = PersonalPresentationState.invalidatingMutations.contains(operation)
        var hintsChanged = refreshPreferences
        defer {
            // A lost write receipt is also a reason to stop showing cached
            // hints. This only invalidates reads and never repeats the write.
            if hintsChanged, generation == epoch, selected, wire.str("projectId") == source,
               fields.str("contextId") == context {
                sourceFiles.presentation.invalidateSuggestions(self,refreshPreferences:refreshPreferences)
            }
        }
        let cancellable = ["guide.journeyRead","context.forgeRead","discovery.inspect","onboarding.compare","onboarding.advice","goal.options","goal.resourcePreview","context.revisionPreview","research.select","research.answer","research.resources","research.resourceRead",
                           "research.directReview","research.directRead","incident.metricReview","incident.metricRead","incident.updates",
                           "incident.pagerReview","incident.pagerRead","incident.logReview","incident.logRead","delivery.pullReview","delivery.pullRead","delivery.actionsReview","delivery.actionsRead","delivery.branchReview","delivery.branchRead",
                           "assistant.drive","assistant.command","assistant.focus","assistant.panelGuide","delivery.changeSuggest","delivery.repairSuggest"]
        let connectionReport = operation == "sync.status" && fields.str("report") == "recovery"
        let bytes = try await (operation == "session.resume" ? Bridge.resume(encoded) :
            Bridge.transport(encoded, cancellableRead: connectionReport || cancellable.contains(operation)))
        guard generation == epoch, operation == "project.list" || fields.str("contextId") == context else { throw CancellationError() }
        guard let data = try JSONSerialization.jsonObject(with: bytes) as? Record else { throw BridgeError.failed }
        if data["ok"] as? Bool == true, let result = data["result"] as? Record {
            // Ordinary RPC must never receive protected views.
            guard result["managedView"] == nil else {
                throw RequestError(code:"NOT_AVAILABLE", reason:"This result requires a protected view.")
            }
            hintsChanged = hintsChanged || result["privateHintsChanged"] as? Bool == true || result["recovered"] as? Bool == true
            return result
        }
        throw RequestError(code:data.obj("error").str("code"),reason:data.obj("error").str("message","Local request failed.") + " (\(operation))")
    }

    func handle(_ error: Error) {
        if error is CancellationError { return }
        if voice.conversing { voice.cancel() }
        if let failure = error as? RequestError {
            if ["NOT_AVAILABLE","DENIED","INVALID_CONTEXT","ACCESS_DENIED","UNAUTHORIZED"].contains(failure.code) {
                clear()
            }
            if failure.code.hasPrefix("STALE") { suggestion = [:]; proposed = [:] }
        }
        notice = error.localizedDescription
    }

    func run(_ action: @escaping @MainActor () async throws -> Void) {
        guard !runningAction else { return }
        let pending = backgroundSave, generation = epoch
        notice = ""
        foreground = Task {
            defer { foreground = nil }
            do {
                try await pending?.value
                guard generation == epoch else { return }
                try await action()
            } catch { handle(error) }
        }
    }
    func clear() {
        if selected { requireFreshChoice.insert(taskKey(work)) }
        sourceFiles.clear()
        recentSessions.removeAll()
        forgetRequests()
        turn = ""; showingVoiceHelp = false
        autoSave?.cancel()
        hasResolutionView = false; inboxState = "all"
        answer = ""; question = ""; choices = []; items = []; projects = []; context = ""; activeProject = ""
        briefing = []; briefingSummary = ""; profileID = ""; capabilities = []; dismissSessionChoices()
        resetTask()
    }
    func resetTask() {
        workspaceSwitch = nil
        navigationProposal = nil
        guide.revoke()
        webGuide.detach()
        epoch += 1
        clearPrompt()
        session = ""; work = [:]; notes = [:]; draft = [:]; checkpoint = [:]; sessions = []
        documents = []; lab = [:]; proposed = [:]; flow = [:]; simulation = [:]
        delay = 2; mode = "exponential"; incident = ""; alternative = ""
        dirtyNote = false; dirtyFlow = false; conflict = [:]; pendingTitle = ""
        noteChoices = []; taskTab = "overview"
        closeDocument()
        sourceFiles.closeScope()
    }
    func verifyAccess() async {
        guard selected, !busy else { return }
        // Two tasks can share a project. A result for the previous selection
        // (including a failed transport) cannot decide the new one's access.
        let scope = (epoch, context, source)
        func current() -> Bool { !Task.isCancelled && scope == (epoch, context, source) }
        do {
            let info = try await rpc("project.get",project:source)
            guard current() else { return }
            guard info.str("id") == source, let baseline = projects.first(where:{ $0.str("id") == source }) else {
                throw BridgeError.failed
            }
            let checkoutChanged = info.str("checkoutGeneration") != baseline.str("checkoutGeneration") ||
                info.str("authority") != baseline.str("authority") ||
                info["detached"] as? Bool != baseline["detached"] as? Bool ||
                info["available"] as? Bool != baseline["available"] as? Bool
            if checkoutChanged || (isLab && (info["enabled"] as? Bool != true || info.str("grantRevision") != baseline.str("grantRevision"))) {
                clear()
                notice = checkoutChanged ? "Project access changed. Refresh your workspace." : "Fixture access changed. Refresh your workspace."
            }
        } catch {
            guard current() else { return }
            clear()
            notice = "Could not verify access. Refresh your workspace."
        }
    }
    private func loadProjects() async throws {
        if selected { try await leave() }
        let start = try await rpc("project.list")
        let fresh = start.str("contextId")
        guard !fresh.isEmpty else { throw BridgeError.failed }
        // Never pair a new grant baseline with evidence from an older view.
        if !context.isEmpty && context != fresh { clear() }
        context = fresh
        profileID = start.str("profileId")
        capabilities = Set(start["capabilities"] as? [String] ?? [])
        projects = start.rows("projects")
    }
    func refresh() async throws {
        try await loadProjects()
        try await inbox()
    }
    func refreshBriefing() async throws {
        let selectedProject = activeProject
        let result = try await rpc("assistant.brief",project:selectedProject.isEmpty ? nil : selectedProject)
        guard activeProject == selectedProject else { return }
        briefing = result.rows("items")
        briefingSummary = result.str("summary")
    }
    func inbox(state: String? = nil) async throws {
        let filter = state ?? inboxState
        if context.isEmpty { try await loadProjects() }
        do {
            try await readInbox(filter)
        } catch let error as RequestError where error.code == "INVALID_CONTEXT" {
            // Restart just this read, once. Discard every old page and cursor.
            let wasSelected = selected
            clear()
            try await loadProjects()
            try await readInbox(filter)
            if wasSelected { notice = "Session expired. Reopen your task and use Sessions to resume a saved draft." }
        }
    }
    private func readInbox(_ filter: String) async throws {
        let owner = context
        var protectedView = true
        var page: Record = ["limit":100, "state":filter], rows = [Record](), cursors = Set<String>()
        repeat {
            let response = try await rpc("inbox.list", page)
            guard owner == context else { throw CancellationError() }
            protectedView = protectedView && response.str("resolutionView") == "team.resolutions"
            rows += response.rows("items")
            guard let next = response["nextCursor"] as? String else { break }
            guard !next.isEmpty, cursors.insert(next).inserted else { throw BridgeError.failed }
            page["cursor"] = next
        } while !Task.isCancelled
        try Task.checkCancellation()
        hasResolutionView = protectedView
        inboxState = filter
        items = rows
        // Siblings can be added in another window. Keep the selected
        // session's own checkpoint and draft revisions unchanged.
        if selected, let row = rows.first(where: {
            $0.str("projectId") == source && $0.str("workItemId") == work.str("workItemId") &&
                $0.str("taskId") == work.str("taskId")
        }), !row.str("workRevision").isEmpty {
            work["workRevision"] = row["workRevision"]
            work["taskNumber"] = row["taskNumber"]
        }
    }
    func markUpdatesSeen(_ token: String) async throws {
        guard !token.isEmpty, checkpoint.str("reviewToken") == token else { return }
        try await rpc("work.review", ["reviewToken":token], scoped:true)
        try await refreshTaskSignals()
    }
    func refreshTaskSignals() async throws {
        let fresh = try await rpc("work.get", scoped:true)
        guard fresh.str("checkpointRevision") == checkpoint.str("checkpointRevision") else {
            // The notes on screen still belong to their original base.
            invalidateCheckpointSharing()
            checkpoint["reviewToken"] = nil
            checkpoint["contextSummary"] = nil
            notice = "The checkpoint changed. Reopen this session to review it."
            return
        }
        checkpoint = fresh
        try await inbox()
    }
    func consult(_ dataset:String, _ scenario:String) async throws -> String {
        try await flush()
        let result = try await rpc("lab.read",["case":scenario,"dataset":dataset],scoped:true)
        guard result["synthetic"] as? Bool == true, result.str("dataset") == dataset, result.str("case") == scenario else {
            throw BridgeError.failed
        }
        if dataset == "work" { try await refreshTaskSignals() }
        return result.str("summary")
    }
    func seed() async throws {
        let result = try await rpc("lab.seed",["route":"mixed"])
        try await refresh()
        activeProject = result.str("projectId")
    }
    func home() async throws {
        try await leave()
        resetTask()
        try await inbox()
    }
    private var chatFocus: ChatFocus? {
        guard selected, activeProject.isEmpty || activeProject == source,
              let info = projects.first(where: { $0.str("id") == source }), let project = ChatProject(info),
              !checkpoint.str("checkpointRevision").isEmpty, !checkpoint.str("taskRevision").isEmpty else { return nil }
        let focus = ChatFocus(project:project, context:context, profile:profileID, scope:activeProject,
                              workItem:work.str("workItemId"), task:work.str("taskId"), session:session,
                              taskRevision:checkpoint.str("taskRevision"), checkpointRevision:checkpoint.str("checkpointRevision"),
                              panel:taskTab, attachment:webGuide.attachmentID, page:webGuide.presentedPage?.ticket)
        return focus.matches(checkpoint) ? focus : nil
    }
    var canAttachCheckpoint: Bool { chatFocus != nil }
    private func invalidateCheckpointSharing() {
        guard voice.includeCheckpoint || (historyScope != nil && historyScope != .plain) else { return }
        voice.includeCheckpoint = false
        resetConversation()
    }
    private func forgetHistory() {
        turns = []
        turnRevision = nil
        historyScope = nil
    }
    func clearPrompt() {
        conversationGeneration = UUID()
        workspaceSwitch = nil
        navigationProposal = nil
        voice.reset();forgetHistory();includesTranscribedWords = false;transcriptRevision = nil;inference = false
        privateAnswer = false; answerRevision = nil
        question = ""; lastPrompt = ""; choices = []; answer = ""; turn = ""
    }
    func cancelPrompt() async throws {
        clearPrompt()
        _ = try await rpc("assistant.clear")
    }
    func ask(checkpoint includeSavedCheckpoint: Bool? = nil, speechGeneration: UUID? = nil) async throws {
        let scope = activeProject, text = question, prior = epoch, inputSession = session
        let conversation = conversationGeneration
        let focus = chatFocus, attached = includeSavedCheckpoint ?? voice.includeCheckpoint
        let originalTab = taskTab, originalAttachment = webGuide.attachmentID
        let originalPage = webGuide.presentedPage
        func samePage() -> Bool {
            webGuide.attachmentID == originalAttachment && webGuide.presentedPage == originalPage
        }
        var modelRevision = voice.revision
        if includesTranscribedWords && transcriptRevision != modelRevision { modelRouteChanged(); return }
        func current() -> Bool {
            !Task.isCancelled && conversation == conversationGeneration && samePage() && prior == epoch && scope == activeProject &&
                text == question && inputSession == session &&
                focus == chatFocus && (includeSavedCheckpoint != nil || attached == voice.includeCheckpoint) &&
                modelRevision == voice.revision &&
                (speechGeneration == nil || speechGeneration == voice.generation)
        }
        guard current() else { return }
        guard !attached || focus != nil else {
            invalidateCheckpointSharing()
            throw RequestError(code:"STALE",reason:"Open a local task and review its saved checkpoint before attaching it.")
        }
        let expectedScope = focus.map { attached ? ChatHistoryScope.checkpoint($0) : .workspace($0) }
        if turnRevision != modelRevision || (historyScope != .plain && historyScope != expectedScope) {
            forgetHistory()
        }
        if !voice.conversing && speechGeneration == nil { voice.cancel() }
        let audioGeneration = voice.generation
        switchProjectID = nil
        workspaceSwitch = nil
        navigationProposal = nil
        let navigationScope = GuideScope(model:self)
        var request: Record = ["text":text,"surface":"mac"]
        if !turn.isEmpty && !choices.isEmpty { request["previousTurnId"] = turn }
        if selected && (scope.isEmpty || scope == source) {
            request["focus"] = target.plus(["projectId":source])
            if originalAttachment != nil {
                if let originalPage { request["panel"] = "offline " + originalPage.route.rawValue }
            } else if ["overview","checkpoint","documents","files","activity","sources"].contains(originalTab) {
                request["panel"] = originalTab
            }
        }
        let response = try await rpc("assistant.route",request,project:scope.isEmpty ? nil : scope)
        // Initial voice discovery can finish during a typed, local navigation lookup.
        // Never carry a transcript or a provider request across a revision change.
        if modelRevision == nil, speechGeneration == nil, !includesTranscribedWords,
           response.str("chat") == "never", ["switch","navigation"].contains(response.str("intent")) {
            modelRevision = voice.revision
        }
        guard current() else { return }
        requests.removeAll { $0.scope == scope && $0.text == text }
        requests.insert((scope,text),at:0)
        requests = Array(requests.prefix(12))
        lastPrompt = ""
        turn = response.str("turnId")
        choices = response.rows("choices")
        answer = response.str("summary")
        // Keep expanded detail out of model history and spoken summaries.
        if response.str("intent") == "context", response.str("chat") == "never",
           response["contextual"] as? Bool == true, selected {
            answerDetails = response.rows("sections").map { $0.str("summary") }
                .filter { !$0.isEmpty && !answer.contains($0) }
        }
        answerRevision = modelRevision
        privateAnswer = response["contextual"] as? Bool == true || !choices.isEmpty
        inference = false
        func validateAttachment(_ focus: ChatFocus) async throws {
            let fresh: Record
            do {
                fresh = try await rpc("assistant.focus",["turnId":response.str("turnId")],scoped:true)
            } catch {
                guard current() else { throw CancellationError() }
                forgetHistory()
                invalidateCheckpointSharing()
                throw error
            }
            guard current() else { throw CancellationError() }
            guard fresh.int("version") == 1, ChatProject(fresh.obj("project")) == focus.project else {
                clear()
                throw RequestError(code:"ACCESS_DENIED",reason:"Project access changed. Refresh your workspace.")
            }
            guard fresh.str("workItemId") == focus.workItem, fresh.str("taskId") == focus.task,
                  fresh.str("sessionId") == focus.session, fresh.str("taskRevision") == focus.taskRevision,
                  fresh.str("checkpointRevision") == focus.checkpointRevision else {
                forgetHistory()
                invalidateCheckpointSharing()
                throw RequestError(code:"STALE",reason:"The checkpoint changed. Reopen this session to review it before asking again.")
            }
        }
        if voice.canChat && ["question","general"].contains(response.str("chat")) &&
            (attached || response.str("status") == "unavailable") {
            let workspace = !attached && voice.talkLocal && focus != nil ? response.str("workspace") : ""
            let bound = attached || !workspace.isEmpty
            let nextScope: ChatHistoryScope? = bound ? expectedScope : (privateAnswer ? nil : .plain)
            // A private answer without a current binding is never reusable.
            let history = nextScope != nil && historyScope == nextScope && turnRevision == modelRevision ? turns : []
            let usesPrivateFacts = bound || privateAnswer
            var input: Record = ["text":text,"context":""]
            if bound, let focus {
                try await validateAttachment(focus)
                if attached {
                    input["checkpoint"] = ["contextId":context,"turnId":response.str("turnId"),
                                           "checkpointRevision":focus.checkpointRevision]
                } else {
                    input["workspace"] = workspace
                }
            }
            guard current() else { return }
            input["history"] = history
            if historyScope != .plain { forgetHistory() }
            let responseText: (text: String, fallbackModel: String?)
            do {
                let data = try JSONSerialization.data(withJSONObject:input,options:.withoutEscapingSlashes)
                if let speechGeneration {
                    let revision = modelRevision
                    responseText = try await voice.withSpokenRead(owner:speechGeneration) {
                        try await NativeVoice.textReply("ask",data,revision:revision)
                    }
                } else {
                    responseText = try await NativeVoice.textReply("ask",data,revision:modelRevision)
                }
            }
            catch {
                guard current() else { return }
                await voice.check()
                if modelRevision != voice.revision { modelRouteChanged() }
                else if attached, let focus, current() {
                    try await validateAttachment(focus)
                }
                throw error
            }
            guard current() else { return }
            if bound, let focus {
                try await validateAttachment(focus)
            }
            guard current() else { return }
            let reply = responseText.text
            answerFallbackModel = responseText.fallbackModel
            turns = nextScope == nil ? [] : Array((history + [["role":"user","content":text],["role":"assistant","content":reply]]).suffix(6))
            turnRevision = modelRevision
            historyScope = nextScope
            privateAnswer = usesPrivateFacts
            answerRevision = modelRevision
            answer = reply;choices = [];turn = "";inference = true
        }
        guard current() else { return }
        lastPrompt = text
        question = ""
        includesTranscribedWords = false
        transcriptRevision = nil
        if response.str("intent") == "switch",let action = WorkspaceSwitch(rawValue:response.str("switchTo")) {
            voice.cancel()
            guard originalTab == taskTab, originalAttachment == nil || originalPage != nil,
                  navigationScope == GuideScope(model:self) else {
                answer = "The workspace changed. Ask again in the current view."
                return
            }
            switchProjectID = response["projectId"] as? String
            switchPage = originalPage
            workspaceSwitch = action
            return
        }
        if response.str("intent") == "navigation", let target = GuideTarget(rawValue:response.str("target")) {
            voice.cancel()
            guard let navigationScope, GuideScope(model:self) == navigationScope,
                  originalTab == taskTab, originalAttachment == nil || originalPage != nil else {
                answer = "The workspace changed. Ask again in the current view."
                return
            }
            navigationProposal = AssistantNavigationProposal(id:UUID(),target:target,scope:navigationScope,page:originalPage)
            return
        }
        if voice.generation == audioGeneration {
            let text = narration
            if text.isEmpty {
                if voice.conversing { voice.endConversation() }
            } else if voice.conversing { voice.reply(text) }
            else if voice.speaking { voice.read(text) }
        }
    }
    private var privateAnswer = false
    var narration:String {
        guard answerRevision == voice.revision,
              !privateAnswer || (answerRevision != nil && voice.speakLocal) else { return "" }
        let titles = choices.prefix(3).map{$0.str("title")}.filter{!answer.contains($0)}
        return String(([answer]+titles).joined(separator:" ").prefix(1600))
    }
    func resetConversation(){
        conversationGeneration = UUID()
        workspaceSwitch = nil
        navigationProposal = nil
        voice.cancel();forgetHistory();inference = false;lastPrompt = "";choices = [];answer = "";turn = ""
        privateAnswer = false; answerRevision = nil
    }
    func setTranscribedQuestion(_ text: String) {
        includesTranscribedWords = true
        transcriptRevision = voice.revision
        question = text
    }
    func modelRouteChanged() {
        resetConversation()
        if includesTranscribedWords { question = ""; includesTranscribedWords = false; transcriptRevision = nil }
    }
    func select(_ choice: Record, explicitStart: Bool = true) async throws {
        let item = try await rpc("assistant.select",["turnId":turn,"workItemId":choice.str("workItemId"),
                                                    "taskId":choice.str("taskId")],project:choice.str("projectId"))
        choices = []; answer = ""; turn = ""
        try await selectTask(item, explicitStart:explicitStart)
    }
    func create(_ title: String, _ objective: String, _ kind: String, _ project: String) async throws {
        guard let p = projects.first(where: { $0.str("id") == project }) else { return }
        let created = try await rpc("work.create",["title":title,"kind":kind],project:project)
        let task = try await rpc("task.create",["workItemId":created.str("workItemId"),"expectedRevision":created.str("revision"),
                                                "objective":objective,"target":p["lab"] as? Bool == true ? "fixture" : "checkout"],project:project)
        making = false
        try await inbox(state:"all")
        if let item = items.first(where: { $0.str("projectId") == project && $0.str("workItemId") == created.str("workItemId") && $0.str("taskId") == task.str("taskId") }) {
            try await open(item)
        }
    }

    private func sessionKey(_ item: Record) -> [String] {
        [context] + taskKey(item)
    }
    private func taskKey(_ item: Record) -> [String] {
        [item.str("projectId"),item.str("workItemId"),item.str("taskId")]
    }

    // Sidebar selections retain identifiers only. No checkpoint, permissions,
    // document bodies or fixture evidence survive in the switch history.
    func dismissSessionChoices() {
        choiceTask = [:]; sessionChoices = []
    }

    func selectTask(_ item: Record, explicitStart: Bool = true, preferExisting: Bool = false) async throws {
        if let rows = try await openOrOfferSessions(item,explicitStart:explicitStart,preferExisting:preferExisting) {
            sessionChoices = rows
            choiceTask = item
        }
    }

    func addRelatedTask(_ scope: RelatedTaskScope, objective: String, admit: () throws -> Void,
                        submitting: () -> Void) async throws {
        func check() throws {
            try Task.checkCancellation()
            try admit()
            guard scope.matchesSelection(self) else { throw CancellationError() }
            guard pendingTitle.isEmpty, question.isEmpty, !pendingDiscussion,
                  !dirtyNote, !dirtyFlow, !sourceFiles.hasPendingChanges, body.isEmpty,
                  webGuide.attachmentID == nil else {
                throw RequestError(code:"DRAFT_PENDING",reason:"Finish open edits and unsent messages and close the attached browser first.")
            }
        }
        func verifyProject() async throws {
            let fresh = try await rpc("project.get",project:scope.project)
            try check()
            guard scope.matchesProject(fresh) else {
                throw RequestError(code:"STALE",reason:"The project changed. Refresh and reopen the task.")
            }
        }
        try admit()
        guard scope == RelatedTaskScope(self), !objective.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,
              objective.unicodeScalars.count <= 2000 else { throw CancellationError() }
        try await leave()
        try check()
        try await verifyProject()
        guard scope == RelatedTaskScope(self) else {
            throw RequestError(code:"STALE",reason:"The task changed. Close and review the current task.")
        }
        submitting()
        let created = try await rpc("task.create",scope.input(objective),project:scope.project)
        try check()
        let newID = created.str("taskId")
        guard created.str("workItemId") == scope.workItem, UUID(uuidString:newID) != nil,
              newID != scope.task else { throw BridgeError.failed }
        try await inbox(state:"all")
        try check()
        guard let row = items.first(where: {
            $0.str("projectId") == scope.project && $0.str("workItemId") == scope.workItem &&
                $0.str("taskId") == newID && $0.int("taskNumber") > 1
        }) else { throw BridgeError.failed }
        try await verifyProject()
        try await open(row,admit:check)
    }

    // Only the GUI presents a sheet. The command panels retain the exact
    // alternatives without changing the active window, task or session.
    func openOrOfferSessions(_ item: Record, explicitStart: Bool, preferExisting: Bool,
                             admit: () throws -> Void = {}) async throws -> [Record]? {
        try Task.checkCancellation()
        try admit()
        if let id = recentSessions[sessionKey(item)] {
            try await open(item,resume:id,admit:admit)
            return nil
        }
        let generation = epoch, key = sessionKey(item)
        try await leave()
        try Task.checkCancellation()
        try admit()
        guard generation == epoch, key == sessionKey(item) else { throw CancellationError() }
        let scope: Record = ["workItemId":item.str("workItemId"),"taskId":item.str("taskId")]
        let result = try await rpc("work.get",scope,project:item.str("projectId"))
        try Task.checkCancellation()
        try admit()
        guard generation == epoch, key == sessionKey(item) else { throw CancellationError() }
        guard let rows = result["sessions"] as? [Record],
              result.str("workItemId") == scope.str("workItemId"), result.str("taskId") == scope.str("taskId")
        else { throw BridgeError.failed }
        let draftSessions = Set(result.rows("drafts").map { $0.str("sessionId") })
        let available = rows.filter { !$0.str("sessionId").isEmpty }.map { row in
            row.plus(["hasDraft":row["hasDraft"] as? Bool == true || draftSessions.contains(row.str("sessionId"))])
        }
        let requiresChoice = requireFreshChoice.contains(taskKey(item))
        switch available.count {
        case _ where explicitStart && (available.isEmpty || (requiresChoice && !preferExisting)): try await open(item,admit:admit)
        case 1 where !requiresChoice: try await open(item,resume:available[0].str("sessionId"),admit:admit)
        default: return available
        }
        return nil
    }

    func open(_ item: Record, resume id: String? = nil, intake: Record? = nil,
              admit: () throws -> Void = {}) async throws {
        if let intake {
            guard let id, !id.isEmpty, intake.obj("incoming").str("sessionId") == id else { throw BridgeError.failed }
        }
        try await backgroundSave?.value
        try Task.checkCancellation()
        try admit()
        epoch += 1
        let generation = epoch, key = sessionKey(item), project = item.str("projectId")
        let oldTab = taskTab
        let sameSession = id == session && key == sessionKey(work)
        let rememberedNote = sameSession ? draft.str("draftId") : ""
        try await leave()
        try Task.checkCancellation()
        try admit()
        guard epoch == generation, sessionKey(item) == key else { throw CancellationError() }
        let input: Record = ["workItemId":item.str("workItemId"), "taskId":item.str("taskId")]
        let opened: Record, latest: Record, flows: [Record], listing: Record
        if let id {
            let snapshot = try await rpc("session.resume",input.plus(["sessionId":id]),project:project)
            latest = snapshot.obj("checkpoint")
            if let intake {
                guard latest.obj("incoming").str("sessionId") == id,
                      latest.str("taskRevision") == intake.str("taskRevision"),
                      latest.str("checkpointRevision") == intake.str("checkpointRevision") else {
                    throw RequestError(code:"STALE_REVISION",reason:"The assignment changed. List assignments again.")
                }
            }
            guard !id.isEmpty, snapshot.str("sessionId") == id,
                  !snapshot.str("taskRevision").isEmpty, !snapshot.str("checkpointRevision").isEmpty,
                  snapshot.str("taskRevision") == latest.str("taskRevision"),
                  snapshot.str("checkpointRevision") == latest.str("checkpointRevision"),
                  latest.str("workItemId") == item.str("workItemId"), latest.str("taskId") == item.str("taskId"),
                  latest["drafts"] is [Record], latest["checkpoint"] is Record,
                  let drafts = snapshot.obj("flows")["drafts"] as? [Record] else { throw BridgeError.failed }
            opened = ["sessionId":id,"taskRevision":snapshot.str("taskRevision"),"checkpointRevision":snapshot.str("checkpointRevision")]
            flows = drafts
            listing = snapshot.obj("listing")
        } else {
            opened = try await rpc("session.open",input,project:project)
            let scope = input.plus(["sessionId":opened.str("sessionId")])
            latest = try await rpc("work.get",scope,project:project)
            flows = try await rpc("flow.list",scope,project:project).rows("drafts")
            listing = try await rpc("document.list",scope,project:project)
        }
        let rows = try await documentPages(listing, scope:input.plus(["sessionId":opened.str("sessionId")]), project:project)
        try Task.checkCancellation()
        try admit()
        guard epoch == generation, sessionKey(item) == key else { throw CancellationError() }
        // Publish only after every authorized page is available. A failed
        // resume leaves the previous selection and its drafts intact.
        resetTask()
        dismissSessionChoices()
        if sameSession { taskTab = oldTab }
        work = item.plus(opened)
        session = opened.str("sessionId")
        recentSessions[key] = session
        requireFreshChoice.remove(taskKey(item))
        checkpoint = latest
        let drafts = checkpoint.rows("drafts")
        let notesInSession = drafts.filter { $0.str("sessionId") == session }
        if let remembered = notesInSession.first(where:{ $0.str("draftId") == rememberedNote }) {
            loadNote(remembered)
        } else if notesInSession.count == 1 {
            loadNote(notesInSession[0])
        } else {
            loadNote([:])
            noteChoices = notesInSession
        }
        flow = flows.first { $0.str("sessionId") == session && $0.str("kind") == (isFeature ? "retry":"incident") } ?? [:]
        if let n = flow.obj("payload")["delay"] as? Int { delay = n }
        mode = flow.obj("payload").str("mode","exponential")
        incident = flow.obj("payload").str("text")
        alternative = flow.obj("payload").str("alternative")
        documents = rows
        sessions = latest.rows("sessions").map { $0.str("sessionId") }.filter { !$0.isEmpty && $0 != session }
        if id == nil && relayTask { try await readEvidence() }
    }
    func chooseNote(_ note: Record) async throws {
        let latest = try await rpc("work.get",scoped:true)
        guard let fresh = latest.rows("drafts").first(where:{
            $0.str("sessionId") == session && $0.str("draftId") == note.str("draftId") &&
            $0.str("revision") == note.str("revision")
        }) else {
            checkpoint = latest
            noteChoices = latest.rows("drafts").filter { $0.str("sessionId") == session }
            throw RequestError(code:"STALE_REVISION",reason:"The available drafts changed. Choose a draft again.")
        }
        checkpoint = latest
        noteChoices = []
        loadNote(fresh)
    }
    func readEvidence() async throws {
        lab = try await rpc("lab.read",["case":isIncident ? "incident":"feature","dataset":"relay"], scoped:true)
    }
    func edited(note: Bool = false) {
        if note { dirtyNote = true; conflict = [:] } else { dirtyFlow = true; simulation = [:] }
        autoSave?.cancel()
        autoSave = Task {
            do {
                try await Task.sleep(for:.milliseconds(500))
                try await backgroundSave?.value
                while let action = foreground { await action.value }
                try Task.checkCancellation()
            } catch { return }
            // Keep the field focused while saving. Later edits can cancel the
            // debounce timer, but must never cancel or race a submitted write.
            autoSave = nil
            let save = Task {
                defer { backgroundSave = nil }
                do { try await flush() }
                catch {
                    // A newer keystroke must not retry an uncertain write.
                    autoSave?.cancel()
                    throw error
                }
            }
            backgroundSave = save
            do { try await save.value } catch { if !runningAction { handle(error) } }
        }
    }
    func leave() async throws {
        try checkDiscussion()
        if !body.isEmpty && !textMode {
            let ready = await editor.flushed()
            guard ready else { throw RequestError(code:"DRAFT_PENDING",reason:"Finish saving this draft before switching.") }
        }
        try await flush()
        try await sourceFiles.flush(self)
        guard !dirtyNote && !dirtyFlow else {
            throw RequestError(code:"DRAFT_PENDING",reason:"Finish saving the latest changes before switching.")
        }
    }
    private func noteValues(_ body: Record) -> [String:String] {
        Dictionary(uniqueKeysWithValues: Self.noteFields.map { ($0,body.str($0)) })
    }
    func loadNote(_ saved: Record) {
        draft = saved
        notes = noteValues(saved.isEmpty ? checkpoint.obj("checkpoint") : saved.obj("body"))
        dirtyNote = false
        conflict = [:]
        if !saved.isEmpty && saved.str("baseRevision") != checkpoint.str("checkpointRevision") {
            compareNote(saved)
        }
    }
    var notePatch: [String:String] {
        let previous = noteValues(draft.isEmpty ? checkpoint.obj("checkpoint") : draft.obj("body"))
        return notes.filter { previous[$0.key] != $0.value }
    }
    private func compareNote(_ saved: Record) {
        let concurrentDraft = saved.isEmpty || saved.str("revision") != draft.str("revision")
        let latest = concurrentDraft && !saved.isEmpty ? saved.obj("body") : checkpoint.obj("checkpoint")
        let base = concurrentDraft ? draft.obj("body") : saved.obj("base")
        let changes = saved["changes"] as? [String] ?? []
        let collisions = saved["collisions"] as? [String] ?? []
        let fields = Self.noteFields.filter { key in
            changes.contains(key) || base.str(key) != latest.str(key) || base.str(key) != notes[key]
        }
        conflict = ["base":base, "latest":latest, "head":checkpoint.str("checkpointRevision"),
                    "fields":fields, "collisions":collisions, "separate":concurrentDraft,
                    "otherDraft":concurrentDraft && !saved.isEmpty]
    }
    private func refreshComparison() async throws {
        checkpoint = try await rpc("work.get",scoped:true)
        let saved = checkpoint.rows("drafts").first { $0.str("draftId") == draft.str("draftId") } ?? [:]
        compareNote(saved)
    }
    func flush() async throws {
        autoSave?.cancel()
        if dirtyNote && conflict.isEmpty && notePatch.isEmpty { dirtyNote = false }
        if dirtyNote {
            guard conflict.isEmpty else {
                throw RequestError(code:"DRAFT_PENDING",reason:"Review the concurrent draft before switching.")
            }
            let submitted = notes
            let base = draft.str("baseRevision",checkpoint.str("checkpointRevision","0"))
            var input: Record = ["baseRevision":base,"expectedRevision":draft.str("revision","0"),"patch":notePatch]
            if let id = draft["draftId"] { input["draftId"] = id }
            do {
                draft = try await rpc("work.saveDraft",input,scoped:true).plus(["body":submitted])
                dirtyNote = submitted != notes
            } catch let error as RequestError where error.code == "STALE_REVISION" {
                try await refreshComparison()
                throw RequestError(code:"DRAFT_PENDING",reason:"Another client changed this private draft. Review your edits.")
            }
        }
        if dirtyFlow { try await saveFlow() }
    }
    func saveNote() async throws {
        guard conflict.isEmpty else { return }
        try await flush()
        guard !draft.isEmpty, !dirtyNote else { return }
        do {
            try await rpc("work.save",["expectedRevision":draft.str("baseRevision"),"draftId":draft.str("draftId"),"draftRevision":draft.str("revision")],scoped:true)
        } catch let error as RequestError where error.code == "STALE_REVISION" {
            try await refreshComparison()
            return
        }
        draft = [:]
        checkpoint = try await rpc("work.get",scoped:true)
        loadNote([:])
        try await inbox()
    }
    func mergeNote(prefer: String) async throws {
        guard !conflict.isEmpty else { return }
        let revised: Record
        do {
            if conflict["separate"] as? Bool == true {
                guard prefer == "separate" else { return }
                // A second editor changed the same draft. Preserve both copies.
                revised = try await rpc("work.saveDraft",["expectedRevision":"0",
                    "baseRevision":draft.str("baseRevision"),"patch":notes],scoped:true)
            } else {
                guard !dirtyNote, ["draft","latest"].contains(prefer) else { return }
                revised = try await rpc("work.rebaseDraft",["draftId":draft.str("draftId"),
                    "draftRevision":draft.str("revision"),"expectedRevision":conflict.str("head"),
                    "prefer":prefer],scoped:true)
            }
        } catch let error as RequestError where error.code == "STALE_REVISION" {
            try await refreshComparison()
            return
        }
        // Keep comparison controls unavailable until the acknowledged draft has been re-read.
        conflict = ["reload":revised.str("draftId")]
        dirtyNote = false
        try await reloadNote()
    }
    func reloadNote() async throws {
        guard let id = conflict["reload"] as? String else { return }
        checkpoint = try await rpc("work.get",scoped:true)
        guard let saved = checkpoint.rows("drafts").first(where:{ $0.str("draftId") == id && $0.str("sessionId") == session }) else {
            throw RequestError(code:"DRAFT_PENDING",reason:"The draft changed again. Reopen this session to review it.")
        }
        loadNote(saved)
    }
    func saveFlow(preview: Record = [:]) async throws {
        let id = flow.str("draftId",UUID().uuidString.lowercased())
        let contents = currentFlow
        var input: Record = ["draftId":id,"kind":isFeature ? "retry":"incident",
                             "expectedRevision":flow.str("revision","0"),"expectedTaskRevision":taskRevision,"payload":contents]
        if !preview.isEmpty { input = input.plus(preview) }
        else if isIncident && flow.isEmpty && !incident.isEmpty {
            // Establish an independent, explicitly manual draft before applying its first edit.
            let blank = input.plus(["payload":["text":""]])
            flow = try await rpc("flow.saveDraft",blank,scoped:true)
            input["expectedRevision"] = flow.str("revision")
        }
        flow = try await rpc("flow.saveDraft",input,scoped:true)
        dirtyFlow = !NSDictionary(dictionary:contents).isEqual(to:currentFlow)
        if dirtyFlow && backgroundSave == nil {
            throw RequestError(code:"DRAFT_PENDING",reason:"New changes are pending. Keep editing before switching tasks.")
        }
    }
    func simulate() async throws {
        try await flush()
        if flow.isEmpty { try await saveFlow() }
        simulation = try await rpc("flow.simulate",["draftId":flow.str("draftId"),"draftRevision":flow.str("revision")],scoped:true)
    }
    func preview() async throws {
        try await flush()
        if isFeature && flow.isEmpty { try await saveFlow() }
        var input: Record = ["purpose":isFeature ? "design" : "incident", "expectedTaskRevision":taskRevision]
        if isFeature { input["draftId"] = flow.str("draftId"); input["draftRevision"] = flow.str("revision") }
        proposed = try await rpc("assistant.preview",input,scoped:true)
    }
    func confirmPreview() async throws {
        let proposal = proposed
        proposed = [:]
        let token: Record = ["previewId":proposal.str("previewId"),"previewDigest":proposal.str("previewDigest")]
        if isFeature {
            try await newDocument(token)
        } else {
            let previous = (incident,flow)
            incident = proposal.str("text")
            flow = [:]
            do { try await saveFlow(preview:token) }
            catch { (incident,flow) = previous; throw error }
        }
    }
}
