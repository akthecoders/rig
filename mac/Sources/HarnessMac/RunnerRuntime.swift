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
    let issues:[String]
    var needsSave:Bool { block?.issues.contains("save_required") == true }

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
        disputed = historyBlocked && (history["reasons"] as? [String] ?? []).contains("attempt_changed")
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
        case .overLimit: "Reported limit exceeded"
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
                if runtime.blocked {
                    if runtime.disputed {
                        Text("Records disagree about the request time or packet. Inspect the individual receipts before comparing against a limit.")
                    } else if runtime.needsSave && runtime.historyBlocked {
                        Text("Resolve the checkpoint history first. Additional runtime evidence cannot settle conflicting or unavailable records.")
                    } else if let message = runtime.block?.message {
                        if message != actionMessage { Text(verbatim:message) }
                    } else if !runtime.historyBlocked {
                        Text("Inspect the original records before review or repair. Do not retry this attempt.")
                    }
                }
                if !runtime.issues.isEmpty {
                    Text(verbatim:runtime.issues.map { $0.replacingOccurrences(of:"_",with:" ").capitalized }.joined(separator:" · "))
                        .foregroundStyle(.orange)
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
