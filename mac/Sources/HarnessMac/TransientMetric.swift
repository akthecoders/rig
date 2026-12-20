import AppKit
import SwiftUI

/// This selection and its response never become part of RigState or incident evidence.
@MainActor
struct QueueMetricScope: Equatable {
    let project, context, revision, workItem, task, session, activeProject: String

    init?(_ m: RigState) {
        guard m.selected, m.isIncident, m.work.str("reference") == "INC-42",
              !m.busy, !m.legacy, !m.making, m.body.isEmpty, m.proposed.isEmpty,
              let p = m.projects.first(where: { $0.str("id") == m.source }),
              p["lab"] as? Bool == true, p["enabled"] as? Bool == true else { return nil }
        project = m.source
        context = m.context
        revision = p.str("grantRevision")
        workItem = m.work.str("workItemId")
        task = m.work.str("taskId")
        session = m.session
        activeProject = m.activeProject
        guard ![project, context, workItem, task].contains(""),
              !revision.isEmpty, revision.first != "0",
              revision.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
    }

    func request() throws -> Data {
        let fields = ["workItemId":workItem, "taskId":task, "sessionId":session,
                      "contextId":context, "expectedRevision":revision]
        return try JSONSerialization.data(withJSONObject: [
            "operation":"lab.transientMetric", "projectId":project, "input":fields
        ] as Record)
    }
}

private struct QueueReply: Decodable {
    struct Protection: Decodable {
        let scopeId, contextId, generation, incarnation, policyVersion, visibilityVersion: String
        let validForMs: Int
    }
    struct Result: Decodable {
        let synthetic: Bool
        let managedView: Protection
        let metricMs: Int
    }
    let ok: Bool
    let result: Result
}

/// A fresh request replaces the entire window. No refresh, history or cached response.
@MainActor @Observable
final class QueueMetricOverlay {
    typealias Instant = ContinuousClock.Instant
    struct Window: Equatable {
        let id: UUID
        let scope: QueueMetricScope
        let start: Instant
        var deadline: Instant
    }
    private(set) var window: Window?
    private var metric: Int?
    @ObservationIgnored private weak var label: NSTextField?

    func begin(_ scope: QueueMetricScope, at start: Instant = .now) -> UUID {
        let id = UUID()
        invalidate()
        window = Window(id: id, scope: scope, start: start, deadline: start.advanced(by: .milliseconds(1200)))
        return id
    }

    func receive(_ data: Data, id: UUID, current: QueueMetricScope?, at now: Instant = .now) {
        guard var request = window, request.id == id, metric == nil else { return }
        guard let current, current == request.scope, now >= request.start, now < request.deadline,
              data.count <= 4096, let reply = try? JSONDecoder().decode(QueueReply.self, from: data),
              reply.ok, reply.result.synthetic, reply.result.metricMs >= 0 else {
            invalidate()
            return
        }
        let policy = reply.result.managedView
        guard policy.contextId == current.context, policy.scopeId == current.project,
              policy.incarnation == current.project, policy.policyVersion == "1",
              policy.generation == current.revision, policy.visibilityVersion == current.revision,
              (1...1200).contains(policy.validForMs) else {
            invalidate()
            return
        }
        request.deadline = request.start.advanced(by: .milliseconds(policy.validForMs))
        guard now < request.deadline else { invalidate(); return }
        window = request
        metric = reply.result.metricMs
    }

    func visible(in current: QueueMetricScope?, at now: Instant = .now) -> Int? {
        guard let window, window.scope == current, now >= window.start, now < window.deadline else { return nil }
        return metric
    }

    // Recheck on the AppKit side. A queued view update must never repaint a
    // value after a sleep, focus or grant notification has invalidated it.
    func render(_ field: NSTextField, for expected: Window, current: QueueMetricScope?) {
        guard window == expected, let value = visible(in:current) else {
            field.stringValue = ""
            return
        }
        if label !== field { label?.stringValue = "" }
        label = field
        field.stringValue = "\(value.formatted()) ms"
    }

    /// Access checks can revoke this view. They can never renew a window or return a reading.
    func check(_ project: Record?, for expected: Window, current: QueueMetricScope?, at now: Instant = .now) {
        guard window == expected else { return }
        guard let project, visible(in: current, at: now) != nil,
              project.str("id") == expected.scope.project,
              project["lab"] as? Bool == true, project["enabled"] as? Bool == true,
              project.str("grantRevision") == expected.scope.revision else {
            invalidate()
            return
        }
    }

    func invalidate() {
        // SwiftUI may not draw another frame before sleep or restoration.
        // Clear the actual static text (including its AX value) right now.
        label?.stringValue = ""
        label = nil
        metric = nil
        window = nil
    }
}

private struct MetricLabel: NSViewRepresentable {
    let overlay: QueueMetricOverlay
    let expected: QueueMetricOverlay.Window
    let current: QueueMetricScope?

    func makeNSView(context: Context) -> NSTextField {
        let field = NSTextField(labelWithString:"")
        field.isSelectable = false
        field.font = .monospacedDigitSystemFont(ofSize:NSFont.systemFontSize, weight:.bold)
        field.setContentHuggingPriority(.required, for:.horizontal)
        return field
    }
    func updateNSView(_ field: NSTextField, context: Context) {
        overlay.render(field, for:expected, current:current)
    }
    static func dismantleNSView(_ field: NSTextField, coordinator: ()) {
        field.stringValue = ""
    }
}

@MainActor protocol PrivateOverlay: AnyObject { func invalidate() }
extension QueueMetricOverlay: PrivateOverlay {}

/// Bind invalidation directly to the hosting window, including teardown
/// paths where SwiftUI may never schedule another redraw.
@MainActor
final class MetricWindowGuard: NSView {
    weak var overlay: (any PrivateOverlay)?

    init(_ overlay: any PrivateOverlay, app: NotificationCenter = .default,
         workspace: NotificationCenter = NSWorkspace.shared.notificationCenter) {
        self.overlay = overlay
        super.init(frame:.zero)
        setAccessibilityElement(false)
        for event in [NSWindow.didResignKeyNotification, NSWindow.willMiniaturizeNotification,
                      NSWindow.willBeginSheetNotification, NSWindow.didBecomeKeyNotification,
                      NSWindow.didDeminiaturizeNotification, NSWindow.didChangeOcclusionStateNotification,
                      NSWindow.willCloseNotification, NSApplication.willResignActiveNotification,
                      NSApplication.didBecomeActiveNotification, NSApplication.willTerminateNotification,
                      NSApplication.willHideNotification, NSApplication.didUnhideNotification] {
            app.addObserver(self, selector:#selector(invalidateMetric(_:)), name:event, object:nil)
        }
        for event in [NSWorkspace.willSleepNotification, NSWorkspace.screensDidSleepNotification,
                      NSWorkspace.didWakeNotification, NSWorkspace.screensDidWakeNotification,
                      NSWorkspace.sessionDidResignActiveNotification, NSWorkspace.sessionDidBecomeActiveNotification] {
            workspace.addObserver(self, selector:#selector(invalidateMetric(_:)), name:event, object:nil)
        }
    }
    required init?(coder: NSCoder) { nil }

    @objc private func invalidateMetric(_ event: Notification) {
        if let source = event.object as? NSWindow, source !== window { return }
        if event.name == NSWindow.didChangeOcclusionStateNotification,
           window?.occlusionState.contains(.visible) == true { return }
        overlay?.invalidate()
    }

    override func viewWillMove(toWindow newWindow: NSWindow?) {
        if window !== newWindow { overlay?.invalidate() }
        newWindow?.isRestorable = false
        newWindow?.invalidateRestorableState()
        super.viewWillMove(toWindow:newWindow)
    }

    override func viewDidHide() {
        overlay?.invalidate()
        super.viewDidHide()
    }

    override func restoreState(with coder: NSCoder) {
        overlay?.invalidate()
        super.restoreState(with:coder)
    }
}

struct MetricGuard: NSViewRepresentable {
    let overlay: any PrivateOverlay
    func makeNSView(context: Context) -> MetricWindowGuard { MetricWindowGuard(overlay) }
    func updateNSView(_ nsView: MetricWindowGuard, context: Context) {
        if nsView.overlay !== overlay {
            nsView.overlay?.invalidate()
            nsView.overlay = overlay
        }
    }
    static func dismantleNSView(_ nsView: MetricWindowGuard, coordinator: ()) { nsView.overlay?.invalidate() }
}

struct TransientMetric: View {
    let m: RigState
    @Environment(\.scenePhase) private var phase
    @Environment(\.controlActiveState) private var activity
    @State private var overlay = QueueMetricOverlay()

    private var scope: QueueMetricScope? {
        guard phase == .active, activity == .key, NSApp.isActive else { return nil }
        return QueueMetricScope(m)
    }

    var body: some View {
        let current = scope
        let window = overlay.window
        let displayed = overlay.visible(in: current) == nil ? nil : window
        HStack {
            Label("Synthetic queue delay", systemImage: "timer")
            if let displayed {
                MetricLabel(overlay:overlay, expected:displayed, current:current)
                    .fixedSize().privacySensitive().transition(.identity)
            }
            Spacer()
            if window == nil {
                Button("Show for up to 1.2s", action: reveal).disabled(current == nil)
            } else {
                Button("Hide") { overlay.invalidate() }
            }
        }
        .transaction { $0.animation = nil; $0.disablesAnimations = true }
        .background(MetricGuard(overlay:overlay).allowsHitTesting(false).accessibilityHidden(true))
        .onChange(of: current) { overlay.invalidate() }
        .onDisappear { overlay.invalidate() }
        .task(id: window) {
            guard let window else { return }
            do { try await ContinuousClock().sleep(until: window.deadline, tolerance: .zero) }
            catch { return }
            if overlay.window == window { overlay.invalidate() }
        }
        .task(id: displayed) {
            guard let displayed else { return }
            while !Task.isCancelled && overlay.window == displayed {
                do { try await Task.sleep(for: .milliseconds(180)) }
                catch { return }
                guard overlay.window == displayed, overlay.visible(in: scope) != nil else { return }
                let project = try? await m.rpc("project.get", project: displayed.scope.project)
                guard !Task.isCancelled else { return }
                overlay.check(project, for: displayed, current: scope)
            }
        }
    }

    private func reveal() {
        guard let selected = scope, overlay.window == nil else { return }
        let id = overlay.begin(selected)
        Task {
            guard overlay.window?.id == id, selected == scope else { return }
            do {
                let data = try await Bridge.transient(selected.request())
                overlay.receive(data, id: id, current: scope)
            } catch {
                if overlay.window?.id == id { overlay.invalidate() }
            }
        }
    }
}
