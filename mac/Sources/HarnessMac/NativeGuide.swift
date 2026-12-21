import AppKit
import SwiftUI

enum GuideMode: String, Equatable {
    case guide, act
    var label: String { self == .guide ? "Guide" : "Act" }
}

enum GuideTarget: String, CaseIterable, Identifiable {
    case checkpoint, documents, files, signals, investigate, activity, sources
    case attachedOverview = "attached.overview"
    case attachedHistory = "attached.history"
    case attachedLogs = "attached.logs"
    var id: Self { self }
    var label: String {
        switch self {
        case .investigate: "Plan investigation"
        case .attachedOverview: "Attached tab overview"
        case .attachedHistory: "Attached tab history"
        case .attachedLogs: "Attached tab logs"
        default: rawValue.capitalized
        }
    }
    var webRoute: WebGuideRoute? {
        switch self {
        case .attachedOverview: .overview
        case .attachedHistory: .history
        case .attachedLogs: .logs
        default: nil
        }
    }
    static func from(_ input:String) -> Self? {
        let text = input.lowercased().split(whereSeparator:\.isWhitespace).joined(separator:" ")
            .trimmingCharacters(in:CharacterSet(charactersIn:" .?!"))
        let prefixes = ["show me ","switch to ","go to ","highlight ","open ","show ","find "]
        let name = prefixes.first(where:{ text.hasPrefix($0) }).map { String(text.dropFirst($0.count)) } ?? text
        switch name {
        case "checkpoint","the checkpoint": return .checkpoint
        case "documents","the documents": return .documents
        case "files","the files": return .files
        case "signals","incident","incident signals","the signals": return .signals
        case "investigate","investigation","plan investigation","the investigation": return .investigate
        case "activity","the activity": return .activity
        case "sources","lab sources","the sources": return .sources
        case "attached overview","attached tab overview","overview": return .attachedOverview
        case "attached history","attached tab history","history": return .attachedHistory
        case "attached logs","attached tab logs","logs": return .attachedLogs
        default: return nil
        }
    }
}

struct GuideScope: Equatable {
    let context, project, work, task, session, revision, checkout, grantRevision: String
    @MainActor init?(model:RigState) {
        guard model.selected, !model.context.isEmpty, model.body.isEmpty,
              model.capabilities.contains("macGuide.v1"),
              let project = model.projects.first(where:{ $0.str("id") == model.source }),
              project.str("authority") == "local", project["available"] as? Bool == true,
              project["detached"] as? Bool != true else { return nil }
        context = model.context
        self.project = model.source
        work = model.work.str("workItemId")
        task = model.work.str("taskId")
        session = model.session
        revision = model.taskRevision
        checkout = project.str("checkoutGeneration")
        grantRevision = project.str("grantRevision")
    }
}

struct GuideReplayReference {
    let templateId:String
    let revision:String
    let position:Int

    var fields:Record { ["templateId":templateId,"revision":revision,"position":position] }
    func matches(_ result:Record) -> Bool {
        let row = result.obj("replay")
        return Set(row.keys) == Set(fields.keys) && row.str("templateId") == templateId &&
            row.str("revision") == revision && row["position"] as? Int == position
    }
}

@MainActor @Observable
final class NativeGuideSession {
    struct Grant: Equatable {
        let id: UUID
        let generation: Int
        let mode: GuideMode
        let scope: GuideScope
        let targets: [GuideTarget]
        let singleUse: Bool
        let deadline: ContinuousClock.Instant
    }
    private struct Marker {
        weak var view: GuideControlMarker.ViewMarker?
    }
    let windowID = UUID()
    let voice = NativeVoice()
    @ObservationIgnored private weak var window: NSWindow?
    @ObservationIgnored private var markers: [GuideTarget:[ObjectIdentifier:Marker]] = [:]
    @ObservationIgnored private var expiration: Task<Void,Never>?
    @ObservationIgnored private var requestTask: Task<Void,Never>?
    @ObservationIgnored private var requestID: UUID?
    @ObservationIgnored private var generation = 0
    private(set) var grant: Grant?
    private(set) var highlighted: GuideTarget?
    private(set) var pending: GuideTarget?
    private(set) var status = ""
    var input = ""

    var foreground: Bool {
        guard let window else { return false }
        return NSApp.isActive && window.isKeyWindow && window.isVisible && !window.isMiniaturized &&
            window.attachedSheet == nil && window.occlusionState.contains(.visible)
    }
    func bindWindow(_ window:NSWindow?) {
        if self.window !== window { revoke() }
        self.window = window
    }
    func register(_ target: GuideTarget,_ marker: GuideControlMarker.ViewMarker) {
        markers[target,default:[:]][ObjectIdentifier(marker)] = Marker(view:marker)
    }
    func unregister(_ target: GuideTarget,_ marker: GuideControlMarker.ViewMarker) {
        markers[target]?.removeValue(forKey:ObjectIdentifier(marker))
        if highlighted == target || pending == target { revoke("The navigation control changed.") }
    }
    private func visibleMarker(_ target:GuideTarget, allowDisabled:Bool = false) -> GuideControlMarker.ViewMarker? {
        guard foreground, let registered = markers[target] else { return nil }
        let visible = registered.values.compactMap(\.view).filter {
            $0.window === window && ($0.enabled || allowDisabled) && !$0.isHiddenOrHasHiddenAncestor &&
                !$0.bounds.isEmpty && $0.visibleRect.contains($0.bounds.insetBy(dx:1,dy:1))
        }
        return visible.count == 1 ? visible[0] : nil
    }
    // Voice observation describes the work surface under its modal controls.
    // Action authorization continues to require an enabled, uniquely visible marker.
    func isPresented(_ target:GuideTarget) -> Bool { visibleMarker(target,allowDisabled:true) != nil }
    func canReview(_ target:GuideTarget) -> Bool {
        visibleMarker(target) != nil
    }
    func open(mode:GuideMode,scope:GuideScope,additionalTargets:[GuideTarget] = [], only requested:GuideTarget? = nil) {
        revoke()
        guard foreground else { status = "Select this window before enabling navigation."; return }
        let targets = GuideTarget.allCases.filter {
            (requested == nil || requested == $0) && canReview($0) && ($0.webRoute == nil || additionalTargets.contains($0))
        }
        guard !targets.isEmpty else { status = "No navigation controls are visible in this view."; return }
        generation += 1
        let grant = Grant(id:UUID(),generation:generation,mode:mode,scope:scope,targets:targets,singleUse:requested != nil,
                          deadline:ContinuousClock.now + .seconds(30))
        self.grant = grant
        status = mode == .guide ? "Guide is ready to point out a control." : "Act is ready to open one view."
        expiration = Task { [weak self] in
            do { try await ContinuousClock().sleep(until:grant.deadline) } catch { return }
            if self?.generation == grant.generation { self?.revoke("Navigation access expired.") }
        }
    }
    func revoke(_ reason:String = "Navigation stopped.") {
        let active = grant != nil || pending != nil || highlighted != nil || !voice.idle
        expiration?.cancel()
        expiration = nil
        requestTask?.cancel()
        requestTask = nil
        requestID = nil
        grant = nil; pending = nil; highlighted = nil; input = ""
        voice.cancel()
        if active { status = reason }
    }
    func admitTranscript(_ text:String,grantID:UUID) {
        guard foreground, grant?.id == grantID, pending == nil else { return }
        input = String(text.prefix(200))
        status = "Review the transcript before requesting navigation."
    }
    func unsupported() {
        status = "Choose one of this window’s listed navigation controls."
    }
    func submit(target:GuideTarget,scope:GuideScope,model:RigState,attached:WebGuideSession?,
                query: FixtureLogQuery? = nil, replay:GuideReplayReference? = nil,
                replayCurrent:(@MainActor () -> Bool)? = nil, observed: (@MainActor (String) -> Void)? = nil) {
        guard requestTask == nil, let submitted = grant, submitted.scope == scope else { return }
        guard query == nil || target == .attachedLogs && submitted.mode == .act else { return }
        guard replay == nil || (target.webRoute != nil && submitted.mode == .act && replayCurrent?() == true) else {
            revoke("The reviewed template step changed.")
            return
        }
        let expectedAttachment = attached?.attachmentID
        let expectedPage = attached?.presentedPage
        let recording = replay == nil && submitted.mode == .act ? attached?.recordingID : nil
        let id = UUID()
        requestID = id
        requestTask = Task { [weak self,weak model] in
            guard let self, let model else { return }
            defer {
                if self.requestID == id { self.requestTask = nil; self.requestID = nil }
            }
            guard self.grant == submitted, self.requestID == id, !Task.isCancelled else { return }
            guard attached?.presentedPage == expectedPage else { self.revoke("The attached page changed."); return }
            await self.request(target:target,scope:scope,authorize:{ fields in
                var request = fields
                if let replay { request["replay"] = replay.fields }
                let result = try await model.rpc("guide.authorize",request,scoped:true)
                if let replay, !replay.matches(result) { throw BridgeError.failed }
                return result
            },stillCurrent:{
                GuideScope(model:model) == scope && !model.busy && model.webGuide.attachmentID == expectedAttachment &&
                    (replayCurrent?() ?? true)
            },attached:attached,query:query,observed:{ outcome in
                if let recording, let route = target.webRoute {
                    attached?.record(recording, route:route, query:query)
                }
                observed?(outcome)
            })
        }
    }
    func request(target:GuideTarget,scope:GuideScope,
                 authorize: @MainActor (Record) async throws -> Record,
                 stillCurrent: @escaping @MainActor () -> Bool,
                 attached:WebGuideSession? = nil, query: FixtureLogQuery? = nil,
                 observed: (@MainActor (String) -> Void)? = nil) async {
        guard let grant, grant.scope == scope, grant.targets.contains(target), pending == nil, foreground,
              stillCurrent(), ContinuousClock.now < grant.deadline else {
            revoke("This navigation grant is unavailable.")
            return
        }
        let marker = visibleMarker(target)
        let attachedID = attached?.attachmentID
        let originalPage = attached?.presentedPage
        if let route = target.webRoute {
            guard marker != nil, originalPage != nil, attached?.isVisible(route) == true else {
                revoke("The attached control is unavailable.")
                return
            }
        } else if marker == nil {
            revoke("The navigation control is no longer visible.")
            return
        }
        let started = ContinuousClock.now
        let windowId = windowID.uuidString.lowercased(), grantId = grant.id.uuidString.lowercased()
        pending = target; highlighted = nil
        status = "Checking \(target.label)…"
        do {
            let result = try await authorize(["windowId":windowId,"grantId":grantId,"generation":grant.generation,
                "mode":grant.mode.rawValue,"target":target.rawValue,"expectedTaskRevision":scope.revision])
            guard self.grant == grant else { return }
            let validMs = result.int("validForMs")
            func currentGrant() -> Bool {
                self.grant == grant && self.pending == target && foreground && stillCurrent() && !Task.isCancelled &&
                    ContinuousClock.now < grant.deadline && ContinuousClock.now < started + .milliseconds(validMs)
            }
            func targetIsCurrent() -> Bool {
                guard currentGrant(), marker != nil, visibleMarker(target) === marker else { return false }
                if let route = target.webRoute {
                    return attached?.attachmentID == attachedID && attached?.isVisible(route) == true
                }
                return true
            }
            guard result["allowed"] as? Bool == true, result.str("windowId") == windowId, result.str("grantId") == grantId,
                  result.int("generation") == grant.generation, result.str("target") == target.rawValue,
                  result.str("mode") == grant.mode.rawValue, (1...1500).contains(validMs), attached?.presentedPage == originalPage, targetIsCurrent() else {
                revoke("Navigation was denied or the control changed.")
                return
            }
            if grant.mode == .guide {
                pending = nil; highlighted = target; input = ""
                if grant.singleUse { self.grant = nil }
                status = "Look for \(target.label), outlined in blue."
                return
            }
            if let route = target.webRoute {
                let opened = await attached?.activate(route,query:query,permitted:{
                    currentGrant() && attached?.attachmentID == attachedID && marker != nil && self.visibleMarker(target) === marker
                }) == true
                guard self.grant == grant else { return }
                guard targetIsCurrent(), opened, attached?.route == route else {
                    revoke("The attached navigation could not be verified.")
                    return
                }
                if let outcome = attached?.outcome { observed?(outcome) }
            } else {
                guard let marker, targetIsCurrent(), marker.activate(), marker.verify() else {
                    revoke("The target did not open. Review the current work before trying again.")
                    return
                }
            }
            revoke("Opened \(target.label).")
        } catch {
            if self.grant == grant { revoke("Navigation access could not be verified.") }
        }
    }
}

/// Register the real SwiftUI control at its AppKit layout position. The
/// marker cannot receive clicks, focus or input.
struct GuideControlMarker: NSViewRepresentable {
    let guide: NativeGuideSession
    let target: GuideTarget
    var activate: () -> Bool
    var verify: () -> Bool
    @Environment(\.isEnabled) private var enabled

    final class ViewMarker: NSView {
        weak var guide: NativeGuideSession?
        var target: GuideTarget?
        var enabled = false
        var activate: () -> Bool = { false }
        var verify: () -> Bool = { false }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let target {
                if window != nil { guide?.register(target,self) }
                else { guide?.unregister(target,self) }
            }
        }
    }
    func makeNSView(context:Context) -> ViewMarker {
        let view = ViewMarker()
        updateNSView(view,context:context)
        return view
    }
    func updateNSView(_ view:ViewMarker,context:Context) {
        if let old = view.target, old != target || view.guide !== guide {
            view.guide?.unregister(old,view)
        }
        view.guide = guide; view.target = target; view.enabled = enabled
        view.activate = activate; view.verify = verify
        if view.window != nil { guide.register(target,view) }
    }
    static func dismantleNSView(_ view:ViewMarker,coordinator:()) {
        if let target = view.target { view.guide?.unregister(target,view) }
    }
}

extension View {
    @MainActor @ViewBuilder func guideControl(_ target:GuideTarget?,model:RigState,
                                   activate:@escaping ()->Bool,verify:@escaping ()->Bool) -> some View {
        if let target, model.capabilities.contains("macGuide.v1") {
            self.background {
                GuideControlMarker(guide:model.guide,target:target,activate:activate,verify:verify)
                    .allowsHitTesting(false).accessibilityHidden(true)
            }.overlay {
                if model.guide.highlighted == target {
                    RoundedRectangle(cornerRadius:7).strokeBorder(Color.cyan,lineWidth:2.5)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
        } else { self }
    }
}

struct NativeGuideBar: View {
    let model: RigState
    let attached: Bool
    let close: () -> Void
    @State private var reviewingMicrophone: UUID?

    private func enable(_ mode:GuideMode) {
        guard let scope = GuideScope(model:model), !model.busy else { return }
        let additional = attached ? GuideTarget.allCases.filter {
            guard let route = $0.webRoute else { return false }
            return model.webGuide.isVisible(route)
        } : []
        model.voice.cancel()
        model.guide.open(mode:mode,scope:scope,additionalTargets:additional)
    }
    private func ask() {
        let guide = model.guide
        guard guide.voice.idle, let scope = GuideScope(model:model), !model.busy,
              guide.input.utf16.count <= 200 else { return }
        if guide.input.trimmingCharacters(in:.whitespacesAndNewlines).lowercased() == "stop" {
            guide.revoke()
            return
        }
        guard let target = GuideTarget.from(guide.input), guide.grant?.targets.contains(target) == true else {
            guide.unsupported()
            return
        }
        guide.submit(target:target,scope:scope,model:model,attached:attached ? model.webGuide : nil)
    }
    var body: some View {
        @Bindable var guide = model.guide
        VStack(alignment:.leading,spacing:8) {
            HStack(spacing:12) {
                Label(attached ? "Guide · Attached fixture" : "Guide · This task window",systemImage:"location.viewfinder")
                    .font(.headline)
                Spacer()
                if let grant = guide.grant {
                    Text("\(grant.mode.label) active").foregroundStyle(.cyan)
                } else {
                    Button("Enable Guide") { enable(.guide) }.disabled(model.busy)
                    Button("Enable Act") { enable(.act) }.disabled(model.busy)
                        .help("Allow one visible navigation action in this window for up to 30 seconds")
                }
                Button("Stop",systemImage:"stop.fill") { guide.revoke() }
                    .buttonStyle(.borderedProminent)
                    .accessibilityHint("End navigation access and stop microphone capture")
                Button("Close Guide",systemImage:"xmark",action:close).labelStyle(.iconOnly)
            }
            if let grant = guide.grant {
                HStack {
                    Menu {
                        ForEach(grant.targets) { target in
                            Button(target.label) { guide.input = target.label }
                        }
                    } label: { Label("Visible controls",systemImage:"list.bullet") }
                    TextField("Request a visible control",text:$guide.input)
                        .textFieldStyle(.roundedBorder).onSubmit(ask)
                        .onExitCommand { guide.revoke() }
                    if guide.voice.canTranscribe {
                        Button(guide.voice.recording ? "Finish recording" : guide.voice.transcribeLocal ? "Dictate request" : "Review dictation…",
                               systemImage:guide.voice.recording ? "stop.circle" : "mic") {
                            if guide.voice.recording { guide.voice.finish() }
                            else if guide.voice.transcribeLocal { guide.voice.begin { guide.admitTranscript($0,grantID:grant.id) } }
                            else { reviewingMicrophone = guide.voice.generation }
                        }.disabled(!guide.voice.idle && !guide.voice.recording)
                    }
                    Button(grant.mode == .guide ? "Show control" : "Request navigation",action:ask)
                        .disabled(guide.input.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || !guide.voice.idle)
                }.disabled(guide.pending != nil || model.busy)
                if let ticket = reviewingMicrophone, ticket == guide.voice.generation, !guide.voice.transcribeLocal {
                    if let destination = guide.voice.transcriptionDestination {
                        Text("Microphone audio for one request goes to the transcription provider. A listed fallback may receive the same recording.")
                            .font(.caption)
                        ScrollView {
                            Text(verbatim:destination).font(.caption.monospaced()).textSelection(.enabled)
                                .frame(maxWidth:.infinity,alignment:.leading)
                        }.frame(maxHeight:72)
                        HStack {
                            Button("Cancel") { reviewingMicrophone = nil }
                            Button("Record once") {
                                guard reviewingMicrophone == ticket else { return }
                                reviewingMicrophone = nil
                                guard guide.grant == grant, grant.scope == GuideScope(model:model),
                                      grant.deadline > ContinuousClock.now, guide.foreground, !model.busy,
                                      guide.pending == nil, guide.voice.generation == ticket, guide.voice.idle,
                                      guide.voice.transcriptionDestination == destination else { return }
                                guide.voice.begin { guide.admitTranscript($0,grantID:grant.id) }
                            }.disabled(guide.pending != nil || model.busy)
                        }
                    } else { Text("Refresh Rig Settings to review the transcription destination.") }
                }
            }
            if !guide.status.isEmpty || !guide.voice.idle {
                Text(guide.voice.idle ? guide.status : guide.voice.phase)
                    .font(.caption).foregroundStyle(.secondary).accessibilityAddTraits(.updatesFrequently)
            }
            if !guide.voice.issue.isEmpty { Text(guide.voice.issue).font(.caption).foregroundStyle(.orange) }
        }.padding(.horizontal,28).padding(.vertical,12)
            .background(.thinMaterial)
            .task { await guide.voice.check() }
            .onChange(of:guide.grant?.id) { _,_ in reviewingMicrophone = nil }
            .onChange(of:guide.voice.generation) { _,_ in reviewingMicrophone = nil }
            .onDisappear { guide.revoke() }
    }
}

struct GuidedFixtureTab: View {
    let model: RigState
    var body: some View { FixtureTeachingView(model: model) }
}
