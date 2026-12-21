import SwiftUI

struct PagerTarget:Equatable {
    let port:Int
    let serviceId,incidentId,instance:String

    init?(port:String,serviceId:String,incidentId:String,instance:String = "") {
        let sensitive = #"(?i)(?:authorization|credentials?|password|passwd|passphrase|bearer|secret|(?:api|private|access)-?key|token|cookie)\b|\b(?:sk-|xox[baprs]-|akia|asia)[a-z0-9-]{8,}|[a-z0-9-]{32}"#
        guard port.utf8.count <= 5, let number = Int(port), String(number) == port, (1024...65535).contains(number),
              [serviceId,incidentId].allSatisfy({ value in
                  (1...32).contains(value.utf8.count) &&
                      value.utf8.allSatisfy { (65...90).contains($0) || (48...57).contains($0) }
              }), instance.utf8.count <= 32,
              instance.isEmpty || instance.range(of:#"^[a-z][a-z0-9-]{0,31}\z"#,options:.regularExpression) != nil,
              [serviceId,incidentId,instance].allSatisfy({ $0.range(of:sensitive,options:.regularExpression) == nil })
        else { return nil }
        self.port = number
        self.serviceId = serviceId
        self.incidentId = incidentId
        self.instance = instance
    }

    var endpoint:String { "http://127.0.0.1:\(port)/incidents/\(incidentId)" }
    var fields:Record {
        var value:Record = ["port":port,"serviceId":serviceId,"incidentId":incidentId]
        if !instance.isEmpty { value["instance"] = instance }
        return value
    }
    func matches(_ reply:Record) -> Bool {
        let target = reply.obj("target")
        return Set(target.keys) == Set(fields.keys) && metricNumber(target,"port") == port &&
            target.str("serviceId").utf8.elementsEqual(serviceId.utf8) &&
            target.str("incidentId").utf8.elementsEqual(incidentId.utf8) &&
            target.str("instance").utf8.elementsEqual(instance.utf8) &&
            reply.str("endpoint").utf8.elementsEqual(endpoint.utf8)
    }
}

// The daemon returns canonical UTC. Keep the subsecond digits out of Date
// so distinct transitions within one millisecond can never compare equal.
private struct PagerInstant:Comparable {
    let seconds,nanos:Int
    init(_ text:String) throws {
        guard (20...30).contains(text.utf8.count),
              text.range(of:#"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{0,8}[1-9])?Z\z"#,
                         options:.regularExpression) != nil else { throw BridgeError.failed }
        let body = String(text.prefix(19)) + "Z"
        let format = ISO8601DateFormatter()
        guard let date = format.date(from:body), format.string(from:date) == body,
              let whole = Int(exactly:date.timeIntervalSince1970), whole >= 0 else { throw BridgeError.failed }
        seconds = whole
        let digits = text.dropFirst(20).dropLast()
        guard let fraction = Int(String(digits) + String(repeating:"0",count:9 - digits.count)),
              whole > 0 || fraction > 0 else { throw BridgeError.failed }
        nanos = fraction
    }
    static func < (left:Self,right:Self) -> Bool {
        (left.seconds,left.nanos) < (right.seconds,right.nanos)
    }
    func by(_ milliseconds:Int) -> Bool {
        (seconds,nanos) <= (milliseconds/1000,(milliseconds%1000)*1_000_000)
    }
}

private let pagerStates = ["triggered","acknowledged","resolved"]

fileprivate struct PagerBaseline:Equatable {
    let firstReportedAt,reportedAt,reportedStatus:String
    let receivedAt:Int
    init(_ row:Record) throws {
        firstReportedAt = row.str("firstReportedAt")
        reportedAt = row.str("reportedAt")
        reportedStatus = row.str("reportedStatus")
        let first = try PagerInstant(firstReportedAt), latest = try PagerInstant(reportedAt)
        guard let received = metricNumber(row,"receivedAt"), latest.by(received) else { throw BridgeError.failed }
        receivedAt = received
        guard first <= latest, pagerStates.contains(reportedStatus),
              first != latest || reportedStatus == "triggered" else { throw BridgeError.failed }
    }
}

private let pagerEnvelope:Set<String> = ["version","basis","target","endpoint","expiresAt",
                                        "firstReportedAt","reportedAt","reportedStatus","receivedAt"]
struct PagerReview {
    let target:PagerTarget
    let token,basis:String
    let expiresAt:Int
    fileprivate let baseline:PagerBaseline

    init(_ reply:Record,target:PagerTarget,basis:String,now:Int) throws {
        let retained = try PagerBaseline(reply)
        guard Set(reply.keys) == pagerEnvelope.union(["pagerToken"]),
              metricNumber(reply,"version") == 1, metricDigest(basis), reply.str("basis") == basis,
              target.matches(reply), teamUUID(reply.str("pagerToken")),
              let end = metricNumber(reply,"expiresAt"), retained.receivedAt <= now, now < end, end - now <= 60_000
        else { throw BridgeError.failed }
        self.target = target
        self.basis = basis
        baseline = retained
        token = reply.str("pagerToken")
        expiresAt = end
    }
    func readFields(now:Int) -> Record? {
        guard baseline.receivedAt <= now, now < expiresAt, expiresAt - now <= 60_000 else { return nil }
        return ["basis":basis,"pagerToken":token]
    }
    func matches(_ snapshot:IncidentInvestigationSnapshot, history:[Record] = []) -> Bool {
        let pages = snapshot.timeline.filter { $0.kind == "pager" }
        guard snapshot.basis == basis, expiresAt <= (snapshot.validUntil ?? Int.max),
              pages.first?.reportedAt == baseline.reportedAt, pages.last?.reportedAt == baseline.firstReportedAt,
              pages.map(\.receivedAt).max() == baseline.receivedAt else { return false }
        var prior:PagerInstant?
        for page in pages {
            guard !page.conflict, page.state == (prior == nil ? .latest : .superseded),
                  page.freshness == "recent" || page.freshness == "historical",
                  let at = page.reportedAt, let time = try? PagerInstant(at), time.by(page.receivedAt)
            else { return false }
            if let prior, time >= prior { return false }
            prior = time
        }
        // History is receipt-ordered and capped. Check any retained endpoint
        // transitions by identity, without assuming the newest arrival is latest.
        return history.allSatisfy { row in
            let at = row.str("reportedAt"), transition = row.str("transition")
            guard pages.contains(where:{ $0.reportedAt == at && $0.fileIds.contains(row.str("fileId")) })
            else { return false }
            return (at != baseline.firstReportedAt || transition == "incident.triggered") &&
                (at != baseline.reportedAt || transition == "incident." + baseline.reportedStatus)
        }
    }
}

struct PagerReading {
    let status:String
    let providerStatus,changedAt,updatedAt:String?
    let observedAt:Int?

    init(_ reply:Record,review:PagerReview,now:Int) throws {
        let row = reply.obj("observation")
        let common:Set<String> = ["version","origin","firstReportedAt","reportedAt","reportedStatus","receivedAt",
                                  "acknowledgementAllowed","resolutionAllowed","retryAllowed","effects","status","reason"]
        guard review.readFields(now:now) != nil, Set(reply.keys) == pagerEnvelope.union(["observation"]),
              metricNumber(reply,"version") == 1, reply.str("basis") == review.basis,
              metricNumber(reply,"expiresAt") == review.expiresAt, review.target.matches(reply),
              try PagerBaseline(reply) == review.baseline, try PagerBaseline(row) == review.baseline,
              metricNumber(row,"version") == 1, row.str("origin") == "supplied_relay",
              (1...256).contains(row.str("reason").utf8.count), (row["effects"] as? [Any])?.isEmpty == true,
              ["acknowledgementAllowed","resolutionAllowed","retryAllowed"].allSatisfy({ key in
                  guard let value = row[key] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() else { return false }
                  return !value.boolValue
              }) else { throw BridgeError.failed }
        status = row.str("status")
        if status == "unknown" {
            guard Set(row.keys) == common else { throw BridgeError.failed }
            observedAt = nil
            providerStatus = nil
            changedAt = nil
            updatedAt = nil
            return
        }
        let transition = try PagerInstant(row.str("changedAt"))
        let retained = try PagerInstant(review.baseline.reportedAt)
        let first = try PagerInstant(review.baseline.firstReportedAt)
        let provider = row.str("providerStatus")
        var fields = common.union(["observedAt","providerStatus","changedAt"])
        if row["updatedAt"] != nil { fields.insert("updatedAt") }
        guard Set(row.keys) == fields, pagerStates.contains(provider), first <= transition,
              let observed = metricNumber(row,"observedAt"), observed >= review.baseline.receivedAt,
              observed <= now, now - observed <= 60_000, transition.by(observed) else { throw BridgeError.failed }
        if row["updatedAt"] != nil {
            let updated = try PagerInstant(row.str("updatedAt"))
            guard updated >= transition, updated.by(observed) else { throw BridgeError.failed }
        }
        let comparison = transition < retained ? "older" : transition > retained ? "newer" :
            provider == review.baseline.reportedStatus ? "reported_match" : "conflict"
        guard status == comparison else { throw BridgeError.failed }
        observedAt = observed
        providerStatus = provider
        changedAt = row.str("changedAt")
        updatedAt = row["updatedAt"] as? String
    }

    var guidance:String {
        switch status {
        case "older": "The retained transition is later. Keep the newer saved report in view."
        case "newer": "The relay reports a later transition. Check for missing incident events."
        case "conflict": "The two states disagree at the same instant. Compare the original reports."
        case "reported_match": "The state and transition time match the saved report."
        default: "Current state unknown. Obtain a fresh observation after the retained receipts."
        }
    }
}

// Only the reviewed destination and sanitized baseline survive consumption.
// A clock adjustment, app switch or window teardown invalidates the session.
private struct PagerWindow:Equatable {
    let target:PagerTarget
    let retained:PagerBaseline
    let began,expiresAt:Int
    let deadline:ContinuousClock.Instant
    init(_ review:PagerReview,now:Int) {
        target = review.target
        retained = review.baseline
        began = now
        expiresAt = review.expiresAt
        deadline = ContinuousClock.now.advanced(by:.milliseconds(review.expiresAt - now))
    }
    var current:Bool { (began..<expiresAt).contains(metricTime()) && ContinuousClock.now < deadline }
}

@MainActor @Observable
private final class PagerSession:PrivateOverlay {
    var scope:IncidentReadScope?
    var port = ""
    var service = ""
    var incident = ""
    var instance = ""
    var review:PagerReview?
    var window:PagerWindow?
    var reading:PagerReading?
    var pending:Task<Void,Never>?
    var generation = UUID()
    var confirmed = false
    var note = ""

    var target:PagerTarget? { PagerTarget(port:port,serviceId:service,incidentId:incident,instance:instance) }
    func invalidate() {
        generation = UUID()
        pending?.cancel()
        pending = nil
        scope = nil
        port = ""
        service = ""
        incident = ""
        instance = ""
        window = nil
        review = nil
        reading = nil
        confirmed = false
        note = ""
    }
}

struct PagerRead:View {
    let model:RigState
    let snapshot:IncidentInvestigationSnapshot
    @Binding var selection:IncidentReadKind
    @Environment(\.scenePhase) private var phase
    @Environment(\.controlActiveState) private var activity
    @Environment(\.isEnabled) private var enabled
    @State private var state = PagerSession()

    private var scope:IncidentReadScope? {
        guard enabled, phase == .active, activity == .key, model.guide.foreground,
              model.work.str("reference").hasPrefix("PD-") else { return nil }
        return IncidentReadScope(model,snapshot,kind:.pager)
    }
    private func matches(_ review:PagerReview) -> Bool {
        let history = model.checkpoint.obj("incoming").obj("providerHistory").rows("observations")
        return review.matches(snapshot,history:history)
    }

    private func start(_ permission:PagerReview? = nil) {
        guard selection == .pager, let pinned = scope, pinned == state.scope, state.pending == nil,
              state.reading == nil, let target = state.target else { return }
        let fields:Record
        if let permission {
            guard state.confirmed, state.review?.token == permission.token, state.window?.current == true,
                  permission.target == target, permission.basis == pinned.basis, matches(permission),
                  let request = permission.readFields(now:metricTime()) else { state.invalidate(); return }
            fields = request
        } else {
            guard state.window == nil, state.review == nil else { return }
            fields = ["basis":pinned.basis,"target":target.fields]
        }
        state.confirmed = false
        state.review = nil
        let generation = UUID()
        state.generation = generation
        state.pending = Task { @MainActor in
            @MainActor func current() -> Bool {
                !Task.isCancelled && state.generation == generation && scope == pinned && state.scope == pinned &&
                    selection == .pager && state.target == target && state.window?.current != false &&
                    (permission.map { matches($0) } ?? true)
            }
            defer {
                if state.generation == generation {
                    state.pending = nil
                    if !current() { state.invalidate() }
                }
            }
            guard current() else { return }
            do {
                if let permission {
                    let reply = try await model.rpc("incident.pagerRead",fields,scoped:true)
                    guard current() else { return }
                    state.reading = try PagerReading(reply,review:permission,now:metricTime())
                } else {
                    let reply = try await model.rpc("incident.pagerReview",fields,scoped:true)
                    guard current() else { return }
                    let now = metricTime()
                    let review = try PagerReview(reply,target:target,basis:pinned.basis,now:now)
                    guard matches(review) else { throw BridgeError.failed }
                    state.window = PagerWindow(review,now:now)
                    state.review = review
                }
            } catch {
                guard current() else { return }
                state.invalidate()
                state.note = connectorPauseMessage(error) ?? (permission == nil ?
                    "Check the enrolled relay and original PagerDuty trigger. Refresh the incident before another review." :
                    "The GET may have reached the relay. No comparison is available. Review again for another read.")
            }
        }
    }

    var body:some View {
        let active = scope
        VStack(alignment:.leading,spacing:8) {
            if let active {
                Divider()
                DisclosureGroup("Compare PagerDuty incident status",isExpanded:Binding(
                    get:{ selection == .pager && state.scope == active },
                    set:{ open in
                        state.invalidate()
                        if open, scope == active {
                            selection = .pager
                            state.scope = active
                        }
                    })) {
                    if selection == .pager, state.scope == active { controls.padding(.top,6) }
                }
                if !state.note.isEmpty {
                    Text(verbatim:state.note).font(.callout).foregroundStyle(.secondary)
                        .accessibilityAddTraits(.updatesFrequently)
                }
            }
        }
        .privacySensitive()
        .transaction { $0.animation = nil; $0.disablesAnimations = true }
        .background(MetricGuard(overlay:state).allowsHitTesting(false).accessibilityHidden(true))
        .onChange(of:active) { state.invalidate() }
        .onChange(of:selection) { _,kind in if kind != .pager { state.invalidate() } }
        .onDisappear { state.invalidate() }
        .task(id:state.window) {
            guard let window = state.window else { return }
            do { try await ContinuousClock().sleep(until:window.deadline,tolerance:.zero) } catch { return }
            if !Task.isCancelled, state.window == window {
                state.invalidate()
                state.note = "The comparison expired. Review the destination again for a new read."
            }
        }
    }

    private var controls:some View {
        @Bindable var edit = state
        return VStack(alignment:.leading,spacing:10) {
            if state.pending != nil {
                ProgressView(state.window == nil ? "Checking the enrollment locally…" : "Reading this incident once…")
                    .controlSize(.small)
            } else if let window = state.window, window.current {
                destination(window)
                if let review = state.review {
                    Text("This GET sends the incident ID to the local relay, which may log it. A paired relay receives its session authorization. No saved reports or automatic retry. The observation stays in this view, outside chat and saved evidence.")
                    Toggle("I control this approved local test relay and authorize one GET.",isOn:$edit.confirmed)
                        .accessibilityIdentifier("rig.incident.pager.confirm")
                    Button("Read incident status once") { start(review) }
                        .buttonStyle(.borderedProminent).disabled(!state.confirmed)
                        .accessibilityIdentifier("rig.incident.pager.read")
                } else if let reading = state.reading {
                    comparison(reading)
                }
                Text("Read only. Rig cannot acknowledge or resolve the incident. Impact and recovery remain unverified.")
                    .foregroundStyle(.secondary)
            } else if state.window == nil {
                editor
            }
            Button(state.pending == nil ? "Clear and close" : "Cancel and clear") { state.invalidate() }
                .accessibilityIdentifier("rig.incident.pager.clear")
        }.font(.callout).frame(maxWidth:.infinity,alignment:.leading)
    }

    private var editor:some View {
        @Bindable var edit = state
        return VStack(alignment:.leading,spacing:8) {
            Text("Use the port and optional instance from the original feed enrollment. Enter exact PagerDuty IDs using uppercase letters and digits. Leave out the Rig reference, URLs and credentials.")
                .foregroundStyle(.secondary)
            LabeledContent("Relay port") {
                TextField("1024–65535 on 127.0.0.1",text:$edit.port)
                    .accessibilityIdentifier("rig.incident.pager.port")
            }
            LabeledContent("Service ID") {
                TextField("Original service",text:$edit.service).accessibilityIdentifier("rig.incident.pager.service")
            }
            LabeledContent("Incident ID") {
                TextField("Original incident",text:$edit.incident).accessibilityIdentifier("rig.incident.pager.incident")
            }
            LabeledContent("Instance") {
                TextField("Optional enrollment label",text:$edit.instance).accessibilityIdentifier("rig.incident.pager.instance")
            }
            Button("Review local GET") { start() }
                .disabled(state.target == nil).accessibilityIdentifier("rig.incident.pager.review")
        }.autocorrectionDisabled()
    }

    private func destination(_ window:PagerWindow) -> some View {
        let target = window.target, saved = window.retained
        return VStack(alignment:.leading,spacing:5) {
            Text(verbatim:"GET " + target.endpoint).font(.callout.monospaced()).fixedSize(horizontal:false,vertical:true)
            Text(verbatim:"Service " + target.serviceId + (target.instance.isEmpty ? " · No instance" : " · Instance " + target.instance))
            Text(verbatim:"First trigger · " + saved.firstReportedAt)
            Text(verbatim:"Retained · " + saved.reportedStatus + " · " + saved.reportedAt).bold()
            Text(verbatim:"Received by " + metricUTC(saved.receivedAt) + " · Clears at " + metricUTC(window.expiresAt))
                .font(.caption).foregroundStyle(.secondary)
        }.monospacedDigit()
    }

    private func comparison(_ result:PagerReading) -> some View {
        VStack(alignment:.leading,spacing:5) {
            if let status = result.providerStatus, let changed = result.changedAt, let observed = result.observedAt {
                Text(verbatim:"Relay · " + status + " · " + changed).bold()
                if let updated = result.updatedAt { Text(verbatim:"Updated · " + updated).font(.caption) }
                Text(verbatim:"Relay observation · " + metricUTC(observed)).font(.caption).foregroundStyle(.secondary)
            }
            Text(verbatim:result.guidance).foregroundStyle(result.status == "conflict" ? Color.orange : Color.primary)
        }.monospacedDigit()
    }
}
