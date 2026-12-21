import AppKit
import SwiftUI

// Only the daemon can contact a relay. Reconstruct the exact GET here so
// the operator never approves a destination supplied by an unrelated reply.
struct PrometheusTarget: Equatable {
    let port, rangeSeconds: Int
    let metric: String
    let labels: [String:String]
    static let optionalLabels = ["job","instance","region","namespace","cluster"]

    init?(port:String, metric:String, rangeSeconds:Int, labels:[String:String]) {
        guard port.utf8.count <= 5, let number = Int(port), String(number) == port,
              (1024...65535).contains(number), [300,900,1800,3600].contains(rangeSeconds),
              Self.identifier(metric), !metric.hasPrefix("__"),
              metric.range(of:#"^[A-Za-z_][A-Za-z0-9_:]{0,95}\z"#,options:.regularExpression) != nil,
              labels["service"] != nil, labels["environment"] != nil,
              Set(labels.keys).isSubset(of:Set(["service","environment"] + Self.optionalLabels)) else { return nil }
        for (key,value) in labels {
            guard Self.identifier(value) else { return nil }
            let pieces = value.components(separatedBy:":")
            guard !pieces[0].contains(".."), !pieces[0].hasSuffix("."),
                  pieces[0].range(of:#"^[A-Za-z0-9][A-Za-z0-9._-]{0,89}\z"#,options:.regularExpression) != nil
            else { return nil }
            if pieces.count > 1 {
                guard key == "instance", pieces.count == 2, let suffix = Int(pieces[1]),
                      (1...65535).contains(suffix), String(suffix) == pieces[1] else { return nil }
            }
        }
        self.port = number
        self.metric = metric
        self.labels = labels
        self.rangeSeconds = rangeSeconds
    }

    // Reject obvious credential fields before local review. The daemon
    // independently checks the selector and enforces its own disclosure rules.
    private static func identifier(_ value:String) -> Bool {
        guard (1...96).contains(value.utf8.count) else { return false }
        let blocked = #"(?i)^(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|glpat-|akia|asia[a-z0-9]{16})|(?:authorization|credentials?|password|passwd|passphrase|bearer|secret|(?:api|private|access)[_-]?key|token|cookie)(?:[_.:-]|\z)|[a-z0-9]{32}"#
        return value.range(of:blocked,options:.regularExpression) == nil
    }

    var fields:Record { ["port":port,"metric":metric,"rangeSeconds":rangeSeconds,"labels":labels] }
    var expression:String {
        let selected = labels.keys.sorted().map { $0 + "=\"" + labels[$0,default:""] + "\"" }
        return "{__name__=\"\(metric)\"," + selected.joined(separator:",") + "}[\(rangeSeconds)s]"
    }
    func endpoint(to:Int) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn:"-._~"))
        let selector = expression.addingPercentEncoding(withAllowedCharacters:allowed) ?? ""
        return "http://127.0.0.1:\(port)/api/v1/query?query=\(selector)&time=\(to/1000)"
    }
}

private let queryKeys:Set<String> = ["version","target","from","to","expression","endpoint"]
private func metricNumber(_ row:Record, _ key:String) -> Int? {
    guard let raw = row[key] as? NSNumber, CFGetTypeID(raw) != CFBooleanGetTypeID(),
          let value = row[key] as? Int, (0...253402300799999).contains(value) else { return nil }
    return value
}
private func metricDigest(_ value:String) -> Bool {
    value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
}

struct PrometheusReview {
    let target:PrometheusTarget
    let token, basis:String
    let from, to, expiresAt:Int

    init(_ reply:Record, target:PrometheusTarget, basis:String, now:Int) throws {
        guard Set(reply.keys) == queryKeys.union(["metricToken","basis","expiresAt"]),
              metricDigest(basis), reply.str("basis") == basis, teamUUID(reply.str("metricToken")),
              let start = metricNumber(reply,"from"), let end = metricNumber(reply,"to"),
              let expires = metricNumber(reply,"expiresAt"), end % 1000 == 0,
              end - start == target.rangeSeconds * 1000, end <= now, now < expires,
              expires <= end + 60_000 else { throw BridgeError.failed }
        self.target = target
        self.basis = basis
        token = reply.str("metricToken")
        from = start
        to = end
        expiresAt = expires
        guard matches(reply) else { throw BridgeError.failed }
    }

    func matches(_ query:Record) -> Bool {
        let sent = query.obj("target")
        guard let labels = sent["labels"] as? [String:String], labels.count == target.labels.count,
              labels.allSatisfy({ key,value in target.labels[key]?.utf8.elementsEqual(value.utf8) == true })
        else { return false }
        return metricNumber(query,"version") == 1 && metricNumber(query,"from") == from &&
            metricNumber(query,"to") == to && Set(sent.keys) == Set(target.fields.keys) &&
            metricNumber(sent,"port") == target.port && metricNumber(sent,"rangeSeconds") == target.rangeSeconds &&
            sent.str("metric").utf8.elementsEqual(target.metric.utf8) &&
            query.str("expression").utf8.elementsEqual(target.expression.utf8) &&
            query.str("endpoint").utf8.elementsEqual(target.endpoint(to:to).utf8)
    }

    func readFields(now:Int) -> Record? {
        guard to <= now, now < expiresAt else { return nil }
        return ["basis":basis,"metricToken":token]
    }
}

struct PrometheusReading {
    struct Point:Identifiable {
        let at:Int
        let value:String
        var id:Int { at }
    }
    let observedAt, omitted:Int
    let status, reason, stamp:String
    let gaps:[String]
    let points:[Point]

    init(_ reply:Record, review:PrometheusReview, now:Int) throws {
        let query = reply.obj("query"), reading = reply.obj("reading")
        guard Set(reply.keys) == ["version","basis","expiresAt","query","reading"],
              metricNumber(reply,"version") == 1, reply.str("basis") == review.basis,
              metricNumber(reply,"expiresAt") == review.expiresAt, now < review.expiresAt,
              Set(query.keys) == queryKeys, review.matches(query),
              Set(reading.keys) == ["version","observedAt","status","reason","points","gaps","omitted","stamp"],
              metricNumber(reading,"version") == 1, metricDigest(reading.str("stamp")),
              let observed = metricNumber(reading,"observedAt"), review.to <= observed,
              observed <= now, let missing = metricNumber(reading,"omitted"),
              let rows = reading["points"] as? [Record], rows.count <= 24, rows.count + missing <= 1024,
              missing == 0 || rows.count == 24,
              let notes = reading["gaps"] as? [String], notes.count <= 5,
              (notes + [reading.str("reason")]).allSatisfy({ message in
                  (1...256).contains(message.utf8.count) && message.utf8.allSatisfy { (32...126).contains($0) }
              }) else { throw BridgeError.failed }
        observedAt = observed
        omitted = missing
        status = reading.str("status")
        reason = reading.str("reason")
        stamp = reading.str("stamp")
        gaps = notes
        var checked = [Point](), previous = review.from
        for row in rows {
            let value = row.str("value")
            guard Set(row.keys) == ["at","value"], let at = metricNumber(row,"at"),
                  previous < at, at <= review.to, (1...64).contains(value.utf8.count),
                  value.range(of:#"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?\z"#,
                              options:.regularExpression) != nil, Double(value)?.isFinite == true
            else { throw BridgeError.failed }
            checked.append(Point(at:at,value:value))
            previous = at
        }
        // Keep the original strings. Never infer rates, units or health.
        switch status {
        case "reported":
            let times = [review.from] + checked.map(\.at) + [review.to]
            guard checked.count >= 2, missing == 0, notes.isEmpty,
                  zip(times,times.dropFirst()).allSatisfy({ pair in pair.1 - pair.0 <= 120_000 }) else { throw BridgeError.failed }
        case "limited": guard !checked.isEmpty, !notes.isEmpty else { throw BridgeError.failed }
        case "unknown": guard checked.isEmpty, missing == 0, notes.isEmpty else { throw BridgeError.failed }
        default: throw BridgeError.failed
        }
        points = checked
    }
}

private struct MetricScope: Equatable {
    let evidence:IncidentEvidenceScope
    let basis, tab:String
    let voiceGenerations:[UUID]

    @MainActor init?(_ model:RigState, _ snapshot:IncidentInvestigationSnapshot) {
        let voices = [model.voice,model.workVoice,model.guide.voice]
        guard model.capabilities.contains("incidentMetrics.v1"), let pinned = IncidentEvidenceScope(model),
              !model.busy, !model.inference, !model.legacy, !model.making, model.body.isEmpty, model.proposed.isEmpty,
              model.taskTab == "overview" || model.taskTab == "checkpoint",
              voices.allSatisfy({ $0.idle && !$0.conversing && !$0.microphoneOn }),
              model.checkpoint.rows("sessions").contains(where:{
                  $0.str("sessionId") == pinned.session && $0["incomingAssignment"] as? Bool == true
              }), snapshot.status != .unavailable, !snapshot.isExpired(),
              model.checkpoint.obj("incoming").obj("investigation").str("basis") == snapshot.basis
        else { return nil }
        evidence = pinned
        tab = model.taskTab
        basis = snapshot.basis
        voiceGenerations = voices.map(\.generation)
    }
}

private struct MetricWindow: Equatable {
    let target:PrometheusTarget
    let from, to, expiresAt:Int
    let deadline:ContinuousClock.Instant

    init(_ review:PrometheusReview) {
        target = review.target
        from = review.from
        to = review.to
        expiresAt = review.expiresAt
        deadline = ContinuousClock.now.advanced(by:.milliseconds(max(0,expiresAt - metricTime())))
    }
    var current:Bool { (to..<expiresAt).contains(metricTime()) && ContinuousClock.now < deadline }
}

private func metricTime() -> Int { Int(Date.now.timeIntervalSince1970 * 1000) }
private func metricUTC(_ milliseconds:Int) -> String {
    Date(timeIntervalSince1970:Double(milliseconds)/1000).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds:true))
}

@MainActor @Observable
private final class MetricSession: PrivateOverlay {
    var scope:MetricScope?
    var port = ""
    var metric = ""
    var labels:[String:String] = [:]
    var rangeSeconds = 300
    var window:MetricWindow?
    var review:PrometheusReview?
    var reading:PrometheusReading?
    var confirmed = false
    var pending:Task<Void,Never>?
    var generation = UUID()
    var note = ""

    var target:PrometheusTarget? {
        PrometheusTarget(port:port,metric:metric,rangeSeconds:rangeSeconds,labels:labels.filter { !$0.value.isEmpty })
    }
    func invalidate() {
        generation = UUID()
        pending?.cancel()
        pending = nil
        scope = nil
        port = ""
        metric = ""
        labels = [:]
        rangeSeconds = 300
        window = nil
        review = nil
        reading = nil
        confirmed = false
        note = ""
    }
}

struct PrometheusRead: View {
    let model:RigState
    let snapshot:IncidentInvestigationSnapshot
    @Environment(\.scenePhase) private var phase
    @Environment(\.controlActiveState) private var activity
    @State private var state = MetricSession()

    private var scope:MetricScope? {
        guard phase == .active, activity == .key, model.guide.foreground else { return nil }
        return MetricScope(model,snapshot)
    }

    private func start(_ permission:PrometheusReview? = nil) {
        guard let pinned = scope, pinned == state.scope, state.pending == nil, state.reading == nil,
              let target = state.target else { return }
        let fields:Record
        if let permission {
            guard state.confirmed, state.review?.token == permission.token, permission.basis == pinned.basis,
                  permission.target == target, state.window?.current == true,
                  let request = permission.readFields(now:metricTime()) else { return }
            fields = request
        } else {
            guard state.window == nil, state.review == nil else { return }
            fields = ["basis":pinned.basis,"target":target.fields]
        }
        // Consume the local approval before starting I/O, even on cancellation.
        state.review = nil
        state.confirmed = false
        state.note = ""
        let id = UUID()
        state.generation = id
        state.pending = Task { @MainActor in
            @MainActor func current() -> Bool {
                !Task.isCancelled && state.generation == id && scope == pinned && state.scope == pinned &&
                    state.target == target && state.window?.current != false
            }
            defer {
                if state.generation == id {
                    state.pending = nil
                    if !current() { state.invalidate() }
                }
            }
            guard current() else { return }
            let started = metricTime()
            do {
                if let permission {
                    let reply = try await model.rpc("incident.metricRead",fields,scoped:true)
                    guard current() else { return }
                    let result = try PrometheusReading(reply,review:permission,now:metricTime())
                    guard result.observedAt >= started else { throw BridgeError.failed }
                    state.reading = result
                } else {
                    let reply = try await model.rpc("incident.metricReview",fields,scoped:true)
                    guard current() else { return }
                    let review = try PrometheusReview(reply,target:target,basis:pinned.basis,now:metricTime())
                    guard review.to >= started / 1000 * 1000 else { throw BridgeError.failed }
                    state.window = MetricWindow(review)
                    state.review = review
                }
            } catch {
                guard current() else { return }
                state.invalidate()
                state.note = permission == nil ? "The request could not be verified. Check the selector and refresh incident evidence." :
                    "No verified response. The relay may have received the GET. Review again for another read."
            }
        }
    }

    var body:some View {
        let active = scope
        VStack(alignment:.leading,spacing:8) {
            if let active {
                Divider()
                DisclosureGroup("Check one Prometheus series",isExpanded:Binding(
                    get:{ state.scope == active },
                    set:{ open in
                        state.invalidate()
                        if open, scope == active { state.scope = active }
                    })) {
                    if state.scope == active { controls.padding(.top,6) }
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
        .onDisappear { state.invalidate() }
        .task(id:state.window) {
            guard let window = state.window else { return }
            do { try await ContinuousClock().sleep(until:window.deadline,tolerance:.zero) }
            catch { return }
            if !Task.isCancelled, state.window == window {
                state.invalidate()
                state.note = "The metric window expired. Review a new window to read again."
            }
        }
    }

    private var controls:some View {
        @Bindable var edit = state
        return VStack(alignment:.leading,spacing:10) {
            if state.pending != nil {
                ProgressView(state.window == nil ? "Checking the selector locally…" : "Reading the approved series once…")
                    .controlSize(.small)
            } else if let window = state.window, window.current {
                Text(verbatim:window.target.expression).font(.callout.monospaced())
                Text(verbatim:"After \(metricUTC(window.from)) through \(metricUTC(window.to))")
                    .font(.caption.monospacedDigit())
                Text(verbatim:"GET " + window.target.endpoint(to:window.to))
                    .font(.caption.monospaced()).fixedSize(horizontal:false,vertical:true)
                Text(verbatim:"Clears at " + metricUTC(window.expiresAt)).font(.caption).foregroundStyle(.secondary)
                if let review = state.review {
                    Text("The loopback relay receives the selector and time and may log them. Rig sends no saved reports or credentials. The response stays in this view, outside saved evidence and chat.")
                    Toggle("I control this approved local test relay and authorize one GET.",isOn:$edit.confirmed)
                        .accessibilityIdentifier("rig.incident.metric.confirm")
                    Button("Read this series once") { start(review) }
                        .buttonStyle(.borderedProminent).disabled(!state.confirmed)
                        .accessibilityIdentifier("rig.incident.metric.read")
                } else if let reading = state.reading {
                    samples(reading)
                }
            } else if state.window == nil {
                editor
            }
            Button(state.pending == nil ? "Clear and close" : "Cancel and clear") { state.invalidate() }
                .accessibilityIdentifier("rig.incident.metric.clear")
        }.frame(maxWidth:.infinity,alignment:.leading)
    }

    private var editor:some View {
        @Bindable var edit = state
        return VStack(alignment:.leading,spacing:8) {
            Text("Type an exact metric and every label for one series on your local test relay. Never enter URLs, tokens or credentials. Review checks your selection locally.")
                .foregroundStyle(.secondary).font(.callout)
            LabeledContent("Relay port") {
                TextField("1024–65535 on 127.0.0.1",text:$edit.port).accessibilityLabel("Local Prometheus relay port")
            }
            LabeledContent("Metric") { TextField("Exact metric name",text:$edit.metric) }
            ForEach(["service","environment"] + PrometheusTarget.optionalLabels,id:\.self) { key in
                LabeledContent(key) {
                    TextField(PrometheusTarget.optionalLabels.contains(key) ? "Optional" : "Required",
                              text:Binding(get:{ state.labels[key] ?? "" },set:{ state.labels[key] = $0 }))
                        .accessibilityLabel(Text(verbatim:"Exact \(key) label"))
                }
            }
            Picker("Range",selection:$edit.rangeSeconds) {
                ForEach([300,900,1800,3600],id:\.self) { seconds in Text("\(seconds/60) minutes").tag(seconds) }
            }.pickerStyle(.segmented)
            Button("Review exact GET") { start() }
                .disabled(state.target == nil).accessibilityIdentifier("rig.incident.metric.review")
        }.autocorrectionDisabled().accessibilityIdentifier("rig.incident.metric.target")
    }

    private func samples(_ result:PrometheusReading) -> some View {
        VStack(alignment:.leading,spacing:6) {
            Label(result.status == "unknown" ? "Reading unavailable" :
                    result.status == "limited" ? "Limited relay samples" : "Relay samples",
                  systemImage:"exclamationmark.shield").font(.headline)
            Text(verbatim:result.reason)
            Text(verbatim:"Observed " + metricUTC(result.observedAt)).font(.caption.monospacedDigit())
            ForEach(result.gaps.indices,id:\.self) { i in
                Text(verbatim:result.gaps[i]).foregroundStyle(.orange)
            }
            if result.omitted > 0 { Text("\(result.omitted) earlier samples omitted.").foregroundStyle(.secondary) }
            ForEach(result.points) { point in
                HStack(alignment:.firstTextBaseline) {
                    Text(verbatim:metricUTC(point.at)).foregroundStyle(.secondary)
                    Spacer()
                    Text(verbatim:point.value)
                }.font(.caption.monospaced()).accessibilityElement(children:.combine)
            }
        }.accessibilityIdentifier("rig.incident.metric.samples")
    }
}
