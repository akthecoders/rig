import SwiftUI
import AppKit

struct PanelAudioRoute: Equatable {
    let revision, input, output: String

    @MainActor init?(_ voice:NativeVoice) {
        guard let revision = voice.revision, voice.audioLocal, voice.transcribeLocal, voice.speakLocal,
              voice.admitsWorkChat(nil), let input = voice.transcriptionDestination,
              let output = voice.playbackDestination else { return nil }
        self.revision = revision
        self.input = input
        self.output = output
    }
}

enum PanelVoiceControl: String {
    case close, panels, stop, question, sources, search, newGoal, refresh, reloadMap, newDelivery, coordinate, teach
}

enum PanelVoiceIntent: String {
    case location, controls, guidance

    static func parse(_ words:String, previous:Self? = nil) -> Self? {
        switch VoiceWorkspaceSession.replayCommand(words) {
        case "where am i", "what panel is this", "which panel is open": .location
        case "what is visible", "what's visible", "what controls are visible", "list controls": .controls
        case "what can i do here", "explain this panel", "help": .guidance
        case "repeat", "repeat that", "say that again": previous
        default: nil
        }
    }

    // The response must describe precisely this observation. There is no
    // field for a permit, action, data source, user content or model reply.
    func validated(_ reply:Record, page:String, controls:[String]) -> (summary:String, validForMs:Int)? {
        guard Set(reply.keys) == ["version","page","intent","controls","summary","validForMs"],
              let version = reply["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1,
              reply.str("page") == page, reply.str("intent") == rawValue,
              controls.contains("stop"), controls == Set(controls).sorted(),
              controls.allSatisfy({ PanelVoiceControl(rawValue:$0) != nil }), reply["controls"] as? [String] == controls,
              let ms = reply["validForMs"] as? NSNumber, CFGetTypeID(ms) != CFBooleanGetTypeID(),
              (1...3000).contains(ms.intValue), NSNumber(value:ms.intValue) == ms else { return nil }
        let summary = reply.str("summary")
        guard !summary.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,
              summary.utf16.count <= 720, summary.rangeOfCharacter(from:.controlCharacters) == nil else { return nil }
        return (summary,ms.intValue)
    }
}

private struct PanelVoiceMarker: NSViewRepresentable {
    @Environment(AdaptivePanelVoice.self) private var session: AdaptivePanelVoice?
    let role: PanelVoiceControl
    init(role:PanelVoiceControl) { self.role = role }
    final class Marker: NSView {
        var role: PanelVoiceControl?
        weak var session: AdaptivePanelVoice?
        var visible: Bool {
            !isHiddenOrHasHiddenAncestor && bounds.width > 2 && bounds.height > 2 &&
                visibleRect.contains(bounds.insetBy(dx:1,dy:1))
        }
    }
    func makeNSView(context:Context) -> Marker { Marker() }
    func updateNSView(_ view:Marker,context:Context) {
        view.role = role
        view.session = session
        session?.markers.add(view)
    }
    static func dismantleNSView(_ view:Marker,coordinator:()) { view.session = nil; view.role = nil }
}

extension View {
    func panelVoiceControl(_ role:PanelVoiceControl) -> some View {
        background { PanelVoiceMarker(role:role).allowsHitTesting(false).accessibilityHidden(true) }
    }
}

// This one-use session is handed directly to a single adaptive sheet. It
// never uses the workspace drive, the editor registry or a connected model.
@MainActor @Observable
final class AdaptivePanelVoice {
    let request: CommandPanelRequest
    let voice = NativeVoice()
    private(set) var presented = true
    private(set) var running = false
    private let route: PanelAudioRoute
    private let turns: Int
    private let cleanup: Task<Void,Never>
    private let handoffDeadline = ContinuousClock.now + .seconds(3)
    private let deadline = ContinuousClock.now + .seconds(90)
    private let profile, context, projectRevision: String
    private let page: String
    @ObservationIgnored private weak var model: RigState?
    @ObservationIgnored private weak var client: AdaptiveClient?
    @ObservationIgnored private weak var sheet: NSWindow?
    fileprivate let markers = NSHashTable<PanelVoiceMarker.Marker>.weakObjects()
    @ObservationIgnored private var lease: ContinuousClock.Instant?
    @ObservationIgnored private var previous: PanelVoiceIntent?
    @ObservationIgnored private var spokenControls: [String]?
    @ObservationIgnored private var turn: Task<Void,Never>?
    @ObservationIgnored private var claimed = false

    init(request:CommandPanelRequest, model:RigState, route:PanelAudioRoute, remaining:Int, cleanup:Task<Void,Never>) {
        self.request = request
        self.route = route
        self.cleanup = cleanup
        self.model = model
        turns = min(remaining,4)
        profile = model.profileID
        context = model.context
        projectRevision = model.projects.first { $0.str("id") == request.selection.project }?.str("localRevision") ?? ""
        page = switch request.page {
        case .goals: "goals"
        case .context: "context"
        case .research: "research"
        case .delivery: "delivery"
        case .skills: "skills"
        }
    }

    private func controls(_ window:NSWindow) -> [String] {
        Set(markers.allObjects.compactMap { marker -> String? in
            guard marker.session === self, marker.window === window, marker.visible else { return nil }
            return marker.role?.rawValue
        }).sorted()
    }

    private func current() -> Bool {
        guard presented, let client, client.panelVoice === self, let model, client.model === model,
              let sheet, client.directSheet(sheet,request:request), !client.busy, client.message.isEmpty,
              !model.busy, model.context == context, model.profileID == profile,
              model.capabilities.contains("panelVoice.v1"), model.capabilities.contains(request.page.capability), model.workVoice.idle,
              !model.workVoice.conversing, model.pendingVoiceSessions.isEmpty, model.body.isEmpty,
              model.webGuide.attachmentID == nil, model.proposed.isEmpty, model.choiceTask.isEmpty,
              PanelAudioRoute(voice) == route, PanelAudioRoute(model.workVoice) == route,
              ContinuousClock.now < deadline, running || ContinuousClock.now < handoffDeadline,
              lease.map({ ContinuousClock.now < $0 }) ?? !running else { return false }
        if !client.project.isEmpty {
            guard let project = privatePresentationProject(model.projects,id:client.project),
                  project.str("checkoutGeneration") == request.selection.generation,
                  project.str("localRevision") == projectRevision else { return false }
        }
        let shown = controls(sheet)
        return shown.contains("stop") && (!voice.reading || spokenControls == shown)
    }

    private func authorize(_ intent:PanelVoiceIntent, matching expected:[String]? = nil) async throws -> (String,[String]) {
        try Task.checkCancellation()
        guard current(), let client, let sheet else { throw CancellationError() }
        let shown = controls(sheet)
        guard expected == nil || shown == expected else { throw CancellationError() }
        var fields:Record = ["revision":route.revision,"page":page,"intent":intent.rawValue,"controls":shown]
        if !client.project.isEmpty {
            fields["projectRevision"] = projectRevision
            fields["checkoutGeneration"] = request.selection.generation
        }
        if client.work { fields["focus"] = client.model.target.plus(["taskRevision":client.revision]) }
        let started = ContinuousClock.now
        let reply = try await client.call("assistant.panelGuide",fields)
        guard current(), controls(sheet) == shown,
              let result = intent.validated(reply,page:page,controls:shown) else { throw CancellationError() }
        let until = started + .milliseconds(result.validForMs)
        // Leave room for a bounded renewal. A delayed reply must not lead
        // to a rapid loop of overlapping authorization requests.
        guard until > ContinuousClock.now + .seconds(1) else { throw CancellationError() }
        lease = max(lease ?? until,until)
        return (result.summary,shown)
    }

    func run(_ owner:AdaptiveClient) async {
        guard !claimed, presented, owner.panelVoice === self else { return }
        claimed = true
        client = owner
        defer { stop() }
        await cleanup.value
        guard !Task.isCancelled, presented, turns > 0 else { return }
        do {
            // Wait only for the direct sheet and its initial private load.
            // Nothing after the handoff window can revive this request.
            while presented, ContinuousClock.now < handoffDeadline {
                if let marker = markers.allObjects.first(where:{ $0.session === self && $0.role == .stop }),
                   let window = marker.window, owner.directSheet(window,request:request), marker.visible {
                    sheet = window
                    if !owner.busy { break }
                } else if sheet != nil { return }
                try await Task.sleep(for:.milliseconds(40))
            }
            guard presented, !Task.isCancelled, sheet != nil, ContinuousClock.now < handoffDeadline else { return }
            await voice.check()
            _ = try await authorize(.location)
            guard current() else { return }
            let capture = NativeVoice.PanelCapture(turns:turns) { [weak self] in self?.current() == true }
            voice.startConversation(workSession:true,panel:capture) { [weak self] in self?.submit($0) }
            guard voice.conversing else { return }
            running = true
            while current(), voice.conversing, let lease {
                try await ContinuousClock().sleep(until:lease - .seconds(1))
                if self.lease == lease, voice.conversing { _ = try await authorize(.location) }
            }
        } catch { return }
    }

    // Independent from RPC settlement. Never extend an expired lease because
    // an earlier request is still in flight.
    func watch() async {
        while presented, !Task.isCancelled {
            if running ? (!current() || !voice.conversing) : ContinuousClock.now >= handoffDeadline {
                stop()
                return
            }
            let limit = running ? min(lease ?? deadline,deadline) : handoffDeadline
            do { try await ContinuousClock().sleep(until:min(limit,ContinuousClock.now + .milliseconds(80))) }
            catch { return }
        }
    }

    private func submit(_ words:String) {
        guard current(), running, voice.conversing, turn == nil,
              let intent = PanelVoiceIntent.parse(words,previous:previous) else { stop(); return }
        let generation = voice.generation
        turn = Task { [weak self] in
            guard let self else { return }
            defer { self.turn = nil }
            do {
                let (summary,shown) = try await authorize(intent)
                guard voice.generation == generation, voice.conversing, current() else { stop(); return }
                previous = intent
                spokenControls = shown
                voice.reply(summary,allowInterruption:false) { [weak self] in
                    guard let self else { throw CancellationError() }
                    let (checked,_) = try await self.authorize(intent,matching:shown)
                    guard checked.utf8.elementsEqual(summary.utf8) else { throw CancellationError() }
                }
            } catch { stop() }
        }
    }

    func losing(_ window:NSWindow?) {
        if let window, window === sheet || markers.allObjects.contains(where:{ $0.session === self && $0.window === window }) {
            stop()
        }
    }

    func stop() {
        guard presented else { return }
        presented = false
        running = false
        voice.cancel()
        turn?.cancel()
        turn = nil
        previous = nil
        spokenControls = nil
        lease = nil
        sheet = nil
    }
}

struct PanelVoiceBar: View {
    let session: AdaptivePanelVoice
    let client: AdaptiveClient

    var body: some View {
        HStack {
            VStack(alignment:.leading,spacing:4) {
                Label(session.running ? "Local guidance · \(session.voice.phase) · \(session.voice.turnsLeft) left" : "Checking local guidance…",
                      systemImage:session.voice.microphoneOn ? "mic.fill" : "waveform")
                    .font(.headline).accessibilityAddTraits(.updatesFrequently)
                Text("Say “Where am I?”, “What’s visible?” or “What can I do here?” Other requests end guidance. Stop voice to use the controls.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if session.voice.recording {
                Button("Finish") { session.voice.finish() }.accessibilityIdentifier("rig.panelVoice.finish")
            }
            Button("Stop voice") { session.stop() }.keyboardShortcut(.cancelAction)
                .panelVoiceControl(.stop).accessibilityIdentifier("rig.panelVoice.stop")
        }
        .accessibilityIdentifier("rig.panelVoice")
        .task { await session.run(client) }
        .task { await session.watch() }
        .onDisappear { session.stop() }
        .onChange(of:client.busy) { _,busy in if busy && session.running { session.stop() } }
        .onReceive(NotificationCenter.default.publisher(for:NSWindow.didResignKeyNotification)) { session.losing($0.object as? NSWindow) }
        .onReceive(NotificationCenter.default.publisher(for:NSWindow.willBeginSheetNotification)) { session.losing($0.object as? NSWindow) }
        .onReceive(NotificationCenter.default.publisher(for:NSApplication.willResignActiveNotification)) { _ in session.stop() }
    }
}
