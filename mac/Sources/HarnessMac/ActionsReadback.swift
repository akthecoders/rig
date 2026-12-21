import SwiftUI

private func runNumber(_ record:Record,_ key:String) -> Int? {
    guard let value = record[key] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(),
          let number = Int(exactly:value.doubleValue), (1...9_007_199_254_740_991).contains(number) else { return nil }
    return number
}

// Reconstruct the GET from the reviewed repository and checked identifiers.
// The attempt identifies the snapshot. Request the run so a rerun is visible.
struct ActionsReadbackTarget:Equatable {
    let project,runID,workflowID:String
    let port,attempt:Int
    var endpoint:String { "http://127.0.0.1:\(port)/repos/\(project)/actions/runs/\(runID)" }
    var summary:String { "Workflow \(workflowID) · Run \(runID) · Reviewed attempt \(attempt)" }

    init(_ reply:Record,input:PullReadbackInput,port:Int,field:String) throws {
        try input.validate(reply,field:field)
        let selected = reply.obj("target")
        project = input.patch.repository
        self.port = port
        runID = selected.str("runId")
        workflowID = selected.str("workflowId")
        guard Set(selected.keys) == ["provider","project","port","runId","workflowId","attempt"],
              selected.str("provider") == "github_actions", runNumber(selected,"port") == port,
              selected.str("project").utf8.elementsEqual(project.utf8),
              DirectResearchTarget(provider:"github_pull",port:String(port),project:project,number:runID) != nil,
              DirectResearchTarget.identifier(workflowID) != nil,
              let reviewed = runNumber(selected,"attempt"), reviewed <= 32 else { throw BridgeError.failed }
        attempt = reviewed
        guard reply.str("endpoint").utf8.elementsEqual(endpoint.utf8) else { throw BridgeError.failed }
    }
}

struct ActionsReadbackReview {
    let target:ActionsReadbackTarget
    let token:String
    let expiry:Date
    private let identity:[String]

    init(_ reply:Record,input:PullReadbackInput,port:Int,now:Date = .now) throws {
        target = try ActionsReadbackTarget(reply,input:input,port:port,field:"actionsToken")
        token = reply.str("actionsToken")
        expiry = try ResearchResourceList.date(reply,"expiresAt")
        identity = input.identity
        guard UUID(uuidString:token)?.uuidString.lowercased() == token,
              expiry > now, expiry.timeIntervalSince(now) <= 60,
              input.patch.reviewExpiry.map({ $0 > now }) ?? true else { throw BridgeError.failed }
    }

    func readFields(_ input:PullReadbackInput,now:Date = .now) -> Record? {
        guard identity == input.identity, now < expiry,
              input.patch.reviewExpiry.map({ $0 > now }) ?? true else { return nil }
        return input.fields.plus(["actionsToken":token])
    }
}

// Keep only the bounded status projection. In particular, never display or
// retain an explanation, job label or other free text from the relay.
struct ActionsReadbackResult {
    struct Run {
        let attempt:Int
        let status:String
        let conclusion:String?
        let observed,updated:Date
        let refsMatch,baseMoved,headMoved:Bool
    }
    let target:ActionsReadbackTarget
    let status,ciStatus,reviewedConclusion:String
    let reviewedJobs:Int
    let reviewedUpdated:Date
    let run:Run?

    init(_ reply:Record,input:PullReadbackInput,review:ActionsReadbackReview,now:Date = .now) throws {
        target = try ActionsReadbackTarget(reply,input:input,port:review.target.port,field:"observation")
        let expiry = try ResearchResourceList.date(reply,"expiresAt")
        let row = reply.obj("observation")
        func flag(_ key:String) -> Bool? {
            guard let value = row[key] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() else { return nil }
            return value.boolValue
        }
        let denied = ["submissionAllowed","retryAllowed","applicationAllowed","executionAllowed"]
        let common:Set<String> = ["version","origin","ciStatus","reviewedAttempt","reviewedStatus","reviewedConclusion",
                                  "reviewedUpdatedAt","reviewedJobs","effects","status","reason"]
        let details:Set<String> = ["observedAt","attempt","runStatus","conclusion","startedAt","updatedAt",
                                   "refsMatch","baseMoved","headMoved"]
        status = row.str("status")
        ciStatus = row.str("ciStatus")
        reviewedConclusion = row.str("reviewedConclusion")
        reviewedUpdated = try ResearchResourceList.date(row,"reviewedUpdatedAt")
        guard review.readFields(input,now:now) != nil, target == review.target, expiry == review.expiry,
              Set(row.keys) == common.union(denied).union(status == "unknown" ? [] : details),
              runNumber(row,"version") == 1, row.str("origin") == "supplied_relay",
              denied.allSatisfy({ flag($0) == false }), (row["effects"] as? [Any])?.isEmpty == true,
              (1...512).contains(row.str("reason").utf8.count),
              ["reported_pass","reported_fail","needs_review"].contains(ciStatus),
              runNumber(row,"reviewedAttempt") == target.attempt, reviewedUpdated <= now,
              row.str("reviewedStatus") == "completed", ["success","failure"].contains(reviewedConclusion),
              let count = runNumber(row,"reviewedJobs"), count <= 96 / target.attempt else { throw BridgeError.failed }
        reviewedJobs = count
        if status == "unknown" { run = nil; return }
        let observed = try ResearchResourceList.date(row,"observedAt")
        let started = try ResearchResourceList.date(row,"startedAt")
        let updated = try ResearchResourceList.date(row,"updatedAt")
        let outcome = row.str("runStatus"), conclusion = row["conclusion"] as? String
        let completed = ["success","failure","cancelled","skipped","neutral","timed_out","action_required","stale","startup_failure"]
        // At review time the 60-second lease starts. Even a comparison
        // returned immediately cannot accept data over 60 seconds older.
        guard started <= updated, updated <= observed, reviewedUpdated <= observed, observed <= now,
              observed >= expiry.addingTimeInterval(-120),
              let attempt = runNumber(row,"attempt"), attempt <= 32,
              let refs = flag("refsMatch"), let base = flag("baseMoved"), let head = flag("headMoved"),
              ["queued","in_progress","completed","requested","waiting","pending"].contains(outcome),
              outcome == "completed" ? completed.contains(conclusion ?? "") : row["conclusion"] is NSNull
        else { throw BridgeError.failed }

        // Reject a contradictory comparison. The saved start time stays in
        // the daemon, so a timing-only change can also be reported here.
        let earlierUpdate = updated < reviewedUpdated
        if attempt < target.attempt || earlierUpdate {
            guard status == "older" else { throw BridgeError.failed }
        } else if attempt > target.attempt {
            guard status == "rerun" else { throw BridgeError.failed }
        } else if !refs {
            guard status == "retargeted" else { throw BridgeError.failed }
        } else if base || head {
            guard status == "moved" else { throw BridgeError.failed }
        } else if status != "changed" {
            let matches = ciStatus == "reported_pass" && conclusion == "success"
            guard updated == reviewedUpdated, conclusion == reviewedConclusion,
                  status == (matches ? "reported_match" : "needs_review") else { throw BridgeError.failed }
        }
        run = Run(attempt:attempt,status:outcome,conclusion:conclusion,observed:observed,updated:updated,
                  refsMatch:refs,baseMoved:base,headMoved:head)
    }

    var guidance:String {
        switch status {
        case "older": "The run or update predates the saved history. Collect a fresh comparison."
        case "rerun": "A later attempt was reported. Review a new history with all attempts and jobs."
        case "retargeted": "The run names different branches. Check the pull request again."
        case "moved": "The run references different commits. Review the current branch tips."
        case "changed": "Run timing or outcome changed. Refresh the export with all jobs."
        case "needs_review": "Run fields match. Review the supplied CI evidence before relying on it."
        case "reported_match": "Run fields match. Job results and the build still require separate evidence."
        default: "Refresh the saved history and collect a current observation after the branch evidence."
        }
    }
}

struct ActionsReadbackDetails:View {
    let report:ActionsReadbackResult
    var body:some View {
        VStack(alignment:.leading,spacing:6) {
            Text(verbatim:report.target.project).font(.headline)
            Text(verbatim:report.target.summary)
            Text(verbatim:"Unverified relay · " + report.status.replacingOccurrences(of:"_",with:" ")).bold()
            Text(verbatim:report.guidance)
            LabeledContent("Saved attempt") {
                Text(verbatim:report.reviewedConclusion + " · " + report.reviewedUpdated.formatted())
            }
            LabeledContent("Jobs in that attempt",value:String(report.reviewedJobs))
            LabeledContent("Supplied CI") { Text(verbatim:report.ciStatus.replacingOccurrences(of:"_",with:" ")) }
            if let run = report.run {
                let outcome = (run.conclusion ?? run.status).replacingOccurrences(of:"_",with:" ")
                LabeledContent("Relay attempt \(run.attempt)") { Text(verbatim:outcome + " · " + run.updated.formatted()) }
                Text("Observed \(run.observed.formatted(date:.abbreviated,time:.standard))").foregroundStyle(.secondary)
                LabeledContent("Branch names") { Text(run.refsMatch ? "Match" : "Differ") }
                LabeledContent("Base commit") { Text(run.baseMoved ? "Differs" : "Matches") }
                LabeledContent("Head commit") { Text(run.headMoved ? "Differs" : "Matches") }
            }
            Text("Only run metadata was compared. No jobs were started or retried. This observation grants no permission to submit or apply changes.")
                .foregroundStyle(.secondary)
        }
    }
}
