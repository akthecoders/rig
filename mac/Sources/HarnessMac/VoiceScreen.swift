import AppKit
import SwiftUI

// Only fixed semantic roles can be registered. No accessibility tree, window
// contents, drawing, text field values or network pages are inspected.
enum VoiceControl: String, CaseIterable {
    case documentEditor, threads, threadDetail, suggestionDiff, sourceEditor, sourceDiff, incidentChart
    // The saved-text presentation verifies the document without advertising an editable control.
    case savedDocument
}

struct VoiceScreenObservation: Equatable {
    struct Trend: Equatable {
        let scope: IncidentEvidenceScope
        let readingID: String
        init?(scope:IncidentEvidenceScope?,readingID:String) {
            guard let scope, readingID.utf8.count == 64,
                  readingID.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { return nil }
            self.scope = scope
            self.readingID = readingID
        }
        var fields: Record { ["kind":"reported","readingId":readingID] }

        func snapshot(_ checkpoint:Record) -> IncidentTrendSnapshot? {
            guard scope.matches(checkpoint), checkpoint.rows("sessions").contains(where:{
                $0.str("sessionId") == scope.session && $0["incomingAssignment"] as? Bool == true
            }) else { return nil }
            let assessment = checkpoint.obj("incoming").obj("providerHistory").obj("assessment")
            guard let data = IncidentTrendSnapshot(assessment.obj("telemetry")),
                  data.series.flatMap(\.points).filter({ $0.readingID == readingID }).count == 1 else { return nil }
            return data
        }
    }
    struct Chart: Equatable {
        let latency, baseline:Double
        let time:String
        init?(_ row:Record) {
            guard let latency = row["p95Ms"] as? Double, let baseline = row["baselineMs"] as? Double,
                  latency.isFinite, baseline.isFinite, !row.str("sampleTime").isEmpty else { return nil }
            self.latency = latency; self.baseline = baseline; time = row.str("sampleTime")
        }
        var basis:[String] { [time,String(latency),String(baseline)] }
    }
    struct Revision: Equatable {
        let id: String
        let revision: String
        var fields: Record { ["id": id, "revision": revision] }
        init?(_ id: String, _ revision: String) {
            guard UUID(uuidString: id)?.uuidString.lowercased() == id,
                  let n = UInt64(revision), n > 0, String(n) == revision else { return nil }
            self.id = id; self.revision = revision
        }
    }

    struct File: Equatable {
        let item: Revision
        let draftRevision: String
        let diff: Bool
        let cursor: NSRange
        var fields: Record {
            item.fields.plus(["draftRevision": draftRevision, "view": diff ? "diff" : "editor",
                              "start": cursor.location, "length": cursor.length])
        }
    }

    let surface: String
    var focus: String
    var controls: [String]
    var focused: Bool?
    var document: Revision?
    var documentDraft: Revision?
    var thread: Revision?
    var suggestion: Revision?
    var file: File?
    // Retained only in this window to compare the visible fixture sample with the authorized report.
    var chart: Chart?
    var trend: Trend?
    // A plain selection read has no display instruction. Its entire result
    // must still be attributable to these exact saved UTF-16 coordinates.
    func matchesSelectionRead(_ result:Record, snapshot:SourceFileSnapshot?) -> Bool {
        guard let file, !file.diff, let snapshot,
              snapshot.entry.id == file.item.id, snapshot.entry.revision == file.item.revision,
              snapshot.entry.draftRevision == file.draftRevision, !snapshot.entry.conflict,
              let detail = result["detail"] as? String, let summary = result["summary"] as? String else { return false }
        let source = snapshot.text as NSString
        let range = file.cursor
        guard range.length > 0, range.length <= 6000, range.location >= 0,
              range.location <= source.length, range.length <= source.length - range.location else { return false }
        let selected = source.substring(with:range)
        let spoken = range.length > 800 ? "First portion. " + (selected as NSString).substring(to:800) : selected
        return detail.utf8.elementsEqual(selected.utf8) && summary.utf8.elementsEqual(spoken.utf8)
    }

    func matchesDisplay(_ display:Record) -> Bool {
        let kind = display.str("kind")
        if kind == "closeDocument" { return surface == "task" && document == nil }
        if kind == "file" || kind == "fileDiff" {
            guard let file else { return false }
            return file.item.id == display.str("fileId") && file.item.revision == display.str("revision") &&
                file.draftRevision == display.str("draftRevision") && file.diff == (kind == "fileDiff")
        }
        guard let document, document.id == display.str("documentId"), document.revision == display.str("revision") else { return false }
        if kind == "document" {
            if display["draftId"] == nil { return documentDraft == nil }
            return documentDraft?.id == display.str("draftId") && documentDraft?.revision == display.str("draftRevision")
        }
        guard let thread, thread.id == display.str("threadId"), thread.revision == display.str("threadRevision") else { return false }
        if kind == "thread" { return true }
        return kind == "suggestion" && suggestion?.id == display.str("suggestionId") &&
            suggestion?.revision == display.str("suggestionRevision") && controls.contains(VoiceControl.suggestionDiff.rawValue)
    }
    var fields: Record {
        var value: Record = ["version": 1, "surface": surface, "focus": focus, "controls": controls]
        if let document {
            var saved = document.fields
            if let documentDraft {
                saved["draftId"] = documentDraft.id
                saved["draftRevision"] = documentDraft.revision
            }
            value["document"] = saved
        }
        if let thread { value["thread"] = thread.fields }
        if let suggestion { value["suggestion"] = suggestion.fields }
        if let file { value["file"] = file.fields }
        if let focused { value["focused"] = focused }
        if let trend { value["chart"] = trend.fields }
        return value
    }
}

// The registered view, its clips and the prompt are measured in the same
// window coordinates. Only walk ancestors of Rig's own registered views.
struct VoiceViewport {
    let frame, visible:NSRect

    init(frame:NSRect,visible:NSRect) {
        self.frame = frame
        self.visible = frame.intersection(visible)
    }

    @MainActor init?(_ view:NSView, in owner:NSWindow) {
        guard view.window === owner, let root = owner.contentView, let screen = owner.screen,
              !view.bounds.isEmpty, !view.visibleRect.isEmpty else { return nil }
        var clip = view.convert(view.visibleRect,to:nil).intersection(owner.convertFromScreen(screen.visibleFrame))
        var node = view, depth = 0
        while true {
            guard depth < 96, node.window === owner, !node.isHidden,
                  node.alphaValue > 0, node.boundsRotation == 0, node.frameRotation == 0 else { return nil }
            if node === root || node is NSClipView || node.clipsToBounds {
                clip = clip.intersection(node.convert(node.bounds,to:nil))
            }
            if node === root { break }
            guard let parent = node.superview else { return nil }
            node = parent
            depth += 1
        }
        self.init(frame:view.convert(view.bounds,to:nil),visible:clip)
        guard !visible.isEmpty, !visible.isInfinite else { return nil }
    }

    func exposes(_ rect:NSRect, behind cover:NSRect?) -> Bool {
        !rect.isEmpty && visible.insetBy(dx:-0.5,dy:-0.5).contains(rect) && cover?.intersects(rect) != true
    }

    func complete(behind cover:NSRect?) -> Bool {
        frame.width >= 8 && frame.height >= 8 && exposes(frame,behind:cover)
    }

    // A large editor or scrollable comparison may extend outside the window.
    // Require a contiguous readable patch beside, above or below the prompt.
    func readable(behind cover:NSRect?) -> Bool {
        guard frame.width >= 12, frame.height >= 12 else { return false }
        let width = min(frame.width,96) - 0.5, height = min(frame.height,36) - 0.5
        guard visible.width >= width, visible.height >= height else { return false }
        guard let cover, visible.intersects(cover) else { return true }
        return max(cover.minX - visible.minX,visible.maxX - cover.maxX) >= width ||
            max(cover.minY - visible.minY,visible.maxY - cover.maxY) >= height
    }
}

// Registered only by the saved-file editor, never paste or merge fields.
final class VoiceSourceViewport: NSScrollView {
    fileprivate weak var registry: VoiceScreenRegistry?
    fileprivate var basis = [String]()

    func bind(_ next:VoiceScreenRegistry?, basis:[String]) {
        if registry !== next { registry?.editors.remove(self) }
        registry = next
        self.basis = basis
        next?.editors.add(self)
    }

    func shows(_ cursor:NSRange, length:Int, in owner:NSWindow, behind cover:NSRect?) -> Bool {
        guard cursor.location >= 0, cursor.location <= length, cursor.length >= 0, cursor.length <= length - cursor.location,
              let editor = documentView as? NSTextView, editor.enclosingScrollView === self,
              editor.identifier?.rawValue == "rig.localSourceEditor",
              let port = VoiceViewport(contentView,in:owner),
              let viewport = VoiceViewport(editor,in:owner), !editor.hasMarkedText(),
              editor.selectedRanges.count == 1, editor.selectedRange() == cursor,
              editor.textStorage?.length == length else { return false }
        if cursor.length == 0 { return port.readable(behind:cover) }
        guard cursor.length <= 6000, let layout = editor.layoutManager,
              let container = editor.textContainer, container.textView === editor,
              layout.textContainers.count == 1, layout.textContainers.first === container else { return false }
        var actual = NSRange()
        let glyphs = layout.glyphRange(forCharacterRange:cursor,actualCharacterRange:&actual)
        guard actual == cursor, glyphs.location != NSNotFound, glyphs.length > 0 else { return false }
        let origin = editor.textContainerOrigin
        var index = glyphs.location
        while index < NSMaxRange(glyphs) {
            var line = NSRange()
            _ = layout.lineFragmentRect(forGlyphAt:index,effectiveRange:&line)
            let run = NSIntersectionRange(glyphs,line)
            guard run.location == index, run.length > 0 else { return false }
            let rect = layout.boundingRect(forGlyphRange:run,in:container).offsetBy(dx:origin.x,dy:origin.y)
            let area = editor.convert(rect,to:nil)
            guard viewport.exposes(area,behind:cover), port.exposes(area,behind:cover) else { return false }
            index = NSMaxRange(run)
        }
        return true
    }
}

@MainActor final class VoiceScreenRegistry {
    private let markers = NSHashTable<VoiceScreenMarker.Marker>.weakObjects()
    fileprivate let editors = NSHashTable<VoiceSourceViewport>.weakObjects()
    fileprivate let panels = NSHashTable<VoicePanelCover.Cover>.weakObjects()
    private weak var owner: NSWindow?
    private weak var frozenOwner:NSWindow?
    private weak var previousResponder: NSView?
    private var previousScope = [String]()
    private var lastFocus = "workspace"
    private var focusScope = [String]()
    // The prompt owns keyboard focus during a voice turn. Retain only the
    // semantic workspace focus that preceded it, scoped to this selection.
    var frozen = false
    var taskFocus = false
    func bind(_ window: NSWindow?) {
        if owner !== window { lastFocus = "workspace"; focusScope = []; previousResponder = nil; previousScope = [] }
        owner = window
    }
    fileprivate func register(_ view: VoiceScreenMarker.Marker) {
        if view.registry !== self { view.registry?.markers.remove(view) }
        view.registry = self
        markers.add(view)
    }
    private func scope(_ m: RigState) -> [String] {
        [m.context, m.activeProject, m.source, m.session, m.taskTab, m.body.str("generation"), String(m.textMode),
         m.draftBody.str("draftId"), m.draftBody.str("revision"), m.discussion.str("threadId"),
         m.suggestion.str("suggestionId"), m.sourceFiles.selected, m.sourceFiles.file?.entry.revision ?? "",
         m.sourceFiles.file?.entry.draftRevision ?? "", String(m.sourceFiles.diff != nil)]
    }
    func remember(_ role: String?, model: RigState) {
        guard !frozen, owner?.isKeyWindow == true else { return }
        lastFocus = role ?? "workspace"
        focusScope = scope(model)
    }

    func freeze(_ m: RigState) {
        frozenOwner = owner
        let responder = owner?.firstResponder as? NSView
        if let field = responder as? NSTextView, field.isFieldEditor {
            previousResponder = field.delegate as? NSTextField
        } else { previousResponder = responder }
        previousScope = scope(m)
        if m.editor.hasFocus { remember("editor", model: m) }
        if let editor = owner?.firstResponder as? NSTextView,
           editor.identifier?.rawValue == "rig.localSourceEditor", m.taskTab == "files" {
            remember("sourceEditor", model: m)
        }
        frozen = true
    }

    func finish(_ m:RigState, restoreFocus:Bool) {
        frozen = false
        frozenOwner = nil
        let original = previousScope
        let candidate = previousResponder
        previousResponder = nil
        previousScope = []
        guard restoreFocus, let candidate else { return }
        Task { @MainActor [weak self, weak candidate, weak m] in
            await Task.yield()
            guard let self, let candidate, let m, !self.frozen, let owner = self.owner,
                  owner === candidate.window, owner.isKeyWindow, m.guide.foreground, self.scope(m) == original,
                  !candidate.isHiddenOrHasHiddenAncestor, !candidate.visibleRect.isEmpty else { return }
            _ = owner.makeFirstResponder(candidate)
        }
    }

    func capture(_ m: RigState, workspace: Bool) -> VoiceScreenObservation? {
        guard let owner, owner === NSApp.keyWindow, owner.isKeyWindow, owner.attachedSheet == nil, m.guide.foreground,
              !m.context.isEmpty, m.webGuide.attachmentID == nil, !m.legacy, !m.making,
              m.proposed.isEmpty, m.choiceTask.isEmpty, !m.confirmRevision, !m.showHistory, m.comment.isEmpty else { return nil }
        let document = !m.body.isEmpty
        let taskVisible = m.selected && (workspace || document)
        if taskVisible && !m.activeProject.isEmpty && m.activeProject != m.source { return nil }
        let project = taskVisible ? m.source : m.activeProject
        if !project.isEmpty {
            guard let row = m.projects.first(where: { $0.str("id") == project }), row.str("authority") == "local",
                  row["available"] as? Bool == true, row["detached"] as? Bool != true,
                  row["lab"] as? Bool != true || row["enabled"] as? Bool == true else { return nil }
        }
        let surface = document ? "document" : !workspace ? "home" : m.selected ? "task" : "project"
        let covers = panels.allObjects.filter { $0.registry === self && $0.window != nil }
        let cover:NSRect?
        if frozen {
            guard frozenOwner === owner, covers.count == 1, let panel = covers.first, let viewport = VoiceViewport(panel,in:owner),
                  viewport.visible.width >= 96, viewport.visible.height >= 36 else { return nil }
            cover = viewport.frame
        } else {
            guard covers.isEmpty else { return nil }
            cover = nil
        }
        let mounted = markers.allObjects.filter { $0.registry === self && $0.window === owner && $0.role != nil }
        func marker(_ role:VoiceControl) -> VoiceScreenMarker.Marker? {
            let matches = mounted.filter { $0.role == role }
            guard matches.count == 1, let view = matches.first, let viewport = VoiceViewport(view,in:owner) else { return nil }
            switch role {
            case .suggestionDiff, .incidentChart, .threads:
                guard viewport.complete(behind:cover) else { return nil }
            default:
                guard viewport.readable(behind:cover) else { return nil }
            }
            return view
        }
        func rendered(_ role:VoiceControl, _ basis:[String]) -> Bool { marker(role)?.basis == basis }
        var roles = Set<String>()
        if ["document", "task"].contains(surface) {
            if document && marker(.threads) != nil { roles.insert(VoiceControl.threads.rawValue) }
            if !document {
                for target in GuideTarget.allCases where target.webRoute == nil && m.guide.isPresented(target) {
                    roles.insert(target.rawValue)
                }
            }
        }
        var result = VoiceScreenObservation(surface: surface, focus: focusScope == scope(m) ? lastFocus : "workspace",
                                           controls: [])
        if surface == "task" && workspace { result.focused = taskFocus }
        if surface == "task", m.taskTab == "overview", m.relayTask, m.isIncident,
           let sample = VoiceScreenObservation.Chart(m.lab.obj("incident")), rendered(.incidentChart,sample.basis) {
            result.chart = sample
            roles.insert(VoiceControl.incidentChart.rawValue)
        }
        if surface == "task", ["overview","checkpoint"].contains(m.taskTab),
           let scope = IncidentEvidenceScope(m) {
            if let trend = marker(.incidentChart)?.trend, trend.scope == scope, trend.snapshot(m.checkpoint) != nil {
                result.trend = trend
                roles.insert(VoiceControl.incidentChart.rawValue)
            }
        }
        if document {
            guard m.selected, let doc = VoiceScreenObservation.Revision(m.body.str("documentId"), m.body.str("revision")) else { return nil }
            let docBasis = [doc.id,m.body.str("generation")]
            if m.textMode {
                guard rendered(.savedDocument,docBasis) else { return nil }
            } else {
                guard rendered(.documentEditor,docBasis), m.editor.displays(doc.id,generation:m.body.str("generation")) else { return nil }
                roles.insert(VoiceControl.documentEditor.rawValue)
            }
            result.document = doc
            if !m.textMode && !m.draftBody.isEmpty {
                guard m.draftBody.str("documentId") == doc.id, m.draftBody["sourcesCurrent"] as? Bool != false,
                      let draft = VoiceScreenObservation.Revision(m.draftBody.str("draftId"),m.draftBody.str("revision")) else { return nil }
                result.documentDraft = draft
            }
            let tid = m.discussion.str("threadId")
            let threadBasis = docBasis + [tid,m.discussion.str("threadRevision")]
            if !tid.isEmpty, rendered(.threadDetail,threadBasis),
               m.threads.contains(where: { $0.str("threadId") == tid }) {
                guard let thread = VoiceScreenObservation.Revision(tid,m.discussion.str("threadRevision")) else { return nil }
                result.thread = thread
                roles.insert(VoiceControl.threadDetail.rawValue)
            }
            if result.thread != nil, m.suggestion.str("state") == "pending", m.suggestion.str("documentId") == doc.id,
               m.suggestion.str("threadId") == tid, m.discussion.str("pendingSuggestionId") == m.suggestion.str("suggestionId"),
               rendered(.suggestionDiff,threadBasis + [m.suggestion.str("suggestionId"),m.suggestion.str("suggestionRevision")]) {
                result.suggestion = .init(m.suggestion.str("suggestionId"), m.suggestion.str("suggestionRevision"))
                if result.suggestion != nil { roles.insert(VoiceControl.suggestionDiff.rawValue) }
            }
        } else if surface == "task", m.taskTab == "files", let file = m.sourceFiles.file,
                  !m.sourceFiles.hasPendingChanges, m.sourceFiles.newer == nil, !file.entry.conflict,
                  m.sourceFiles.selected == file.entry.id, let item = VoiceScreenObservation.Revision(file.entry.id, file.entry.revision) {
            let comparing = m.sourceFiles.diff != nil
            let role:VoiceControl = comparing ? .sourceDiff : .sourceEditor
            guard !m.sourceFiles.checking else { return nil }
            let basis = file.entry.screenBasis(m)
            let sources = editors.allObjects.filter { $0.registry === self && $0.window === owner }
            let diffs = mounted.filter { $0.role == .sourceDiff }
            guard sources.count + diffs.count <= 1,
                  sources.allSatisfy({ !comparing && $0.basis == basis }),
                  diffs.allSatisfy({ comparing && $0.basis == basis }) else { return nil }
            let cursor = comparing ? NSRange(location:0,length:0) : m.sourceFiles.selection
            let length = file.text.utf16.count
            if let rev = UInt64(file.entry.draftRevision), String(rev) == file.entry.draftRevision,
               cursor.location >= 0, cursor.location <= length, cursor.length >= 0, cursor.length <= length - cursor.location,
               comparing ? rendered(role,basis) : sources.first?.shows(cursor,length:length,in:owner,behind:cover) == true {
                result.file = .init(item: item, draftRevision: file.entry.draftRevision, diff: comparing, cursor: cursor)
                roles.insert(role.rawValue)
            }
        }
        result.controls = roles.sorted()
        if (["thread","reply","wording"].contains(result.focus) && result.thread == nil) ||
            (result.focus == "comparison" && result.suggestion == nil) ||
            (["sourceEditor","sourceDiff"].contains(result.focus) && result.file == nil) ||
            (result.focus == "editor" && !roles.contains(VoiceControl.documentEditor.rawValue)) { result.focus = "workspace" }
        return result
    }
}

private struct VoiceScreenKey: EnvironmentKey {
    static let defaultValue: VoiceScreenRegistry? = nil
}
extension EnvironmentValues {
    var voiceScreen: VoiceScreenRegistry? {
        get { self[VoiceScreenKey.self] }
        set { self[VoiceScreenKey.self] = newValue }
    }
}

private struct VoiceScreenMarker: NSViewRepresentable {
    let role: VoiceControl
    let basis: [String]
    let trend: VoiceScreenObservation.Trend?
    @Environment(\.voiceScreen) private var registry
    final class Marker: NSView {
        weak var registry:VoiceScreenRegistry?
        var role: VoiceControl?
        var basis:[String] = []
        var trend: VoiceScreenObservation.Trend?
    }
    init(_ role: VoiceControl, basis:[String],trend:VoiceScreenObservation.Trend? = nil) {
        self.role = role
        self.basis = basis
        self.trend = trend
    }
    func makeNSView(context: Context) -> Marker { Marker() }
    func updateNSView(_ view: Marker, context: Context) {
        view.role = role
        view.basis = basis
        view.trend = trend
        if registry == nil { view.registry = nil }
        registry?.register(view)
    }
    static func dismantleNSView(_ view: Marker, coordinator: ()) {
        view.registry = nil
        view.role = nil
        view.trend = nil
    }
}

private struct VoicePanelCover: NSViewRepresentable {
    let registry: VoiceScreenRegistry
    final class Cover: NSView {
        weak var registry:VoiceScreenRegistry?
    }
    func makeNSView(context:Context) -> Cover { Cover() }
    func updateNSView(_ view:Cover,context:Context) {
        if view.registry !== registry { view.registry?.panels.remove(view) }
        view.registry = registry
        registry.panels.add(view)
    }
    static func dismantleNSView(_ view:Cover,coordinator:()) {
        view.registry?.panels.remove(view)
        view.registry = nil
    }
}

// A layout hint only. The registry still verifies the actual mounted chart
// against the final prompt frame at the time of every observation.
struct VoiceChartAnchor: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? { nil }
    static func reduce(value:inout Anchor<CGRect>?, nextValue:() -> Anchor<CGRect>?) {
        if let next = nextValue() { value = next }
    }
}

extension View {
    func voiceControl(_ role: VoiceControl, basis:[String] = []) -> some View {
        background { VoiceScreenMarker(role,basis:basis).allowsHitTesting(false).accessibilityHidden(true) }
            .anchorPreference(key:VoiceChartAnchor.self,value:.bounds) { role == .incidentChart ? $0 : nil }
    }
    func voiceTrend(scope:IncidentEvidenceScope?,readingID:String) -> some View {
        background {
            if let trend = VoiceScreenObservation.Trend(scope:scope,readingID:readingID) {
                VoiceScreenMarker(.incidentChart,basis:[],trend:trend).allowsHitTesting(false).accessibilityHidden(true)
            }
        }
    }
    func voicePanelCover(_ registry:VoiceScreenRegistry) -> some View {
        background { VoicePanelCover(registry:registry).allowsHitTesting(false).accessibilityHidden(true) }
    }
}
