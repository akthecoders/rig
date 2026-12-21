import AppKit
import SwiftUI

// Only the daemon can contact a relay. Reconstruct the exact GET here so
// the operator never approves a destination supplied by an unrelated reply.
protocol IncidentSeriesTarget: Equatable, Sendable {
    static var logs: Bool { get }
    var port: Int { get }
    var rangeSeconds: Int { get }
    var labels: [String:String] { get }
    var fields: Record { get }
    var expression: String { get }
    func endpoint(to:Int) -> String
    init?(port:String, selector:String, rangeSeconds:Int, labels:[String:String])
}

struct PrometheusTarget: IncidentSeriesTarget {
    static let logs = false
    let port, rangeSeconds: Int
    let metric: String
    let labels: [String:String]
    static let optionalLabels = ["job","instance","region","namespace","cluster"]

    init?(port:String, selector:String, rangeSeconds:Int, labels:[String:String]) {
        self.init(port:port,metric:selector,rangeSeconds:rangeSeconds,labels:labels)
    }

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

struct LokiTarget: IncidentSeriesTarget {
    static let logs = true
    static let categories = ["error","timeout","restart","rejected"]
    let port, rangeSeconds: Int
    let category: String
    let labels: [String:String]

    init?(port:String, selector:String, rangeSeconds:Int, labels:[String:String]) {
        self.init(port:port,category:selector,rangeSeconds:rangeSeconds,labels:labels)
    }
    init?(port:String, category:String, rangeSeconds:Int, labels:[String:String]) {
        guard Self.categories.contains(where:{ $0.utf8.elementsEqual(category.utf8) }),
              let checked = PrometheusTarget(port:port,metric:"log_count",rangeSeconds:rangeSeconds,labels:labels)
        else { return nil }
        self.port = checked.port
        self.rangeSeconds = rangeSeconds
        self.labels = labels
        self.category = category
    }
    var fields:Record { ["port":port,"category":category,"rangeSeconds":rangeSeconds,"labels":labels] }
    var expression:String {
        let selected = labels.keys.sorted().map { $0 + "=\"" + labels[$0,default:""] + "\"" }
        return "count_over_time({" + selected.joined(separator:",") + "} |= \"\(category)\" [\(rangeSeconds)s])"
    }
    func endpoint(to:Int) -> String {
        // encodeURIComponent preserves parentheses. Append the nanoseconds
        // as digits so the reviewed instant never passes through a Double.
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn:"-._~()"))
        let selector = expression.addingPercentEncoding(withAllowedCharacters:allowed) ?? ""
        return "http://127.0.0.1:\(port)/loki/api/v1/query?query=\(selector)&time=\(to)000000"
    }
}

private let queryKeys:Set<String> = ["version","target","from","to","expression","endpoint"]
func metricNumber(_ row:Record, _ key:String) -> Int? {
    guard let raw = row[key] as? NSNumber, CFGetTypeID(raw) != CFBooleanGetTypeID(),
          let value = row[key] as? Int, (0...253402300799999).contains(value) else { return nil }
    return value
}
func metricDigest(_ value:String) -> Bool {
    value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
}

typealias PrometheusReview = IncidentSeriesReview<PrometheusTarget>
typealias LokiReview = IncidentSeriesReview<LokiTarget>

struct IncidentSeriesReview<Target: IncidentSeriesTarget> {
    let target:Target
    let token, basis:String
    let from, to, expiresAt:Int
    let compareWindows:Bool
    private static var tokenKey:String { Target.logs ? "logToken" : "metricToken" }
    private static func keys(_ compare:Bool) -> Set<String> {
        compare ? queryKeys.union(["compareWindows"]) : queryKeys
    }

    init(_ reply:Record, target:Target, basis:String, now:Int, compareWindows:Bool = false) throws {
        guard !Target.logs || !compareWindows,
              Set(reply.keys) == Self.keys(compareWindows).union([Self.tokenKey,"basis","expiresAt"]),
              metricDigest(basis), reply.str("basis") == basis, teamUUID(reply.str(Self.tokenKey)),
              let start = metricNumber(reply,"from"), let end = metricNumber(reply,"to"),
              let expires = metricNumber(reply,"expiresAt"), end % 1000 == 0,
              !Target.logs || end <= 9_223_372_036_000,
              end - start == target.rangeSeconds * 1000, end <= now, now < expires,
              expires <= end + 60_000 else { throw BridgeError.failed }
        self.target = target
        self.basis = basis
        self.compareWindows = compareWindows
        token = reply.str(Self.tokenKey)
        from = start
        to = end
        expiresAt = expires
        guard matches(reply) else { throw BridgeError.failed }
    }

    func matches(_ query:Record) -> Bool {
        let sent = query.obj("target")
        let key = Target.logs ? "category" : "metric"
        if compareWindows {
            guard let optIn = query["compareWindows"] as? NSNumber, CFGetTypeID(optIn) == CFBooleanGetTypeID(),
                  optIn.boolValue else { return false }
        } else if query["compareWindows"] != nil { return false }
        guard let labels = sent["labels"] as? [String:String], labels.count == target.labels.count,
              labels.allSatisfy({ key,value in target.labels[key]?.utf8.elementsEqual(value.utf8) == true })
        else { return false }
        return metricNumber(query,"version") == 1 && metricNumber(query,"from") == from &&
            metricNumber(query,"to") == to && Set(sent.keys) == Set(target.fields.keys) &&
            metricNumber(sent,"port") == target.port && metricNumber(sent,"rangeSeconds") == target.rangeSeconds &&
            sent.str(key).utf8.elementsEqual(target.fields.str(key).utf8) &&
            query.str("expression").utf8.elementsEqual(target.expression.utf8) &&
            query.str("endpoint").utf8.elementsEqual(target.endpoint(to:to).utf8)
    }

    func readFields(now:Int) -> Record? {
        guard to <= now, now < expiresAt else { return nil }
        return ["basis":basis,Self.tokenKey:token]
    }

    func verifiedReading(_ reply:Record,now:Int) throws -> Record {
        let query = reply.obj("query"), reading = reply.obj("reading")
        guard Set(reply.keys) == ["version","basis","expiresAt","query","reading"],
              metricNumber(reply,"version") == 1, reply.str("basis") == basis,
              metricNumber(reply,"expiresAt") == expiresAt, now < expiresAt,
              Set(query.keys) == Self.keys(compareWindows), matches(query),
              metricNumber(reading,"version") == 1, metricDigest(reading.str("stamp")),
              let observed = metricNumber(reading,"observedAt"), to <= observed, observed <= now
        else { throw BridgeError.failed }
        return reading
    }
}

struct LokiReading {
    let observedAt: Int
    let count: Int?
    let stamp, status: String
    let explanation: String

    init(_ reply:Record, review:LokiReview, now:Int) throws {
        let reading = try review.verifiedReading(reply,now:now)
        let common:Set<String> = ["version","status","observedAt","stamp","reason"]
        observedAt = reading.int("observedAt")
        stamp = reading.str("stamp")
        status = reading.str("status")
        let reason = reading.str("reason")
        guard (1...256).contains(reason.utf8.count), reason.utf8.allSatisfy({ (32...126).contains($0) })
        else { throw BridgeError.failed }
        switch status {
        case "reported":
            guard Set(reading.keys) == common.union(["count"]),
                  let number = reading["count"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
                  let value = reading["count"] as? Int, (0...9_007_199_254_740_991).contains(value)
            else { throw BridgeError.failed }
            count = value
            explanation = "The count covers one exact label set. Log coverage and service health remain unverified."
        case "unknown":
            guard Set(reading.keys) == common else { throw BridgeError.failed }
            count = nil
            // Keep only known guidance. Never display a provider message.
            switch reason {
            case "No series was reported. The count is unknown.":
                explanation = "No matching series was reported. A missing series cannot establish zero matching lines."
            case "Multiple series were reported. Choose more specific labels.", "The reported labels differ from the reviewed selector.":
                explanation = "Check every label for a single series, including instance and job."
            case "The count was evaluated outside the reviewed instant.":
                explanation = "The returned time differs from the approved window. Check the relay clock."
            default:
                explanation = "No verified count was available. Check the local relay and review a new request."
            }
        default: throw BridgeError.failed
        }
    }
}

struct PrometheusReading {
    struct Point:Identifiable, Equatable {
        let at:Int
        let value:String
        var id:Int { at }

        init(_ row:Record, after:Int, through:Int) throws {
            let value = row.str("value")
            guard Set(row.keys) == ["at","value"], let at = metricNumber(row,"at"),
                  after < at, at <= through, (1...64).contains(value.utf8.count),
                  value.range(of:#"^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?\z"#,
                              options:.regularExpression) != nil, Double(value)?.isFinite == true
            else { throw BridgeError.failed }
            self.at = at
            self.value = value
        }
    }
    let observedAt, omitted:Int
    let status, reason, stamp:String
    let gaps, windowLines:[String]
    let points:[Point]

    // Points already have a validated ASCII scalar of at most 64 bytes.
    // Keep exponent digits separate, even when they exceed machine integers.
    private struct Scalar {
        let sign, shift:Int
        let digits:String
        let exponent:[Int]

        init(_ point:Point) {
            let parts = point.value.lowercased().split(separator:"e")
            let coefficient = parts[0].drop(while:{ $0 == "+" || $0 == "-" })
            let pieces = coefficient.split(separator:".",omittingEmptySubsequences:false)
            let significant = pieces.joined().drop(while:{ $0 == "0" })
            sign = significant.isEmpty ? 0 : (point.value.first == "-" ? -1 : 1)
            shift = significant.count - (pieces.count == 2 ? pieces[1].count : 0)
            digits = String(significant.reversed().drop(while:{ $0 == "0" }).reversed())
            let power:Substring = parts.count == 2 ? parts[1] : "0"
            let multiplier = power.first == "-" ? -1 : 1
            exponent = power.reversed().compactMap(\.wholeNumberValue).map { multiplier * $0 }
        }

        func direction(since earlier:Scalar) -> String {
            if sign != earlier.sign { return sign > earlier.sign ? "higher" : "lower" }
            if sign == 0 { return "same" }
            var difference = 0
            for i in (0..<max(exponent.count,earlier.exponent.count)).reversed() {
                let current = i < exponent.count ? exponent[i] : 0
                let prior = i < earlier.exponent.count ? earlier.exponent[i] : 0
                difference = difference * 10 + current - prior
                // Remaining digits cannot reverse this lead, even with both
                // decimal-point shifts (each bounded by the scalar length).
                if abs(difference) > 128 { break }
            }
            difference += shift - earlier.shift
            if difference == 0 && digits == earlier.digits { return "same" }
            let larger = difference == 0 ? digits > earlier.digits : difference > 0
            return larger == (sign > 0) ? "higher" : "lower"
        }
    }

    init(_ reply:Record, review:PrometheusReview, now:Int) throws {
        let reading = try review.verifiedReading(reply,now:now)
        let comparing = review.compareWindows && reading.str("status") != "unknown"
        var keys:Set<String> = ["version","observedAt","status","reason","points","gaps","omitted","stamp"]
        if comparing { keys.insert("windows") }
        guard Set(reading.keys) == keys,
              let missing = metricNumber(reading,"omitted"),
              let rows = reading["points"] as? [Record], rows.count <= 24, rows.count + missing <= 1024,
              missing == 0 || rows.count == 24,
              let notes = reading["gaps"] as? [String], notes.count <= 5,
              (notes + [reading.str("reason")]).allSatisfy({ message in
                  (1...256).contains(message.utf8.count) && message.utf8.allSatisfy { (32...126).contains($0) }
              }) else { throw BridgeError.failed }
        observedAt = reading.int("observedAt")
        omitted = missing
        status = reading.str("status")
        reason = reading.str("reason")
        stamp = reading.str("stamp")
        gaps = notes
        var checked = [Point](), previous = review.from
        for row in rows {
            let point = try Point(row,after:previous,through:review.to)
            checked.append(point)
            previous = point.at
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
        if comparing {
            windowLines = try Self.summary(reading.obj("windows"),review,checked,missing)
        } else { windowLines = [] }
    }

    private static func summary(_ windows:Record, _ review:PrometheusReview,
                                _ points:[Point], _ omitted:Int) throws -> [String] {
        let split = (review.from + review.to) / 2
        guard let oldest = points.first, metricNumber(windows,"version") == 1,
              metricNumber(windows,"splitAt") == split, windows.str("statistic") == "last"
        else { throw BridgeError.failed }
        typealias Half = (count:Int, gap:Int, first:Int?, last:Point?, line:String)
        func half(_ name:String, _ from:Int, _ to:Int) throws -> Half {
            let row = windows.obj(name)
            let visible = points.filter { from < $0.at && $0.at <= to }
            guard let count = metricNumber(row,"count"), (visible.count...1024).contains(count),
                  let gap = metricNumber(row,"maxGapMs"), (1...(to - from)).contains(gap)
            else { throw BridgeError.failed }
            let bounds = "\(name.capitalized) · after \(metricUTC(from)) through \(metricUTC(to))"
            let details = "\n\(count) samples · longest gap including edges \(gap) ms"
            if count == 0 {
                guard Set(row.keys) == ["count","maxGapMs"], gap == to - from else { throw BridgeError.failed }
                return (0,gap,nil,nil,bounds + details + " · no sample")
            }
            let last = try Point(row.obj("last"),after:from,through:to)
            guard Set(row.keys) == ["count","firstAt","last","maxGapMs"],
                  let first = metricNumber(row,"firstAt"), first > from, last.at - first >= count - 1,
                  count > 1 || first == last.at,
                  (visible.isEmpty ? last.at < oldest.at : visible.last == last),
                  (visible.count == count ? visible.first?.at == first : first < oldest.at)
            else { throw BridgeError.failed }
            var known = max(first - from,to - last.at)
            for (before,after) in zip(visible,visible.dropFirst()) { known = max(known,after.at - before.at) }
            // Require a feasible omitted prefix, including at least one gap
            // of the stated size when no known interval reaches that size.
            let intervals = count - max(visible.count,1)
            let span = (visible.first?.at ?? last.at) - first
            guard known <= gap, span >= intervals, span <= intervals * gap,
                  known == gap || (intervals > 0 && span >= gap + intervals - 1)
            else { throw BridgeError.failed }
            return (count,gap,first,last,bounds + details + "\nLast value \(last.value) at \(metricUTC(last.at))")
        }
        let earlier = try half("earlier",review.from,split), later = try half("later",split,review.to)
        guard earlier.count + later.count == points.count + omitted else { throw BridgeError.failed }
        var keys:Set<String> = ["version","statistic","splitAt","earlier","later","status"]
        let headline:String, status:String
        if let last = earlier.last, let first = later.first {
            if earlier.count < 2 || later.count < 2 || max(earlier.gap,later.gap,first - last.at) > 120_000 {
                status = "limited"
                headline = "Comparison limited. Each half needs two samples and no gap over 120 seconds, including across the split."
            } else {
                keys.insert("direction")
                let direction = windows.str("direction")
                guard let final = later.last, direction == Scalar(final).direction(since:Scalar(last))
                else { throw BridgeError.failed }
                status = "comparable"
                headline = "Later final value · " + direction
            }
        } else {
            status = "unknown"
            headline = "Comparison unknown. A half has no samples."
        }
        guard Set(windows.keys) == keys, windows.str("status") == status else { throw BridgeError.failed }
        return [headline,earlier.line,later.line,"Uses all returned samples before the display limit. No rate, trend, cause or health inferred."]
    }
}

enum IncidentReadKind:String {
    case metrics = "incidentMetrics.v1", logs = "incidentLogs.v1", pager = "incidentPager.v1"
}

struct IncidentReadScope: Equatable {
    let evidence:IncidentEvidenceScope
    let basis, tab:String
    let voiceGenerations:[UUID]

    @MainActor init?(_ model:RigState, _ snapshot:IncidentInvestigationSnapshot, kind:IncidentReadKind) {
        let voices = [model.voice,model.workVoice,model.guide.voice]
        guard model.capabilities.contains(kind.rawValue),
              let pinned = IncidentEvidenceScope(model),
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

private struct MetricWindow<Target: IncidentSeriesTarget>: Equatable {
    let target:Target
    let from, to, expiresAt:Int
    let deadline:ContinuousClock.Instant

    init(_ review:IncidentSeriesReview<Target>) {
        target = review.target
        from = review.from
        to = review.to
        expiresAt = review.expiresAt
        deadline = ContinuousClock.now.advanced(by:.milliseconds(max(0,expiresAt - metricTime())))
    }
    var current:Bool { (to..<expiresAt).contains(metricTime()) && ContinuousClock.now < deadline }
}

func metricTime() -> Int { Int(Date.now.timeIntervalSince1970 * 1000) }
func metricUTC(_ milliseconds:Int) -> String {
    // Keep the supplied millisecond digits exact even when a fractional
    // second would round down during the conversion to Date.
    let whole = Date(timeIntervalSince1970:Double(milliseconds / 1000)).formatted(.iso8601)
    return String(whole.dropLast()) + String(format:".%03dZ",milliseconds % 1000)
}

private enum SeriesReading {
    case samples(PrometheusReading)
    case count(LokiReading)

    var observedAt:Int {
        switch self {
        case .samples(let result): result.observedAt
        case .count(let result): result.observedAt
        }
    }
}

@MainActor @Observable
private final class MetricSession<Target: IncidentSeriesTarget>: PrivateOverlay {
    var scope:IncidentReadScope?
    var port = ""
    var selector = ""
    var labels:[String:String] = [:]
    var rangeSeconds = 300
    var compareWindows = false
    var window:MetricWindow<Target>?
    var review:IncidentSeriesReview<Target>?
    var reading:SeriesReading?
    var confirmed = false
    var pending:Task<Void,Never>?
    var generation = UUID()
    var note = ""

    var target:Target? {
        Target(port:port,selector:selector,rangeSeconds:rangeSeconds,labels:labels.filter { !$0.value.isEmpty })
    }
    func invalidate() {
        generation = UUID()
        pending?.cancel()
        pending = nil
        scope = nil
        port = ""
        selector = ""
        labels = [:]
        rangeSeconds = 300
        compareWindows = false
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
    @State private var selection = IncidentReadKind.metrics

    var body:some View {
        if model.capabilities.contains("incidentMetrics.v1") {
            SeriesRead<PrometheusTarget>(model:model,snapshot:snapshot,selection:$selection) { reply,permission,now in
                .samples(try PrometheusReading(reply,review:permission,now:now))
            }
        }
        if model.capabilities.contains("incidentLogs.v1") {
            SeriesRead<LokiTarget>(model:model,snapshot:snapshot,selection:$selection) { reply,permission,now in
                .count(try LokiReading(reply,review:permission,now:now))
            }
        }
        if model.capabilities.contains("incidentPager.v1"), model.work.str("reference").hasPrefix("PD-"),
           snapshot.timeline.contains(where:{ $0.kind == "pager" && $0.state == .latest }) {
            PagerRead(model:model,snapshot:snapshot,selection:$selection)
        }
    }
}

private struct SeriesRead<Target: IncidentSeriesTarget>: View {
    let model:RigState
    let snapshot:IncidentInvestigationSnapshot
    @Binding var selection:IncidentReadKind
    let decode:(Record,IncidentSeriesReview<Target>,Int) throws -> SeriesReading
    @Environment(\.scenePhase) private var phase
    @Environment(\.controlActiveState) private var activity
    @Environment(\.isEnabled) private var enabled
    @State private var state = MetricSession<Target>()

    private var kind:IncidentReadKind { Target.logs ? .logs : .metrics }
    private var scope:IncidentReadScope? {
        guard enabled, phase == .active, activity == .key, model.guide.foreground else { return nil }
        return IncidentReadScope(model,snapshot,kind:kind)
    }

    private func start(_ permission:IncidentSeriesReview<Target>? = nil) {
        guard selection == kind, let pinned = scope, pinned == state.scope, state.pending == nil, state.reading == nil,
              let target = state.target else { return }
        let compareWindows = !Target.logs && state.compareWindows
        let fields:Record
        if let permission {
            guard state.confirmed, state.review?.token == permission.token, permission.basis == pinned.basis,
                  permission.target == target, permission.compareWindows == compareWindows, state.window?.current == true,
                  let request = permission.readFields(now:metricTime()) else { return }
            fields = request
        } else {
            guard state.window == nil, state.review == nil else { return }
            var request:Record = ["basis":pinned.basis,"target":target.fields]
            if compareWindows { request["compareWindows"] = true }
            fields = request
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
                    selection == kind && state.target == target && state.compareWindows == compareWindows && state.window?.current != false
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
                    let reply:Record
                    if Target.logs { reply = try await model.rpc("incident.logRead",fields,scoped:true) }
                    else { reply = try await model.rpc("incident.metricRead",fields,scoped:true) }
                    guard current() else { return }
                    let result = try decode(reply,permission,metricTime())
                    guard result.observedAt >= started else { throw BridgeError.failed }
                    state.reading = result
                } else {
                    let reply:Record
                    if Target.logs { reply = try await model.rpc("incident.logReview",fields,scoped:true) }
                    else { reply = try await model.rpc("incident.metricReview",fields,scoped:true) }
                    guard current() else { return }
                    let review = try IncidentSeriesReview(reply,target:target,basis:pinned.basis,now:metricTime(),
                                                          compareWindows:compareWindows)
                    guard review.to >= started / 1000 * 1000,
                          review.expiresAt <= (snapshot.validUntil ?? Int.max) else { throw BridgeError.failed }
                    state.window = MetricWindow(review)
                    state.review = review
                }
            } catch {
                guard current() else { return }
                state.invalidate()
                state.note = connectorPauseMessage(error) ?? (permission == nil ? "The request could not be verified. Check the selector and refresh incident evidence." :
                    "No verified response. The relay may have received the GET. Review again for another read.")
            }
        }
    }

    var body:some View {
        let active = scope
        VStack(alignment:.leading,spacing:8) {
            if let active {
                Divider()
                DisclosureGroup(Target.logs ? "Count matching lines with Loki" : "Check one Prometheus series",isExpanded:Binding(
                    get:{ selection == kind && state.scope == active },
                    set:{ open in
                        state.invalidate()
                        if open, scope == active {
                            selection = kind
                            state.scope = active
                        }
                    })) {
                    if selection == kind && state.scope == active { controls.padding(.top,6) }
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
        .onChange(of:selection) { _,selected in if selected != kind { state.invalidate() } }
        .onDisappear { state.invalidate() }
        .task(id:state.window) {
            guard let window = state.window else { return }
            do { try await ContinuousClock().sleep(until:window.deadline,tolerance:.zero) }
            catch { return }
            if !Task.isCancelled, state.window == window {
                state.invalidate()
                state.note = "The window expired. Review a new window to read again."
            }
        }
    }

    private var controls:some View {
        @Bindable var edit = state
        return VStack(alignment:.leading,spacing:10) {
            if state.pending != nil {
                ProgressView(state.window == nil ? "Checking the selector locally…" :
                             Target.logs ? "Reading the approved count once…" : "Reading the approved series once…")
                    .controlSize(.small)
            } else if let window = state.window, window.current {
                Text(verbatim:window.target.expression).font(.callout.monospaced())
                Text(verbatim:"After \(metricUTC(window.from)) through \(metricUTC(window.to))")
                    .font(.caption.monospacedDigit())
                if state.compareWindows {
                    Text(verbatim:"Compare the last reported sample in each half locally. The earlier half includes " +
                         metricUTC((window.from + window.to) / 2) + ". No additional GET.")
                }
                Text(verbatim:"GET " + window.target.endpoint(to:window.to))
                    .font(.caption.monospaced()).fixedSize(horizontal:false,vertical:true)
                Text(verbatim:"Clears at " + metricUTC(window.expiresAt)).font(.caption).foregroundStyle(.secondary)
                if let review = state.review {
                    Text("The loopback relay receives the selector and time and may log them. A paired relay receives its session authorization. Rig sends no saved reports. The response stays in this view, outside saved evidence and chat.")
                    let consent = Toggle("I control this approved local test relay and authorize one GET.",isOn:$edit.confirmed)
                    let submit = Button(Target.logs ? "Read this count once" : "Read this series once") { start(review) }
                        .buttonStyle(.borderedProminent).disabled(!state.confirmed)
                    if Target.logs {
                        Text("Request a single count of lines containing the selected case-sensitive text. No log lines, streams, or automatic retries.")
                        consent.accessibilityIdentifier("rig.incident.log.confirm")
                        submit.accessibilityIdentifier("rig.incident.log.read")
                    } else {
                        consent.accessibilityIdentifier("rig.incident.metric.confirm")
                        submit.accessibilityIdentifier("rig.incident.metric.read")
                    }
                } else if let reading = state.reading {
                    switch reading {
                    case .samples(let result): samples(result)
                    case .count(let result): count(result)
                    }
                }
            } else if state.window == nil {
                editor
            }
            let clear = Button(state.pending == nil ? "Clear and close" : "Cancel and clear") { state.invalidate() }
            if Target.logs { clear.accessibilityIdentifier("rig.incident.log.clear") }
            else { clear.accessibilityIdentifier("rig.incident.metric.clear") }
        }.frame(maxWidth:.infinity,alignment:.leading)
    }

    private var editor:some View {
        @Bindable var edit = state
        let fields = VStack(alignment:.leading,spacing:8) {
            Text(Target.logs ?
                 "Choose the exact text to count and every label for one series on your local test relay. Only matching line counts are available. Never enter URLs, tokens or credentials." :
                 "Type an exact metric and every label for one series on your local test relay. Never enter URLs, tokens or credentials. Review checks your selection locally.")
                .foregroundStyle(.secondary).font(.callout)
            LabeledContent("Relay port") {
                TextField("1024–65535 on 127.0.0.1",text:$edit.port)
                    .accessibilityLabel(Text(Target.logs ? "Local Loki relay port" : "Local Prometheus relay port"))
            }
            if Target.logs {
                Picker("Contains · case-sensitive",selection:$edit.selector) {
                    Text("Choose text").tag("")
                    ForEach(LokiTarget.categories,id:\.self) { category in
                        Text(verbatim:category).tag(category)
                    }
                }
                Text("The controlled relay must return one count for the selected window. Missing, mismatched or ambiguous series leave the count unknown.")
                    .font(.caption).foregroundStyle(.secondary)
            } else {
                LabeledContent("Metric") { TextField("Exact metric name",text:$edit.selector) }
            }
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
            if !Target.logs {
                Toggle("Compare the final sample in each half",isOn:$edit.compareWindows)
                    .accessibilityIdentifier("rig.incident.metric.compare")
            }
            let review = Button("Review exact GET") { start() }.disabled(state.target == nil)
            if Target.logs { review.accessibilityIdentifier("rig.incident.log.review") }
            else { review.accessibilityIdentifier("rig.incident.metric.review") }
        }.autocorrectionDisabled()
        return Group {
            if Target.logs { fields.accessibilityIdentifier("rig.incident.log.target") }
            else { fields.accessibilityIdentifier("rig.incident.metric.target") }
        }
    }

    private func count(_ result:LokiReading) -> some View {
        VStack(alignment:.leading,spacing:6) {
            if let count = result.count {
                Label("Reported matching lines",systemImage:"text.alignleft").font(.headline)
                Text(verbatim:String(count)).font(.title2.monospacedDigit().bold())
            } else {
                Label("Count unknown",systemImage:"exclamationmark.circle").font(.headline).foregroundStyle(.orange)
            }
            Text(verbatim:result.explanation)
            Text(verbatim:"Observed " + metricUTC(result.observedAt)).font(.caption.monospacedDigit())
        }.accessibilityIdentifier("rig.incident.log.count")
    }

    private func samples(_ result:PrometheusReading) -> some View {
        VStack(alignment:.leading,spacing:6) {
            Label(result.status == "unknown" ? "Reading unavailable" :
                    result.status == "limited" ? "Limited relay samples" : "Relay samples",
                  systemImage:"exclamationmark.shield").font(.headline)
            Text(verbatim:result.reason)
            Text(verbatim:"Observed " + metricUTC(result.observedAt)).font(.caption.monospacedDigit())
            if !result.windowLines.isEmpty {
                VStack(alignment:.leading,spacing:8) {
                    ForEach(result.windowLines.indices,id:\.self) { i in
                        Text(verbatim:result.windowLines[i])
                            .font(i == 0 ? .headline : .callout.monospacedDigit())
                            .fixedSize(horizontal:false,vertical:true)
                    }
                }.padding(10).background(.quaternary,in:RoundedRectangle(cornerRadius:8))
                    .accessibilityIdentifier("rig.incident.metric.windows")
            }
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
