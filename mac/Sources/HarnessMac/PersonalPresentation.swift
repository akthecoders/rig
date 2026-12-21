import SwiftUI

enum EvidencePresentation: String, CaseIterable, Identifiable {
    case compact, expanded
    var id: Self { self }
    var title: String { rawValue.capitalized }
}

// Display hint from the daemon's project list. RPC rechecks current access on every operation.
func privatePresentationProject(_ projects:[Record], id:String) -> Record? {
    guard !id.isEmpty, let project = projects.first(where:{ $0.str("id") == id }),
          project.str("authority") == "local", project["lab"] as? Bool == false,
          project["available"] as? Bool == true, project["detached"] as? Bool != true else { return nil }
    return project
}

struct PersonalPresentationScope: Equatable {
    let context, project, workItem, task, session, taskRevision, profile, checkout, localRevision: String

    @MainActor init?(_ model:RigState) {
        guard model.selected, !model.context.isEmpty, model.capabilities.contains("preference.v1"),
              let project = privatePresentationProject(model.projects,id:model.source) else { return nil }
        context = model.context
        profile = model.profileID
        checkout = project.str("checkoutGeneration")
        localRevision = project.str("localRevision")
        self.project = model.source
        workItem = model.work.str("workItemId")
        task = model.work.str("taskId")
        session = model.session
        taskRevision = model.taskRevision
    }
}

struct PresentationSchedule: Equatable {
    var hour = 9
    var quietStart = 22
    var quietEnd = 7
    var onCall = false

    init() {}
    init?(_ data:Record) {
        guard let hour = data["hour"] as? Int, let quietStart = data["quietStart"] as? Int,
              let quietEnd = data["quietEnd"] as? Int, let onCall = data["onCall"] as? Bool,
              [hour,quietStart,quietEnd].allSatisfy({ (0..<24).contains($0) }) else { return nil }
        self.hour = hour
        self.quietStart = quietStart
        self.quietEnd = quietEnd
        self.onCall = onCall
    }
    var record: Record { ["hour":hour,"quietStart":quietStart,"quietEnd":quietEnd,"onCall":onCall] }
}

struct PersonalPresentationSnapshot {
    struct Suggestion {
        let style: EvidencePresentation
        let expiry: Date
        let reason: String
    }
    let revision: String
    let learning: Bool
    let patternLearning: Bool
    let nextStepLearning: Bool
    let patterns: [String]
    let style: EvidencePresentation?
    let expiry: Date?
    let suggestion: Suggestion?
    let schedule: PresentationSchedule?
    let reminder: String

    init(_ data:Record) throws {
        revision = data.str("revision")
        guard !revision.isEmpty, let learning = data["learning"] as? Bool else { throw BridgeError.failed }
        self.learning = learning
        patternLearning = data["patternLearning"] as? Bool == true
        nextStepLearning = data["nextStepLearning"] as? Bool == true
        patterns = data.rows("patterns").compactMap { row in
            guard let kind = TeamPatternID(rawValue: row.str("patternId")) else { return nil }
            return "\(kind.label) · \(row.int("tasks")) tasks"
        }
        style = EvidencePresentation(rawValue:data.str("style"))
        expiry = Self.date(data["expiresAt"])
        let candidate = data.obj("suggestion")
        if let style = EvidencePresentation(rawValue:candidate.str("style")), let expiry = Self.date(candidate["expiresAt"]) {
            suggestion = Suggestion(style:style,expiry:expiry,reason:candidate.str("reason"))
        } else { suggestion = nil }
        schedule = PresentationSchedule(data.obj("schedule"))
        let note = data.obj("reminder")
        let count = note.int("count")
        reminder = count > 0 && !note.str("reason").isEmpty
            ? note.str("reason") + " · " + String(count) + (count == 1 ? " work item" : " work items") : ""
    }

    func savedStyle(at now:Date = .now) -> EvidencePresentation? {
        guard let expiry, expiry > now else { return nil }
        return style
    }
    func activeSuggestion(at now:Date = .now) -> Suggestion? {
        guard let suggestion, suggestion.expiry > now else { return nil }
        return suggestion
    }
    private static func date(_ value:Any?) -> Date? {
        guard let time = value as? Double, time.isFinite, time > 0 else { return nil }
        return Date(timeIntervalSince1970:time/1000)
    }
}

@MainActor @Observable
final class PersonalPresentationState {
    // A task can borrow patterns from approvals in other sessions of this
    // project. Their evidence can cease to be current without a new hint.
    static let invalidatingMutations: Set<String> = [
        "journey.start","journey.submit","journey.review",
        "file.import","folder.import","file.replace","file.remove","file.saveDraft","file.discardDraft",
        "delivery.changeSave","delivery.repairSave","delivery.reversalApply","delivery.tapSave","delivery.runnerSave",
        "delivery.prepare","delivery.update","delivery.review",
        "preference.configure","preference.forget","preference.dismiss","preference.observe","assistant.keep",
        "assistant.voiceConfirm","assistant.commandConfirm"
    ]
    struct PreferenceRequest: Equatable {
        let scope: PersonalPresentationScope
        let generation: UUID
    }
    struct CheckpointRequest: Equatable {
        let scope: PersonalPresentationScope
        let generation: UUID
        let revision: String
    }
    private(set) var snapshot: PersonalPresentationSnapshot?
    private(set) var notice = ""
    private var scope: PersonalPresentationScope?
    private var generation = UUID()
    private var preferenceGeneration = UUID()
    private var checkpointGeneration = UUID()
    private var verifiedCheckpoint: CheckpointRequest?
    private var writing = false

    func clear() {
        generation = UUID()
        verifiedCheckpoint = nil
        scope = nil; snapshot = nil; notice = ""; writing = false
    }

    func current(_ model:RigState) -> PersonalPresentationSnapshot? {
        guard let scope, scope == PersonalPresentationScope(model) else { return nil }
        return snapshot
    }
    func preferenceRequest(_ model:RigState) -> PreferenceRequest? {
        PersonalPresentationScope(model).map { PreferenceRequest(scope:$0,generation:preferenceGeneration) }
    }

    func checkpointRequest(_ model:RigState) -> CheckpointRequest? {
        guard let target = PersonalPresentationScope(model), !target.workItem.isEmpty, !target.task.isEmpty,
              !target.taskRevision.isEmpty, !model.checkpoint.str("checkpointRevision").isEmpty,
              model.checkpoint.str("workItemId") == target.workItem, model.checkpoint.str("taskId") == target.task,
              model.checkpoint.str("taskRevision") == target.taskRevision else { return nil }
        return CheckpointRequest(scope:target,generation:checkpointGeneration,revision:model.checkpoint.str("checkpointRevision"))
    }

    func hintsVerified(_ model:RigState) -> Bool {
        guard let verifiedCheckpoint else { return false }
        return !writing && verifiedCheckpoint == checkpointRequest(model)
    }

    func invalidateSuggestions(_ model:RigState, refreshPreferences:Bool = false) {
        verifiedCheckpoint = nil
        if model.checkpoint["evidenceSuggestion"] != nil { model.checkpoint["evidenceSuggestion"] = nil }
        if model.checkpoint["nextStepSuggestion"] != nil { model.checkpoint["nextStepSuggestion"] = nil }
        checkpointGeneration = UUID()
        // Workflow counts also depend on current approvals. Invalidate the
        // old read before inviting a visible Files panel to fetch them again.
        if refreshPreferences && !writing {
            generation = UUID()
            snapshot = nil
            preferenceGeneration = UUID()
        }
    }

    // Run only while the checkpoint is visible. A missing suggestion still
    // needs a first read after work in Files, Documents or another session.
    func refreshCheckpoint(_ model:RigState, request:CheckpointRequest) async -> Bool {
        func active() -> Bool { !Task.isCancelled && checkpointRequest(model) == request && !writing }
        guard active() else { return false }
        await refresh(model)
        guard active() else { return false }
        guard let settings = current(model), settings.nextStepLearning || settings.learning else {
            verifiedCheckpoint = nil
            if model.checkpoint["nextStepSuggestion"] != nil { model.checkpoint["nextStepSuggestion"] = nil }
            if model.checkpoint["evidenceSuggestion"] != nil { model.checkpoint["evidenceSuggestion"] = nil }
            return false
        }
        let target = request.scope, base = model.checkpoint.str("checkpointRevision"), token = generation
        let fresh = try? await model.rpc("work.get",scoped:true)
        guard active(), generation == token, current(model)?.revision == settings.revision else { return false }
        guard model.checkpoint.str("checkpointRevision") == base else { return true }
        // Do not replace the user's checkpoint, notes or draft base on a hint refresh.
        let matches = fresh?.str("workItemId") == target.workItem && fresh?.str("taskId") == target.task &&
            fresh?.str("taskRevision") == target.taskRevision && fresh?.str("checkpointRevision") == base
        for field in ["evidenceSuggestion","nextStepSuggestion"] {
            let next = field == "nextStepSuggestion"
            let data = fresh?.obj(field) ?? [:]
            let enabled = next ? settings.nextStepLearning && data.str("sessionId") == target.session : settings.learning
            let hint = TaskSuggestionSnapshot.Hint(data,scope:target,now:.now)
            if matches && enabled && hint?.revision == settings.revision {
                if hint != TaskSuggestionSnapshot.Hint(model.checkpoint.obj(field),scope:target,now:.now) {
                    model.checkpoint[field] = data
                }
            } else if model.checkpoint[field] != nil { model.checkpoint[field] = nil }
        }
        verifiedCheckpoint = matches ? request : nil
        return settings.nextStepLearning || settings.learning
    }

    func refresh(_ model:RigState) async {
        guard let target = PersonalPresentationScope(model) else { clear(); return }
        if scope != target { clear(); scope = target }
        guard !writing else { return }
        generation = UUID()
        let token = generation
        do {
            let response = try await model.rpc("preference.list",project:target.project)
            guard generation == token, PersonalPresentationScope(model) == target, !Task.isCancelled else { return }
            snapshot = try PersonalPresentationSnapshot(response)
            notice = ""
        } catch {
            guard generation == token, PersonalPresentationScope(model) == target, !Task.isCancelled,
                  !(error is CancellationError) else { return }
            snapshot = nil
            notice = "Private preferences could not be refreshed."
        }
    }

    private func change(_ operation:String,model:RigState,payload:Record,revision:String,taskScoped:Bool = false) async throws {
        guard let target = PersonalPresentationScope(model), target == scope, current(model)?.revision == revision else {
            throw RequestError(code:"STALE_REVISION",reason:"Preferences changed. Refresh and review the current settings.")
        }
        generation = UUID()
        writing = true
        snapshot = nil
        invalidateSuggestions(model)
        let token = generation
        var input = payload.plus(["expectedRevision":revision])
        if taskScoped { input["expectedTaskRevision"] = target.taskRevision }
        let response: Record
        do {
            response = try await model.rpc(operation,input,project:target.project,scoped:taskScoped)
        } catch {
            if generation == token && PersonalPresentationScope(model) == target {
                writing = false
                invalidateSuggestions(model)
                await refresh(model)
            }
            if (error as? RequestError)?.code == "NOT_AVAILABLE" {
                throw RequestError(code:"PREFERENCE_UNAVAILABLE",reason:"This private preference is no longer available.")
            }
            throw error
        }
        guard generation == token, PersonalPresentationScope(model) == target else { throw CancellationError() }
        writing = false
        invalidateSuggestions(model)
        if response["learning"] is Bool {
            snapshot = try PersonalPresentationSnapshot(response)
            notice = ""
        } else {
            // A recovered receipt can expose only the revision. Read the current settings.
            await refresh(model)
        }
    }

    func configure(_ model:RigState,revision:String,learning:Bool,patternLearning:Bool,nextStepLearning:Bool,schedule:PresentationSchedule?) async throws {
        guard let settings = current(model), settings.revision == revision else {
            throw RequestError(code:"STALE_REVISION",reason:"Preferences changed. Refresh and review the current settings.")
        }
        // Send only the edited choices. Disabling a learning option erases its history.
        var changes: Record = [:]
        if settings.learning != learning { changes["learning"] = learning }
        if settings.patternLearning != patternLearning { changes["patternLearning"] = patternLearning }
        if settings.nextStepLearning != nextStepLearning { changes["nextStepLearning"] = nextStepLearning }
        if settings.schedule != schedule {
            if let schedule { changes["schedule"] = schedule.record }
            else { changes["schedule"] = NSNull() }
        }
        guard !changes.isEmpty else { return }
        try await change("preference.configure",model:model,payload:changes,revision:revision)
    }
    func forget(_ model:RigState,what:String,revision:String) async throws {
        try await change("preference.forget",model:model,payload:["what":what],revision:revision)
    }
    func dismiss(_ model:RigState,revision:String) async throws {
        try await change("preference.dismiss",model:model,payload:[:],revision:revision)
    }
    func dismissNextStep(_ model:RigState,scope target:PersonalPresentationScope,hint:TaskSuggestionSnapshot.Hint) async throws {
        // A pending draft save may finish between the click and this action.
        guard hintsVerified(model), let latest = TaskSuggestionSnapshot(model), latest.scope == target, latest.nextStep == hint,
              !hint.nextStepId.isEmpty, current(model)?.nextStepLearning == true else {
            throw CancellationError()
        }
        try await change("preference.dismiss",model:model,payload:["nextStepId":hint.nextStepId],revision:hint.revision)
    }
    func keep(_ style:EvidencePresentation,model:RigState,revision:String) async throws {
        try await change("assistant.keep",model:model,payload:["style":style.rawValue],revision:revision,taskScoped:true)
    }
    func observe(_ style:EvidencePresentation,model:RigState) async throws {
        guard let settings = current(model), settings.learning else { return }
        try await change("preference.observe",model:model,payload:["style":style.rawValue],revision:settings.revision,taskScoped:true)
    }
}

struct PersonalPresentationView: View {
    private enum Forget: String, Identifiable {
        case history, setting, all
        var id: Self { self }
        var label: String {
            switch self {
            case .history: "Forget learning history"
            case .setting: "Forget saved style and learning history"
            case .all: "Reset personal preferences"
            }
        }
    }

    let model: RigState
    let state: PersonalPresentationState
    let close: () -> Void
    @State private var editRevision = ""
    @State private var learning = false
    @State private var patternLearning = false
    @State private var nextStepLearning = false
    @State private var scheduled = false
    @State private var schedule = PresentationSchedule()
    @State private var forgetting: Forget?
    @State private var forgetRevision = ""

    var body: some View {
        VStack(alignment:.leading,spacing:14) {
            HStack {
                VStack(alignment:.leading,spacing:4) {
                    Text("Personal preferences").font(.title2.bold())
                    Label(model.work.str("projectName"),systemImage:"lock").foregroundStyle(.secondary)
                }
                Spacer()
                Button("Done",action:close)
            }
            if !model.notice.isEmpty { Text(model.notice).foregroundStyle(.orange) }
            if !state.notice.isEmpty { Text(state.notice).foregroundStyle(.orange) }
            if let settings = state.current(model) {
                let editedSchedule = scheduled ? schedule : nil
                ScrollView {
                    VStack(alignment:.leading,spacing:16) {
                        appearance(settings)
                        if !settings.reminder.isEmpty {
                            Label(settings.reminder,systemImage:"bell").font(.callout.weight(.medium))
                        }
                        Divider()
                        Text("Learning and briefings").font(.headline)
                        Toggle("Learn from my explicit evidence choices",isOn:$learning).toggleStyle(.checkbox)
                        VStack(alignment:.leading,spacing:4) {
                            Toggle("Suggest next steps from my completed actions",isOn:$nextStepLearning)
                                .toggleStyle(.checkbox).accessibilityIdentifier("rig.preferences.nextStepLearning")
                            Text("Rig remembers only completed action categories and their order in this private project, on this device for up to 30 days. Turning this off and saving clears that history.")
                                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                        }
                        Toggle("Count reviewed workflows privately for 30 days",isOn:$patternLearning).toggleStyle(.checkbox)
                        if patternLearning {
                            Text("Shown after three distinct tasks. Sharing a pattern on a team board is a separate decision.").font(.caption)
                            ForEach(settings.patterns, id: \.self) { item in Text(item).font(.callout) }
                        }
                        Toggle("Schedule a briefing reminder",isOn:$scheduled).toggleStyle(.checkbox)
                        if scheduled {
                            HStack {
                                hour("Briefing time",selection:$schedule.hour)
                                hour("Quiet hours start",selection:$schedule.quietStart)
                                hour("Quiet hours end",selection:$schedule.quietEnd)
                            }
                            Toggle("Prioritize on-call work",isOn:$schedule.onCall).toggleStyle(.checkbox)
                        }
                        if editRevision == settings.revision {
                            Button("Save preferences") {
                                let revision = editRevision, learning = learning, patternLearning = patternLearning, schedule = editedSchedule
                                let nextStepLearning = nextStepLearning
                                model.run {
                                    try await state.configure(model,revision:revision,learning:learning,patternLearning:patternLearning,
                                                              nextStepLearning:nextStepLearning,schedule:schedule)
                                    if let latest = state.current(model) { adopt(latest) }
                                }
                            }.buttonStyle(.borderedProminent)
                                .disabled(learning == settings.learning && patternLearning == settings.patternLearning &&
                                          nextStepLearning == settings.nextStepLearning && editedSchedule == settings.schedule)
                        } else {
                            Button("Load current settings") { adopt(settings) }
                        }
                        Divider()
                        Menu("Forget preferences") {
                            ForEach([Forget.history,.setting,.all]) { choice in
                                Button(choice.label,role:.destructive) {
                                    forgetRevision = settings.revision
                                    forgetting = choice
                                }
                            }
                        }
                    }.frame(maxWidth:.infinity,alignment:.leading)
                }
                .onAppear { if editRevision.isEmpty { adopt(settings) } }
            } else {
                Button("Refresh preferences") { Task { await state.refresh(model) } }.buttonStyle(.borderedProminent)
            }
        }.padding(24).frame(width:580,height:525)
            .disabled(model.runningAction).interactiveDismissDisabled(model.runningAction)
            .onChange(of:PersonalPresentationScope(model)) { _,_ in close() }
            .confirmationDialog(forgetting?.label ?? "Forget preferences",isPresented:Binding(
                get:{ forgetting != nil },set:{ if !$0 { forgetting = nil } }),titleVisibility:.visible,presenting:forgetting) { choice in
                    Button("Forget",role:.destructive) {
                        let revision = forgetRevision
                        model.run {
                            try await state.forget(model,what:choice.rawValue,revision:revision)
                            if let latest = state.current(model) { adopt(latest) }
                        }
                    }
                }
    }

    private func adopt(_ settings:PersonalPresentationSnapshot) {
        editRevision = settings.revision
        learning = settings.learning
        patternLearning = settings.patternLearning
        nextStepLearning = settings.nextStepLearning
        scheduled = settings.schedule != nil
        schedule = settings.schedule ?? PresentationSchedule()
    }
    private func appearance(_ settings:PersonalPresentationSnapshot) -> some View {
        TimelineView(.periodic(from:.now,by:15)) { time in
            VStack(alignment:.leading,spacing:8) {
                HStack {
                    Text("Saved evidence detail").font(.headline)
                    Text(settings.savedStyle(at:time.date)?.title ?? "Default")
                    if settings.savedStyle(at:time.date) != nil, let expiry = settings.expiry {
                        Text("Expires \(expiry,style:.date)").foregroundStyle(.secondary)
                    }
                }
                if let suggestion = settings.activeSuggestion(at:time.date) {
                    Text(suggestion.reason).foregroundStyle(.secondary)
                    Text("Suggested detail: \(suggestion.style.title) · Expires \(suggestion.expiry,style:.date)")
                        .font(.caption)
                    HStack {
                        Button("Keep \(suggestion.style.title.lowercased()) for this project") {
                            model.run {
                                try await state.keep(suggestion.style,model:model,revision:settings.revision)
                                if editRevision == settings.revision, let latest = state.current(model) {
                                    editRevision = latest.revision
                                }
                            }
                        }.buttonStyle(.borderedProminent)
                        Button("Dismiss suggestion") {
                            model.run {
                                try await state.dismiss(model,revision:settings.revision)
                                if editRevision == settings.revision, let latest = state.current(model) {
                                    editRevision = latest.revision
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    private func hour(_ label:String,selection:Binding<Int>) -> some View {
        Picker(label,selection:selection) {
            ForEach(0..<24,id:\.self) { value in
                Text(String(format:"%02d:00",value)).tag(value)
            }
        }.pickerStyle(.menu)
    }
}
