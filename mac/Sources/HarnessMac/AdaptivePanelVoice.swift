import SwiftUI
import AppKit
import AVFoundation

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
    case location, controls, guidance, details, attention

    var needsEvidence:Bool { self == .details || self == .attention }

    static func parse(_ words:String, previous:Self? = nil) -> Self? {
        switch VoiceWorkspaceSession.replayCommand(words) {
        case "where am i", "what panel is this", "which panel is open": .location
        case "what is visible", "what's visible", "what controls are visible", "list controls": .controls
        case "what can i do here", "explain this panel", "help": .guidance
        case "what am i looking at", "describe these results", "describe this view", "read visible status": .details
        case "what needs review", "what needs attention": .attention
        case "repeat", "repeat that", "say that again": previous
        default: nil
        }
    }

    // The response must describe precisely this observation. There is no
    // field for a permit, action, data source, user content or model reply.
    func validated(_ reply:Record, page:String, controls:[String], evidence:PanelEvidence? = nil,
                   observationId:String? = nil) -> (summary:String, validForMs:Int)? {
        var keys:Set<String> = ["version","page","intent","controls","summary","validForMs"]
        if needsEvidence {
            guard let evidence, evidence.valid(page:page), evidence.matches(reply.obj("evidence")),
                  let observationId, teamUUID(observationId), reply.str("observationId") == observationId else { return nil }
            keys.formUnion(["evidence","observationId"])
        } else if evidence != nil || observationId != nil { return nil }
        guard Set(reply.keys) == keys,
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
    @Environment(PanelOrientation.self) private var orientation: PanelOrientation?
    @Environment(\.isEnabled) private var enabled
    enum Endpoint {
        case close(@MainActor () -> Void)
        case tab(AdaptivePage)
        case question(Binding<String>,FocusState<Bool>.Binding,@MainActor () -> Bool)
        case result(Bool,@MainActor () -> Bool,@MainActor () -> Void)
        case disclosure(Binding<Bool>)
        var clearing:Bool {
            if case .result(let clear,_,_) = self { return clear }
            return false
        }
        var numbered:Bool {
            switch self {
            case .result,.disclosure: true
            default: false
            }
        }
    }
    typealias Recheck = @MainActor (AdaptiveClient) async throws -> Bool
    let recheck:Recheck?
    let role: PanelVoiceControl?
    let endpoint:Endpoint?
    let evidence:PanelEvidence.Marker?
    init(role:PanelVoiceControl,endpoint:Endpoint? = nil) { self.role = role; self.endpoint = endpoint; evidence = nil; recheck = nil }
    init(evidence:PanelEvidence.Marker,endpoint:Endpoint? = nil,recheck:Recheck? = nil) {
        self.recheck = recheck
        role = nil; self.endpoint = endpoint; self.evidence = evidence
    }
    final class Marker: NSView {
        let identity = UUID()
        var selectionID = UUID()
        var expanded:Bool?
        var role: PanelVoiceControl?
        var endpoint:Endpoint?
        var evidence:PanelEvidence.Marker?
        var recheck:Recheck?
        var enabled = false
        weak var session: AdaptivePanelVoice?
        weak var orientation: PanelOrientation?
        var visible: Bool {
            guard let window else { return false }
            // A partly offscreen key window may still report itself visible.
            return VoiceViewport(self,in:window)?.complete(behind:nil) == true
        }
    }
    func makeNSView(context:Context) -> Marker { Marker() }
    func updateNSView(_ view:Marker,context:Context) {
        let expanded:Bool?
        if case .some(.disclosure(let value)) = endpoint { expanded = value.wrappedValue } else { expanded = nil }
        if view.orientation !== orientation || view.endpoint?.numbered != endpoint?.numbered ||
            view.endpoint?.clearing != endpoint?.clearing || view.expanded != expanded ||
            view.evidence?.entity != evidence?.entity ||
            view.evidence?.fact != evidence?.fact || view.evidence?.position != evidence?.position {
            view.orientation?.summaries.remove(view)
            view.orientation?.numbered.remove(view)
            view.orientation?.regions.remove(view)
            view.selectionID = UUID()
            view.expanded = expanded
            view.orientation = orientation
            if evidence != nil { orientation?.regions.add(view) }
            if evidence?.position == 0 { orientation?.summaries.add(view) }
            if endpoint?.numbered == true { orientation?.numbered.add(view) }
        }
        view.role = role
        view.session = session
        view.endpoint = endpoint
        view.evidence = evidence
        view.recheck = recheck
        view.enabled = enabled
        session?.markers.add(view)
    }
    static func dismantleNSView(_ view:Marker,coordinator:()) {
        view.orientation?.summaries.remove(view)
        view.orientation?.numbered.remove(view)
        view.orientation?.regions.remove(view)
        view.orientation = nil
        view.session = nil; view.role = nil; view.endpoint = nil; view.evidence = nil; view.recheck = nil
    }
}

// The endpoint can only alter this row's disclosure. It has no reference
// to the contents, a decision callback, an editor or a review button.
struct PanelDisclosure<Detail:View>:View {
    let page:AdaptivePage
    let title:String
    let fact:PanelEvidence
    let entity:UUID
    let position:Int
    let expiry:ContinuousClock.Instant?
    private let detail:() -> Detail
    @State private var expanded:Bool
    @Environment(PanelOrientation.self) private var orientation:PanelOrientation?
    @Environment(\.isEnabled) private var enabled

    init(page:AdaptivePage,title:String,fact:PanelEvidence,entity:UUID,position:Int,
         expiry:ContinuousClock.Instant? = nil,@ViewBuilder detail:@escaping () -> Detail) {
        self.page = page
        self.title = title
        self.fact = fact
        self.entity = entity
        self.position = position
        self.expiry = expiry
        self.detail = detail
        _expanded = State(initialValue:page == .playbooks)
    }

    var body:some View {
        let offer = position == 1 && enabled &&
            PanelSelection.authorizedState(page:page.panelID,evidence:fact) ? entity : nil
        DisclosureGroup(isExpanded:$expanded,content:detail) {
            HStack(alignment:.firstTextBaseline) {
                Text(verbatim:title)
                Spacer()
                Text(expanded ? "Expanded" : "Collapsed").font(.caption).foregroundStyle(.secondary)
            }.background {
                PanelVoiceMarker(evidence:.init(entity:entity,fact:fact,position:position,expiry:expiry),
                                 endpoint:.disclosure($expanded))
                    .allowsHitTesting(false).accessibilityHidden(true)
            }
        }
        .onChange(of:offer,initial:true) { previous,current in
            if let previous, orientation?.disclosure?.entity == previous { orientation?.disclosure = nil }
            if let current { orientation?.disclosure = (page,current) }
        }
        .onDisappear {
            if position == 1, orientation?.disclosure?.entity == entity { orientation?.disclosure = nil }
        }
    }
}

private struct PanelQuestion: ViewModifier {
    @Binding var text:String
    let available:@MainActor () -> Bool
    @FocusState private var focused:Bool
    init(_ value:Binding<String>,available:@escaping @MainActor () -> Bool) {
        _text = value
        self.available = available
    }
    func body(content:Content) -> some View {
        content.focused($focused).background {
            PanelVoiceMarker(role:.question,endpoint:.question($text,$focused,available))
                .allowsHitTesting(false).accessibilityHidden(true)
        }
    }
}

extension View {
    func panelVoiceResult(_ fact:PanelEvidence,entity:UUID,position:Int,expiry:ContinuousClock.Instant?,clearing:Bool = false,
                          available:@escaping @MainActor () -> Bool,select:@escaping @MainActor () -> Void) -> some View {
        background {
            PanelVoiceMarker(evidence:.init(entity:entity,fact:fact,position:position,expiry:expiry),
                             endpoint:.result(clearing,available,select))
                .allowsHitTesting(false).accessibilityHidden(true)
        }
    }
    func panelVoiceEvidence(_ fact:PanelEvidence,entity:UUID,position:Int = 0,expiry:ContinuousClock.Instant? = nil,
                            recheck:(@MainActor (AdaptiveClient) async throws -> Bool)? = nil) -> some View {
        background {
            PanelVoiceMarker(evidence:.init(entity:entity,fact:fact,position:position,expiry:expiry),recheck:recheck)
                .allowsHitTesting(false).accessibilityHidden(true)
        }
    }
    func panelVoiceControl(_ role:PanelVoiceControl) -> some View {
        background { PanelVoiceMarker(role:role).allowsHitTesting(false).accessibilityHidden(true) }
    }
    func panelVoiceClose(_ action:@escaping @MainActor () -> Void) -> some View {
        background { PanelVoiceMarker(role:.close,endpoint:.close(action)).allowsHitTesting(false).accessibilityHidden(true) }
    }
    func panelVoiceTab(_ page:AdaptivePage) -> some View {
        background { PanelVoiceMarker(role:.panels,endpoint:.tab(page)).allowsHitTesting(false).accessibilityHidden(true) }
    }
    func panelVoiceQuestion(_ value:Binding<String>,available:@autoclosure @escaping @MainActor () -> Bool) -> some View {
        modifier(PanelQuestion(value,available:available))
    }
}

// This one-use session is handed directly to a single adaptive sheet. It
// never uses the workspace drive, the editor registry or a connected model.
@MainActor @Observable
final class AdaptivePanelVoice {
    let request: CommandPanelRequest?
    private let selection:AdaptiveSelection
    private let destination:AdaptivePage
    private let pressedWindow:ObjectIdentifier?
    private let pressedFrame:CGRect?
    let voice = NativeVoice()
    let interaction:Bool
    private(set) var presented = true
    private(set) var running = false
    private let route: PanelAudioRoute
    private let turns: Int
    private let cleanup: Task<Void,Never>
    private let handoffDeadline = ContinuousClock.now + .seconds(3)
    private let deadline = ContinuousClock.now + .seconds(90)
    private let profile, context, projectRevision: String
    private let page: String
    private let workTab,grantRevision:String
    @ObservationIgnored private weak var model: RigState?
    @ObservationIgnored private weak var client: AdaptiveClient?
    @ObservationIgnored private weak var sheet: NSWindow?
    fileprivate let markers = NSHashTable<PanelVoiceMarker.Marker>.weakObjects()
    @ObservationIgnored private var lease: ContinuousClock.Instant?
    @ObservationIgnored private var previous: PanelVoiceIntent?
    @ObservationIgnored private var spokenControls: [String]?
    @ObservationIgnored private var spokenEvidence:VisibleEvidence?
    @ObservationIgnored private var questionView:VisibleEvidence?
    @ObservationIgnored private var turn: Task<Void,Never>?
    @ObservationIgnored private var claimed = false
    @ObservationIgnored private var observationID:String?
    @ObservationIgnored private var draft:(marker:UUID,text:String)?
    private enum Selected:Equatable { case empty, summary(UUID) }
    @ObservationIgnored private var original:Selected?
    @ObservationIgnored private var interrupted:PanelOrientation.Interruption?
    @ObservationIgnored private var choices:VisibleChoices?
    @ObservationIgnored private var reviewedRegion:PanelRegion.Choice?
    var selecting:Bool { choices != nil }
    private var missingItem:PanelOrientation.Interruption { destination == .research ? .missingResult : .missingDisclosure }
    var usingPreview:Bool { reviewedRegion != nil }

    private static func selected(_ owner:AdaptiveClient,in window:NSWindow) -> Selected? {
        let labels = owner.orientation.summaries.allObjects.compactMap { $0 as? PanelVoiceMarker.Marker }
            .filter { $0.orientation === owner.orientation && $0.window === window && $0.evidence?.position == 0 }
        guard labels.count <= 1 else { return nil }
        guard let label = labels.first else { return .empty }
        return .summary(label.selectionID)
    }

    convenience init?(request:CommandPanelRequest, model:RigState, route:PanelAudioRoute, remaining:Int, cleanup:Task<Void,Never>,
                     interaction:Bool = false) {
        guard let page = request.page.adaptive else { return nil }
        self.init(request:request,selection:request.selection,page:page,window:nil,model:model,
                  route:route,remaining:remaining,cleanup:cleanup,interaction:interaction)
    }

    // This button grants one read-only question in a sheet that is already
    // open. It never claims an earlier handoff or grants panel interactions.
    static func microphoneAvailable() -> Bool { AVCaptureDevice.authorizationStatus(for:.audio) == .authorized }
    private static func idleOwner(_ m:RigState) -> Bool {
        !m.busy && m.workVoice.idle && !m.workVoice.conversing && m.pendingVoiceSessions.isEmpty &&
        m.body.isEmpty && m.webGuide.attachmentID == nil && m.proposed.isEmpty && m.choiceTask.isEmpty &&
        m.pendingTitle.isEmpty && m.question.isEmpty && !m.pendingDiscussion && !m.dirtyNote &&
        !m.dirtyFlow && !m.sourceFiles.hasPendingChanges && !m.sourceFiles.checking
    }
    static func mayAsk(_ owner:AdaptiveClient) -> Bool {
        let m = owner.model
        return !owner.orientation.blocked && !owner.busy && owner.message.isEmpty && idleOwner(m) &&
            m.voice.idle && !m.voice.conversing && m.guide.voice.idle && !m.guide.voice.conversing
    }
    static func oneQuestion(_ owner:AdaptiveClient,route:PanelAudioRoute,selecting:AdaptivePage? = nil,
                            preview:PanelRegion.Choice? = nil) -> AdaptivePanelVoice? {
        let m = owner.model
        guard owner.panelVoice?.presented != true, mayAsk(owner),
              m.capabilities.contains("panelVoice.v1"), m.capabilities.contains("panelEvidence.v1"),
              PanelEvidence.pages.contains(owner.page.panelID), microphoneAvailable(),
              PanelAudioRoute(m.voice) == route, !m.profileID.isEmpty, !m.context.isEmpty,
              let selected = AdaptiveSelection(projects:m.projects,filter:m.activeProject,
                                                taskProject:owner.work && m.selected ? m.source : nil),
              let sheet = NSApp.keyWindow, !sheet.inLiveResize,
              owner.directSheet(sheet,request:nil,page:owner.page,selection:selected),
              let original = Self.selected(owner,in:sheet) else { return nil }
        let session = AdaptivePanelVoice(request:nil,selection:selected,page:owner.page,window:sheet,
                                         model:m,route:route,remaining:1,cleanup:Task {},interaction:false)
        session.original = original
        if let preview {
            guard selecting == nil, region(owner)?.contains(preview) == true else { return nil }
            session.reviewedRegion = preview
        }
        if let selecting {
            guard selecting == owner.page, let options = visibleChoices(owner,sheet) else {
                owner.orientation.note(session.missingItem)
                return nil
            }
            session.choices = options
        }
        return session
    }

    private init(request:CommandPanelRequest?,selection:AdaptiveSelection,page:AdaptivePage,window:NSWindow?,
                 model:RigState,route:PanelAudioRoute,remaining:Int,cleanup:Task<Void,Never>,interaction:Bool) {
        self.request = request
        self.selection = selection
        destination = page
        pressedWindow = window.map(ObjectIdentifier.init)
        pressedFrame = window?.frame
        self.route = route
        self.cleanup = cleanup
        self.model = model
        turns = min(remaining,4)
        profile = model.profileID
        context = model.context
        self.interaction = interaction && model.capabilities.contains("panelInteraction.v1")
        let selected = model.projects.first { $0.str("id") == selection.project }
        projectRevision = selected?.str("localRevision") ?? ""
        grantRevision = selected?.str("grantRevision") ?? ""
        workTab = model.taskTab
        self.page = page.panelID
    }

    private func owns(_ client:AdaptiveClient,_ window:NSWindow) -> Bool {
        guard !window.inLiveResize, client.directSheet(window,request:request,page:destination,selection:selection) else { return false }
        if let pressedWindow {
            let m = client.model
            return pressedWindow == ObjectIdentifier(window) && pressedFrame == window.frame &&
                m.capabilities.contains("panelEvidence.v1") &&
                PanelAudioRoute(m.voice) == route && m.voice.idle && !m.voice.conversing &&
                m.guide.voice.idle && !m.guide.voice.conversing && Self.microphoneAvailable()
        }
        return request != nil
    }

    private func controls(_ window:NSWindow) -> [String] {
        Set(markers.allObjects.compactMap { marker -> String? in
            guard marker.session === self, marker.window === window, marker.visible else { return nil }
            return marker.role?.rawValue
        }).sorted()
    }

    private func current() -> Bool {
        guard interrupted == nil else { return false }
        guard presented, let client, client.panelVoice === self, let model, client.model === model,
              let sheet, owns(client,sheet), !client.busy, client.message.isEmpty,
              Self.idleOwner(model), model.context == context, model.profileID == profile, model.taskTab == workTab,
              !interaction || model.capabilities.contains("panelInteraction.v1"),
              model.capabilities.contains("panelVoice.v1"), model.capabilities.contains(destination.capability),
              PanelAudioRoute(voice) == route, PanelAudioRoute(model.workVoice) == route,
              ContinuousClock.now < deadline, running || ContinuousClock.now < handoffDeadline,
              lease.map({ ContinuousClock.now < $0 }) ?? !running else { return false }
        guard let original, original == Self.selected(client,in:sheet) else {
            interrupted = .selection
            return false
        }
        if let choices, Self.visibleChoices(client,sheet,lockedBy:self) != choices {
            interrupted = missingItem
            return false
        }
        if !client.project.isEmpty {
            guard let project = privatePresentationProject(model.projects,id:client.project),
                  project.str("checkoutGeneration") == selection.generation,
                  project.str("grantRevision") == grantRevision,
                  project.str("localRevision") == projectRevision else { return false }
        }
        if let draft {
            guard let field = markers.allObjects.first(where:{ $0.identity == draft.marker }),
                  field.session === self, field.window === sheet, field.visible, field.role == .question,
                  case .some(.question(let value,let focus,let available)) = field.endpoint,
                  !field.enabled, !focus.wrappedValue, available(),
                  value.wrappedValue.utf8.elementsEqual(draft.text.utf8) else { return false }
        }
        let shown = controls(sheet)
        if let expected = questionView ?? (voice.reading ? spokenEvidence : nil), visibleEvidence(sheet) != expected {
            interrupted = .view
            return false
        }
        return shown.contains("stop") && (!voice.reading || spokenControls == shown)
    }

    private func fields(_ client:AdaptiveClient,_ intent:String,_ shown:[String]) -> Record {
        var fields:Record = ["revision":route.revision,"page":page,"intent":intent,"controls":shown]
        if !client.project.isEmpty {
            fields["projectRevision"] = projectRevision
            fields["checkoutGeneration"] = selection.generation
        }
        if client.work { fields["focus"] = client.model.target.plus(["taskRevision":client.revision]) }
        return fields
    }

    // Layout is used locally to draw the selection map. Only explicit
    // semantic markers in this direct sheet can contribute to a preview.
    static func region(_ owner:AdaptiveClient) -> PanelRegion? {
        let m = owner.model
        guard PanelRegion.supported(owner), !owner.busy, !m.busy, owner.message.isEmpty,
              !m.profileID.isEmpty, !m.context.isEmpty, m.body.isEmpty, m.webGuide.attachmentID == nil,
              let selection = AdaptiveSelection(projects:m.projects,filter:m.activeProject,
                                                taskProject:owner.work && m.selected ? m.source : nil),
              let window = NSApp.keyWindow, !window.inLiveResize, let content = window.contentView,
              owner.directSheet(window,request:nil,page:owner.page,selection:selection) else { return nil }
        let project = privatePresentationProject(m.projects,id:owner.project)
        let access = [m.profileID,selection.generation,project?.str("localRevision") ?? "",
                      project?.str("grantRevision") ?? ""]
        let bounds = content.bounds
        guard bounds.width > 0, bounds.height > 0 else { return nil }
        var items:[PanelRegion.Item] = []
        for case let label as PanelVoiceMarker.Marker in owner.orientation.regions.allObjects
            where label.orientation === owner.orientation && label.window === window && label.visible {
            guard let marker = label.evidence, marker.expiry.map({ ContinuousClock.now < $0 }) ?? true else { return nil }
            let rect = label.convert(label.bounds,to:content)
            guard bounds.contains(rect) else { return nil }
            let top = content.isFlipped ? rect.minY-bounds.minY : bounds.maxY-rect.maxY
            let unit = CGRect(x:(rect.minX-bounds.minX)/bounds.width,y:top/bounds.height,
                              width:rect.width/bounds.width,height:rect.height/bounds.height)
            items.append(.init(id:label.selectionID,entity:marker.entity,position:marker.position,
                               value:marker.fact,frame:unit))
        }
        let editor = (window.firstResponder as? NSTextView).map(ObjectIdentifier.init)
        return PanelRegion(page:owner.page.panelID,window:ObjectIdentifier(window),bounds:window.frame,editor:editor,
                           access:access,items:items)
    }

    // Positions come only from visible row labels under the same visible
    // summary. Window, focus and local marker identities never leave Rig.
    private struct VisibleEvidence:Equatable {
        struct Item:Equatable {
            let role:PanelVoiceControl?
            let entity:UUID?
            let position:Int?
            let fact:PanelEvidence?
            let enabled:Bool
            let frame:CGRect
        }
        let value:PanelEvidence
        let items:[UUID:Item]
        let responder:ObjectIdentifier?
        let window:CGRect
    }
    private func visibleEvidence(_ window:NSWindow) -> VisibleEvidence? {
        guard model?.capabilities.contains("panelEvidence.v1") == true,
              PanelEvidence.pages.contains(page), window === sheet, window.isKeyWindow else { return nil }
        let shown = markers.allObjects.filter { $0.session === self && $0.window === window && $0.visible }
        guard shown.filter({ $0.role == .stop && $0.enabled }).count == 1 else { return nil }
        let labels = shown.compactMap(\.evidence)
        let summaries = labels.filter { $0.position == 0 }
        guard summaries.count <= 1, labels.allSatisfy({ $0.expiry.map { ContinuousClock.now < $0 } ?? true }) else { return nil }
        var value = original == .empty && labels.isEmpty ? PanelEvidence.unselected : PanelEvidence.none
        if let summary = summaries.first {
            guard labels.allSatisfy({ $0.entity == summary.entity && $0.fact == summary.fact }),
                  summary.fact.positions.isEmpty else { return nil }
            value = summary.fact
            let rows = labels.map(\.position).filter { $0 != 0 }.sorted()
            guard Set(rows).count == rows.count, rows.allSatisfy({ $0 > 0 && $0 <= value.count }) else { return nil }
            value.positions = Array(rows.prefix(12))
        }
        guard value.valid(page:page) else { return nil }
        if let reviewedRegion {
            guard let client, Self.region(client)?.contains(reviewedRegion) == true else { return nil }
            // The live set can grow as the preview yields to the microphone
            // bar. Never include any additional row in a reviewed request.
            value = reviewedRegion.evidence
        }
        let items = Dictionary(uniqueKeysWithValues:shown.map { marker in
            (marker.identity,VisibleEvidence.Item(role:marker.role,entity:marker.evidence?.entity,
                position:marker.evidence?.position,fact:marker.evidence?.fact,enabled:marker.enabled,
                frame:marker.convert(marker.bounds,to:nil)))
        })
        return VisibleEvidence(value:value,items:items,responder:window.firstResponder.map(ObjectIdentifier.init),
                               window:window.frame)
    }

    private struct VisibleChoices:Equatable {
        let evidence:PanelEvidence
        let buttons:[Int:UUID]
        let expanded:[Int:Bool]
        let highlighted:Int?
    }

    // Only complete, numbered controls count, even if the
    // heading is scrolled away. Their number and total are on the button.
    // The visible status request above still needs the actual heading.
    private static func visibleChoices(_ client:AdaptiveClient,_ window:NSWindow,
                                       lockedBy session:AdaptivePanelVoice? = nil) -> VisibleChoices? {
        let permissions = client.model.capabilities
        let research = client.page == .research
        guard !client.orientation.blocked, permissions.contains("panelInteraction.v1"),
              permissions.contains(research ? "panelSelection.v1" : "panelDisclosure.v1"),
              permissions.contains("panelEvidence.v1"), window.isKeyWindow else { return nil }
        let headers = client.orientation.summaries.allObjects.compactMap { $0 as? PanelVoiceMarker.Marker }
            .filter { $0.window === window && $0.orientation === client.orientation }
        guard headers.count == 1, let header = headers.first?.evidence, header.position == 0,
              header.expiry.map({ ContinuousClock.now < $0 }) ?? !research,
              PanelSelection.authorizedState(page:client.page.panelID,evidence:header.fact) else { return nil }
        if research {
            guard client.orientation.hasResults else { return nil }
        } else {
            guard client.work, PanelRegion.supported(client) else { return nil }
            if session == nil {
                guard client.orientation.disclosure?.page == client.page,
                      client.orientation.disclosure?.entity == header.entity else { return nil }
            }
        }
        var evidence = header.fact, buttons:[Int:UUID] = [:], positions = Set<Int>()
        var expanded:[Int:Bool] = [:]
        var highlighted:Int?
        for case let button as PanelVoiceMarker.Marker in client.orientation.numbered.allObjects
            where button.window === window && button.visible {
            guard button.orientation === client.orientation, let label = button.evidence,
                  label.entity == header.entity, label.fact == header.fact, label.expiry == header.expiry,
                  positions.insert(label.position).inserted else { return nil }
            // Pin enabled controls before listening. During the one-shot
            // session only the usual manual input lock may disable them.
            if let session {
                guard button.session === session, !button.enabled else { return nil }
                // The voice bar can change the viewport height. Never
                // promote a newly exposed or replaced button to a target.
                guard session.choices?.buttons[label.position] == button.selectionID else { continue }
            } else if !button.enabled { return nil }
            switch button.endpoint {
            case .some(.result(let clearing,let available,_)) where research:
                guard available() else { return nil }
                if clearing {
                    guard highlighted == nil else { return nil }
                    highlighted = label.position
                }
            case .some(.disclosure(let flag)) where !research:
                guard let state = button.expanded, state == flag.wrappedValue else { return nil }
                expanded[label.position] = state
            default: return nil
            }
            buttons[label.position] = button.selectionID
        }
        evidence.positions = buttons.keys.sorted()
        guard !buttons.isEmpty, evidence.valid(page:client.page.panelID) else { return nil }
        return VisibleChoices(evidence:evidence,buttons:buttons,expanded:expanded,highlighted:highlighted)
    }

    // A task revision can stay unchanged while sources are withdrawn or a
    // checklist or delivery changes. Recheck its own identity locally. No
    // document, file, decision text or service identifier enters guidance.
    static func validateSummary(_ client:AdaptiveClient) async throws {
        guard !Task.isCancelled, client.current, !client.busy, !client.orientation.blocked,
              let window = NSApp.keyWindow, !window.inLiveResize, client.owns(window),
              case .summary(let original)? = selected(client,in:window),
              let header = client.orientation.summaries.allObjects.compactMap({ $0 as? PanelVoiceMarker.Marker })
                .first(where:{ $0.selectionID == original && $0.window === window }),
              let check = header.recheck, try await check(client),
              !Task.isCancelled, client.current, !client.busy, !client.orientation.blocked,
              window === NSApp.keyWindow, !window.inLiveResize,
              selected(client,in:window) == .summary(original) else { throw CancellationError() }
    }

    private func validateSelection(_ client:AdaptiveClient) async throws {
        guard current() else { throw CancellationError() }
        do { try await Self.validateSummary(client) }
        catch {
            if interrupted == nil { interrupted = .selection }
            throw error
        }
    }

    private func choose(_ number:Int,generation:UUID) async throws {
        guard !Task.isCancelled, current(), running, !interaction, voice.conversing, !voice.recording, !voice.reading,
              observationID == nil, let client, let sheet, let choices,
              let selection = PanelSelection(position:number,evidence:choices.evidence,page:page,
                                             expanded:choices.expanded[number],clearing:number == choices.highlighted),
              let buttonID = choices.buttons[number] else { throw CancellationError() }
        let id = UUID().uuidString.lowercased(), shown = controls(sheet)
        observationID = id
        var input = fields(client,selection.verb,shown)
        if let expanded = selection.expanded { input["expanded"] = expanded }
        input["observationId"] = id
        input["evidence"] = selection.evidence.fields
        input["position"] = number
        let start = ContinuousClock.now
        let reply = try await client.call("assistant.panelGuide",input)
        try await validateSelection(client)
        guard observationID == id, !Task.isCancelled, current(), controls(sheet) == shown,
              voice.generation == generation, voice.conversing, !voice.recording, !voice.reading,
              let duration = selection.validated(reply,controls:shown,observationId:id),
              let button = markers.allObjects.first(where:{ $0.selectionID == buttonID }),
              button.session === self, button.window === sheet, button.visible,
              button.evidence?.position == number,
              ContinuousClock.now < start + .milliseconds(duration) else { throw CancellationError() }
        // Release voice before using the very same synchronous local
        // selection as the button. There is no wait, repeat or spoken reply.
        switch button.endpoint {
        case .some(.result(let clearing,let available,let select)) where destination == .research:
            guard clearing == selection.clearing, available() else { throw CancellationError() }
            stop()
            select()
        case .some(.disclosure(let flag)) where destination == .delivery || destination == .playbooks:
            guard let original = selection.expanded, button.expanded == original,
                  flag.wrappedValue == original else { throw CancellationError() }
            stop()
            flag.wrappedValue = !original
        default: throw CancellationError()
        }
    }

    private func authorize(_ intent:PanelVoiceIntent, matching expected:[String]? = nil,
                           details:VisibleEvidence? = nil) async throws -> (String,[String]) {
        try Task.checkCancellation()
        guard current(), let client, let sheet else { throw CancellationError() }
        let shown = controls(sheet)
        guard expected == nil || shown == expected, intent.needsEvidence == (details != nil) else { throw CancellationError() }
        var input = fields(client,intent.rawValue,shown)
        var readingID:String?
        if let details {
            guard details == visibleEvidence(sheet) else { throw CancellationError() }
            let id = UUID().uuidString.lowercased()
            input["evidence"] = details.value.fields
            input["observationId"] = id
            readingID = id
        }
        let started = ContinuousClock.now
        let reply = try await client.call("assistant.panelGuide",input)
        if let details, ![PanelEvidence.State.none,.unselected].contains(details.value.state) {
            try await validateSelection(client)
        }
        guard current(), controls(sheet) == shown,
              details == nil || visibleEvidence(sheet) == details,
              let result = intent.validated(reply,page:page,controls:shown,evidence:details?.value,observationId:readingID)
        else { throw CancellationError() }
        let until = started + .milliseconds(result.validForMs)
        // Leave room for a bounded renewal. A delayed reply must not lead
        // to a rapid loop of overlapping authorization requests.
        guard until > ContinuousClock.now + .seconds(1) else { throw CancellationError() }
        lease = max(lease ?? until,until)
        return (result.summary,shown)
    }

    // Pin the actual controls, including the individual tab label. A new
    // field with the same role or a different first responder is a new view.
    private struct ControlSnapshot:Equatable {
        let controls:[String]
        let pages:[AdaptivePage]
        let marker:UUID
        let frames:[UUID:CGRect]
        let responder:ObjectIdentifier?
    }

    private func observe(_ action:PanelVoiceAction, _ client:AdaptiveClient, _ window:NSWindow)
        -> (ControlSnapshot,PanelVoiceMarker.Endpoint)? {
        guard interaction, current(), running, voice.conversing, !voice.recording, !voice.reading,
              client === self.client, window === sheet else { return nil }
        let shown = markers.allObjects.filter { $0.session === self && $0.window === window && $0.visible }
        guard shown.filter({ $0.role == .stop && $0.enabled }).count == 1 else { return nil }
        let pages = client.availablePages
        let matches = shown.filter { marker in
            guard marker.role == action.role, let endpoint = marker.endpoint else { return false }
            switch (action,endpoint) {
            case (.closePanel,.close): return marker.enabled && draft == nil
            case (.switchPanel(let target),.tab(let tab)):
                return marker.enabled && draft == nil && target == tab && target != client.page && pages.contains(target)
            case (_, .question(let value,let focused,let available)):
                // The scroll view deliberately locks manual input during
                // guidance. Only an untouched question in a new turn is
                // eligible. The field is enabled again before taking focus.
                guard client.page == .research, !marker.enabled, !focused.wrappedValue, available() else { return false }
                if let draft {
                    guard case .correctQuestion = action else { return false }
                    return marker.identity == draft.marker && value.wrappedValue.utf8.elementsEqual(draft.text.utf8)
                }
                if case .correctQuestion = action { return false }
                return value.wrappedValue.isEmpty
            default: return false
            }
        }
        guard matches.count == 1, let marker = matches.first, let endpoint = marker.endpoint else { return nil }
        let frames = Dictionary(uniqueKeysWithValues:shown.map { ($0.identity,$0.convert($0.bounds,to:nil)) })
        return (ControlSnapshot(controls:controls(window),pages:pages,marker:marker.identity,frames:frames,
                            responder:window.firstResponder.map(ObjectIdentifier.init)),endpoint)
    }

    private func apply(_ action:PanelVoiceAction,generation:UUID) async throws {
        guard !Task.isCancelled, observationID == nil, let client, let sheet,
              let (seen,_) = observe(action,client,sheet) else { throw CancellationError() }
        let id = UUID().uuidString.lowercased()
        observationID = id
        var input = fields(client,action.intent,seen.controls)
        input["observationId"] = id
        if case .switchPanel(let target) = action { input["targetPage"] = target.panelID }
        let start = ContinuousClock.now
        let reply = try await client.call("assistant.panelGuide",input)
        guard observationID == id, !Task.isCancelled, voice.generation == generation,
              let duration = action.validated(reply,page:page,controls:seen.controls,observationId:id),
              let (fresh,endpoint) = observe(action,client,sheet), fresh == seen,
              ContinuousClock.now < start + .milliseconds(duration) else { throw CancellationError() }
        // No suspension between this final read and consumption. Navigation
        // always ends capture, including a move within the same sheet.
        observationID = nil
        previous = nil
        spokenEvidence = nil
        switch (action,endpoint) {
        case (.closePanel,.close(let close)):
            stop()
            close()
        case (.switchPanel(let target),.tab(let tab)) where target == tab:
            stop()
            client.page = target
        case (.focusQuestion,.question(_,let focus,_)):
            stop()
            focus.wrappedValue = true
        case (.dictateQuestion(let text),.question(let value,_,_)),
             (.correctQuestion(let text),.question(let value,_,_)):
            draft = (fresh.marker,text)
            value.wrappedValue = text
            guard voice.turnsLeft > 0 else { stop(); return }
            await Task.yield()
            guard !Task.isCancelled, voice.generation == generation, current(), voice.conversing else { throw CancellationError() }
            let after = controls(sheet)
            spokenControls = after
            // A fixed on-device acknowledgement keeps the next local turn
            // available. No dictated bytes go to speech or to panelGuide.
            voice.reply("Question drafted locally. Say correct question followed by the replacement, or stop voice to edit.",
                        allowInterruption:false) { [weak self] in
                guard let self else { throw CancellationError() }
                _ = try await self.authorize(.location,matching:after)
            }
        default: throw CancellationError()
        }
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
                   let window = marker.window, owns(owner,window), marker.visible {
                    sheet = window
                    if !owner.busy { break }
                } else if sheet != nil { return }
                try await Task.sleep(for:.milliseconds(40))
            }
            guard presented, !Task.isCancelled, let window = sheet, ContinuousClock.now < handoffDeadline else { return }
            if pressedWindow == nil { original = Self.selected(owner,in:window) }
            if pressedWindow != nil { await owner.model.workVoice.check() }
            await voice.check()
            // The invitation has now yielded to the fixed voice controls.
            // Pin the view through transcription as well as through speech.
            if pressedWindow != nil {
                guard let snapshot = visibleEvidence(window) else { return }
                if selecting {
                    guard let common = Self.visibleChoices(owner,window,lockedBy:self) else {
                        interrupted = missingItem
                        return
                    }
                    choices = common
                }
                questionView = snapshot
            }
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
        guard current(), running, voice.conversing, turn == nil else { stop(); return }
        if let choices {
            let number:Int
            if destination == .research {
                if PanelSelection.isClear(words) {
                    guard let active = choices.highlighted else { interrupted = .missingResult; stop(); return }
                    number = active
                } else {
                    // “Highlight result two” must never toggle it off.
                    guard let result = PanelSelection.parse(words), result != choices.highlighted else {
                        interrupted = .ambiguousResult; stop(); return
                    }
                    number = result
                }
            } else {
                guard let command = PanelSelection.disclosure(words,page:page) else { interrupted = .ambiguousDisclosure; stop(); return }
                guard let original = choices.expanded[command.position] else { interrupted = missingItem; stop(); return }
                guard original == command.expanded else { interrupted = .unchangedDisclosure; stop(); return }
                number = command.position
            }
            guard choices.buttons[number] != nil else { interrupted = missingItem; stop(); return }
            let generation = voice.generation
            turn = Task { [weak self] in
                do { try await self?.choose(number,generation:generation) }
                catch { self?.stop() }
            }
            return
        }
        let intent = PanelVoiceIntent.parse(words,previous:previous)
        let action = interaction && intent == nil ? PanelVoiceAction.parse(words) : nil
        guard intent != nil || action != nil, !usingPreview || intent?.needsEvidence == true else { stop(); return }
        let generation = voice.generation
        turn = Task { [weak self] in
            guard let self else { return }
            defer { self.turn = nil }
            do {
                if let action { try await apply(action,generation:generation); return }
                guard let intent, let sheet else { stop(); return }
                let detail = intent.needsEvidence ? visibleEvidence(sheet) : nil
                let (summary,shown) = try await authorize(intent,details:detail)
                guard voice.generation == generation, voice.conversing, current(), controls(sheet) == shown,
                      detail == nil || visibleEvidence(sheet) == detail else { stop(); return }
                previous = intent
                spokenControls = shown
                spokenEvidence = detail
                voice.reply(summary,allowInterruption:false) { [weak self] in
                    guard let self else { throw CancellationError() }
                    let (checked,_) = try await self.authorize(intent,matching:shown,details:detail)
                    guard checked.utf8.elementsEqual(summary.utf8) else { throw CancellationError() }
                }
            } catch { stop() }
        }
    }

    func losing(_ window:NSWindow?) {
        if let window, window === sheet || markers.allObjects.contains(where:{ $0.session === self && $0.window === window }) {
            interrupted = .focus
            stop()
        }
    }

    func resizing(_ window:NSWindow?) {
        guard let window, window === sheet || pressedWindow == ObjectIdentifier(window) else { return }
        interrupted = .view
        stop()
    }

    func stop() {
        guard presented else { return }
        if let interrupted, let client, client.panelVoice === self {
            client.orientation.note(interrupted)
        }
        presented = false
        running = false
        voice.cancel()
        turn?.cancel()
        turn = nil
        previous = nil
        observationID = nil
        draft = nil
        spokenControls = nil
        spokenEvidence = nil
        questionView = nil
        choices = nil
        reviewedRegion = nil
        original = nil
        lease = nil
        sheet = nil
    }
}

struct PanelEvidenceInvitation:View {
    let client:AdaptiveClient
    var body:some View {
        let model = client.model
        if let route = PanelAudioRoute(model.voice), AdaptivePanelVoice.microphoneAvailable() {
            let ready = AdaptivePanelVoice.mayAsk(client)
            let choice = client.page == .research && client.orientation.hasResults &&
                model.capabilities.contains("panelSelection.v1") && model.capabilities.contains("panelInteraction.v1")
            let disclosure = client.page != .research && client.orientation.disclosure?.page == client.page &&
                model.capabilities.contains("panelDisclosure.v1") && model.capabilities.contains("panelInteraction.v1") &&
                PanelRegion.supported(client)
            HStack(spacing:10) {
                Button("Ask once",systemImage:"mic") { client.askAboutPanel(route) }
                    .accessibilityIdentifier("rig.panelVoice.describe")
                    .disabled(!ready)
                if choice {
                    Button("Highlight or clear",systemImage:"highlighter") { client.askAboutPanel(route,selecting:.research) }
                        .accessibilityIdentifier("rig.panelVoice.highlight")
                        .help("Use the local microphone once to highlight a visible result. Clear the highlight at any time.")
                        .disabled(!ready)
                } else if disclosure {
                    Button("Expand or collapse",systemImage:"mic") { client.askAboutPanel(route,selecting:client.page) }
                        .accessibilityIdentifier("rig.panelVoice.disclose")
                        .help("One local microphone command for a visible numbered row. No content is read aloud.")
                        .disabled(!ready)
                }
                hint(ready:ready,highlight:choice,disclosure:disclosure).font(.caption).foregroundStyle(.secondary)
            }
        } else {
            Text("Inspect status on screen. Voice questions require local speech and existing microphone access.")
                .font(.caption).foregroundStyle(.secondary)
        }
    }

    private func hint(ready:Bool,highlight:Bool,disclosure:Bool) -> Text {
        if !ready { return Text("Voice is paused while work, changes or a message need attention. Check the status on screen.") }
        if highlight { return Text("One local microphone turn. Ask about status, highlight a visible result by number or say “Clear highlight”.") }
        if disclosure {
            return client.page == .delivery ?
                Text("One local microphone turn. Try “Expand change two”. Review and saving stay manual.") :
                Text("One local microphone turn. Try “Collapse step two”. Only the prompt folds. Decisions stay manual.")
        }
        if client.page != .research { return Text("Ask about visible status with the local microphone. Use other controls manually.") }
        return Text("One local microphone question about visible status. Try “What needs review?” Private text stays silent.")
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
                    .font(.headline).lineLimit(1).accessibilityAddTraits(.updatesFrequently)
                if session.usingPreview {
                    Text("Ask “What needs review?” or “What am I looking at?” Only the previewed status and numbers are included.")
                        .font(.caption).foregroundStyle(.secondary)
                } else if session.selecting, client.page == .research {
                    Text("Say “Highlight result two” or “Clear highlight”. Only visible buttons can be used. No text is read out.")
                        .font(.caption).foregroundStyle(.secondary)
                } else if session.selecting {
                    Text(client.page == .delivery ?
                         "Say “Expand change two” or “Collapse change two” using one visible number. No review or playback." :
                         "Say “Collapse step two” or “Expand step two” using one visible prompt number. No decision or playback.")
                        .font(.caption).foregroundStyle(.secondary)
                } else if session.request == nil {
                    Text("Ask “What am I looking at?” or “What needs review?” One question, with no actions.")
                        .font(.caption).foregroundStyle(.secondary)
                } else if session.interaction {
                    Text("Ask “What’s visible?”, say “Close panel” or “Switch to” and a shown tab. Navigation ends voice.")
                        .font(.caption).foregroundStyle(.secondary)
                    if client.page == .research {
                        Text("Say “Focus question” to type, or “Dictate question” and your text. “Correct question” replaces your dictated draft. Stop voice to edit or search. Drafting sends nothing.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                } else {
                    Text("Say “Where am I?”, “What’s visible?” or “What can I do here?” Stop voice to use the controls.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                if session.request != nil, PanelEvidence.pages.contains(client.page.panelID),
                   client.model.capabilities.contains("panelEvidence.v1") {
                    Text("Ask “What needs review?” for visible status and counts only.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer()
            Button("Finish") { session.voice.finish() }.accessibilityIdentifier("rig.panelVoice.finish")
                .disabled(!session.voice.recording).opacity(session.voice.recording ? 1 : 0)
                .accessibilityHidden(!session.voice.recording)
            Button("Stop voice") { session.stop() }.keyboardShortcut(.cancelAction)
                .panelVoiceControl(.stop).accessibilityIdentifier("rig.panelVoice.stop")
        }
        .accessibilityIdentifier("rig.panelVoice")
        .task { await session.run(client) }
        .task { await session.watch() }
        .onDisappear { session.stop() }
        .onChange(of:client.busy) { _,busy in if busy && session.running { session.stop() } }
        .onReceive(NotificationCenter.default.publisher(for:NSWindow.didResignKeyNotification)) { session.losing($0.object as? NSWindow) }
        .onReceive(NotificationCenter.default.publisher(for:NSWindow.willStartLiveResizeNotification)) { session.resizing($0.object as? NSWindow) }
        .onReceive(NotificationCenter.default.publisher(for:NSWindow.willBeginSheetNotification)) { session.losing($0.object as? NSWindow) }
        .onReceive(NotificationCenter.default.publisher(for:NSApplication.willResignActiveNotification)) { _ in session.stop() }
    }
}
