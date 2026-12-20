import AppKit
import SwiftUI

// Never attach resolver data to a task, the ordinary inbox or a restorable scene.
private struct HoldReply: Decodable {
    struct Result: Decodable {
        let synthetic: Bool
        let cases: [Hold]
        let nextCursor: UUID?
        let managedView: Protection
    }
    struct Protection: Decodable, Equatable {
        let contextId, generation, policyVersion, visibilityVersion: String
        let scopeId, incarnation: UUID
        let validForMs: Int

        func matches(_ other: Self) -> Bool {
            scopeId == other.scopeId && contextId == other.contextId && incarnation == other.incarnation &&
                policyVersion == other.policyVersion && visibilityVersion == other.visibilityVersion &&
                generation == other.generation
        }
    }
    let ok: Bool
    let result: Result
}

struct CaseDetail: Decodable {
    struct Proof: Decodable {
        enum Outcome: String, Decodable { case applied, not_applied }
        let outcome: Outcome
        let revision: String
        let evidenceId: UUID
    }
    let taskId, projectId, actionId: UUID
    let revision: String
    let proof: Proof?
}

private struct DetailReply: Decodable {
    struct Result: Decodable {
        let synthetic: Bool
        let managedView: HoldReply.Protection
        let detail: CaseDetail
        let decisionId: UUID?
    }
    let ok: Bool
    let result: Result
}

struct Hold: Decodable, Identifiable {
    enum Lifecycle: String, Decodable { case active, archived, retained }
    let projectId, actionId: UUID
    let lifecycle: Lifecycle
    let revision: String
    var id: UUID { actionId }
}

@MainActor @Observable
final class HoldOverlay: PrivateOverlay {
    typealias Instant = ContinuousClock.Instant
    struct Window: Equatable {
        let id = UUID()
        let context: String
        let start: Instant
        var deadline: Instant
    }
    private(set) var window: Window?
    private var page: HoldReply.Result?
    private var previous: HoldReply.Protection?
    private var limit: Instant?
    private var inspected: DetailReply.Result?
    private(set) var inspecting = false

    func begin(_ context: String, next: Bool = false, at start: Instant = .now) -> UUID? {
        if next {
            guard visible(context, at: start) != nil, page?.nextCursor != nil else { invalidate(); return nil }
            previous = page?.managedView
            limit = window?.deadline
        } else { previous = nil; limit = nil }
        page = nil
        inspected = nil
        inspecting = false
        let timeout = start.advanced(by:.seconds(5))
        let request = Window(context:context, start:start, deadline:min(limit ?? timeout,timeout))
        window = request
        return request.id
    }

    func receive(_ data: Data, id: UUID, current: String?, check: Bool = false, sent: Instant? = nil, at now: Instant = .now) {
        guard var request = window, request.id == id, check == (page != nil) else { return }
        func valid(_ value: String) -> Bool {
            guard let n = Int64(value) else { return false }
            return n > 0 && String(n) == value
        }
        guard current == request.context, now >= request.start, now < request.deadline,
              data.count <= 8192, let reply = try? JSONDecoder().decode(HoldReply.self,from:data),
              reply.ok, reply.result.synthetic else { invalidate(); return }
        let result = reply.result, policy = result.managedView
        guard policy.contextId == current, valid(policy.generation), valid(policy.policyVersion),
              valid(policy.visibilityVersion), (1...12000).contains(policy.validForMs),
              result.cases.count <= 5, result.nextCursor == nil || result.cases.count == 5,
              Set(result.cases.map(\.id)).count == result.cases.count,
              result.cases.allSatisfy({ valid($0.revision) }) else { invalidate(); return }
        if check {
            guard let sent, sent >= request.start, sent <= now, result.cases.isEmpty,
                  page?.managedView.matches(policy) == true else { invalidate(); return }
            let end = sent.advanced(by:.milliseconds(policy.validForMs))
            guard end > now else { invalidate(); return }
            if end < request.deadline { request.deadline = end; window = request }
            return
        }
        let end = request.start.advanced(by:.milliseconds(policy.validForMs))
        request.deadline = min(limit ?? end,end)
        guard now < request.deadline, previous?.matches(policy) != false else { invalidate(); return }
        window = request
        previous = nil
        page = result
    }

    func inspect(_ row: Hold, in context: String) -> String? {
        guard !inspecting, inspected == nil,
              visible(context)?.contains(where: { $0.id == row.id && $0.projectId == row.projectId &&
                  $0.revision == row.revision }) == true else { return nil }
        inspecting = true
        return page?.managedView.generation
    }

    func receiveDetail(_ data: Data, id: UUID, row: Hold, current: String?, sent: Instant, at now: Instant = .now) {
        guard var request = window, request.id == id, inspecting else { return }
        guard visible(current,at:now) != nil, sent >= request.start, sent <= now, data.count <= 8192,
              let reply = try? JSONDecoder().decode(DetailReply.self,from:data),
              reply.ok, reply.result.synthetic else { invalidate(); return }
        let result = reply.result, item = result.detail, policy = result.managedView
        guard item.actionId == row.actionId, item.projectId == row.projectId, item.revision == row.revision,
              (item.proof != nil) == (result.decisionId != nil),
              page?.managedView.matches(policy) == true, (1...12000).contains(policy.validForMs)
            else { invalidate(); return }
        if let proof = item.proof {
            guard let n = Int64(proof.revision), n >= 0, String(n) == proof.revision else { invalidate(); return }
        }
        request.deadline = min(request.deadline,sent.advanced(by:.milliseconds(policy.validForMs)))
        guard now < request.deadline else { invalidate(); return }
        window = request
        inspecting = false
        inspected = result
    }

    func detail(_ context: String?) -> CaseDetail? {
        visible(context) == nil ? nil : inspected?.detail
    }

    func consume(_ context: String) -> UUID? {
        guard visible(context) != nil, let key = inspected?.decisionId else { return nil }
        invalidate()
        return key
    }

    func visible(_ context: String?, at now: Instant = .now) -> [Hold]? {
        guard let window, context == window.context, now >= window.start, now < window.deadline else { return nil }
        return page?.cases
    }

    func next(_ context: String?) -> UUID? {
        visible(context) == nil || inspected != nil || inspecting ? nil : page?.nextCursor
    }

    func invalidate() {
        window = nil
        limit = nil
        inspected = nil
        inspecting = false
        previous = nil
        page = nil
    }
}

struct ResolutionPanel: View {
    let m: RigState
    @State private var opened = false

    var body: some View {
        Button("Review holds",systemImage:"lock.shield") { opened = true }
            .sheet(isPresented:$opened) { HoldSheet(m:m) }
    }
}

private struct HoldSheet: View {
    let m: RigState
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @Environment(\.controlActiveState) private var activity
    @State private var overlay = HoldOverlay()
    @State private var submitting = false
    @State private var message = ""

    private var context: String? {
        guard phase == .active, activity == .key, NSApp.isActive, !m.busy, !m.legacy, !m.making,
              m.hasResolutionView, !m.context.isEmpty else { return nil }
        return m.context
    }

    var body: some View {
        let current = context, window = overlay.window
        let rows = overlay.visible(current)
        let live = rows == nil ? nil : window
        VStack(alignment:.leading,spacing:14) {
            Label("Actions awaiting reconciliation",systemImage:"lock.shield").font(.title2.bold())
            Text("Fictional team service · Visible for up to 12 seconds").foregroundStyle(.secondary)
            Divider()
            if submitting {
                ProgressView("Checking the recorded outcome…")
            } else if let detail = overlay.detail(current) {
                receipt(detail)
            } else if overlay.inspecting {
                ProgressView("Checking the independent receipt…")
            } else if let rows {
                if rows.isEmpty { Text("No holds to review.") }
                ForEach(rows) { row in
                    HStack {
                        VStack(alignment:.leading,spacing:4) {
                            Text("\(row.lifecycle.rawValue.capitalized) project · Revision \(row.revision)").font(.headline)
                            Text("Project  \(row.projectId.uuidString)\nAction   \(row.actionId.uuidString)")
                                .font(.system(.body,design:.monospaced))
                        }.accessibilityElement(children:.combine)
                        Spacer()
                        Button("Inspect") { inspect(row) }
                            .accessibilityLabel("Inspect action \(row.actionId.uuidString)")
                    }
                }
            } else if window != nil {
                ProgressView("Checking access…")
            } else {
                Text(message.isEmpty ? "References stay hidden until Rig confirms your access. If access changes, check again." : message)
                    .fixedSize(horizontal:false,vertical:true)
            }
            Spacer()
            HStack {
                if window == nil && !submitting {
                    Button("Show references") { reveal() }.disabled(current == nil)
                } else if window != nil {
                    Button("Hide") { overlay.invalidate() }
                }
                Spacer()
                if let cursor = overlay.next(current) {
                    Button("Next page") { reveal(cursor) }
                }
                Button("Close") { overlay.invalidate(); dismiss() }.keyboardShortcut(.cancelAction).disabled(submitting)
            }
        }
        .padding(24).frame(width:610,height:610,alignment:.topLeading).interactiveDismissDisabled(submitting)
        .privacySensitive().textSelection(.disabled)
        .transaction { $0.animation = nil; $0.disablesAnimations = true }
        .background(MetricGuard(overlay:overlay).allowsHitTesting(false).accessibilityHidden(true))
        .onChange(of: current) { overlay.invalidate(); message = "" }
        .onDisappear { overlay.invalidate() }
        .task(id:window) {
            guard let window else { return }
            do { try await ContinuousClock().sleep(until:window.deadline,tolerance:.zero) } catch { return }
            if overlay.window == window { overlay.invalidate() }
        }
        .task(id:live) {
            guard let window = live else { return }
            while !Task.isCancelled && window == overlay.window {
                do { try await Task.sleep(for:.seconds(1)) } catch { return }
                guard window == overlay.window, overlay.visible(context) != nil else { return }
                await request(window.context,id:window.id,fields:["check":true],check:true)
            }
        }
    }

    @ViewBuilder
    private func receipt(_ item: CaseDetail) -> some View {
        Text("Independent receipt").font(.headline)
        Text("Project  \(item.projectId.uuidString)\nTask     \(item.taskId.uuidString)\nAction   \(item.actionId.uuidString)\nRevision \(item.revision)")
            .font(.system(.body,design:.monospaced))
        if let proof = item.proof {
            let outcome = proof.outcome == .applied ? "Applied" : "Not applied"
            Text(outcome).font(.title3.bold())
            Text("Evidence \(proof.evidenceId.uuidString)\nTarget revision \(proof.revision)")
                .font(.system(.body,design:.monospaced))
            Text("Confirming records this outcome and releases the hold if no other case blocks the target. It will never send the original action again.")
            Text("Reason · Resolver reviewed the independent fixture receipt").foregroundStyle(.secondary)
            Button("Confirm \(outcome.lowercased()) and resolve",role:.destructive) { confirm() }
        } else {
            Text("The independent ledger has no final evidence. This action stays blocked.")
        }
    }

    private func inspect(_ row: Hold) {
        guard let owner = context, let id = overlay.window?.id,
              let generation = overlay.inspect(row,in:owner) else { return }
        Task {
            guard overlay.window?.id == id, overlay.visible(context) != nil else { return }
            let sent = ContinuousClock.now
            do {
                let input = ["contextId":owner,"generation":generation,"revision":row.revision,
                             "projectId":row.projectId.uuidString.lowercased(),"actionId":row.actionId.uuidString.lowercased()]
                let body = try JSONSerialization.data(withJSONObject:["operation":"team.resolutionDetail","input":input] as Record)
                let data = try await Bridge.resolutionDetail(body)
                overlay.receiveDetail(data,id:id,row:row,current:context,sent:sent)
            } catch {
                if overlay.window?.id == id { overlay.invalidate() }
            }
        }
    }

    private func confirm() {
        guard let owner = context, let decision = overlay.consume(owner) else { return }
        submitting = true
        Task {
            defer { submitting = false }
            do {
                guard owner == context else { return }
                let input: Record = ["contextId":owner,"decisionId":decision.uuidString.lowercased(),"confirm":true]
                let body = try JSONSerialization.data(withJSONObject:["operation":"team.resolve","input":input] as Record)
                try await Bridge.confirmResolution(body)
                if context == owner { message = "Resolution recorded. Refresh the list to check current holds." }
            } catch {
                if context == owner { message = "Outcome unknown. Check the current holds before deciding again." }
            }
        }
    }

    private func reveal(_ cursor: UUID? = nil) {
        message = ""
        guard !submitting, let context, cursor == overlay.next(context),
              let id = overlay.begin(context,next:cursor != nil) else { return }
        Task {
            guard overlay.window?.id == id, self.context == context else { return }
            await request(context,id:id,fields:cursor.map { ["cursor":$0.uuidString.lowercased()] } ?? [:])
        }
    }

    private func request(_ owner: String, id: UUID, fields: Record, check: Bool = false) async {
        let sent = ContinuousClock.now
        var input = fields
        input["contextId"] = owner
        do {
            let body = try JSONSerialization.data(withJSONObject:["operation":"team.resolutions","input":input] as Record)
            let data = try await Bridge.resolutions(body)
            overlay.receive(data,id:id,current:context,check:check,sent:sent)
        } catch {
            if overlay.window?.id == id { overlay.invalidate() }
        }
    }
}
