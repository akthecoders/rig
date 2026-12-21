import AppKit
import SwiftUI

@MainActor @Observable
final class VoiceWorkspaceSession {
    enum Stage: Equatable { case introduction, starting, running, paused, ended }

    let model: RigState
    let screen = VoiceScreenRegistry()
    private(set) var presented = false
    private(set) var stage = Stage.introduction
    private(set) var checking = false
    private(set) var processing = false
    private(set) var clearing = false
    private(set) var summary = ""
    private(set) var heard = ""
    private(set) var detail = ""
    private(set) var review = ""
    private(set) var status = ""
    private(set) var replayAvailable = false
    @ObservationIgnored private var replyScreen:VoiceScreenObservation?
    @ObservationIgnored private var reviewScreen:VoiceScreenObservation?
    @ObservationIgnored private var activeWorkspace:(() -> Bool)?
    @ObservationIgnored private var replyRevision:String?
    @ObservationIgnored private var replyLocation:[String] = []
    @ObservationIgnored private var sessionLocation:[String] = []
    @ObservationIgnored private var replyWorkspace = false
    var location:[String] {
        let project = model.projects.first { $0.str("id") == (model.selected ? model.source : model.activeProject) }
        var scope = [model.profileID,model.context,model.activeProject,model.source,model.session,model.taskTab,
                model.taskRevision,model.body.str("generation"),model.discussion.str("threadId"),model.suggestion.str("suggestionId"),
                project?.str("grantRevision") ?? "",project?.str("checkoutGeneration") ?? ""]
        if !model.body.isEmpty {
            scope += [String(model.textMode),model.draftBody.str("draftId"),model.draftBody.str("revision"),
                      model.discussion.str("threadRevision"),model.suggestion.str("suggestionRevision")]
        } else if model.selected && model.taskTab == "files", let file = model.sourceFiles.file {
            scope += file.entry.voiceBasis + [String(model.sourceFiles.diff != nil)]
        }
        return scope
    }
    var consent = false {
        didSet {
            navigationRevision = consent ? voice.revision : nil
            navigationLocal = consent && voice.workCommandsLocal
            navigationChat = consent ? voice.workChat : nil
            navigationCode = consent ? voice.workCode : nil
        }
    }
    private var navigationRevision: String?
    private var navigationLocal = false
    private var navigationChat: WorkChatRoute?
    private var navigationCode: WorkChatRoute?
    private(set) var approvedChat: WorkChatRoute?
    private(set) var approvedCode: WorkChatRoute?
    var routeOffered: Bool {
        model.capabilities.contains("voiceWork.v1") && (local || voice.workCommandsLocal || voice.workChat != nil)
    }
    private var routesMatch: Bool {
        navigationRevision == voice.revision && navigationChat == voice.workChat && navigationCode == voice.workCode &&
            navigationLocal == voice.workCommandsLocal
    }
    var consentedRoute: Bool {
        routeOffered && consent && routesMatch && voice.admitsWorkChat(approvedChat) && voice.admitsWorkCode(approvedCode)
    }
    private var activeConsent: Bool {
        consentedRoute && voice.activeWorkChat == approvedChat && voice.activeWorkCode == approvedCode
    }
    func approveQuestions(_ offer: WorkChatRoute, enabled: Bool) {
        guard presented, stage == .introduction || stage == .ended else { return }
        approvedChat = enabled && voice.workChat == offer ? offer : nil
    }
    func approveCode(_ offer: WorkChatRoute, enabled: Bool) {
        guard presented, stage == .introduction || stage == .ended else { return }
        approvedCode = enabled && voice.workCode == offer ? offer : nil
    }
    func routeChanged() {
        guard presented, consent && !routesMatch || approvedChat != nil && approvedChat != voice.workChat ||
                approvedCode != nil && approvedCode != voice.workCode else { return }
        if stage == .running || stage == .paused || stage == .starting {
            end(message:"Voice routes changed. Review the new settings before starting again.")
        } else {
            consent = false
            approvedChat = nil
            approvedCode = nil
            voice.allowInterruptions = false
        }
    }
    var measureTrial = false
    var voice: NativeVoice { model.workVoice }
    var local: Bool { model.capabilities.contains("voiceWork.v1") && voice.talkLocal && voice.canTranscribe && voice.canSpeak && voice.revision != nil }

    @ObservationIgnored private var lifetime = UUID()
    @ObservationIgnored private var profile = ""
    @ObservationIgnored private var context = ""
    @ObservationIgnored private var lastReply = false
    @ObservationIgnored private var operation: Task<Void, Never>?
    @ObservationIgnored private var cleanup: Task<Void, Never>?

    init(_ model: RigState) { self.model = model }

    func present() {
        guard !presented else { return }
        guard model.guide.foreground, !model.context.isEmpty, !model.busy else {
            model.notice = "Bring the connected Rig window forward when the current request finishes."
            return
        }
        screen.freeze(model)
        model.voice.cancel()
        model.guide.revoke()
        lifetime = UUID()
        profile = model.profileID
        context = model.context
        sessionLocation = location
        consent = false
        approvedChat = nil
        approvedCode = nil
        measureTrial = false
        voice.trialTimings.reset()
        lastReply = false
        stage = .introduction
        status = ""
        presented = true
    }

    func checkRoutes() async {
        let id = lifetime
        checking = true
        await voice.check()
        if lifetime == id { checking = false }
    }

    private func current(_ id: UUID) -> Bool {
        presented && lifetime == id && model.profileID == profile && !model.context.isEmpty && model.guide.foreground
    }

    func start(workspace: @escaping () -> Bool, navigate: @escaping (Record) -> Void) {
        guard stage != .running, stage != .starting, consent, !checking, !clearing, voice.idle, !model.busy,
              current(lifetime), consentedRoute else { return }
        let id = lifetime
        let reviewedRevision = voice.revision
        let reviewedChat = approvedChat
        let reviewedCode = approvedCode
        let interruptions = voice.allowInterruptions
        voice.trialTimings.reset(enabled:measureTrial)
        activeWorkspace = workspace
        replyScreen = nil
        sessionLocation = location
        stage = .starting
        status = ""
        replayAvailable = false
        lastReply = false
        operation = Task { [weak self] in
            guard let self else { return }
            await voice.check()
            guard !Task.isCancelled, current(id) else { return }
            guard consentedRoute, approvedChat == reviewedChat, approvedCode == reviewedCode,
                  voice.revision == reviewedRevision, !model.busy else {
                end(message: "The voice settings or workspace changed. Review them before starting again.")
                return
            }
            model.voice.cancel()
            model.guide.revoke()
            stage = .running
            operation = nil
            voice.allowInterruptions = interruptions
            voice.startConversation(workSession: true, workChat: reviewedChat, workCode: reviewedCode) { [weak self] words in
                self?.submit(words, workspace: workspace, navigate: navigate)
            }
            if !voice.conversing { end(message: "Could not start the local microphone. Check the voice settings.") }
        }
    }

    // Match the daemon's narrow spoken repeat grammar before sending a turn.
    // A repeat must use the same authorization as the replay button.
    private static func replayCommand(_ text:String) -> String {
        text.precomposedStringWithCompatibilityMapping.lowercased()
            .replacingOccurrences(of:"’",with:"'")
            .replacingOccurrences(of:#"\s+"#,with:" ",options:.regularExpression)
            .trimmingCharacters(in:.whitespacesAndNewlines)
            .replacingOccurrences(of:#"[.!?]+$"#,with:"",options:.regularExpression)
            .trimmingCharacters(in:.whitespacesAndNewlines)
            .replacingOccurrences(of:#"^(?:(?:hey )?rig[, ]+|please[, ]+|(?:can|could|would|will) you |i (?:want|need) you to |i (?:want|need) to |let's ){1,4}"#,with:"",options:.regularExpression)
            .replacingOccurrences(of:#"[, ]+please$"#,with:"",options:.regularExpression)
    }

    private func submit(_ words: String, workspace: @escaping () -> Bool, navigate: @escaping (Record) -> Void) {
        let id = lifetime, generation = voice.generation
        guard current(id), stage == .running, voice.conversing, activeConsent, !processing else { end(); return }
        let reviewed = reviewScreen
        let command = Self.replayCommand(words)
        let repeatRequested = ["repeat","repeat that","say that again"].contains(command)
        // An approval challenge must be reread from the still-current review on the
        // daemon. A cached spoken reply cannot restore a stale or dismissed review.
        let reviewRepeat = repeatRequested && !review.isEmpty
        let repeatScreen = repeatRequested ? replyScreen : nil
        let repeatedSummary = repeatScreen == nil ? "" : summary
        let repeatedDetail = repeatScreen == nil ? "" : detail
        if !review.isEmpty {
            guard let reviewed, voice.revision == replyRevision, matchesReply(reviewed) else {
                end(message:"The reviewed view changed. Start again and request a fresh review.")
                return
            }
        }
        processing = true
        replyScreen = nil
        reviewScreen = nil
        heard = words
        summary = ""; detail = ""; review = ""
        lastReply = voice.turnsLeft == 0
        operation = Task { [weak self] in
            guard let self else { return }
            do {
                await voice.check()
                guard !Task.isCancelled, current(id), voice.conversing, voice.generation == generation, activeConsent else {
                    if current(id) { end(message: "Voice access changed. Start a new session when you are ready.") }
                    return
                }
                let result: Record
                var verifiedRepeat:VoiceScreenObservation?
                if model.busy {
                    if reviewed != nil {
                        end(message:"The workspace is updating. Request a fresh review when it is ready.")
                        return
                    }
                    result = ["summary": "Rig is finishing the current request. Ask again when it is ready."]
                } else if repeatRequested && !reviewRepeat {
                    if let repeatScreen, replyRevision == voice.revision, matchesReply(repeatScreen) {
                        try await model.verifyVoiceReplay(repeatScreen)
                        guard current(id), voice.generation == generation, consentedRoute,
                              replyRevision == voice.revision, matchesReply(repeatScreen) else { throw CancellationError() }
                        result = ["summary":repeatedSummary,"detail":repeatedDetail]
                        verifiedRepeat = repeatScreen
                    } else {
                        result = ["summary":"Ask the original question again so Rig can check its current sources."]
                    }
                } else {
                    result = try await model.driveVoice(reviewRepeat ? "repeat" : words, workspace: workspace(), generation: generation, observe: {
                        let visible = self.screen.capture(self.model, workspace:workspace())
                        if let reviewed, visible != reviewed || !self.matchesReply(reviewed) { return nil }
                        return visible
                    })
                }
                guard !Task.isCancelled, current(id), voice.conversing, voice.generation == generation else { return }
                if result["settingsChanged"] as? Bool == true {
                    // Stop before refreshing any destination. A route change
                    // never sends its acknowledgement for speech synthesis.
                    operation = nil
                    let message = result.str("summary")
                    end(message:message.isEmpty ? "Voice settings saved. Review the current routes before starting again." : message)
                    let stopped = lifetime
                    checking = true
                    await voice.check()
                    await model.voice.check()
                    await model.guide.voice.check()
                    if lifetime == stopped { checking = false }
                    return
                }
                context = model.context
                let chatAnswer = result["workChatAnswer"] as? Bool == true
                let connectedAnswer = chatAnswer || result["workCodeAnswer"] as? Bool == true
                if !chatAnswer { navigate(result) }
                sessionLocation = location
                replyWorkspace = workspace()
                summary = result.str("summary")
                detail = result.str("detail")
                review = result.str("review")
                if !review.isEmpty && summary.count > 720 {
                    end(message:"That review could not be spoken in full. Inspect the change in the editor.")
                    return
                }
                replyRevision = voice.revision
                replyLocation = location
                if review.isEmpty, let display = result["display"] as? Record {
                    // WebKit and AppKit mount after selection. A previous view
                    // cannot attest to the daemon's requested destination.
                    let deadline = ContinuousClock.now + .seconds(2)
                    var displayed = false
                    repeat {
                        guard current(id), voice.generation == generation, voice.conversing, replyLocation == location,
                              workspace() == replyWorkspace else { throw CancellationError() }
                        if let visible = screen.capture(model,workspace:replyWorkspace), visible.matchesDisplay(display) {
                            displayed = true
                            voice.trialTimings.verifiedDisplay()
                            // Closing a document can accompany a document list.
                            // The resulting task screen has no revision for that list.
                            if display.str("kind") != "closeDocument", result["refresh"] == nil { replyScreen = visible }
                            break
                        }
                        try await Task.sleep(for:.milliseconds(40))
                    } while ContinuousClock.now < deadline
                    if !displayed {
                        if result["refresh"] as? Bool == true {
                            summary += " Rig could not verify the updated view on screen. Check the saved state before retrying."
                        } else {
                            summary = "The requested view could not be verified on screen. Bring it into view and ask again."
                        }
                        detail = ""
                    }
                } else {
                    let visible = screen.capture(model,workspace:replyWorkspace)
                    if review.isEmpty {
                        if !connectedAnswer, let verifiedRepeat, visible == verifiedRepeat { replyScreen = verifiedRepeat }
                        else if !connectedAnswer, let visible,
                           command.range(of:#"^(?:read|show) (?:me )?(?:my |the |this )?(?:selection|selected (?:text|code))$"#,options:.regularExpression) != nil,
                           visible.matchesSelectionRead(result,snapshot:model.sourceFiles.file) {
                            replyScreen = visible
                        }
                    }
                    else {
                        guard let visible else {
                            end(message:"The review could not be tied to the visible workspace. Request a new review from that view.")
                            return
                        }
                        reviewScreen = visible
                    }
                }
                processing = false
                operation = nil
                let spoken = Self.readback(summary: summary, review: review)
                voice.reply(spoken, allowInterruption: review.isEmpty && !connectedAnswer)
            } catch {
                guard !Task.isCancelled, current(id), voice.generation == generation else { return }
                end(message: error.localizedDescription)
            }
        }
    }

    // Speak instructions about the challenge without synthesizing the command itself.
    private static func readback(summary: String, review: String) -> String {
        guard !review.isEmpty else { return summary.isEmpty ? "What would you like to do next?" : summary }
        // The daemon paginates after spelling out code and gives the verb and
        // challenge separately. The microphone remains off through this page.
        return summary
    }

    private func matchesReply(_ original:VoiceScreenObservation) -> Bool {
        activeWorkspace?() == replyWorkspace && replyLocation == location &&
            screen.capture(model,workspace:replyWorkspace) == original
    }

    func conversationChanged() {
        guard presented, stage == .running, !voice.conversing else { return }
        if voice.interruptedWithoutRequest, !processing, review.isEmpty, !summary.isEmpty,
           current(lifetime), consentedRoute, voice.revision == replyRevision, replyLocation == location {
            stage = .paused
            replayAvailable = replyScreen.map(matchesReply) ?? false
            if replayAvailable {
                status = "Playback was interrupted without a usable request. Replay the reply or continue listening."
            } else {
                heard = ""; detail = ""; summary = ""
                status = "Rig cannot verify the sources of that reply for replay. Continue listening and ask for a fresh read."
            }
            clearing = true
            cleanup = Task { [weak self, model] in
                await model.clearVoiceWork()
                self?.clearing = false
                self?.cleanup = nil
            }
        } else if lastReply && !processing && !voice.conversationEnded && voice.issue.isEmpty && current(lifetime) {
            lastReply = false
            if !review.isEmpty {
                end(message:"This conversation reached its turn limit. Start again and request a fresh review.")
                return
            }
            stage = .paused
        } else {
            end(message: voice.issue.isEmpty ? "Conversation ended." : voice.issue)
        }
    }

    func replay() async {
        let id = lifetime
        guard let original = replyScreen, replayAvailable, stage == .paused, current(id), voice.idle, !checking, !clearing else { return }
        checking = true
        defer { if lifetime == id { checking = false } }
        await voice.check()
        guard current(id) else { return }
        guard replayAvailable, stage == .paused, consentedRoute, replyRevision == voice.revision, matchesReply(original) else {
            end(message:"The voice route or selection changed. Start a new conversation for the current view.")
            return
        }
        do {
            try await model.verifyVoiceReplay(original)
            guard current(id) else { return }
            guard replyRevision == voice.revision, stage == .paused, matchesReply(original) else {
                end(message:"The selection changed during verification. Start a new conversation for the current view.")
                return
            }
            voice.read(summary)
        } catch {
            guard current(id) else { return }
            end(message:"The workspace changed. Start a new conversation to hear its current state.")
        }
    }

    func scopeChanged() {
        guard presented else { return }
        // An admitted turn can intentionally open a project or resume a task.
        // Losing the profile or its context always ends this window's session.
        if model.context.isEmpty || model.profileID != profile || (!processing && (context != model.context || sessionLocation != location)) {
            end(close: true)
        }
    }

    func end(close: Bool = false, restoreFocus:Bool = false, message: String = "Conversation ended.") {
        guard presented else { return }
        if close {
            presented = false
            voice.trialTimings.reset()
            screen.finish(model,restoreFocus:restoreFocus)
        }
        lifetime = UUID()
        voice.cancel()
        heard = ""
        replayAvailable = false
        activeWorkspace = nil
        replyScreen = nil
        reviewScreen = nil
        replyRevision = nil
        replyLocation = []
        sessionLocation = []
        voice.allowInterruptions = false
        let pending = operation
        operation = nil
        pending?.cancel()
        let previousCleanup = cleanup
        let needed = stage == .running || stage == .paused || stage == .starting
        stage = .ended
        status = message
        consent = false
        approvedChat = nil
        approvedCode = nil
        measureTrial = false
        summary = ""; detail = ""; review = ""
        checking = false; processing = false; lastReply = false
        guard needed else { return }
        clearing = true
        cleanup = Task { [weak self, model] in
            await previousCleanup?.value
            await model.clearVoiceWork()
            await pending?.value
            self?.clearing = false
            self?.cleanup = nil
        }
    }
}

struct VoiceWorkspace: View {
    @Bindable var session: VoiceWorkspaceSession
    let workspace: () -> Bool
    let navigate: (Record) -> Void
    @FocusState private var recoveryFocused:Bool
    private var active: Bool { session.stage == .running || session.stage == .starting }

    private func destinations(_ offer: WorkChatRoute, role: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: "Connected \(role) · Primary · \(offer.model)").font(.subheadline.bold())
            Text(verbatim: offer.destination).font(.caption.monospaced())
            if let fallback = offer.fallback {
                Text(verbatim: "Fallback · " + fallback.model).font(.subheadline.bold())
                Text(verbatim: fallback.destination).font(.caption.monospaced())
                Text("If the primary model is unavailable, Rig can send the same request to this fallback.")
                    .font(.caption)
            }
        }.fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
    }

    @ViewBuilder private var connectedRoutes: some View {
        if active || session.stage == .paused {
            if session.approvedChat != nil || session.approvedCode != nil {
                DisclosureGroup("Connected models for this session") {
                    if let chat = session.approvedChat { destinations(chat, role: "Chat") }
                    if let code = session.approvedCode { destinations(code, role: "Code") }
                }
            }
        } else if session.voice.workCommandsLocal || session.voice.workChat != nil || session.voice.workCode != nil {
            Text("Speech recognition and playback stay on this Mac. The microphone pauses during reviews and connected replies.")
                .font(.callout)
            if session.voice.workCommandsLocal && session.approvedChat == nil {
                Text("Local commands are available without Chat. Try “list projects” or “show my plan”. General questions stay off. Code requests have a separate review.")
                    .font(.callout)
                    .accessibilityIdentifier("rig.voiceWork.localCommands")
            }
            if let chat = session.voice.workChat {
                VStack(alignment: .leading, spacing: 5) {
                    destinations(chat, role: "Chat")
                    Text("Chat receives only the text of spoken questions Rig cannot answer locally, without attached workspace data, source files or prior replies.")
                        .font(.caption)
                    Toggle(chat.fallback == nil ? "Allow this model to answer those questions" :
                           "Allow the primary and fallback models to answer those questions", isOn: Binding(
                        get: { session.approvedChat == chat },
                        set: { session.approveQuestions(chat, enabled: $0) }))
                        .toggleStyle(.checkbox)
                        .accessibilityIdentifier("rig.voiceWork.connectedConsent")
                }
            }
            if let code = session.voice.workCode {
                VStack(alignment: .leading, spacing: 5) {
                    destinations(code, role: "Code")
                    Text("Code receives your instruction as text and one to six selected source snapshots. Only a TypeScript correction includes proposed contents and compiler error locations. Rig adds no filenames. Review the language and checks before each send.")
                    Text("Each request needs a separate review and spoken confirmation phrase. You can use Work by voice with connected Code turned off.")
                    Toggle(code.fallback == nil ? "Allow reviewed Code requests for this session" :
                           "Allow reviewed Code requests to the primary and fallback for this session", isOn: Binding(
                        get: { session.approvedCode == code },
                        set: { session.approveCode(code, enabled: $0) }))
                        .font(.body)
                        .toggleStyle(.checkbox)
                        .accessibilityIdentifier("rig.voiceWork.codeConsent")
                }.font(.caption)
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center) {
                Image(systemName: session.voice.microphoneOn ? "mic.fill" : "waveform")
                    .font(.title2).foregroundStyle(.tint).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Work by voice").font(.title3.bold()).accessibilityAddTraits(.isHeader)
                    Text(session.model.profileID.isEmpty ? "This Rig window" :
                            session.model.projects.first(where: { $0.str("id") == session.model.activeProject })?.str("name") ?? "This Rig window")
                        .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer()
                Button(active || session.stage == .paused ? "End conversation" : "Close") {
                    let showResults = session.voice.trialTimings.enabled && (active || session.stage == .paused)
                    session.end(close: !showResults, restoreFocus:true)
                }.accessibilityIdentifier("rig.voiceWork.end")
            }
            Divider()
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    connectedRoutes
                    if session.voice.trialTimings.enabled {
                        DisclosureGroup("Local timing results") {
                            VStack(alignment:.leading, spacing:6) {
                                ForEach(VoiceTrialTimings.Metric.allCases, id: \.self) { metric in
                                    Text(session.voice.trialTimings.summary(metric))
                                }
                                Text("Software estimates. Check audible onset and silence separately on each device. Starting another run or closing this panel clears these measurements.")
                            }.font(.caption).frame(maxWidth:.infinity, alignment:.leading).textSelection(.enabled)
                        }
                    }
                    if active || session.stage == .paused {
                        Label(session.stage == .paused ? (session.status.isEmpty ? "Microphone off · Session limit reached" : "Microphone off · Conversation paused") :
                                session.processing ? "Working on your request" :
                                session.stage == .starting ? "Checking local routes" :
                                session.voice.microphoneOn ? "Microphone on · Listening" : session.voice.phase,
                              systemImage: session.voice.microphoneOn ? "mic.fill" : "mic.slash")
                            .font(.subheadline.weight(.semibold)).foregroundStyle(.tint)
                            .accessibilityAddTraits(.updatesFrequently)
                        if active && !session.processing && session.review.isEmpty && session.voice.capturingInterruption {
                            Button("Dismiss interruption and pause",systemImage:"pause.circle") { session.voice.dismissInterruption() }
                        }
                        if session.stage == .paused && !session.status.isEmpty { Text(session.status).font(.callout) }
                        if session.replayAvailable {
                            Button("Replay last reply", systemImage:"speaker.wave.2") { Task { await session.replay() } }
                                .disabled(session.checking || session.clearing || !session.voice.idle)
                        }
                        if !session.heard.isEmpty {
                            Text(verbatim:"You · " + session.heard).font(.callout).foregroundStyle(.secondary)
                                .textSelection(.enabled)
                        }
                        if !session.summary.isEmpty { Text(verbatim: session.summary).textSelection(.enabled) }
                        if session.voice.interruptionsUnavailable {
                            Text("Interruptions are unavailable on this audio route. Wait for Listening or use Escape.")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        if !session.review.isEmpty {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Review phrase").font(.caption).foregroundStyle(.secondary)
                                Text(verbatim: session.review).font(.headline.monospaced()).textSelection(.enabled)
                            }.padding(10).frame(maxWidth: .infinity, alignment: .leading)
                                .background(.quaternary, in: RoundedRectangle(cornerRadius: 8))
                        }
                        if !session.detail.isEmpty {
                            Divider()
                            Text(verbatim: session.detail).font(.callout.monospaced()).textSelection(.enabled)
                        } else if session.summary.isEmpty {
                            Text("Try “List projects” or “What can I do here?”").foregroundStyle(.secondary)
                        }
                    } else {
                        if !session.status.isEmpty { Text(session.status).fontWeight(.medium) }
                        Text("Speak to navigate this Rig window, inspect work and prepare private drafts. Review a proposed change and say its confirmation phrase to approve it.")
                        Text("Use a private room. Anyone nearby who says the review phrase can confirm. The phrase does not identify the speaker.")
                            .font(.callout).foregroundStyle(.secondary)
                        Text("Ask “What is on screen?”, “Read my selection”, “List incidents” or “Show my diff”.")
                            .font(.callout).foregroundStyle(.secondary)
                        Text("Rig listens after each reply for up to \(NativeVoice.workConversationLimit) turns. Say “End conversation” or press Escape to stop.")
                            .font(.callout).foregroundStyle(.secondary)
                        if session.checking { ProgressView("Checking local voice…").controlSize(.small) }
                        else if !session.routeOffered {
                            Label("Choose built-in speech recognition and playback in Rig Settings.",
                                  systemImage: "mic.slash").foregroundStyle(.secondary)
                        }
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            if !active {
                Divider()
                if session.stage != .paused {
                    Toggle("Measure local voice timings for this run", isOn: $session.measureTrial)
                        .toggleStyle(.checkbox)
                    Toggle("Allow interruptions except during reviews and connected replies",
                           isOn: Binding(get: { session.voice.allowInterruptions }, set: { session.voice.allowInterruptions = $0 }))
                        .toggleStyle(.checkbox)
                    Toggle("Allow voice navigation and reviewed private changes in this window", isOn: $session.consent)
                        .toggleStyle(.checkbox)
                }
                Button(session.stage == .paused ? "Continue for \(NativeVoice.workConversationLimit) turns" :
                       session.approvedChat == nil && session.approvedCode == nil ?
                       (session.voice.workCommandsLocal ? "Start local commands" : "Start local conversation") : "Start conversation", systemImage: "mic.fill") {
                    session.start(workspace: workspace, navigate: navigate)
                }.buttonStyle(.borderedProminent)
                    .disabled(!session.consentedRoute || session.checking || session.clearing || !session.voice.idle || session.model.busy)
                    .focused($recoveryFocused)
                    .accessibilityIdentifier("rig.voiceWork.start")
            }
        }
        .padding(20)
        .frame(maxWidth: 430, maxHeight: 440, alignment: .topLeading)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 16))
        .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(.secondary.opacity(0.4)) }
        .shadow(color: .black.opacity(0.3), radius: 16, y: 6)
        .privacySensitive()
        .task { await session.checkRoutes() }
        .onChange(of: session.voice.revision) { _, _ in session.routeChanged() }
        .onChange(of: session.voice.workChat) { _, _ in session.routeChanged() }
        .onChange(of: session.voice.workCommandsLocal) { _, _ in session.routeChanged() }
        .onChange(of: session.voice.workCode) { _, _ in session.routeChanged() }
        .onChange(of: session.voice.conversing) { _, _ in session.conversationChanged() }
        .onChange(of: session.stage) { _, stage in if stage == .paused && !session.clearing { recoveryFocused = true } }
        .onChange(of: session.clearing) { _, busy in if !busy && session.stage == .paused { recoveryFocused = true } }
    }
}
