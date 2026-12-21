import SwiftUI

// One command stream per presentation. The only input is the dedicated
// text field. Voice consent, transcript history and model output stay out.
@MainActor @Observable
final class PrivateCommandSession {
    private let host: VoiceWorkspaceSession
    var model: RigState { host.model }
    var sameLocation: Bool { location == host.location }
    func scopeName(workspace:Bool) -> String {
        host.scopeName(workspace:workspace)
    }
    private(set) var presented = false
    private(set) var stream = UUID().uuidString.lowercased()
    private(set) var summary = ""
    private(set) var detail = ""
    private(set) var review = ""
    private(set) var processing = false
    var input = ""
    var choices = [Record]()
    private var profile = ""
    private var location = [String]()
    private var proposal = ""
    private var reviewing: VoiceScreenObservation?
    private var deadline: ContinuousClock.Instant?
    private var draftWorkspace: Bool?
    private var retired: (screen:VoiceScreenObservation, workspace:Bool)?
    private var committing = false
    @ObservationIgnored private var operation: Task<Void, Never>?
    @ObservationIgnored private var expiry: Task<Void, Never>?

    init(_ host: VoiceWorkspaceSession) { self.host = host }

    func present() {
        guard !presented, !host.presented, !model.busy, model.guide.foreground, !model.context.isEmpty,
              model.capabilities.contains("assistantCommands.v1"), model.webGuide.attachmentID == nil else { return }
        host.screen.freeze(model)
        model.voice.cancel()
        model.guide.revoke()
        profile = model.profileID
        location = host.location
        presented = true
    }

    private func clearReview() {
        expiry?.cancel()
        expiry = nil
        proposal = ""
        review = ""
        reviewing = nil
        deadline = nil
        draftWorkspace = nil
        retired = nil
    }

    // The daemon owns draft lifetime. Never extend it with an idle request.
    // Only an expired, idle review over a draft may keep its stream, and the
    // next turn must retire the daemon's challenge and numbered choices first.
    private func expireReview(workspace:Bool) {
        guard let deadline, ContinuousClock.now >= deadline, !committing else { return }
        guard !processing, presented, !host.presented, !model.busy, !model.workVoice.conversing,
              model.guide.foreground, profile == model.profileID, !model.context.isEmpty,
              model.capabilities.contains("assistantCommands.v1"), sameLocation,
              draftWorkspace == workspace, let screen = reviewing,
              host.screen.capture(model,workspace:workspace) == screen else {
            clear("Review expired. Request a new review.")
            return
        }
        clearReview()
        retired = (screen,workspace)
        choices = []
        input = ""
        detail = ""
        summary = "Review expired. Request a fresh review of the draft if it is still available."
    }

    func clear(_ message:String = "Commands cleared. Start a fresh request.") {
        guard presented else { return }
        let previous = stream, context = model.context
        stream = UUID().uuidString.lowercased()
        operation?.cancel()
        operation = nil
        processing = false
        clearReview()
        choices = []
        input = ""
        detail = ""
        summary = message
        if committing {
            model.notice = "A private change may have been recorded. Check the saved state before repeating it."
        }
        committing = false
        Task { [model] in
            guard !context.isEmpty, model.context == context else { return }
            _ = try? await model.rpc("assistant.endDrive", ["stream":previous])
        }
    }

    func close(restoreFocus:Bool = false) {
        guard presented else { return }
        clear("")
        presented = false
        profile = ""
        location = []
        host.screen.finish(model, restoreFocus:restoreFocus)
    }

    func scopeChanged() {
        guard presented else { return }
        if model.profileID != profile || model.context.isEmpty || (!processing && !sameLocation) {
            close()
        }
    }

    func checkReview(_ screen:VoiceScreenObservation, workspace:Bool) throws -> Bool {
        if let retired {
            guard sameLocation, retired.screen == screen, retired.workspace == workspace, reviewing == nil,
                  !committing, choices.isEmpty else { throw CancellationError() }
            return true
        }
        if let reviewing {
            guard reviewing == screen, let deadline, ContinuousClock.now < deadline else { throw CancellationError() }
        }
        return false
    }

    // An exact, user-entered phrase and the same daemon proposal are both
    // required. No displayed text or button supplies a confirmation.
    func admitPermit(_ response:Record, text:String) throws {
        let action = response.obj("action")
        guard sameLocation, !committing, reviewing != nil, let deadline, ContinuousClock.now < deadline,
              review.hasPrefix("Confirm "), text.lowercased() == review.lowercased(),
              !proposal.isEmpty, action.str("proposalId") == proposal, action.str("phase") == "permitted",
              UUID(uuidString:response.str("permit")) != nil else { throw CancellationError() }
        committing = true
        expiry?.cancel()
    }

    func verifyReceipt(_ response:Record) throws {
        let action = response.obj("action")
        guard committing, action.str("phase") == "committed", action.str("proposalId") == proposal,
              !action.str("receiptId").isEmpty, response["workChatAnswer"] == nil, response["review"] == nil,
              response["permit"] == nil else { throw BridgeError.failed }
    }

    private func showReview(_ response:Record, screen:VoiceScreenObservation, hasDraft:Bool,
                            workspace:@escaping () -> Bool) throws {
        let action = response.obj("action"), phrase = response.str("review")
        let duration = action.int("remainingMs")
        guard action.str("phase") == "proposed", UUID(uuidString:action.str("proposalId")) != nil,
              let millis = action["remainingMs"] as? NSNumber, CFGetTypeID(millis) != CFBooleanGetTypeID(),
              duration > 0, duration <= 300000,
              phrase == "Next part" || phrase.range(of:#"^Confirm [a-z]+ [a-z]+$"#,options:.regularExpression) != nil
        else { throw BridgeError.failed }
        let until = ContinuousClock.now.advanced(by:.milliseconds(duration))
        deadline = until
        reviewing = screen
        draftWorkspace = hasDraft ? workspace() : nil
        proposal = action.str("proposalId")
        review = phrase
        expiry = Task { [weak self] in
            do { try await ContinuousClock().sleep(until:until) } catch { return }
            guard let self, self.deadline == until, !self.committing else { return }
            self.expireReview(workspace:workspace())
        }
    }

    func submit(workspace:@escaping () -> Bool, navigate:@escaping (Record) -> Void) {
        let text = input.trimmingCharacters(in:.whitespacesAndNewlines)
        guard presented, !processing, !text.isEmpty, !model.busy else { return }
        let id = stream, visible = workspace()
        func current() -> Bool {
            !Task.isCancelled && presented && stream == id && !host.presented && model.guide.foreground &&
                !model.context.isEmpty && model.profileID == profile
        }
        guard current(), sameLocation else { close(); return }
        if let deadline, ContinuousClock.now >= deadline {
            expireReview(workspace:visible)
            return
        }
        let handoff = CommandPanelRequest.requestedPage(text).flatMap {
            CommandPanelRequest($0,model:model,workspace:visible)
        }
        let origin = handoff == nil ? nil : host.screen.capture(model,workspace:visible)
        let mayLeave = reviewing == nil && review.isEmpty && proposal.isEmpty && !committing && choices.isEmpty
        processing = true
        input = ""
        operation = Task {
            defer {
                if stream == id { processing = false; operation = nil }
            }
            do {
                var result = try await model.voiceTurn(text, workspace:visible, revision:"", typed:self, observe:{
                    self.host.screen.capture(self.model, workspace:visible)
                }, active:{ current() && workspace() == visible })
                guard current() else { throw CancellationError() }
                let hasDraft = result.removeValue(forKey:"unsavedProposal") as? Bool == true
                if let request = result["verifiedPanel"] as? CommandPanelRequest {
                    guard mayLeave, sameLocation, workspace() == visible, request == handoff,
                          let origin, origin == host.screen.capture(model,workspace:visible),
                          request == CommandPanelRequest(request.page,model:model,workspace:visible) else {
                        clear("Finish any review and request the panel again from the current workspace.")
                        return
                    }
                    operation = nil
                    close()
                    navigate(["verifiedPanel":request])
                    return
                }
                clearReview()
                if result["settingsChanged"] as? Bool == true {
                    committing = false
                    close()
                    model.notice = "Settings saved. Review the current routes before starting a conversation."
                    await model.voice.check()
                    await model.guide.voice.check()
                    return
                }
                navigate(result)
                location = host.location
                let target = workspace()
                if let display = result["display"] as? Record {
                    let until = ContinuousClock.now.advanced(by:.seconds(2))
                    while host.screen.capture(model, workspace:target)?.matchesDisplay(display) != true {
                        guard current(), workspace() == target, sameLocation, ContinuousClock.now < until
                        else { throw CancellationError() }
                        try await Task.sleep(for:.milliseconds(40))
                    }
                }
                guard current(), sameLocation, workspace() == target else { throw CancellationError() }
                if !result.str("review").isEmpty {
                    guard let screen = host.screen.capture(model, workspace:target) else { throw CancellationError() }
                    try showReview(result, screen:screen, hasDraft:hasDraft, workspace:workspace)
                }
                committing = false
                summary = result.str("summary")
                detail = result.str("detail")
            } catch {
                guard stream == id else { return }
                if let failure = error as? RequestError {
                    model.handle(RequestError(code:failure.code, reason:"The command could not be verified. Refresh the workspace before continuing."))
                }
                close()
                if model.notice.isEmpty { model.notice = "The command or view could not be verified. Check the workspace before continuing." }
            }
        }
    }
}

struct PrivateCommands: View {
    @Bindable var session: PrivateCommandSession
    let workspace: () -> Bool
    let navigate: (Record) -> Void
    @FocusState private var focused: Bool

    private func run() { session.submit(workspace:workspace,navigate:navigate) }

    var body: some View {
        VStack(alignment:.leading, spacing:12) {
            HStack {
                Label("Private commands", systemImage:"command").font(.title3.bold())
                Spacer()
                Button("Clear") { session.clear(); focused = true }
                    .accessibilityIdentifier("rig.commands.clear")
                Button("Close") { session.close(restoreFocus:true) }
                    .accessibilityIdentifier("rig.commands.close")
            }
            Text(verbatim:session.scopeName(workspace:workspace())).font(.callout.bold())
            Text("Type a command for this window. No microphone or Chat model is used. Review changes before confirming.")
                .font(.callout).foregroundStyle(.secondary)
            ScrollView {
                VStack(alignment:.leading,spacing:10) {
                    if session.summary.isEmpty {
                        Text("Try “list projects”, “create project named Cedar” or “help”.")
                        Text("Inside a project, try “create task named Investigate retries”. In a task, try “list files” or “create document titled Recovery”.")
                        Text("Try “open onboarding”, “open tools”, “open provider settings” or “open repository map”. In a private task, try “open engineering journey” or “open browser journey”. Ask “which panels can I open” for more. Opening a panel ends this command session.")
                            .accessibilityIdentifier("rig.commands.panels")
                    } else {
                        Text(verbatim:session.summary).accessibilityIdentifier("rig.commands.summary")
                        if !session.detail.isEmpty {
                            Divider()
                            Text(verbatim:session.detail).font(.callout.monospaced())
                                .accessibilityIdentifier("rig.commands.detail")
                        }
                    }
                }.frame(maxWidth:.infinity,alignment:.leading).textSelection(.enabled)
            }.id(session.summary)
            if !session.review.isEmpty {
                Divider()
                Text(session.review == "Next part" ? "Type the following to continue the review" : "To approve this change, type the exact phrase below")
                Text(verbatim:session.review).font(.headline.monospaced()).foregroundStyle(.tint)
                    .accessibilityIdentifier("rig.commands.review")
                Text("Type “dismiss review” to cancel.").font(.caption)
            }
            HStack {
                TextField("Private command",text:$session.input)
                    .autocorrectionDisabled().focused($focused)
                    .onSubmit(run).disabled(session.processing)
                    .accessibilityIdentifier("rig.commands.input")
                if session.processing { ProgressView().controlSize(.small) }
                Button("Submit",action:run).buttonStyle(.borderedProminent)
                    .disabled(session.processing || session.input.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                    .accessibilityIdentifier("rig.commands.submit")
            }
        }.padding(18).frame(width:420).frame(maxHeight:560)
            .background(.regularMaterial,in:RoundedRectangle(cornerRadius:16))
            .privacySensitive()
            .task { focused = true }
            .onChange(of:session.processing) { _,busy in if !busy { focused = true } }
    }
}
