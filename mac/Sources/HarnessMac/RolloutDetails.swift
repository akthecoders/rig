import SwiftUI

// The daemon determines the signal and CI verdicts. Bind the projection to
// the cited files and keep missing, undersampled and numeric zero distinct.
struct StagingRollout:Decodable {
    static let cohorts = ["candidate","baseline","control"]
    private static let safe = 9_007_199_254_740_991

    struct Objective:Decodable {
        let name,direction,status:String
        let limit,maxRegression:Int
        var valid:Bool {
            (1...120).contains(name.unicodeScalars.count) && ["atLeast","atMost"].contains(direction) &&
                (-StagingRollout.safe...StagingRollout.safe).contains(limit) && (0...StagingRollout.safe).contains(maxRegression) &&
                ["reported_within_objective","reported_degraded","unknown","conflict"].contains(status)
        }
    }

    struct Measurement:Decodable {
        let name:String
        let value,samples:Int
    }
    enum Reading:Decodable {
        case unavailable, measured(Measurement)
        init(from decoder:Decoder) throws {
            let container = try decoder.singleValueContainer()
            if container.decodeNil() { self = .unavailable }
            else { self = .measured(try container.decode(Measurement.self)) }
        }
    }
    struct Signal:Decodable {
        let name,status:String
        let values:[String:Reading]
        let sampleCounts:[String:Int]
        let missing,insufficient:[String]

        func matches(_ objective:Objective,minimum:Int) -> Bool {
            let absent = Set(missing), low = Set(insufficient), roles = Set(StagingRollout.cohorts)
            guard name.utf8.elementsEqual(objective.name.utf8),
                  ["reported_within_objective","reported_degraded","unknown"].contains(status),
                  Set(values.keys) == roles, Set(sampleCounts.keys) == roles.subtracting(absent),
                  absent.isSubset(of:roles), low.isSubset(of:Set(sampleCounts.keys)),
                  missing.count == absent.count, insufficient.count == low.count,
                  status != "reported_within_objective" || (absent.isEmpty && low.isEmpty) else { return false }
            return values.allSatisfy { key,reading in
                switch reading {
                case .unavailable:
                    if absent.contains(key) { return true }
                    guard let samples = sampleCounts[key] else { return false }
                    return low.contains(key) && samples > 0 && samples < minimum
                case .measured(let item):
                    return !low.contains(key) && item.name.utf8.elementsEqual(name.utf8) &&
                        (-StagingRollout.safe...StagingRollout.safe).contains(item.value) && (minimum...StagingRollout.safe).contains(item.samples) &&
                        sampleCounts[key] == item.samples
                }
            }
        }
    }

    struct Report:Decodable,Identifiable {
        let fileId,observer,receiptId,sourceDigest,status,reason:String
        let observedAt:Int
        let complete:Bool
        let signals:[Signal]
        var id:String { fileId }
        var time:Date { Date(timeIntervalSince1970:Double(observedAt)/1000) }

        func matches(_ objectives:[Objective],minimum:Int?) -> Bool {
            let label = #"^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}\z"#
            guard (1...253_402_300_799_999).contains(observedAt), !fileId.isEmpty,
                  observer.range(of:label,options:.regularExpression) != nil,
                  receiptId.range(of:label,options:.regularExpression) != nil,
                  sourceDigest.range(of:#"^[a-f0-9]{64}\z"#,options:.regularExpression) != nil,
                  (1...512).contains(reason.utf8.count) else { return false }
            if signals.isEmpty {
                return !complete && ["unbound","mismatch","future","stale","conflict"].contains(status)
            }
            guard let minimum, signals.count == objectives.count,
                  zip(signals,objectives).allSatisfy({ $0.matches($1,minimum:minimum) }),
                  complete == signals.allSatisfy({ $0.missing.isEmpty && $0.insufficient.isEmpty }) else { return false }
            switch status {
            case "reported_healthy": return complete && signals.allSatisfy { $0.status == "reported_within_objective" }
            case "reported_degraded": return signals.contains { $0.status == "reported_degraded" }
            case "partial": return !complete
            default: return false
            }
        }
    }

    let version,requiredObservers:Int
    let status,declaredStage,reason:String
    let repeated:[String]
    let coverageComplete,independentVerification,deploymentAllowed,rollbackAllowed:Bool
    let reports:[Report]
    let objectives:[Objective]
    let effects:[String]

    init?(_ release:Record,metricFileIDs:[String]) {
        guard let row = release["rollout"] as? Record, release["objectives"] == nil,
              (1...3).contains(metricFileIDs.count), Set(metricFileIDs).count == metricFileIDs.count,
              JSONSerialization.isValidJSONObject(row), let data = try? JSONSerialization.data(withJSONObject:row),
              let result = try? JSONDecoder().decode(Self.self,from:data),
              result.version == 1, result.declaredStage == "staging", result.requiredObservers == 2,
              !result.independentVerification, !result.deploymentAllowed, !result.rollbackAllowed, result.effects.isEmpty,
              (1...2048).contains(result.reason.utf8.count), result.reason == release.str("reason"),
              Set(result.repeated).count == result.repeated.count,
              Set(result.repeated).isSubset(of:["snapshot","observer","receipt","stamp","readings"]),
              (1...24).contains(result.objectives.count), result.objectives.allSatisfy(\.valid),
              result.reports.map(\.fileId) == metricFileIDs,
              ["unbound","conflict","repeated","mismatch","stale","partial","reported_degraded","reported_agreement"].contains(result.status)
        else { return nil }
        let minimum:Int?
        if result.status == "unbound" {
            guard release["lineage"] == nil, release["minimumSamples"] == nil,
                  result.reports.allSatisfy({ $0.status == "unbound" }) else { return nil }
            minimum = nil
        } else {
            guard !release.obj("lineage").isEmpty, let floor = release["minimumSamples"] as? NSNumber,
                  CFGetTypeID(floor) != CFBooleanGetTypeID(), let count = Int(exactly:floor.doubleValue),
                  (1...Self.safe).contains(count) else { return nil }
            minimum = count
        }
        let covered = result.reports.count >= result.requiredObservers && result.repeated.isEmpty &&
            result.reports.allSatisfy(\.complete)
        if covered {
            let reports = result.reports
            guard Set(reports.map { $0.observer.lowercased() }).count == reports.count,
                  Set(reports.map { $0.receiptId.lowercased() }).count == reports.count,
                  Set(reports.map(\.sourceDigest)).count == reports.count else { return nil }
        }
        guard result.reports.allSatisfy({ $0.matches(result.objectives,minimum:minimum) }),
              result.coverageComplete == covered,
              result.status != "reported_agreement" ||
                (covered && result.reports.allSatisfy({ $0.status == "reported_healthy" }) &&
                    result.objectives.allSatisfy({ $0.status == "reported_within_objective" })),
              release.str("signalStatus") != "reported_healthy" || result.status == "reported_agreement",
              release.str("status") != "reported_healthy" ||
                (result.status == "reported_agreement" && release.str("ciStatus") == "reported_pass")
        else { return nil }
        self = result
    }
}

struct RolloutDetails:View {
    let rollout:StagingRollout
    let metrics:Set<DeliveryCorrelationSource>
    let minimum:Int?

    private var complete:Int { rollout.reports.filter(\.complete).count }
    private func verdict(_ value:String) -> some View {
        let ordinary = ["reported_agreement","reported_healthy","reported_within_objective"].contains(value)
        return Text(verbatim:value.replacingOccurrences(of:"_",with:" ").capitalized)
            .fontWeight(.medium).foregroundStyle(ordinary ? Color.primary : Color.orange)
    }
    private func source(_ item:StagingRollout.Report) -> String {
        metrics.first(where:{ $0.id == item.fileId })?.label ?? item.fileId
    }
    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            LabeledContent("Declared staging") { verdict(rollout.status) }.font(.headline)
            LabeledContent("Measurement coverage") {
                Text(rollout.coverageComplete ? "Complete" : "Incomplete")
                    .foregroundStyle(rollout.coverageComplete ? Color.primary : Color.orange)
            }
            Text("\(complete) of \(rollout.reports.count) reports have every required reading. Coverage needs at least \(rollout.requiredObservers) distinct observers with no repeated evidence.")
            if !rollout.repeated.isEmpty {
                Text(verbatim:"Repeated evidence · " + rollout.repeated.joined(separator:", ")).foregroundStyle(.orange)
            }
            Text("Coverage can be complete even when reports disagree. Stamps check the supplied contents only. The deployment, observer independence and execution remain unverified. Rig cannot deploy or roll back here.")
                .foregroundStyle(.secondary)
            Text("Supplied reports").fontWeight(.semibold)
            ForEach(rollout.reports) { item in
                DisclosureGroup {
                    VStack(alignment:.leading,spacing:4) {
                        Text(verbatim:item.reason)
                        Text(verbatim:"Receipt · " + item.receiptId)
                        Text(verbatim:"Source digest · " + item.sourceDigest).font(.caption.monospaced())
                            .fixedSize(horizontal:false,vertical:true)
                    }.frame(maxWidth:.infinity,alignment:.leading).padding(.vertical,4)
                } label:{
                    VStack(alignment:.leading,spacing:3) {
                        LabeledContent { verdict(item.status) } label:{ Text(verbatim:item.observer).bold() }
                        Text(verbatim:source(item)).foregroundStyle(.secondary)
                        Text("Observed \(item.time.formatted(date:.abbreviated,time:.standard))")
                        if !item.complete { Text("Incomplete readings").foregroundStyle(.orange) }
                    }
                }
            }
            Divider()
            Text("Release objectives").fontWeight(.semibold)
            if let minimum {
                Text("Each reading needs at least \(minimum) samples. Open an objective to compare observers separately.")
                    .foregroundStyle(.secondary)
            } else {
                Text("The reports could not be tied to this build. The supplied targets below have no comparable readings.")
                    .foregroundStyle(.secondary)
            }
            ForEach(rollout.objectives.indices,id:\.self) { index in
                objective(at:index)
            }
        }.font(.callout).frame(maxWidth:.infinity,alignment:.leading)
            .padding(12).background(.secondary.opacity(0.06),in:RoundedRectangle(cornerRadius:10))
    }

    private func objective(at index:Int) -> some View {
        let item = rollout.objectives[index]
        let direction = item.direction == "atLeast" ? "≥" : "≤"
        return DisclosureGroup {
            VStack(alignment:.leading,spacing:8) {
                ForEach(rollout.reports) { report in
                    Divider()
                    Text(verbatim:report.observer + " · " + source(report)).fontWeight(.medium)
                    if report.signals.indices.contains(index) {
                        let signal = report.signals[index]
                        verdict(signal.status)
                        ForEach(StagingRollout.cohorts,id:\.self) { role in
                            LabeledContent(role.capitalized) { reading(signal,role) }
                        }
                    } else {
                        Text(verbatim:report.reason).foregroundStyle(.secondary)
                    }
                }
            }.padding(.vertical,5)
        } label:{
            VStack(alignment:.leading,spacing:3) {
                LabeledContent { verdict(item.status) } label:{ Text(verbatim:item.name).bold() }
                Text("Target \(direction) \(item.limit) · Maximum regression \(item.maxRegression)")
                    .monospacedDigit()
            }
        }
    }

    @ViewBuilder private func reading(_ signal:StagingRollout.Signal,_ cohort:String) -> some View {
        if case let .measured(item)? = signal.values[cohort] {
            Text("\(item.value) · \(item.samples) samples").monospacedDigit()
        } else if let count = signal.sampleCounts[cohort] {
            Text("Too few samples · \(count)").foregroundStyle(.orange)
        } else {
            Text("Missing").foregroundStyle(.secondary)
        }
    }
}
