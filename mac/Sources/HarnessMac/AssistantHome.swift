import SwiftUI

enum AssistantLayout: String, CaseIterable, Identifiable {
    case adaptive, ambient, command
    var id: Self { self }
}

struct WorkGlyph: View {
    let kind: String
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let symbol = kind == "incident" ? "waveform.path.ecg" : kind == "design" ? "doc.text" : kind == "feature" ? "chevron.left.forwardslash.chevron.right" : "checklist"
        let tint:Color = kind == "incident" ? .pink : kind == "design" ? .teal : scheme == .dark ? Color(red:0.65,green:0.66,blue:1) : .rig
        Image(systemName:symbol).font(.system(size:14,weight:.medium)).foregroundStyle(tint)
            .frame(width:32,height:32).background(tint.opacity(0.14),in:RoundedRectangle(cornerRadius:10))
            .accessibilityHidden(true)
    }
}

struct AssistantScreen: View {
    @Bindable var m: RigState
    @Environment(\.scenePhase) private var phase
    let paused: Bool
    let search: FocusState<Bool>.Binding
    @Environment(\.voiceScreen) private var voiceScreen
    let create: (String)->Void
    let enter: (Record,Bool)->Void
    let browse: ()->Void
    let openProject: (Record)->Void
    var layout: AssistantLayout = .adaptive
    var compact = false
    var configure: (() -> Void)?
    @State private var preview: Record = [:]
    @State private var routedPreview = false
    private enum VoiceAction: String {
        case conversation = "Talk to Rig"
        case dictation = "Start dictation"
        case speakReplies = "Enable playback"
        case read = "Read aloud"
    }
    private struct VoiceReview: Equatable {
        let action: VoiceAction
        let generation: UUID
        let revision: String
        let scope, destinations: [String]
        let sendAfter, speaking, attached: Bool
        let text: String
    }
    @State private var pendingVoice: VoiceReview?
    private var tasks: [Record] { m.assistantTasks }
    private var answered: Bool { !m.answer.isEmpty || !m.choices.isEmpty }
    private func ask(_ input:String? = nil, speech:UUID? = nil) {
        guard m.voice.idle, !m.runningAction else {return}
        if let input { m.question = input }
        guard !m.context.isEmpty && !m.question.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else { return }
        let attached = m.voice.includeCheckpoint, saved = m.checkpoint.str("checkpointRevision")
        let route = m.voice.revision
        m.run {
            // A pending draft save can finish after Submit and refresh the checkpoint.
            if let speech {
                guard m.voice.generation == speech, phase == .active, NSApp.isActive else { return }
            }
            guard attached == m.voice.includeCheckpoint,
                  !attached || (saved == m.checkpoint.str("checkpointRevision") && route == m.voice.revision) else {
                throw RequestError(code:"STALE",reason:"Review the checkpoint and Chat destination before asking again.")
            }
            try await m.ask(speechGeneration:speech)
        }
    }
    private func previewTask(_ item:Record, routed:Bool = false) {
        cancelVoice()
        preview = item
        routedPreview = routed
    }
    private var canTalk: Bool {
        m.voice.canTranscribe && m.voice.canSpeak && m.voice.idle && !m.voice.conversing &&
        (m.voice.talkLocal || m.voice.canReviewConversation) &&
        !m.runningAction && !m.context.isEmpty && m.question.isEmpty && phase == .active
    }
    private func talk() {
        guard canTalk else { return }
        if m.voice.talkLocal { startConversation() }
        else { reviewVoice(.conversation) }
    }
    private var voiceScope: [String] {
        [m.context,m.profileID,m.activeProject,m.source,m.work.str("workItemId"),m.work.str("taskId"),
         m.session,m.taskRevision,m.checkpoint.str("checkpointRevision")]
    }
    private func currentReview(_ action: VoiceAction) -> VoiceReview? {
        let voice = m.voice
        guard voice.idle, !voice.conversing, !m.runningAction, phase == .active, NSApp.isActive,
              let revision = voice.revision, voice.talkDestinations.count == 3 else { return nil }
        switch action {
        case .conversation:
            guard canTalk, !voice.talkLocal, voice.transcriptionDestination != nil, voice.playbackDestination != nil
            else { return nil }
        case .dictation:
            guard voice.transcriptionDestination != nil else { return nil }
        case .speakReplies, .read:
            guard !voice.speakLocal, voice.playbackDestination != nil, action != .read || !m.narration.isEmpty
            else { return nil }
        }
        return VoiceReview(action:action, generation:voice.generation, revision:revision, scope:voiceScope,
                           destinations:voice.talkDestinations, sendAfter:voice.sendAfter,
                           speaking:voice.speaking, attached:voice.includeCheckpoint,
                           text:action == .read ? m.narration : m.question)
    }
    private func reviewVoice(_ action: VoiceAction) {
        guard let review = currentReview(action) else {
            m.notice = "Refresh Rig Settings to review the current voice destination."
            return
        }
        search.wrappedValue = false
        pendingVoice = review
    }
    private func confirmVoice(_ review: VoiceReview) {
        guard pendingVoice == review, currentReview(review.action) == review else { cancelVoice(); return }
        pendingVoice = nil
        switch review.action {
        case .conversation: startConversation()
        case .dictation: startDictation()
        case .speakReplies: m.voice.speaking = true
        case .read: m.voice.read(review.text)
        }
    }
    private func dictate() {
        if m.voice.recording { m.voice.finish(); return }
        if !m.voice.transcribeLocal || m.voice.sendAfter && !m.voice.chatDestination.isEmpty {
            reviewVoice(.dictation)
        } else { startDictation() }
    }
    private func startDictation() {
        let scope = voiceScope, original = m.question, automatic = m.voice.sendAfter
        m.voice.begin { text in
            guard voiceScope == scope else { m.notice = "The workspace changed. Dictate again."; return }
            let unchanged = m.question.utf8.elementsEqual(original.utf8)
            let message = (m.question+" "+text).trimmingCharacters(in:.whitespacesAndNewlines)
            m.setTranscribedQuestion(message)
            search.wrappedValue = true
            if message.utf16.count > 1000 { m.notice = "Shorten the transcript before sending." }
            else if automatic && m.voice.sendAfter && unchanged { ask(speech:m.voice.generation) }
            else if automatic { m.notice = "The message changed. Review your dictation before sending." }
        }
    }
    private func startConversation() {
        guard canTalk else { return }
        search.wrappedValue = false
        m.voice.startConversation { text in
            m.setTranscribedQuestion(text)
            guard text.utf16.count <= 1000 else {
                m.voice.cancel()
                m.notice = "Shorten the transcript before sending."
                return
            }
            guard !m.runningAction, !m.context.isEmpty else {
                m.voice.cancel()
                m.notice = "Review your transcript before sending."
                return
            }
            ask(speech:m.voice.generation)
        }
    }
    private func cancelVoice() {
        pendingVoice = nil
        m.voice.cancel()
    }

    var body: some View {
        GeometryReader { space in
            ScrollView {
                VStack(spacing:0) {
                    let orbSize = compact ? 66.0 : answered || layout == .command ? 108.0 : max(139,min(258,space.size.height * 0.34))
                    RigOrb(paused:paused,activity:orbActivity)
                        .frame(width:orbSize*1.38,height:orbSize)
                    Text(compact ? "Companion" : answered ? "Rig Assistant" : "What should we work on?")
                        .font(.system(size:compact ? 21 : answered ? 30 : 42,weight:.medium)).tracking(compact ? 0 : -1.1)
                        .accessibilityAddTraits(.isHeader)
                        .padding(.top,8).padding(.bottom,compact ? 15 : 24)
                    if compact && m.selected {
                        Label(m.work.taskDisplayTitle,systemImage:"bookmark").foregroundStyle(.secondary)
                            .lineLimit(2).multilineTextAlignment(.center).padding(.bottom,12)
                    }
                    composer.frame(maxWidth:760).disabled(m.runningAction || m.voice.conversing)
                    if m.voice.canChat || m.voice.canTranscribe || m.voice.canSpeak { voiceControls }
                    if !m.voice.issue.isEmpty { Text(m.voice.issue).font(.caption).foregroundStyle(.orange) }
                    if answered {
                        VStack(alignment:.leading,spacing:12) {
                            HStack {
                                VStack(alignment:.leading){
                                    if !m.lastPrompt.isEmpty { Text(m.lastPrompt).font(.callout).foregroundStyle(.secondary).textSelection(.enabled) }
                                    if m.inference {
                                        Text(verbatim: m.answerFallbackModel.map { "AI suggestion · Fallback assignment · " + $0 } ?? "AI suggestion")
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                    Text(m.answer).font(.headline).textSelection(.enabled)
                                }
                                if m.voice.canSpeak {
                                    if m.narration.isEmpty {
                                        Text("Playback unavailable for this answer.").font(.caption).foregroundStyle(.secondary)
                                    } else {
                                        Button("Read aloud") {
                                            if m.voice.speakLocal { m.voice.read(m.narration) }
                                            else { reviewVoice(.read) }
                                        }.disabled(!m.voice.idle || m.voice.conversing)
                                    }
                                }
                                Spacer()
                                Button("Clear results"){ m.run { try await m.cancelPrompt();search.wrappedValue = true } }
                            }
                            if !m.answerDetails.isEmpty {
                                DisclosureGroup("More about this task · Local only") {
                                    VStack(alignment:.leading,spacing:10) {
                                        ForEach(Array(m.answerDetails.enumerated()),id:\.offset) { _, detail in
                                            Text(verbatim:detail).textSelection(.enabled)
                                                .fixedSize(horizontal:false,vertical:true)
                                        }
                                    }.frame(maxWidth:.infinity,alignment:.leading).padding(.top,8)
                                }.id(m.turn).accessibilityIdentifier("rig.assistant.progressDetails")
                            }
                            ForEach(Array(m.choices.enumerated()),id:\.offset) { _, item in
                                WorkChoice(item:item,active:false,lab:m.isLabProject(item.str("projectId"))) { previewTask(item,routed:true) }
                            }
                        }.padding(20).background(.white.opacity(0.045),in:RoundedRectangle(cornerRadius:18))
                            .frame(maxWidth:760).padding(.top,20).disabled(m.runningAction)
                    } else if compact {
                        Button("Catch me up",systemImage:"list.bullet.rectangle") { ask("Catch me up") }
                            .padding(.top,14).disabled(m.context.isEmpty || m.runningAction || m.voice.conversing)
                    } else {
                        actions.padding(.top,20).disabled(m.runningAction || m.voice.conversing)
                        workPanels.padding(.top,layout == .command ? 24 : 31).disabled(m.runningAction)
                    }
                    Label(privacyStatus,systemImage:m.voice.microphoneOn ? "mic.fill" : "lock")
                        .font(.caption).foregroundStyle(.secondary).padding(.top,26)
                }
                .frame(maxWidth:1000,minHeight:compact ? nil : max(420,space.size.height-46),alignment:.top)
                .padding(.horizontal,compact ? 14 : 42).padding(.vertical,18)
                .frame(maxWidth:.infinity)
            }
        }
        // A new sheet deactivates the workspace and invalidates its voice
        // generation. Keep review inside the owning window instead.
        .disabled(pendingVoice != nil)
        .accessibilityHidden(pendingVoice != nil)
        .overlay {
            if let pendingVoice {
                voiceReview(pendingVoice)
                    .frame(maxWidth:.infinity,maxHeight:.infinity)
                    .background(.background)
            }
        }
        .onDisappear { cancelVoice() }
        .onChange(of: search.wrappedValue) { _, focused in
            voiceScreen?.remember(focused ? "assistant" : nil, model: m)
        }
        .onChange(of:phase) { _,state in if state != .active { cancelVoice() } }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.willSleepNotification)) { _ in cancelVoice() }
        .onChange(of:m.voice.includeCheckpoint) { _,_ in
            if pendingVoice != nil { cancelVoice() }
            m.resetConversation()
        }
        .onChange(of:m.voice.generation) { _,generation in
            if let pendingVoice, pendingVoice.generation != generation { self.pendingVoice = nil }
        }
        .onChange(of:voiceScope) { _,_ in if pendingVoice != nil { cancelVoice() } }
        .onChange(of:m.activeProject) { _,_ in preview = [:]; cancelVoice() }
        .onChange(of:m.context) { _,_ in preview = [:]; cancelVoice() }
        .sheet(isPresented:Binding(get:{ !preview.isEmpty },set:{ if !$0 { preview = [:] } })) {
            VStack(alignment:.leading,spacing:14) {
                Label(preview.str("projectName"),systemImage:"folder").foregroundStyle(.secondary)
                Text(preview.taskDisplayTitle).font(.title2.bold())
                let details = [preview.str("reference"),preview.str("kind").capitalized,preview.str("reason")].filter { !$0.isEmpty }
                if !details.isEmpty { Text(details.joined(separator:" · ")).foregroundStyle(.secondary) }
                HStack {
                    Button("Cancel",role:.cancel){ preview = [:] }
                    Spacer()
                    Button("Open in Workspace") {
                        let item = preview
                        preview = [:]
                        enter(item,routedPreview)
                    }.buttonStyle(.borderedProminent)
                }
            }.padding(25).frame(width:430)
        }
        .onExitCommand {
            if m.voice.conversing { m.voice.endConversation() }
            else if pendingVoice != nil || !m.voice.idle { cancelVoice() }
            else if !preview.isEmpty { preview = [:] }
            else { m.clearPrompt(); search.wrappedValue = true }
        }
    }

    @ViewBuilder private func destination(_ label: String, _ value: String) -> some View {
        VStack(alignment:.leading,spacing:4) {
            Text(verbatim:label).font(.subheadline.bold())
            Text(verbatim:value).font(.caption.monospaced())
                .fixedSize(horizontal:false,vertical:true).textSelection(.enabled)
        }
    }

    private func voiceReview(_ review: VoiceReview) -> some View {
        let valid = currentReview(review.action) == review
        let talk = review.action == .conversation
        let dictate = review.action == .dictation
        let message = talk || dictate && review.sendAfter
        return VStack(alignment:.leading, spacing:14) {
            Text("Review voice destinations").font(.headline)
            ScrollView {
                VStack(alignment:.leading, spacing:12) {
                    if valid {
                        switch review.action {
                        case .conversation:
                            Text("Pausing sends each turn automatically for up to \(NativeVoice.conversationLimit) turns.")
                        case .dictation:
                            Text(review.sendAfter ?
                                 "Finishing this recording sends the transcript together with your existing message automatically." :
                                 "Only microphone audio is sent for transcription. You can edit the message before sending.")
                            if review.sendAfter && !review.text.isEmpty { destination("Existing message",review.text) }
                        case .speakReplies:
                            Text("Send eligible typed and dictated replies for playback until you switch playback off or the route changes. Private answers require on-device playback.")
                        case .read:
                            destination("Read this reply once",review.text)
                        }
                        if talk || dictate { destination("Transcription · Microphone audio",review.destinations[0]) }
                        if message && m.voice.canChat {
                            destination("Chat · Message and recent exchanges",review.destinations[1])
                            if review.attached { checkpointReview }
                        }
                        if !dictate || review.sendAfter && review.speaking && m.voice.canSpeak {
                            destination("Speech output · Reply text",review.destinations[2])
                        }
                        Text("If a primary provider is unavailable, the listed fallback can receive the same input.")
                        if message && m.voice.canSpeak && !m.voice.speakLocal && (talk || review.speaking) {
                            Text("Private answers stay on screen and end hands-free playback.")
                        }
                    } else { Text("Voice settings changed. Review the current destinations before starting.") }
                }.frame(maxWidth:.infinity, alignment:.leading)
            }
            HStack {
                Button("Cancel",role:.cancel,action:cancelVoice).keyboardShortcut(.cancelAction)
                Spacer()
                Button(review.action.rawValue) { confirmVoice(review) }
                    .buttonStyle(.borderedProminent).disabled(!valid)
            }
        }.padding(20).frame(maxWidth:540,maxHeight:470)
    }

    private var privacyStatus: String {
        let mic = m.voice.microphoneOn ? "Microphone on" : "Microphone off"
        let model = m.voice.canChat ? (m.voice.chatDestination.isEmpty ? "On-device AI" : "Connected chat") : "Chat unavailable"
        return compact ? mic : model + "  ·  Private drafts  ·  " + mic
    }
    private var orbActivity: OrbActivity {
        if m.voice.recording { return .listening }
        if m.voice.phase == "Speaking" { return .speaking }
        if m.runningAction || m.voice.phase == "Transcribing" || m.voice.phase == "Preparing audio" { return .thinking }
        return search.wrappedValue ? .composing : .idle
    }
    private var conversationProgress: String {
        let limit = NativeVoice.conversationLimit
        let replying = m.runningAction || m.voice.reading
        let turn = min(limit,limit-m.voice.turnsLeft+(replying ? 0:1))
        return "Turn \(turn) of \(limit)"
    }
    private var conversationStatus: String {
        if m.voice.recording {
            return m.voice.turnsLeft == NativeVoice.conversationLimit ? "Listening" : "Listening again"
        }
        if m.runningAction { return "Preparing reply" }
        if m.voice.phase == "Transcribing" { return "Transcribing your words" }
        if m.voice.listeningDuringReply { return "Speaking · mic on for interruptions" }
        if m.voice.phase == "Speaking" { return "Speaking reply" }
        return m.voice.phase
    }
    private var conversationDescription: String {
        if !m.question.isEmpty { return "Send or clear your draft to start talking." }
        let limit = NativeVoice.conversationLimit
        if m.voice.talkLocal && m.voice.allowInterruptions {
            return "The microphone stays on during replies so you can interrupt. Pausing sends your transcript. Up to \(limit) turns."
        }
        return "When you pause, Rig closes the microphone and sends the transcript. It speaks its reply, then listens again. Up to \(limit) turns."
    }
    private var voiceControls:some View {
        VStack(alignment:.leading,spacing:10) {
            if m.voice.canChat && !m.voice.chatDestination.isEmpty {
                Label("Chat via \(m.voice.chatDestination)",systemImage:"network")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            }
            if m.voice.conversing {
                HStack {
                    VStack(alignment:.leading,spacing:4) {
                        Label(conversationStatus,systemImage:m.voice.microphoneOn ? "mic.fill" : "waveform")
                            .foregroundStyle(.cyan)
                        Text(conversationProgress).font(.caption).foregroundStyle(.secondary)
                    }
                    .accessibilityElement(children:.combine)
                    Spacer(minLength:8)
                    Button("End conversation",systemImage:"stop.fill"){m.voice.endConversation()}
                        .buttonStyle(.bordered)
                        .help("End the conversation now. You can also press Escape.")
                }
                if m.voice.microphoneOn {
                    Text("Say “end conversation” to stop.").font(.caption).foregroundStyle(.secondary)
                }
                if m.voice.interruptionsUnavailable {
                    Text("Interruptions are unavailable for this conversation. Rig listens after replies.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            } else if !m.voice.idle {
                HStack {
                    Text(m.voice.phase).foregroundStyle(.cyan)
                    Spacer()
                    Button("Cancel audio",systemImage:"stop.fill",action:cancelVoice)
                }
            } else if m.voice.canTranscribe && m.voice.canSpeak {
                Button("Talk to Rig",systemImage:"waveform",action:talk)
                    .buttonStyle(.borderedProminent)
                    .disabled(!canTalk)
                    .help(m.question.isEmpty ? "Start a hands-free conversation" : "Send or clear your draft before starting a conversation")
                Text(conversationDescription)
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                if !m.voice.talkLocal {
                    Text(m.voice.canReviewConversation ? "Review provider access before starting." :
                         "Voice destinations are unavailable. Refresh Rig Settings before starting a conversation.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            if m.voice.conversationEnded {
                Label("Conversation ended",systemImage:"mic.slash").font(.caption).foregroundStyle(.secondary)
            }
            if compact {
                VStack(alignment:.leading,spacing:8) { voiceOptions }
            } else {
                HStack(spacing:16) { voiceOptions }
            }
            if m.voice.includeCheckpoint { checkpointReview }
            if m.voice.talkLocal && m.voice.canSpeak && m.voice.canTranscribe {
                @Bindable var voice = m.voice
                Toggle("Allow interruptions while Rig speaks",isOn:$voice.allowInterruptions)
                    .help("Use the microphone during built-in replies to start the next turn by speaking")
                    .disabled(voice.conversing || !voice.idle || m.runningAction)
            }
        }.toggleStyle(.checkbox).font(.callout).frame(maxWidth:760,alignment:.leading).padding(.top,12)
    }
    private var checkpointReview: some View {
        let saved = m.checkpoint.obj("checkpoint")
        let fields = [("Title",m.work.str("title")),("Objective",saved.str("objective")),
                      ("Next step",saved.str("nextStep")),("Blocker",saved.str("blocker")),
                      ("Unresolved",saved.str("unresolved")),("Failed approaches",saved.str("failedApproaches"))]
        return VStack(alignment:.leading,spacing:5) {
            Text("Chat can receive these saved fields with each question and up to three recent exchanges for this revision. Unsaved edits stay private.")
                .fixedSize(horizontal:false,vertical:true)
            DisclosureGroup("Review saved checkpoint · revision \(m.checkpoint.str("checkpointRevision"))") {
                VStack(alignment:.leading,spacing:6) {
                    ForEach(fields.indices,id:\.self) { index in
                        Text(verbatim:fields[index].0).bold()
                        Text(verbatim:fields[index].1.isEmpty ? "—" : fields[index].1)
                            .fixedSize(horizontal:false,vertical:true).textSelection(.enabled)
                    }
                }.frame(maxWidth:.infinity,alignment:.leading)
            }
        }.font(.caption)
    }
    @ViewBuilder private var voiceOptions: some View {
        @Bindable var voice = m.voice
        if voice.canChat && m.canAttachCheckpoint {
            Toggle("Include checkpoint",isOn:$voice.includeCheckpoint)
                .help(!voice.chatDestination.isEmpty ? "Send the saved checkpoint for \(m.work.taskDisplayTitle) to \(voice.chatDestination)" :
                    "Attach the saved checkpoint for \(m.work.taskDisplayTitle)")
                .disabled(voice.conversing || m.runningAction)
        }
        if voice.canSpeak {
            Toggle("Speak typed and dictated replies",isOn:Binding(get:{ voice.speaking },set:{ enabled in
                if enabled && !voice.speakLocal { reviewVoice(.speakReplies); return }
                voice.speaking = enabled
                if !enabled && voice.reading { voice.cancel() }
            }))
                .disabled(voice.conversing || m.runningAction)
        }
        if voice.canTranscribe {
            Toggle("Send dictation automatically",isOn:$voice.sendAfter)
                .onChange(of:voice.sendAfter){_,enabled in
                    if enabled && voice.canSpeak && voice.speakLocal { voice.speaking = true }
                }
                .disabled(voice.conversing || !voice.idle || m.runningAction)
        }
    }

    private var composer: some View {
        HStack(spacing:12) {
            Menu {
                Button("New work…",systemImage:"plus"){create("local")}
                Button("Manage projects…",systemImage:"folder"){m.legacy = true}
                if !tasks.isEmpty {
                    Divider()
                    ForEach(Array(tasks.enumerated()),id:\.offset) { _, item in
                        Button(item.str("projectName")+" · "+item.taskDisplayTitle) {
                            m.clearPrompt()
                            m.question = "Open " + item.str("taskId")
                            search.wrappedValue = true
                        }
                    }
                }
            } label:{
                Image(systemName:"plus").frame(width:32,height:32).overlay(Circle().stroke(.white.opacity(0.18)))
            }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().accessibilityLabel("Insert a task ID or start work")
            TextField(compact ? "Ask Rig…" : "Find a task, request a briefing, or enter an issue ID…",text:$m.question,axis:.vertical)
                .textFieldStyle(.plain).font(.system(size:compact ? 13 : 16)).lineLimit(1...4)
                .focused(search).accessibilityLabel("Ask about your work")
                .onSubmit { ask() }
            if m.voice.canTranscribe {
                Button(action:dictate) {
                    let title = m.voice.recording ? "Finish dictation" : m.voice.sendAfter ? "Dictate and send" : "Dictate for review"
                    let label = Label(title,systemImage:m.voice.recording ? "stop.circle" : "mic")
                    if compact { label.labelStyle(.iconOnly) } else { label }
                }.buttonStyle(.plain).foregroundStyle(m.voice.recording ? Color.red : .cyan)
                    .disabled(!m.voice.idle && !m.voice.recording)
                    .help(m.voice.sendAfter ? "Send the transcript when you finish dictating" : "Dictate text to edit in the prompt before sending")
            } else if let configure {
                Button("Voice settings", systemImage: "mic", action: configure)
                    .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(.secondary)
            }
            Button { ask() } label: {
                Image(systemName:"arrow.up").font(.system(size:19,weight:.semibold))
                    .foregroundStyle(.black).frame(width:44,height:44)
                    .background(LinearGradient(colors:[.white,Color(red:0.65,green:0.78,blue:1)],startPoint:.topLeading,endPoint:.bottomTrailing),in:RoundedRectangle(cornerRadius:14))
            }
            .accessibilityLabel("Ask Rig").buttonStyle(.plain).keyboardShortcut(.return,modifiers:.command)
            .disabled(m.context.isEmpty || m.question.isEmpty || !m.voice.idle)
        }
        .padding(15).background(Color(red:0.09,green:0.125,blue:0.195),in:RoundedRectangle(cornerRadius:23))
        .overlay(RoundedRectangle(cornerRadius:23).stroke(LinearGradient(colors:[.cyan,.indigo,.purple],startPoint:.leading,endPoint:.trailing),
            lineWidth:search.wrappedValue ? 2:1))
        .shadow(color:.blue.opacity(search.wrappedValue ? 0.23:0.1),radius:16)
    }

    private func chip(_ title:String,_ icon:String,_ tint:Color,_ action:@escaping ()->Void) -> some View {
        Button(action:action) {
            HStack { Image(systemName:icon).foregroundStyle(tint);Text(title) }
                .padding(.horizontal,14).padding(.vertical,10)
                .background(.white.opacity(0.025),in:Capsule()).overlay(Capsule().stroke(.white.opacity(0.15)))
        }.buttonStyle(.plain)
    }
    private var actions: some View {
        HStack(spacing:10) {
            if !tasks.isEmpty {
                chip("Catch me up","list.bullet.rectangle",.cyan) { ask("Catch me up") }
                if tasks.contains(where:{ $0.str("kind") == "incident" }) {
                    chip("Triage incidents","waveform.path.ecg",.pink) { ask("Triage incidents") }
                }
            }
            if !m.projects.isEmpty {
                chip("Start a feature","chevron.left.forwardslash.chevron.right",.indigo) { create("feature") }
                chip("Draft a design","doc.text",.mint) { create("design") }
            } else {
                chip("Add a project","folder.badge.plus",.cyan){ m.legacy = true }
                chip("Try the fictional Relay lab","flask",.mint){ m.run { try await m.seed() } }
            }
        }.disabled(m.context.isEmpty)
    }
    @ViewBuilder private var workPanels: some View {
        switch layout {
        case .ambient:
            HStack(spacing:13) {
                ForEach(Array(tasks.prefix(3).enumerated()),id:\.offset) { _, item in
                    Button { previewTask(item) } label: {
                        WorkGlyph(kind:item.str("kind"))
                    }.buttonStyle(.plain).accessibilityLabel(item.taskDisplayTitle).help(item.str("projectName")+" · "+item.taskDisplayTitle)
                }
                Button("Inbox",systemImage:"tray",action:browse)
            }
            if tasks.isEmpty { emptyWork.padding(.top,14) }
        case .adaptive:
            VStack(alignment:.leading,spacing:15) {
                if let item = m.briefing.first, tasks.contains(where:{ $0.str("taskId") == item.str("taskId") }) {
                    HStack {
                        Label("Briefing",systemImage:"sparkles").font(.headline).foregroundStyle(.cyan)
                        WorkChoice(item:item,active:false,lab:m.isLabProject(item.str("projectId"))) { previewTask(item) }
                        Button("Catch me up") { ask("Catch me up") }
                    }.padding(.horizontal,13).background(.white.opacity(0.04),in:RoundedRectangle(cornerRadius:13))
                }
                openWork
            }
        case .command:
            HStack(alignment:.top,spacing:16) {
                Panel {
                    HStack {
                        Label("Decision inbox",systemImage:"tray").font(.headline)
                        Spacer()
                        Button("View all",action:browse)
                    }
                    Text(m.briefingSummary).font(.caption).foregroundStyle(.secondary)
                    ForEach(Array(m.briefing.enumerated()),id:\.offset) { _, item in
                        WorkChoice(item:item,active:false,lab:m.isLabProject(item.str("projectId"))) { previewTask(item) }
                    }
                }
                VStack(spacing:14) {
                    Panel { openWork }
                    Panel {
                        Label("Projects",systemImage:"folder").font(.headline)
                        ForEach(Array(m.projects.enumerated()),id:\.offset) { _,project in
                            Button(project.str("name")) { openProject(project) }.buttonStyle(.plain)
                                .disabled(project["available"] as? Bool != true || project["detached"] as? Bool == true)
                        }
                        if m.projects.isEmpty { Button("Add a project") { m.legacy = true } }
                    }
                }
            }
        }
    }
    private var emptyWork: some View {
        Text(m.projects.isEmpty ? "Add a local folder to begin. Project files remain on this device." : "No open tasks in this scope. Start new work or choose another project.")
            .foregroundStyle(.secondary)
    }
    private var openWork: some View {
        VStack(alignment:.leading,spacing:14) {
            HStack {
                Text("Open work").font(.headline).accessibilityAddTraits(.isHeader)
                Spacer()
                Button("View all",systemImage:"chevron.right",action:browse).buttonStyle(.plain)
            }
            if tasks.isEmpty {
                emptyWork
            } else {
                LazyVGrid(columns:Array(repeating:GridItem(.flexible(),spacing:14),count:layout == .command ? 1 : 3),alignment:.leading,spacing:12) {
                    ForEach(Array(tasks.prefix(3).enumerated()),id:\.offset) { _, item in
                        WorkChoice(item:item,active:false,lab:m.isLabProject(item.str("projectId"))) { previewTask(item) }
                            .padding(6).frame(minHeight:80)
                            .background(.white.opacity(0.032),in:RoundedRectangle(cornerRadius:15))
                            .overlay(RoundedRectangle(cornerRadius:15).stroke(.white.opacity(0.12)))
                    }
                }
            }
        }
    }
}

// A deterministic wire mesh. Reduced motion renders a fixed pose.
private enum OrbActivity {
    case idle, composing, listening, thinking, speaking
    var speed: Double {
        switch self {
        case .idle: 0.26
        case .composing: 0.42
        case .listening: 0.8
        case .thinking: 0.61
        case .speaking: 1.05
        }
    }
    var color: Color {
        switch self {
        case .idle, .composing: .cyan
        case .listening: .mint
        case .thinking: .purple
        case .speaking: .blue
        }
    }
}
private struct RigOrb: View {
    let paused: Bool
    let activity: OrbActivity
    var body: some View {
        TimelineView(.animation(minimumInterval:1.0/24,paused:paused)) { tick in
            let t = paused ? 0.0 : tick.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy:1800) * activity.speed
            Canvas { context,size in
                let center = CGPoint(x:size.width/2,y:size.height/2)
                let r = size.height*0.395
                let glow = GraphicsContext.Shading.radialGradient(Gradient(colors:[Color.blue.opacity(0.09),Color.blue.opacity(0.19),.clear]),
                    center:center,startRadius:0,endRadius:r*1.42)
                context.fill(Path(CGRect(origin:.zero,size:size)),with:glow)
                let spectrum = GraphicsContext.Shading.linearGradient(Gradient(colors:[activity.color,.blue,.indigo,.purple,Color(red:0.98,green:0.77,blue:1)]),
                    startPoint:CGPoint(x:center.x-r,y:center.y),endPoint:CGPoint(x:center.x+r,y:center.y+r*0.4))
                var dots = Path()
                for i in 0..<46 {
                    let phase = Double(i) * .pi / 46
                    var curve = Path()
                    for j in 0...100 {
                        let a = Double(j) * .pi/50
                        let wave = 1 + 0.10 * sin(3*a+t+phase*2) + 0.05*cos(4*a-t)
                        let x = cos(a)*cos(phase) + 0.21*sin(phase)*sin(2*a+t)
                        let y = sin(a)*0.89 + 0.22*sin(phase+t)*cos(a)
                        let point = CGPoint(x:center.x + r*wave*(x*0.92-y*0.37),y:center.y + r*wave*(x*0.37+y*0.92))
                        if j == 0 { curve.move(to:point) } else { curve.addLine(to:point) }
                        if j%3 == 0 { dots.addEllipse(in:CGRect(x:point.x,y:point.y,width:1.4,height:1.4)) }
                    }
                    context.stroke(curve,with:spectrum,lineWidth:0.38)
                }
                context.fill(dots,with:spectrum)
            }
        }.accessibilityHidden(true).allowsHitTesting(false)
    }
}
