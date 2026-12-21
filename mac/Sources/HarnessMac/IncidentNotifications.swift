import AppKit
import SwiftUI

// This read belongs to the visible private project. A selected task pins
// presentation lifetime only. Its scope never goes into the request.
struct IncidentNotificationScope: Equatable {
    let project, filter, profile, context, checkout, revision, grant, task, session: String

    @MainActor init?(_ model: RigState) {
        let selected = model.activeProject.isEmpty && model.selected ? model.source : model.activeProject
        guard model.capabilities.contains("incidentUpdates.v1"), !model.context.isEmpty, !model.profileID.isEmpty,
              !model.selected || model.source == selected, model.body.isEmpty, !model.legacy, !model.making,
              model.proposed.isEmpty, model.choiceTask.isEmpty,
              let info = privatePresentationProject(model.projects,id:selected), info["detached"] as? Bool == false,
              !info.str("localRevision").isEmpty, !info.str("checkoutGeneration").isEmpty else { return nil }
        project = selected
        filter = model.activeProject
        profile = model.profileID
        context = model.context
        checkout = info.str("checkoutGeneration")
        revision = info.str("localRevision")
        grant = info.str("grantRevision")
        task = model.work.str("taskId")
        session = model.session
    }
}

// Decode the bounded daemon projection as a unit. An invalid row cannot
// quietly disappear from a count or from one side of a conflict.
struct IncidentNotificationSnapshot: Decodable {
    struct Note: Decodable {
        let summary: String
        let fileIds: [String]
        let change, freshness, kind: String?

        func valid(_ total: Int, isChange: Bool) -> Bool {
            guard (1...640).contains(summary.utf8.count), !summary.unicodeScalars.contains(where: {
                $0.properties.generalCategory == .control || $0.properties.generalCategory == .format
            }), (1...total).contains(fileIds.count), Set(fileIds).count == fileIds.count,
                  fileIds.allSatisfy(teamUUID) else { return false }
            if !isChange { return change == nil && freshness == nil && kind == nil }
            guard let change, let freshness, let kind else { return false }
            return ["received","compared","conflict","excluded","corroborated","late","superseded"].contains(change) &&
                ["recent","historical","future","unknown"].contains(freshness) &&
                ["pager","ticket","metrics","logs","release","ci","source","contract","test","directory","decision"].contains(kind)
        }
    }
    struct Update: Decodable {
        let workItemId, taskId, sessionId, basis: String
        let status: IncidentInvestigationSnapshot.Status
        let receivedAt, total, unread, omittedChanges: Int
        let validUntil: Int?
        let changes, nextChecks: [Note]

        func valid(_ asOf: Int) -> Bool {
            guard [workItemId,taskId,sessionId].allSatisfy(teamUUID), IncidentNotificationSnapshot.digest(basis),
                  status != .unavailable, (0...253402300799999).contains(receivedAt),
                  validUntil.map({ $0 > asOf && $0 <= 253402300799999 }) ?? true,
                  (1...128).contains(total), (1...total).contains(unread), (1...4).contains(changes.count),
                  (0...unread).contains(omittedChanges), changes.count + omittedChanges <= unread,
                  nextChecks.count <= 2, changes.allSatisfy({ $0.valid(total,isChange:true) }),
                  nextChecks.allSatisfy({ $0.valid(total,isChange:false) }) else { return false }
            return Set((changes+nextChecks).flatMap(\.fileIds)).count <= total
        }
    }
    let version, asOf, validForMs, omitted, unavailable: Int
    let validUntil: Int?
    let projectId, basis: String
    let updates: [Update]

    private static func digest(_ value: String) -> Bool {
        value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
    init?(_ result: Record, project: String) {
        guard let data = try? JSONSerialization.data(withJSONObject:result),
              let row = try? JSONDecoder().decode(Self.self,from:data),
              row.version == 1, row.projectId == project, !project.isEmpty, Self.digest(row.basis),
              (0...253402300799999).contains(row.asOf), (1...5000).contains(row.validForMs),
              row.updates.count <= 8, (0...8).contains(row.unavailable), row.updates.count + row.unavailable <= 8, row.omitted >= 0,
              Set(row.updates.map(\.taskId)).count == row.updates.count,
              Set(row.updates.map(\.sessionId)).count == row.updates.count,
              row.updates.allSatisfy({ $0.valid(row.asOf) }),
              row.validUntil == row.updates.compactMap(\.validUntil).min() else { return nil }
        self = row
    }
}

struct IncidentNotificationLease {
    let snapshot: IncidentNotificationSnapshot
    let deadline: ContinuousClock.Instant
    private let start: ContinuousClock.Instant
    private let observed, expires: Date

    init(_ snapshot: IncidentNotificationSnapshot, started: ContinuousClock.Instant) {
        self.snapshot = snapshot
        let end = min(snapshot.validUntil ?? Int.max,snapshot.asOf + snapshot.validForMs)
        observed = Date(timeIntervalSince1970:Double(snapshot.asOf)/1000)
        expires = Date(timeIntervalSince1970:Double(end)/1000)
        start = started
        deadline = started.advanced(by:.milliseconds(end-snapshot.asOf))
    }
    func valid(at now: ContinuousClock.Instant = .now, wall: Date = .now) -> Bool {
        start <= now && now < deadline && observed <= wall && wall < expires
    }
}

@MainActor @Observable
private final class IncidentNotificationState: PrivateOverlay {
    var scope: IncidentNotificationScope?
    var lease: IncidentNotificationLease?
    var expanded = false
    var failed = false
    @ObservationIgnored private var pending: Task<Void,Never>?
    @ObservationIgnored private var generation = UUID()
    @ObservationIgnored private var denied = false

    func expire() {
        lease = nil
        expanded = false
    }
    func invalidate() {
        generation = UUID()
        pending?.cancel()
        pending = nil
        denied = false
        scope = nil
        failed = false
        expire()
    }
    func read(_ model: RigState, pin: IncidentNotificationScope, visible: @escaping @MainActor () -> Bool) {
        guard visible() else { return }
        if scope != pin { invalidate() }
        guard pending == nil, !denied else { return }
        scope = pin
        let token = generation
        pending = Task { @MainActor in
            @MainActor func current() -> Bool {
                !Task.isCancelled && generation == token && scope == pin && visible()
            }
            defer { if generation == token { pending = nil } }
            guard current() else { return }
            let started = ContinuousClock.now
            do {
                let row = try await model.rpc("incident.updates",project:pin.project)
                guard current() else { return }
                guard let next = IncidentNotificationSnapshot(row,project:pin.project) else { throw BridgeError.failed }
                let window = IncidentNotificationLease(next,started:started)
                guard window.valid() else { expire(); return }
                if lease?.valid() != true || lease?.snapshot.basis != next.basis { expanded = false }
                lease = window
                failed = false
            } catch {
                guard current() else { return }
                expire()
                failed = true
                if let failure = error as? RequestError {
                    denied = ["NOT_AVAILABLE","DENIED","INVALID_CONTEXT","ACCESS_DENIED","UNAUTHORIZED"].contains(failure.code)
                }
            }
        }
    }
}

struct IncidentNotifications: View {
    let model: RigState
    @Environment(\.scenePhase) private var phase
    @Environment(\.controlActiveState) private var activity
    @Environment(\.isEnabled) private var enabled
    @State private var state = IncidentNotificationState()
    @State private var paused = Set<String>()
    private let workspace = NSWorkspace.shared.notificationCenter

    private var scope: IncidentNotificationScope? {
        guard enabled, phase == .active, activity == .key, paused.isEmpty else { return nil }
        return IncidentNotificationScope(model)
    }

    var body: some View {
        let pin = scope
        let lease = state.scope == pin ? state.lease : nil
        VStack(alignment:.leading,spacing:0) {
            if let pin, model.guide.foreground {
                if let lease, lease.valid() {
                    let report = lease.snapshot
                    if !report.updates.isEmpty || report.unavailable > 0 || report.omitted > 0 {
                        header(report)
                        if state.expanded { details(report,pin:pin) }
                    }
                } else if state.failed {
                    Label("Incident updates unavailable",
                          systemImage:"waveform.path.ecg").foregroundStyle(.secondary).frame(height:32)
                }
            }
        }
        .font(.callout).frame(maxWidth:.infinity,alignment:.leading).padding(.horizontal,24)
        .privacySensitive().transaction { $0.animation = nil; $0.disablesAnimations = true }
        .accessibilityIdentifier("rig.incident.updates")
        .background(MetricGuard(overlay:state).allowsHitTesting(false).accessibilityHidden(true))
        .onChange(of:pin) { _,_ in state.invalidate() }
        .onDisappear { state.invalidate() }
        .onReceive(workspace.publisher(for:NSWorkspace.willSleepNotification)) { _ in paused.insert("system") }
        .onReceive(workspace.publisher(for:NSWorkspace.didWakeNotification)) { _ in paused.remove("system") }
        .onReceive(workspace.publisher(for:NSWorkspace.screensDidSleepNotification)) { _ in paused.insert("screen") }
        .onReceive(workspace.publisher(for:NSWorkspace.screensDidWakeNotification)) { _ in paused.remove("screen") }
        .onReceive(workspace.publisher(for:NSWorkspace.sessionDidResignActiveNotification)) { _ in paused.insert("session") }
        .onReceive(workspace.publisher(for:NSWorkspace.sessionDidBecomeActiveNotification)) { _ in paused.remove("session") }
        .task(id:pin) {
            guard let pin else { return }
            while !Task.isCancelled, pin == scope {
                if !model.runningAction {
                    state.read(model,pin:pin) { scope == pin && model.guide.foreground }
                }
                do { try await Task.sleep(for:.milliseconds(3800)) } catch { return }
            }
        }
        // Expiry runs independently even if a newer read is still pending.
        .task(id:lease?.deadline) {
            guard let lease else { return }
            do { try await ContinuousClock().sleep(until:lease.deadline,tolerance:.zero) } catch { return }
            if !Task.isCancelled, state.lease?.deadline == lease.deadline { state.expire() }
        }
    }

    private func header(_ report: IncidentNotificationSnapshot) -> some View {
        let count = report.updates.count
        let disputed = report.updates.contains { $0.status == .conflict }
        return HStack(spacing:10) {
            Label(count == 0 ? "Incident updates" : "\(count) unread incident\(count == 1 ? "" : "s")",
                  systemImage:disputed ? "exclamationmark.triangle" : "waveform.path.ecg")
                .fontWeight(.medium).foregroundStyle(disputed ? Color.orange : Color.secondary)
            if report.unavailable > 0 { Text("\(report.unavailable) unavailable").foregroundStyle(.orange) }
            if report.omitted > 0 { Text("\(report.omitted) more intakes").foregroundStyle(.secondary) }
            Spacer(minLength:0)
            if count > 0 {
                Button(state.expanded ? "Hide" : "Details") {
                    guard state.scope == scope, model.guide.foreground, state.lease?.valid() == true,
                          state.lease?.snapshot.basis == report.basis else { return }
                    state.expanded.toggle()
                }.accessibilityIdentifier("rig.incident.updateDetails")
            }
        }.frame(minHeight:32)
    }

    private func details(_ report: IncidentNotificationSnapshot, pin: IncidentNotificationScope) -> some View {
        ScrollView {
            VStack(alignment:.leading,spacing:10) {
                Text("Saved evidence in this project. No live service check. Opening this view leaves incidents unread.")
                    .font(.caption).foregroundStyle(.secondary)
                ForEach(report.updates,id:\.taskId) { item in
                    Divider()
                    HStack {
                        Text(item.taskId == pin.task && item.sessionId == pin.session ? "This session" :
                                "Task \(item.taskId.prefix(8)) · Session \(item.sessionId.prefix(8))").fontWeight(.semibold)
                        Spacer()
                        Text("\(item.unread) of \(item.total) snapshots unread").foregroundStyle(.secondary)
                    }
                    let time = Date(timeIntervalSince1970:Double(item.receivedAt)/1000)
                    Text("Last receipt \(time.formatted(date:.abbreviated,time:.standard)) · \(status(item.status))")
                        .font(.caption).foregroundStyle(item.status == .conflict ? Color.orange : Color.secondary)
                    notes("What changed",item.changes)
                    if item.omittedChanges > 0 {
                        Text("\(item.omittedChanges) more changes in the intake session.").foregroundStyle(.secondary)
                    }
                    notes("Suggested next checks",item.nextChecks)
                }
            }.padding(12).frame(maxWidth:.infinity,alignment:.leading)
        }.frame(maxHeight:215)
            .background(.secondary.opacity(0.06),in:RoundedRectangle(cornerRadius:12))
    }

    private func status(_ value: IncidentInvestigationSnapshot.Status) -> String {
        switch value {
        case .recent: "Recent provider report"
        case .historical: "Historical provider report"
        case .unknown: "Event time unverified"
        case .conflict: "Reports disagree"
        case .unavailable: "Unavailable"
        }
    }
    @ViewBuilder private func notes(_ title: String,_ items: [IncidentNotificationSnapshot.Note]) -> some View {
        if !items.isEmpty {
            Text(verbatim:title).font(.caption.weight(.semibold))
            ForEach(items.indices,id:\.self) { index in
                let item = items[index]
                Text(verbatim:item.summary).textSelection(.enabled)
                DisclosureGroup("Source file IDs · \(item.fileIds.count)") {
                    VStack(alignment:.leading,spacing:2) {
                        ForEach(item.fileIds,id:\.self) { Text(verbatim:$0).textSelection(.enabled) }
                    }.font(.caption.monospaced()).frame(maxWidth:.infinity,alignment:.leading)
                }.font(.caption).accessibilityIdentifier("rig.incident.updateCitations")
            }
        }
    }
}
