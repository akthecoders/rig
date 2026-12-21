import SwiftUI

private func branchNumber(_ row:Record,_ key:String,in range:ClosedRange<Int>) -> Int? {
    guard let value = row[key] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(),
          let n = Int(exactly:value.doubleValue), range.contains(n) else { return nil }
    return n
}

// Keep the comparison tied to the exact private delivery and both selected
// citations. No job names or provider response text enter the read permission.
struct BranchReadbackEvidence:Equatable {
    let reviewedCount:Int
    let ciStatus:String
    let evidenceAt, expiresAt:Date
    private let identity:[String]

    init?(_ report:Record, draft:Record, input:PullReadbackInput, now:Date = .now) {
        let patch = input.patch, bundle = draft.obj("bundle"), citations = report.obj("citations")
        let ci = report.obj("ci"), target = ci.obj("target"), tips = ci.obj("branchTips")
        let status = ci.str("status"), checks = ci.rows("checks")
        func flag(_ row:Record,_ key:String,_ expected:Bool) -> Bool {
            guard let n = row[key] as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return false }
            return n.boolValue == expected
        }
        guard let active = SelectedCheckoutPatch(draft,taskRevision:patch.taskRevision,generation:patch.generation),
              active.identity == patch.identity, report.int("schemaVersion") == 3,
              report.str("verification") == "supplied_snapshots_only", flag(report,"executionAllowed",false),
              flag(report,"applicationAllowed",false), (report["effects"] as? [Any])?.isEmpty == true,
              report.str("deliveryId") == patch.id, report.str("revision") == patch.revision,
              report.str("bundleDigest") == patch.digest, let grant = patch.files.first?.obj("source"),
              input.policy.matches(citations.obj("policy"),session:input.session,grant:grant),
              input.pipeline.matches(citations.obj("pipeline"),session:input.session,grant:grant),
              ci.str("origin") == "supplied_snapshot", flag(ci,"coverageComplete",true),
              target.str("provider") == "github", target.str("repository") == patch.repository,
              target.str("base") == patch.base, target.str("head") == patch.head,
              ["baseDigest","headDigest"].allSatisfy({ key in
                  let value = bundle.str(key)
                  return value.range(of:#"^[a-f0-9]{64}\z"#,options:.regularExpression) != nil && target.str(key) == value
              }), ["accountId","repoId","pullRequestId"].allSatisfy({ DirectResearchTarget.identifier(target.str($0)) != nil })
        else { return nil }
        let commits = [target.str("baseCommit"),target.str("headCommit")]
        guard commits[0] != commits[1], commits[0].count == commits[1].count,
              commits.allSatisfy({ value in
                  value.range(of:#"^(?:[a-f0-9]{40}|[a-f0-9]{64})\z"#,options:.regularExpression) != nil &&
                      value.contains { $0 != "0" }
              }), tips.str("origin") == "supplied_snapshot", tips.str("source") == "branch_ref",
              tips.str("status") == "reported_match", let inventory = try? ResearchResourceList.date(ci,"observedAt"),
              let base = try? ResearchResourceList.date(tips,"baseObservedAt"),
              let head = try? ResearchResourceList.date(tips,"headObservedAt"),
              min(base,head) >= inventory, max(base,head) <= now, now.timeIntervalSince(inventory) < 86_400,
              (1...32).contains(checks.count), ["reported_pass","reported_fail","needs_review"].contains(status),
              (status == "reported_fail") == checks.contains(where:{ $0.str("status") == "reported_failed" }),
              status != "reported_pass" || checks.allSatisfy({ $0.str("status") == "reported_passed" }) else { return nil }
        var names = Set<String>()
        for check in checks {
            let name = check.str("name")
            let key = name.precomposedStringWithCompatibilityMapping.lowercased()
                .split(whereSeparator:\.isWhitespace).joined(separator:" ")
            guard !key.isEmpty, name == name.trimmingCharacters(in:.whitespacesAndNewlines),
                  name.unicodeScalars.count <= 120, name.range(of:#"[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]"#,options:.regularExpression) == nil,
                  names.insert(key).inserted, ["reported_passed","reported_failed","reported_rerun"].contains(check.str("status"))
            else { return nil }
        }
        identity = input.identity
        reviewedCount = checks.count
        ciStatus = status == "reported_pass" && draft.obj("ci").str("status") == "reported_fail" ? "needs_review" : status
        evidenceAt = max(base,head)
        expiresAt = inventory.addingTimeInterval(86_400)
    }

    func current(_ input:PullReadbackInput,now:Date = .now) -> Bool {
        input.identity == identity && now >= evidenceAt && now < expiresAt
    }
}

struct BranchReadbackTarget:Equatable {
    let project,branch:String
    let port:Int
    var endpoint:String {
        let segment = branch.replacingOccurrences(of:"/",with:"%2F")
        return "http://127.0.0.1:\(port)/repos/\(project)/branches/\(segment)/protection"
    }

    // Reconstruct the sole allowed GET from the reviewed delivery. The
    // reply must identify this exact base, including case and escaping.
    init(_ reply:Record,input:PullReadbackInput,port:Int,field:String) throws {
        try input.validate(reply,field:field)
        project = input.patch.repository
        branch = input.patch.base
        self.port = port
        let selected = reply.obj("target")
        let repo = #"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}\z"#
        guard Set(selected.keys) == ["provider","port","project","branch"],
              selected.str("provider") == "github_branch_protection",
              branchNumber(selected,"port",in:1024...65535) == port,
              selected.str("project").utf8.elementsEqual(project.utf8),
              selected.str("branch").utf8.elementsEqual(branch.utf8),
              project.utf8.count <= 140, project.range(of:repo,options:.regularExpression) != nil,
              !project.contains(".."), !project.hasSuffix("."),
              (1...120).contains(branch.utf8.count),
              branch.range(of:#"(?i)(?:^|/)(?:users|home|private|var|tmp)/"#,options:.regularExpression) == nil,
              branch.components(separatedBy:"/").allSatisfy({ part in
                  part.range(of:#"^[A-Za-z0-9_][A-Za-z0-9_.-]*\z"#,options:.regularExpression) != nil &&
                      !part.contains("..") && !part.hasSuffix(".") && !part.hasSuffix(".lock")
              }), reply.str("endpoint").utf8.elementsEqual(endpoint.utf8) else { throw BridgeError.failed }
    }
}

struct BranchReadbackReview {
    let target:BranchReadbackTarget
    let token:String
    let expiry:Date
    let evidence:BranchReadbackEvidence

    init(_ reply:Record,input:PullReadbackInput,port:Int,now:Date = .now) throws {
        guard let basis = input.branchEvidence, basis.current(input,now:now) else { throw BridgeError.failed }
        evidence = basis
        target = try BranchReadbackTarget(reply,input:input,port:port,field:"branchToken")
        token = reply.str("branchToken")
        expiry = try ResearchResourceList.date(reply,"expiresAt")
        guard UUID(uuidString:token)?.uuidString.lowercased() == token,
              expiry > now, expiry.timeIntervalSince(now) <= 60,
              input.patch.reviewExpiry.map({ $0 > now }) ?? true else { throw BridgeError.failed }
    }

    func readFields(_ input:PullReadbackInput,now:Date = .now) -> Record? {
        guard input.branchEvidence == evidence, evidence.current(input,now:now), now < expiry,
              input.patch.reviewExpiry.map({ $0 > now }) ?? true else { return nil }
        return input.fields.plus(["branchToken":token])
    }
}

// Keep only a typed projection. No raw names, app IDs, policy text, remote
// explanations, response objects or one-use permissions appear in a result.
struct BranchReadbackResult {
    enum Origins:String {
        case ambiguous, unspecified, reportedApps = "reported_apps"
        var label:String {
            switch self {
            case .ambiguous: "Inventories incomplete or inconsistent"
            case .unspecified: "No app specified for some or all checks"
            case .reportedApps: "App IDs reported for every check"
            }
        }
    }
    struct Counts {
        let reported,missing,additional:Int
    }
    let target:BranchReadbackTarget
    let status,ciStatus:String
    let reviewedCount:Int
    let observed:Date?
    let baseMoved,strict:Bool?
    let origins:Origins?
    let counts:Counts?

    init(_ reply:Record,input:PullReadbackInput,review:BranchReadbackReview,now:Date = .now) throws {
        target = try BranchReadbackTarget(reply,input:input,port:review.target.port,field:"observation")
        let expiry = try ResearchResourceList.date(reply,"expiresAt")
        let row = reply.obj("observation")
        func flag(_ key:String) -> Bool? {
            guard let value = row[key] as? NSNumber, CFGetTypeID(value) == CFBooleanGetTypeID() else { return nil }
            return value.boolValue
        }
        let denied = ["protectionRevisionVerified","originsVerified","effectiveRulesVerified","submissionAllowed",
                      "applicationAllowed","executionAllowed","retryAllowed"]
        var keys:Set<String> = ["version","origin","ciStatus","reviewedCount","effects","status","reason"]
        keys.formUnion(denied)
        status = row.str("status")
        ciStatus = row.str("ciStatus")
        guard review.readFields(input,now:now) != nil, target == review.target, expiry == review.expiry,
              branchNumber(row,"version",in:1...1) == 1, row.str("origin") == "supplied_relay",
              denied.allSatisfy({ flag($0) == false }), (row["effects"] as? [Any])?.isEmpty == true,
              (1...512).contains(row.str("reason").utf8.count),
              ciStatus == review.evidence.ciStatus,
              let expected = branchNumber(row,"reviewedCount",in:1...32), expected == review.evidence.reviewedCount
        else { throw BridgeError.failed }
        reviewedCount = expected
        var time:Date?
        var moved:Bool?
        var rules:Origins?
        var requiresCurrent:Bool?
        var inventory:Counts?
        if row["observedAt"] != nil {
            let observedAt = try ResearchResourceList.date(row,"observedAt")
            guard observedAt >= review.evidence.evidenceAt, observedAt <= now, now.timeIntervalSince(observedAt) <= 60,
                  let changed = flag("baseMoved") else { throw BridgeError.failed }
            time = observedAt
            moved = changed
            keys.formUnion(["observedAt","baseMoved"])
        }
        if status == "unknown" {
            guard moved != true else { throw BridgeError.failed }
        } else if status == "moved" {
            guard moved == true else { throw BridgeError.failed }
        } else {
            guard moved == false, let origin = Origins(rawValue:row.str("origins")) else { throw BridgeError.failed }
            rules = origin
            keys.insert("origins")
            if let setting = flag("strict") {
                requiresCurrent = setting
                keys.insert("strict")
            }
            if origin == .ambiguous {
                guard status == "ambiguous" else { throw BridgeError.failed }
            } else {
                keys.formUnion(["reportedCount","missingCount","additionalCount"])
                guard let reported = branchNumber(row,"reportedCount",in:0...128),
                      let missing = branchNumber(row,"missingCount",in:0...expected),
                      let extra = branchNumber(row,"additionalCount",in:0...reported),
                      expected - missing == reported - extra, reported > 0 || origin == .unspecified
                else { throw BridgeError.failed }
                let unresolved = requiresCurrent == nil || (origin == .unspecified && reported > 0)
                let comparison = missing == 0 && extra == 0 ? "names_match" : "changed"
                guard status == (unresolved ? "ambiguous" : comparison) else { throw BridgeError.failed }
                inventory = Counts(reported:reported,missing:missing,additional:extra)
            }
        }
        guard Set(row.keys) == keys else { throw BridgeError.failed }
        observed = time
        baseMoved = moved
        origins = rules
        strict = requiresCurrent
        counts = inventory
    }
}

struct BranchReadbackDetails:View {
    let report:BranchReadbackResult
    private var guidance:String {
        switch report.status {
        case "moved": "The base commit changed. Refresh branch and CI evidence together."
        case "changed": "The required check names differ. Review the policy for missing or additional checks."
        case "ambiguous": "Check both inventories, app restrictions and the strict setting before relying on this report."
        case "names_match": "Required check names agree. This does not establish that any check ran or passed."
        default: report.observed == nil ?
            "Collect a current observation after the reviewed branch evidence." :
            "The relay supplied no usable check inventory. Branch protection remains unknown."
        }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:6) {
            Text(verbatim:report.target.project + " · " + report.target.branch).font(.headline)
            Text(verbatim:"Unverified relay · " + report.status.replacingOccurrences(of:"_",with:" ")).bold()
            Text(verbatim:guidance)
            if let observed = report.observed, let moved = report.baseMoved {
                Text("Observed \(observed.formatted(date:.abbreviated,time:.standard))").foregroundStyle(.secondary)
                LabeledContent("Base commit") { Text(moved ? "Differs" : "Matches") }
            }
            LabeledContent("Supplied CI") { Text(verbatim:report.ciStatus.replacingOccurrences(of:"_",with:" ")) }
            LabeledContent("Required names in saved policy",value:String(report.reviewedCount))
            if let counts = report.counts {
                LabeledContent("Names reported by relay",value:String(counts.reported))
                LabeledContent("Missing from relay",value:String(counts.missing))
                LabeledContent("Additional on relay",value:String(counts.additional))
            }
            if let origins = report.origins {
                let origin = report.counts?.reported == 0 ? "No reported checks" : origins.label
                LabeledContent("Check origins") { Text(verbatim:origin) }
                LabeledContent("Requires an up-to-date branch") {
                    Text(report.strict.map { $0 ? "Yes" : "No" } ?? "Unknown")
                }
            }
            Text("This comparison cannot verify app identity, the protection revision or effective rules. Rig ran no jobs and changed no policy. It grants no permission to submit or apply changes.")
                .foregroundStyle(.secondary)
        }
    }
}
