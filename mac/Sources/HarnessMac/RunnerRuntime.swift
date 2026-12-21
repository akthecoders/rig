import SwiftUI

// A reconciliation can include evidence from accessible sibling checkpoints.
// Display the daemon's combined account separately from the selected input.
struct RunnerRuntime {
    enum Status:String,Decodable { case unreported, incomplete, conflict, overLimit = "over_limit", reported }
    enum Stop:String,Decodable { case completed, cancelled, timedOut = "timed_out", terminated }
    struct Usage:Decodable {
        let steps,outputBytes,peakMemoryBytes,peakProcesses:Int
    }
    struct Evidence:Decodable {
        let version:Int
        let status:Status
        let issues:[String]
        let message:String
        let runId:String?
        let requestedAt,startedAt,cancelRequestedAt,stoppedAt,elapsedMs,cleanedAt:Int?
        let stopReason:Stop?
        let usage:Usage?

        func matches(_ attempt:Record, disputed:Bool) -> Bool {
            guard version == 1, RunnerRuntime.validIssues(issues), (1...512).contains(message.utf8.count) else { return false }
            if let usage {
                let counters = [usage.steps,usage.outputBytes,usage.peakMemoryBytes,usage.peakProcesses]
                guard counters.allSatisfy({ (0...9_007_199_254_740_991).contains($0) }) else { return false }
            }
            switch status {
            case .unreported,.conflict:
                guard runId == nil, requestedAt == nil, startedAt == nil, cancelRequestedAt == nil,
                      stoppedAt == nil, cleanedAt == nil, elapsedMs == nil, usage == nil, stopReason == nil else { return false }
                return status == .unreported || !issues.isEmpty
            case .reported,.overLimit,.incomplete: break
            }
            guard let runId, teamUUID(runId), let requestedAt, let startedAt,
                  (1...253_402_300_799_999).contains(requestedAt),
                  disputed || requestedAt == attempt.int("requestedAt"), startedAt >= requestedAt,
                  [startedAt,cancelRequestedAt,stoppedAt,cleanedAt].compactMap({ $0 }).allSatisfy({
                      (requestedAt...253_402_300_799_999).contains($0)
                  }) else { return false }
            if let stoppedAt {
                guard stoppedAt >= startedAt, elapsedMs == stoppedAt - startedAt, stopReason != nil,
                      cleanedAt.map({ $0 >= stoppedAt }) ?? true else { return false }
            } else if stopReason != nil || elapsedMs != nil || usage != nil || cleanedAt != nil { return false }
            if status == .reported {
                return issues.isEmpty && usage != nil && cleanedAt != nil && stoppedAt != nil
            }
            return !issues.isEmpty
        }
    }

    struct Block:Decodable {
        let issues:[String]
        let message:String
    }
    let evidence:Evidence?
    let block:Block?
    let blocked:Bool
    let disputed:Bool
    let historyBlocked:Bool
    private let historyUnavailable:Bool
    private let historyReasons:[String]
    let issues:[String]
    var needsSave:Bool { block?.issues.contains("save_required") == true }

    // The same saved checkpoint can appear in both the review and its
    // comparison list. Explain the structured reasons in either place.
    // Never turn an unfamiliar code or an error message into display text.
    private static let explanations = [
        "check_before_runtime_start":"A check predates the reported start of this run.",
        "reported_steps_below_completed_checks":"The reported step count is lower than the number of distinct completed checks.",
        "attempt_changed":"The packet or request time differs across records. The limits cannot be compared.",
        "receipt_changed":"One receipt ID refers to different observations.",
        "different_results":"Result commitments disagree.",
        "different_fences":"Final no-effect records disagree.",
        "effect_and_no_effect":"A commitment conflicts with a denial or final no-effect record.",
        "report_conflict":"The selected or linked check reports conflict.",
        "history_unavailable":"A saved checkpoint or its report cannot be checked.",
        "runtime_reused":"The run ID also appears on another attempt.",
        "observation_reused":"An observation receipt also appears on another attempt.",
        "check_receipt_reused":"A check receipt also appears on another attempt.",
        "different_runtime":"Run IDs or start times disagree.",
        "different_stop":"Stop times or reasons disagree.",
        "different_usage":"Reported resource counts disagree.",
        "different_cleanup":"Reported cleanup times disagree.",
        "cancellation_after_stop":"The cancellation request came after the reported cancellation stop.",
        "started_after_denial":"The records report both a start and a denial before launch.",
        "commit_before_start":"A result commitment predates the reported start.",
        "cancellation_unconfirmed":"The records do not confirm cancellation.",
        "abnormal_stop":"The reported stop was not a normal completion.",
        "stop_unconfirmed":"No stop was confirmed.",
        "cleanup_unconfirmed":"No cleanup was confirmed.",
        "usage_unreported":"Resource use was not reported.",
        "time_limit":"Reported elapsed time exceeds the limit.",
        "step_limit":"Reported steps exceed the limit.",
        "output_limit":"Reported output exceeds the byte limit.",
        "memory_limit":"Reported peak memory exceeds the limit.",
        "process_limit":"Reported peak processes exceed the limit.",
        "linked_runtime":"A linked attempt has unresolved runtime or cleanup evidence.",
        "save_required":"Save the supplemental runtime evidence for this attempt, then reopen its checkpoint."
    ]
    var explanationLines:[String] {
        var seen = Set<String>()
        return (historyReasons + issues).compactMap { code in
            if historyBlocked && code == "save_required" { return nil }
            if disputed && code.hasSuffix("_limit") { return nil }
            let line = Self.explanations[code] ?? "Additional evidence needs inspection."
            return seen.insert(line).inserted ? line : nil
        }
    }
    var blockingGuidance:String {
        if historyUnavailable { return "Review the original checkpoint and report access. Do not retry this attempt." }
        if historyBlocked { return "Compare the conflicting receipts. Do not retry this attempt." }
        return "Inspect the runtime and cleanup evidence before review or repair. Do not retry this attempt."
    }

    private static func validIssues(_ issues:[String]) -> Bool {
        issues.count <= 20 && issues.allSatisfy { $0.range(of:#"^[a-z_]{1,48}\z"#,options:.regularExpression) != nil }
    }
    private static func decode<T:Decodable>(_ type:T.Type,_ value:Any?) throws -> T? {
        guard let value else { return nil }
        guard let row = value as? Record, JSONSerialization.isValidJSONObject(row),
              let data = try? JSONSerialization.data(withJSONObject:row),
              let decoded = try? JSONDecoder().decode(type,from:data) else { throw BridgeError.failed }
        return decoded
    }
    init(_ result:Record) throws {
        let attempt = result.obj("attempt")
        let report = try Self.decode(Evidence.self,result["runtimeEvidence"])
        let restriction = try Self.decode(Block.self,result["runtimeBlock"])
        if let restriction {
            guard !restriction.issues.isEmpty, Self.validIssues(restriction.issues),
                  (1...512).contains(restriction.message.utf8.count) else { throw BridgeError.failed }
        }
        let history = result.obj("attemptHistory")
        historyBlocked = ["conflict","unavailable"].contains(history.str("status"))
        historyUnavailable = history.str("status") == "unavailable"
        historyReasons = historyBlocked ? history["reasons"] as? [String] ?? [] : []
        disputed = historyReasons.contains("attempt_changed")
        if let report, !report.matches(attempt,disputed:disputed) { throw BridgeError.failed }
        let claimed = result.rows("observations").contains { $0.str("kind") == "runtime" || $0["runtime"] != nil }
        let cancelled = attempt.str("state") == "cancelled"
        let needsInspection:Bool
        switch report?.status {
        case nil,.unreported:
            needsInspection = claimed || cancelled || report?.issues.isEmpty == false
        case .reported:
            needsInspection = cancelled || report?.stopReason != .completed || report?.cancelRequestedAt != nil
        case .overLimit,.incomplete,.conflict:
            needsInspection = true
        }
        evidence = report
        block = restriction
        let codes = report?.issues ?? []
        issues = codes + (restriction?.issues ?? []).filter { !codes.contains($0) }
        // A legacy record without any runtime claim remains usable. A
        // cancellation, conflict or missing stop can never fall back to it.
        blocked = needsInspection || restriction != nil || historyBlocked || result.str("resultStatus") == "runtime_blocked" ||
            result.obj("next").str("action") == "inspect_runtime" || !result.str("evidenceBlock").isEmpty
    }
}

struct RunnerRuntimeDetails:View {
    let runtime:RunnerRuntime
    let ceilings:Record
    let actionMessage:String

    private var title:String {
        switch runtime.evidence?.status {
        case .reported: "Stop, usage and cleanup reported"
        case .incomplete: "Incomplete runtime evidence"
        case .conflict: "Runtime evidence conflicts"
        case .overLimit: runtime.disputed ? "Disputed runtime limits" : "Reported limit exceeded"
        case .unreported,nil: "No runtime evidence supplied"
        }
    }
    private func time(_ label:String,_ ms:Int) -> some View {
        let date = Date(timeIntervalSince1970:Double(ms)/1000)
        return LabeledContent(label) {
            Text(verbatim:date.formatted(date:.abbreviated,time:.standard) + " · \(ms) ms").monospacedDigit()
        }
    }
    private func counter(_ label:String,_ n:Int,_ key:String,_ unit:String = "") -> some View {
        let cap = ceilings.int(key)
        return LabeledContent(label) {
            Text(verbatim:String(n) + unit + (cap > 0 && !runtime.disputed ? " · limit \(cap)" + unit : "")).monospacedDigit()
        }
    }
    var body:some View {
        if runtime.evidence?.status == .unreported && !runtime.blocked {
            Text("No runtime, usage or cleanup evidence was supplied.").font(.callout).foregroundStyle(.secondary)
        } else if runtime.blocked || runtime.evidence != nil {
            VStack(alignment:.leading,spacing:6) {
                Text(verbatim:title).fontWeight(.semibold).foregroundStyle(runtime.blocked ? Color.orange : Color.primary)
                if runtime.blocked && actionMessage != runtime.blockingGuidance {
                    Text(verbatim:runtime.blockingGuidance)
                }
                ForEach(runtime.explanationLines,id:\.self) { line in
                    Text(verbatim:line).foregroundStyle(.orange)
                }
                if let facts = runtime.evidence, let id = facts.runId, let start = facts.startedAt {
                    Text(verbatim:"Reported run · " + id).font(.caption.monospaced()).textSelection(.enabled)
                    if let stop = facts.stopReason {
                        LabeledContent("Reported stop",value:stop.rawValue.replacingOccurrences(of:"_",with:" "))
                    } else { Text("Stop unconfirmed").foregroundStyle(.orange) }
                    if let elapsed = facts.elapsedMs {
                        let seconds = runtime.disputed ? 0 : ceilings.int("maxSeconds")
                        LabeledContent("Elapsed time") {
                            Text(verbatim:"\(elapsed) ms" + (seconds > 0 ? " · limit \(seconds) s" : "")).monospacedDigit()
                        }
                    }
                    DisclosureGroup("Supplied times and resource use") {
                        VStack(alignment:.leading,spacing:5) {
                            Text("Times include the exact epoch milliseconds.").foregroundStyle(.secondary)
                            if let request = facts.requestedAt { time("Requested",request) }
                            time("Started",start)
                            if let cancel = facts.cancelRequestedAt { time("Cancellation requested",cancel) }
                            if let stop = facts.stoppedAt { time("Stopped",stop) }
                            if let cleanup = facts.cleanedAt { time("Cleanup reported",cleanup) }
                            else { Text("Cleanup unconfirmed").foregroundStyle(.orange) }
                            if let usage = facts.usage {
                                counter("Steps",usage.steps,"maxSteps")
                                counter("Output",usage.outputBytes,"maxOutputBytes"," bytes")
                                counter("Peak memory",usage.peakMemoryBytes,"maxMemoryBytes"," bytes")
                                counter("Peak processes",usage.peakProcesses,"maxProcesses")
                            } else { Text("Usage unreported").foregroundStyle(.secondary) }
                        }.padding(.vertical,4)
                    }
                }
                Text("Based on supplied records and accessible checkpoints with this attempt ID and epoch. Rig did not run a worker or verify enforcement, cancellation or cleanup.")
                    .foregroundStyle(.secondary)
            }.font(.callout).frame(maxWidth:.infinity,alignment:.leading)
                .padding(10).background(.secondary.opacity(0.06),in:RoundedRectangle(cornerRadius:10))
        }
    }
}
