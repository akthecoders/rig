import SwiftUI

// A received incident belongs to one local session. Refresh reads only the
// existing intake projection and never replaces the editor's checkpoint base.
struct IncidentEvidenceScope: Hashable {
    let profile, context, project, filter, work, task, session, revision, checkpoint: String
    let checkout, grant, localRevision: String

    @MainActor init?(_ m: RigState) {
        let saved = m.checkpoint
        guard m.selected, m.isIncident, !m.context.isEmpty, !m.profileID.isEmpty,
              m.activeProject.isEmpty || m.activeProject == m.source,
              let row = privatePresentationProject(m.projects,id:m.source),
              row["detached"] as? Bool == false else { return nil }
        profile = m.profileID
        context = m.context
        project = m.source
        filter = m.activeProject
        work = m.work.str("workItemId")
        task = m.work.str("taskId")
        session = m.session
        revision = m.taskRevision
        checkpoint = saved.str("checkpointRevision")
        checkout = row.str("checkoutGeneration")
        grant = row.str("grantRevision")
        localRevision = row.str("localRevision")
        guard !work.isEmpty, !task.isEmpty, !checkpoint.isEmpty, matches(saved) else { return nil }
    }

    func matches(_ snapshot:Record) -> Bool {
        let intake = snapshot.obj("incoming")
        return snapshot.str("workItemId") == work && snapshot.str("taskId") == task &&
            snapshot.str("taskRevision") == revision && snapshot.str("checkpointRevision") == checkpoint &&
            intake.str("kind") == "incident" && intake.str("sessionId") == session
    }

    // Never fall back to an earlier diagnosis or a plausible subset of a
    // damaged inventory when the daemon could not verify the originals.
    static func clearingEvidence(_ previous:Record) -> Record {
        var result = previous
        result["providerHistory"] = nil
        result["investigation"] = nil
        result["summary"] = ""
        result["gaps"] = [String]()
        return result
    }

    static func mergingEvidence(_ incoming:Record, into previous:Record) -> Record? {
        var result = clearingEvidence(previous)
        if incoming["investigation"] != nil {
            let row = incoming.obj("investigation")
            guard let snapshot = IncidentInvestigationSnapshot(row) else { return nil }
            result["investigation"] = row
            if snapshot.status == .unavailable {
                result["summary"] = snapshot.summary
                return result
            }
        }
        let received = incoming.obj("providerHistory")
        if !received.isEmpty { result["providerHistory"] = received }
        guard !received.isEmpty || result["investigation"] != nil else { return nil }
        result["summary"] = incoming.str("summary")
        result["gaps"] = incoming["gaps"] as? [String] ?? []
        return result
    }

    @MainActor func refresh(_ m:RigState, admit:() -> Bool) async -> String {
        let unavailable = "Could not verify the latest reports. Refresh evidence or reopen the intake session."
        func current() -> Bool {
            !Task.isCancelled && admit() && self == IncidentEvidenceScope(m)
        }
        guard current() else { return unavailable }
        let intake = Self.clearingEvidence(m.checkpoint.obj("incoming"))
        m.checkpoint["incoming"] = intake
        do {
            let fresh = try await m.rpc("work.get",scoped:true)
            guard current(), matches(fresh), fresh.rows("sessions").contains(where:{
                $0.str("sessionId") == session && $0["incomingAssignment"] as? Bool == true
            }) else { return unavailable }
            let info = try await m.rpc("project.get",project:project)
            guard current(), info.str("id") == project, info.str("authority") == "local",
                  info["available"] as? Bool == true, info["detached"] as? Bool == false, info["lab"] as? Bool == false,
                  info.str("checkoutGeneration") == checkout, info.str("grantRevision") == grant,
                  info.str("localRevision") == localRevision,
                  (m.checkpoint.obj("incoming") as NSDictionary).isEqual(to:intake) else { return unavailable }
            guard let updated = Self.mergingEvidence(fresh.obj("incoming"),into:intake) else { return unavailable }
            m.checkpoint["incoming"] = updated
            return updated["investigation"] == nil ? "Saved reports refreshed at " + Date.now.formatted(date:.omitted,time:.standard) + "." : ""
        } catch { return unavailable }
    }
}

// Preserve original timestamps (including sub-millisecond precision). The
// daemon owns grouping, freshness and conflicts. Never infer a missing value.
struct IncidentTrendSnapshot: Hashable {
    enum Freshness: String, Hashable, CaseIterable {
        case recent, historical, conflict, future

        var label: String {
            switch self {
            case .recent: "Recent"
            case .historical: "Historical"
            case .conflict: "Conflicting reports"
            case .future: "Future timestamp"
            }
        }
        var symbol: String {
            switch self {
            case .recent: "circle.fill"
            case .historical: "square.fill"
            case .conflict: "exclamationmark.triangle.fill"
            case .future: "clock"
            }
        }
        var withheld: Bool { self == .conflict || self == .future }
    }

    struct Baseline: Hashable {
        let at: String
        let value, samples, windowSeconds: Int

        init?(_ row: Record, window: Int) {
            guard !row.str("at").isEmpty, let n = row["value"] as? Int, n >= 0,
                  row.int("samples") > 0, row.int("windowSeconds") == window else { return nil }
            at = row.str("at")
            value = n
            samples = row.int("samples")
            windowSeconds = window
        }
    }

    struct Point: Hashable {
        enum Interval: String, Hashable { case gap, adjacent, overlap }
        let at: String
        let epochMs: Double
        let freshness: Freshness
        let interval: Interval?
        let value, samples: Int?
        let baseline: Baseline?
        let fileIDs: [String]
        let readingID: String

        init?(_ row: Record, window: Int) {
            guard !row.str("at").isEmpty, let time = (row["epochMs"] as? NSNumber)?.doubleValue,
                  time.isFinite, time >= 0, let state = Freshness(rawValue:row.str("freshness")),
                  let ids = row["fileIds"] as? [String], !ids.isEmpty, ids.allSatisfy({ !$0.isEmpty }) else { return nil }
            at = row.str("at")
            epochMs = time
            fileIDs = ids
            readingID = row.str("readingId")
            freshness = state
            interval = Interval(rawValue:row.str("interval"))
            value = state.withheld ? nil : row["value"] as? Int
            samples = state.withheld ? nil : row["samples"] as? Int
            baseline = state.withheld ? nil : Baseline(row.obj("baseline"),window:window)
            guard (value ?? 0) >= 0, (samples ?? 1) > 0 else { return nil }
        }

        var reading: String { value?.formatted() ?? "No value" }
        var sampleCount: String { samples.map { $0.formatted() + ($0 == 1 ? " sample" : " samples") } ?? "Sample count unavailable" }
        var timeLabel: String {
            guard at.hasSuffix("Z"), at.count >= 20 else { return at }
            let day = at.dropFirst(5).prefix(5), clock = at.dropFirst(11).prefix(8)
            return "\(day)  \(clock)"
        }
    }

    struct Series: Hashable {
        let metric, label, summary: String
        let windowSeconds, omitted: Int
        let points: [Point]

        init?(_ row:Record) {
            let width = row.int("windowSeconds"), rows = row.rows("points")
            guard width > 0, !row.str("metric").isEmpty, !row.str("label").isEmpty,
                  !rows.isEmpty, rows.count <= 24, row.int("omitted") >= 0 else { return nil }
            let samples = rows.compactMap { Point($0,window:width) }
            guard samples.count == rows.count, zip(samples,samples.dropFirst()).allSatisfy({ $0.epochMs <= $1.epochMs })
            else { return nil }
            metric = row.str("metric")
            label = row.str("label")
            summary = row.str("summary")
            windowSeconds = width
            omitted = row.int("omitted")
            points = samples
        }

        var title: String { label + " · \(windowSeconds) s windows" }
        var maximum: Int? { points.compactMap(\.value).max() }
        func gap(before index:Int) -> Bool {
            guard index > 0, points.indices.contains(index) else { return false }
            return points[index].interval == .gap
        }
    }

    let series: [Series]
    let omitted: Int

    init?(_ telemetry:Record) {
        let rows = telemetry.rows("trends")
        guard !rows.isEmpty, rows.count <= 6, telemetry.int("omittedTrends") >= 0 else { return nil }
        series = rows.compactMap(Series.init)
        omitted = telemetry.int("omittedTrends")
        guard series.count == rows.count else { return nil }
    }
}

struct IncidentTrends: View {
    let data: IncidentTrendSnapshot
    let scope: IncidentEvidenceScope?
    @State private var choice = 0

    init(data:IncidentTrendSnapshot,scope:IncidentEvidenceScope? = nil) {
        self.data = data
        self.scope = scope
    }

    var body: some View {
        VStack(alignment:.leading,spacing:12) {
            Label("Reported measurements",systemImage:"chart.xyaxis.line")
                .font(.headline).accessibilityAddTraits(.isHeader)
            if data.series.count > 1 {
                Picker("Series",selection:$choice) {
                    ForEach(data.series.indices,id:\.self) { index in
                        Text(verbatim:data.series[index].title).tag(index)
                    }
                }.pickerStyle(.menu)
            }
            if data.series.indices.contains(choice) {
                let series = data.series[choice]
                IncidentSeriesChart(series:series,scope:scope).id(series)
            }
            if data.omitted > 0 {
                Text("\(data.omitted) additional series omitted.").font(.callout)
            }
        }
        .padding(15).frame(maxWidth:.infinity,alignment:.leading)
        .background(.secondary.opacity(0.055),in:RoundedRectangle(cornerRadius:15))
        .overlay(RoundedRectangle(cornerRadius:15).stroke(.secondary.opacity(0.2)))
        .accessibilityElement(children:.contain)
        .accessibilityIdentifier("rig.incident.trends")
    }
}

private struct IncidentSeriesChart: View {
    typealias Reading = IncidentTrendSnapshot.Point
    typealias Freshness = IncidentTrendSnapshot.Freshness
    let series: IncidentTrendSnapshot.Series
    let scope: IncidentEvidenceScope?
    @Environment(\.colorScheme) private var scheme
    @FocusState private var focused: Bool
    @State private var selected: Int?
    @State private var hovering: Int?
    @ScaledMetric(relativeTo:.body) private var plotHeight: CGFloat = 148

    private var last: Int { series.points.count - 1 }
    private var index: Int { min(last,max(0,selected ?? last)) }
    private var point: Reading { series.points[index] }
    private var maximum: Int { series.maximum ?? 0 }
    private var hasGap: Bool { series.points.indices.contains(where:{ series.gap(before:$0) }) }
    private var focusColor: Color { scheme == .dark ? Color(red:0.70,green:0.73,blue:1) : .rig }
    private func color(_ status: Freshness) -> Color {
        switch status {
        case .recent: scheme == .dark ? Color(red:0.35,green:0.87,blue:0.77) : Color(red:0,green:0.42,blue:0.36)
        case .historical: scheme == .dark ? Color(red:0.70,green:0.76,blue:0.93) : Color(red:0.31,green:0.37,blue:0.60)
        case .conflict, .future: scheme == .dark ? Color(red:1,green:0.76,blue:0.39) : Color(red:0.60,green:0.30,blue:0.02)
        }
    }
    private func move(_ position:Int) { selected = min(last,max(0,position)) }
    private func description(_ item:Reading) -> String {
        [item.at,item.freshness.label,item.reading,item.value == nil ? "" : item.sampleCount]
            .filter { !$0.isEmpty }.joined(separator:" · ")
    }

    var body: some View {
        VStack(alignment:.leading,spacing:10) {
            if !series.summary.isEmpty {
                Text(verbatim:series.summary).font(.callout).textSelection(.enabled)
            }
            if series.omitted > 0, series.summary.isEmpty {
                Text("\(series.omitted) windows omitted from this series.").font(.callout)
            }
            sampleHeader
            plot
            if let first = series.points.first, let newest = series.points.last, last > 0 {
                HStack {
                    Text(verbatim:first.timeLabel)
                    Spacer(minLength:3)
                    Text("UTC")
                    Spacer(minLength:3)
                    Text(verbatim:newest.timeLabel)
                }.font(.caption.monospacedDigit()).foregroundStyle(.secondary).accessibilityHidden(true)
            }
            legend
            Text("Windows are equally spaced from oldest to newest. Freshness is from the last assessment.")
                .font(.caption).foregroundStyle(.secondary)
            if !point.readingID.isEmpty {
                Text("Keep the selected reading visible and ask “Read this chart” in Work by voice or Private commands.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            if hasGap {
                Text("Dashed dividers mark gaps between reported windows.").font(.caption).foregroundStyle(.secondary)
            }
            controls
            Divider()
            sampleDetail
        }
    }

    private var sampleHeader: some View {
        VStack(alignment:.leading,spacing:4) {
            Text(verbatim:series.label + " · \(series.windowSeconds) s").font(.callout.weight(.medium)).foregroundStyle(.secondary)
            Text(verbatim:point.at).font(.caption.monospacedDigit())
            ViewThatFits(in:.horizontal) {
                HStack(alignment:.firstTextBaseline,spacing:10) { value; status }
                VStack(alignment:.leading,spacing:4) { value; status }
            }
        }.accessibilityElement(children:.combine)
            .voiceTrend(scope:scope,readingID:point.readingID)
    }
    private var value: some View {
        Text(verbatim:point.reading).font(.system(.title,design:.rounded,weight:.semibold)).monospacedDigit()
    }
    private var status: some View {
        Label(point.freshness.label,systemImage:point.freshness.symbol)
            .font(.callout.weight(.medium)).foregroundStyle(color(point.freshness))
    }

    // Each slot is one received endpoint. No connecting segment, baseline
    // extension or numeric projection is drawn for an unobserved interval.
    private var plot: some View {
        HStack(spacing:8) {
            if series.maximum != nil {
                VStack(alignment:.trailing,spacing:0) {
                    if maximum > 0 { Text(maximum.formatted(.number.notation(.compactName))) }
                    Spacer(minLength:0)
                    Text("0")
                }.font(.caption.monospacedDigit()).foregroundStyle(.secondary)
            }
            GeometryReader { proxy in
                let width = proxy.size.width / CGFloat(series.points.count)
                let height = proxy.size.height
                ZStack(alignment:.topLeading) {
                    if series.maximum != nil {
                        Path { path in
                            for y in maximum > 0 ? [CGFloat(10),height/2,height-10] : [height-10] {
                                path.move(to:CGPoint(x:0,y:y))
                                path.addLine(to:CGPoint(x:proxy.size.width,y:y))
                            }
                        }.stroke(.secondary.opacity(0.25),lineWidth:1)
                    }
                    HStack(spacing:0) {
                        ForEach(series.points.indices,id:\.self) { i in
                            slot(i,width:width,height:height)
                        }
                    }
                }.frame(width:proxy.size.width,height:height,alignment:.topLeading)
            }
        }
        .frame(height:plotHeight).padding(6)
        .background(.background.opacity(0.60),in:RoundedRectangle(cornerRadius:10))
        .overlay(RoundedRectangle(cornerRadius:10).stroke(focused ? focusColor : .clear,lineWidth:2).allowsHitTesting(false))
        .focusable(true,interactions:.edit).focused($focused).focusEffectDisabled()
        .onKeyPress(keys:[.leftArrow,.rightArrow]) { key in
            guard key.modifiers.subtracting(.capsLock).isEmpty else { return .ignored }
            move(index + (key.key == .leftArrow ? -1 : 1))
            return .handled
        }
        .accessibilityElement(children:.ignore)
        .accessibilityLabel("Reported \(series.title)")
        .accessibilityValue("Window \(index+1) of \(series.points.count). \(description(point))")
        .accessibilityHint("Use the left and right arrows to inspect window ends.")
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: move(index+1)
            case .decrement: move(index-1)
            @unknown default: break
            }
        }
    }

    private func slot(_ i:Int,width:CGFloat,height:CGFloat) -> some View {
        let item = series.points[i], accent = color(item.freshness)
        let chosen = index == i
        let glyphWidth = max(4,min(width-2,chosen ? 12 : 9))
        return ZStack {
            RoundedRectangle(cornerRadius:5)
                .fill(accent.opacity(chosen ? 0.15 : hovering == i ? 0.09 : 0))
                .overlay(RoundedRectangle(cornerRadius:5).stroke(chosen ? accent.opacity(0.65) : .clear))
                .padding(.horizontal,1)
            if series.gap(before:i) {
                Path { path in
                    path.move(to:CGPoint(x:0,y:0))
                    path.addLine(to:CGPoint(x:0,y:height))
                }.stroke(.secondary,style:StrokeStyle(lineWidth:1,dash:[3,4]))
            }
            if let number = item.value {
                let distance = CGFloat(number) / CGFloat(max(1,maximum)) * max(0,height-20)
                Capsule().fill(accent.opacity(chosen ? 0.76 : 0.37))
                    .frame(width:min(glyphWidth,chosen ? 4 : 2),height:distance)
                    .position(x:width/2,y:height-10-distance/2)
                Image(systemName:item.freshness.symbol).resizable().scaledToFit()
                    .foregroundStyle(accent).frame(width:glyphWidth,height:glyphWidth)
                    .position(x:width/2,y:height-10-distance)
            } else {
                Image(systemName:item.freshness.withheld ? item.freshness.symbol : "questionmark")
                    .resizable().scaledToFit().foregroundStyle(accent)
                    .frame(width:max(5,min(16,width-1)),height:18)
            }
        }
        .frame(width:width,height:height).contentShape(Rectangle())
        .onTapGesture { move(i); focused = true }
        .onHover { inside in
            if inside { hovering = i } else if hovering == i { hovering = nil }
        }
        .help(description(item))
    }

    private var legend: some View {
        LazyVGrid(columns:[GridItem(.adaptive(minimum:130),spacing:8,alignment:.leading)],alignment:.leading,spacing:5) {
            ForEach(Freshness.allCases,id:\.self) { state in
                if series.points.contains(where:{ $0.freshness == state }) {
                    Label(state.label,systemImage:state.symbol).foregroundStyle(color(state))
                }
            }
        }.font(.caption)
    }
    private var controls: some View {
        HStack {
            Button { move(index-1) } label: { Image(systemName:"chevron.left") }
                .accessibilityLabel("Previous window").help("Previous window").disabled(index == 0)
            Text("Window \(index+1) of \(series.points.count)").font(.callout.monospacedDigit())
            Button { move(index+1) } label: { Image(systemName:"chevron.right") }
                .accessibilityLabel("Next window").help("Next window").disabled(index == last)
            Spacer(minLength:0)
            Button("Latest") { move(last) }.disabled(index == last)
        }
    }
    private var sampleDetail: some View {
        VStack(alignment:.leading,spacing:6) {
            Text(verbatim:"Ended " + point.at + " · \(series.windowSeconds) s").fontWeight(.medium)
            if point.value != nil {
                Text(verbatim:point.sampleCount)
                if let base = point.baseline, let measured = point.value {
                    let change = measured - base.value
                    Text(verbatim:"Supplied baseline " + base.value.formatted() + " · Change " + (change > 0 ? "+" : "") + change.formatted())
                        .fontWeight(.semibold)
                    Text(verbatim:"Ended " + base.at + " · \(base.windowSeconds) s · \(base.samples.formatted())" + (base.samples == 1 ? " sample" : " samples"))
                        .foregroundStyle(.secondary)
                } else { Text("No supplied baseline for this window.").foregroundStyle(.secondary) }
            } else if point.freshness == .conflict {
                Text("Reports disagree at this end time. Compare the cited snapshots.")
            } else if point.freshness == .future {
                Text("This timestamp was ahead of receipt or assessment. Verify the provider clock.")
            } else {
                Text("No measurement was supplied for this window.")
            }
            if series.gap(before:index) {
                Text("There is a gap after the preceding reported window.").foregroundStyle(.secondary)
            } else if point.interval == .overlap {
                Text("This window overlaps the previous report.").foregroundStyle(.secondary)
            }
            DisclosureGroup("Evidence file IDs · \(point.fileIDs.count)") {
                VStack(alignment:.leading,spacing:4) {
                    ForEach(point.fileIDs.indices,id:\.self) { i in
                        Text(verbatim:point.fileIDs[i]).font(.caption.monospaced())
                    }
                }.frame(maxWidth:.infinity,alignment:.leading)
            }.id(index)
        }.font(.callout.monospacedDigit()).textSelection(.enabled)
    }
}
