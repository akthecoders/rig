import SwiftUI

// Only the bounded projection returned by delivery.correlate is displayed.
// The CI snapshot itself stays in Files.
struct GitHubActionsSnapshot {
    struct Attempt:Identifiable {
        let id, jobs, bases:Int
        let result:String
        let updated:Date
    }
    let history:[Attempt]
    let build:Record
    let runID, workflowID, status:String
    let conclusion:String?
    let attempt, pages, jobs, testedBases:Int

    init?(_ row:Record) {
        let version = row.int("schemaVersion")
        guard row.str("source") == "github_actions", [1,2].contains(version),
              row.str("origin") == "supplied_snapshot", !row.str("status").isEmpty,
              [row.str("runId"),row.str("workflowId")].allSatisfy({ id in
                  guard let n = Int(id) else { return false }
                  return n > 0 && String(n) == id
              }), let count = row["totalCount"] as? Int, (1...96).contains(count),
              let bases = row["suppliedTestedBases"] as? Int, (0...count).contains(bases),
              (1...count).contains(row.int("pages")), (1...32).contains(row.int("attempt")),
              row["conclusion"] is NSNull || !row.str("conclusion").isEmpty else { return nil }
        var entries = [Attempt]()
        let supplied = row.obj("build")
        if version == 1 {
            guard row["history"] == nil, row["build"] == nil else { return nil }
        } else {
            guard let attempts = row["history"] as? [Record], (1...32).contains(attempts.count) else { return nil }
            var last = 0, pageTotal = 0
            for (i,step) in attempts.enumerated() {
                let end = step.int("updatedAt"), start = step.int("startedAt")
                let jobs = step.int("totalCount"), pages = step.int("pages")
                guard step.int("attempt") == i+1, start > 0, start >= last, end >= start, end > last,
                      (1...96).contains(jobs), (1...jobs).contains(pages),
                      let tested = step["suppliedTestedBases"] as? Int, (0...jobs).contains(tested),
                      !step.str("status").isEmpty, step["conclusion"] is NSNull || !step.str("conclusion").isEmpty
                else { return nil }
                entries.append(Attempt(id:i+1,jobs:jobs,bases:tested,result:step["conclusion"] as? String ?? step.str("status"),
                                       updated:Date(timeIntervalSince1970:Double(end)/1000)))
                pageTotal += pages
                last = end
            }
            guard pageTotal == row.int("pages"), entries.reduce(0,{ $0+$1.jobs }) == count,
                  entries.reduce(0,{ $0+$1.bases }) == bases else { return nil }
            if row["build"] != nil {
                guard supplied.str("origin") == "supplied_snapshot", !supplied.str("id").isEmpty,
                      ["unknown","reported_match"].contains(supplied.str("status")),
                      !supplied.str("jobId").isEmpty, (1...32).contains(supplied.int("attempt")),
                      supplied.str("status") != "reported_match" ||
                        (row.int("attempt") == entries.count && supplied.int("attempt") == entries.count &&
                         supplied.int("completedAt") > 0 && supplied.int("completedAt") <= supplied.int("observedAt"))
                else { return nil }
            }
        }
        history = entries
        build = supplied
        runID = row.str("runId")
        workflowID = row.str("workflowId")
        status = row.str("status")
        conclusion = row["conclusion"] as? String
        attempt = row.int("attempt")
        pages = row.int("pages")
        jobs = count
        testedBases = bases
    }
}

// Pin the saved version the user chose. A file ID alone can outlive both
// replacement of the snapshot and a create/discard cycle on its draft.
struct DeliveryCorrelationSource: Hashable, Identifiable {
    let id, kind, name, revision, draftRevision, baseDigest: String

    init?(_ row:Record) {
        guard let entry = SourceFileEntry(row), ["decision","ci","release","metrics"].contains(entry.kind),
              row["hasDraft"] as? Bool == false, row["conflict"] as? Bool == false, !entry.changed else { return nil }
        id = entry.id
        name = entry.name
        kind = entry.kind
        revision = entry.revision
        draftRevision = entry.draftRevision
        baseDigest = entry.baseDigest
    }

    var label:String { name + " · Revision " + revision }

    func matches(_ citation:Record, session:String, grant:Record) -> Bool {
        let source = citation.obj("source")
        return citation.str("fileId") == id && source.str("revision") == revision &&
            source.str("routeId") == "snapshot.v1" &&
            source.str("evidenceId") == ["snapshot-v1",id,session,baseDigest,draftRevision].joined(separator:":") &&
            !grant.str("grantId").isEmpty && source.str("grantId") == grant.str("grantId") &&
            !grant.str("grantRevision").isEmpty && source.str("grantRevision") == grant.str("grantRevision")
    }
}

struct DeliveryCorrelationSelection: Equatable {
    var policy, pipeline, release, provider, ledger: DeliveryCorrelationSource?
    var metrics = Set<DeliveryCorrelationSource>()
    var chosen:[DeliveryCorrelationSource] {
        [policy,pipeline,release,provider,ledger].compactMap { $0 } + Array(metrics)
    }
    var distinct:Bool { Set(chosen.map(\.id)).count == chosen.count }

    func fields(draft:Record, taskRevision:String, available:[DeliveryCorrelationSource]) -> Record? {
        let bundle = draft.obj("bundle")
        guard ["draft","reviewed"].contains(draft.str("status")), !draft.str("deliveryId").isEmpty,
              !draft.str("revision").isEmpty, !bundle.str("bundleDigest").isEmpty, !taskRevision.isEmpty,
              bundle.str("taskRevision") == taskRevision, let policy, policy.kind == "decision",
              let pipeline, pipeline.kind == "ci", release == nil || release?.kind == "release",
              [provider,ledger].compactMap({ $0 }).allSatisfy({ $0.kind == "decision" }),
              metrics.count <= 3, metrics.isEmpty || release != nil,
              metrics.allSatisfy({ $0.kind == "metrics" }), distinct, Set(chosen).isSubset(of:Set(available))
        else { return nil }
        var fields:Record = ["deliveryId":draft.str("deliveryId"), "expectedRevision":draft.str("revision"),
                             "expectedTaskRevision":taskRevision, "branchPolicyFileId":policy.id,
                             "pipelineFileId":pipeline.id, "metricFileIds":metrics.map(\.id).sorted()]
        if let release { fields["releaseFileId"] = release.id }
        if let provider { fields["forgeFileId"] = provider.id }
        if let ledger { fields["forgeLedgerFileId"] = ledger.id }
        return fields
    }

    func accepts(_ result:Record, draft:Record, session:String) -> Bool {
        let bundle = draft.obj("bundle"), citations = result.obj("citations")
        let ci = result.obj("ci"), forge = result.obj("forge")
        guard [2,3].contains(result.int("schemaVersion")), result.str("verification") == "supplied_snapshots_only",
              result["executionAllowed"] as? Bool == false, result["applicationAllowed"] as? Bool == false,
              (result["effects"] as? [Any])?.isEmpty == true, forge["submissionAllowed"] as? Bool == false,
              forge["retryAllowed"] == nil || forge["retryAllowed"] as? Bool == false,
              result.str("deliveryId") == draft.str("deliveryId"), result.str("revision") == draft.str("revision"),
              result.str("bundleDigest") == bundle.str("bundleDigest"), !session.isEmpty,
              let grant = bundle.rows("files").first?.obj("source"),
              ci.str("origin") == "supplied_snapshot", ci["coverageComplete"] is Bool,
              ci["githubActions"] == nil || (ci.obj("target").str("provider") == "github" &&
                  GitHubActionsSnapshot(ci.obj("githubActions")) != nil),
              result.obj("release").str("origin") == "supplied_snapshot",
              ["ci","release","forge"].allSatisfy({ !result.obj($0).str("status").isEmpty }),
              let policy, let pipeline,
              policy.matches(citations.obj("policy"),session:session,grant:grant),
              pipeline.matches(citations.obj("pipeline"),session:session,grant:grant),
              let rows = citations["metrics"] as? [Record], rows.count == metrics.count else { return false }
        for (key,expected) in [("release",release),("provider",provider),("ledger",ledger)] {
            if let expected {
                guard expected.matches(citations.obj(key),session:session,grant:grant) else { return false }
            } else if citations[key] != nil { return false }
        }
        let selected = metrics.sorted { $0.id < $1.id }
        guard zip(selected,rows).allSatisfy({ $0.matches($1,session:session,grant:grant) }) else { return false }
        let assessment = result.obj("release")
        if assessment["rollout"] != nil {
            guard release != nil, assessment.str("ciStatus") == ci.str("status"),
                  StagingRollout(assessment,metricFileIDs:selected.map(\.id)) != nil else { return false }
        }
        return true
    }
}

struct DeliveryCorrelationView: View {
    let c:AdaptiveClient
    let draft:Record
    let files:[Record]
    @State private var selection = DeliveryCorrelationSelection()
    @State private var expanded = false
    @State private var stale = false
    @State private var token = UUID()
    @State private var comparison: (choice:DeliveryCorrelationSelection, report:Record, at:Date)?

    private var available:[DeliveryCorrelationSource] { files.compactMap(DeliveryCorrelationSource.init) }
    private var fields:Record? { selection.fields(draft:draft,taskRevision:c.revision,available:available) }
    private var current:Bool {
        guard let project = c.model.projects.first(where:{ $0.str("id") == c.project }),
              project.str("authority") == "local",
              project["lab"] as? Bool == false || project["enabled"] as? Bool == true else { return false }
        return c.current && c.work && c.model.selected && c.model.source == c.project &&
            !c.model.sourceFiles.hasPendingChanges && c.revision == c.model.taskRevision
    }
    private var authority:[String] {
        let project = c.model.projects.first { $0.str("id") == c.project } ?? [:]
        return [c.model.profileID,c.model.context,c.project,c.model.work.str("workItemId"),c.model.work.str("taskId"),
                c.model.session,c.model.taskRevision,project.str("authority"),project.str("localRevision"),
                project.str("grantRevision"),project.str("checkoutGeneration"),draft.str("deliveryId"),
                draft.str("revision"),draft.obj("bundle").str("bundleDigest"),draft.obj("proof").str("proofId")]
    }
    private var relevantIDs:Set<String> {
        let bundle = draft.obj("bundle")
        let ci = draft.obj("ci"), release = draft.obj("release")
        let linked = bundle.rows("files") + release.rows("metrics") +
            [bundle.obj("requirement"),ci.obj("policy"),ci.obj("source"),release.obj("source")]
        return Set(selection.chosen.map(\.id) + linked.map { $0.str("fileId") }.filter { !$0.isEmpty })
    }
    // The delivery pane and the Files editor can refresh separately.
    private var observedFiles:[String:[String]] {
        var versions:[String:[String]] = [:]
        for row in files {
            versions[row.str("fileId")] = [row.str("revision"),row.str("draftRevision"),row.str("baseDigest")]
        }
        for entry in c.model.sourceFiles.entries {
            versions[entry.id,default:[]] += ["editor",entry.revision,entry.draftRevision,entry.baseDigest]
        }
        return versions
    }

    private func clear(stale:Bool = false) {
        token = UUID()
        comparison = nil
        if stale { self.stale = true }
    }
    private func compare() {
        guard current, expanded, !stale, let fields else { return }
        clear()
        let pin = token, chosen = selection, scope = authority, versions = observedFiles, session = c.model.session
        c.perform {
            guard current, token == pin, scope == authority, chosen == selection else { return }
            let reply = try await c.call("delivery.correlate",fields,task:true)
            guard current, token == pin, expanded, !Task.isCancelled, chosen == selection else { return }
            let now = observedFiles
            guard scope == authority, relevantIDs.allSatisfy({ versions[$0] == now[$0] }),
                  chosen.accepts(reply,draft:draft,session:session)
            else { clear(stale:true); return }
            comparison = (chosen,reply,Date.now)
        }
    }

    var body:some View {
        Panel {
            DisclosureGroup("Correlate saved CI, release and forge evidence",isExpanded:$expanded) {
                VStack(alignment:.leading,spacing:12) {
                    if !current || stale {
                        Text("The delivery or its sources need a fresh review. Resolve pending file edits, then refresh the delivery.")
                            .foregroundStyle(.orange)
                    } else {
                        Text("The saved comparison stays on this device. It runs no jobs and saves no changes.")
                            .font(.callout).foregroundStyle(.secondary)
                        instructions
                        picker("Branch policy","decision",$selection.policy)
                        picker("CI inventory","ci",$selection.pipeline)
                        githubInstructions
                        if !["decision","ci"].allSatisfy({ kind in available.contains { $0.kind == kind } }) {
                            Text("Save a branch policy as a Decision and a job inventory as CI in Files. Only snapshots without drafts or conflicts appear here.")
                                .font(.callout)
                        }
                        picker("Release record","release",$selection.release,optional:true)
                            .onChange(of:selection.release) { _,_ in selection.metrics.removeAll() }
                        if selection.release != nil { cohorts }
                        picker("Forge readback","decision",$selection.provider,optional:true)
                        picker("Independent ledger","decision",$selection.ledger,optional:true)
                        if !selection.distinct {
                            Text("Choose separate decisions for the policy, forge readback and ledger.").foregroundStyle(.orange)
                        }
                        Button("Compare evidence",action:compare)
                            .disabled(fields == nil)
                            .accessibilityIdentifier("rig.delivery.correlate")
                        if let comparison, comparison.choice == selection, fields != nil {
                            CorrelationDetails(report:comparison.report,at:comparison.at,metrics:comparison.choice.metrics)
                        }
                        if expanded, c.model.capabilities.contains("deliveryReadback.v1") || c.model.capabilities.contains("deliveryBranchReadback.v1") || c.model.capabilities.contains("deliveryActionsReadback.v1"),
                           draft.str("status") == "reviewed", draft.obj("proof")["current"] as? Bool == true {
                            pullReadback
                        }
                    }
                }.frame(maxWidth:.infinity,alignment:.leading).padding(.top,8)
            }.accessibilityIdentifier("rig.delivery.correlation")
        }
        .privacySensitive()
        .onChange(of:selection) { _,_ in clear() }
        .onChange(of:expanded) { _,open in if !open { clear() } }
        .onChange(of:current) { _,valid in if !valid { clear(stale:true) } }
        .onChange(of:authority) { _,_ in clear(stale:true) }
        .onChange(of:observedFiles) { old,new in
            if relevantIDs.contains(where:{ old[$0] != new[$0] }) { clear(stale:true) }
        }
        .onDisappear { clear() }
    }

    @ViewBuilder private var pullReadback: some View {
        if let project = privatePresentationProject(c.model.projects,id:c.project),
           let patch = SelectedCheckoutPatch(draft,taskRevision:c.revision,generation:project.str("checkoutGeneration")),
           fields != nil, let policy = selection.policy, let pipeline = selection.pipeline {
            let scope = authority, pin = token, choice = selection, versions = observedFiles, ids = relevantIDs
            let input = PullReadbackInput(patch:patch,policy:policy,pipeline:pipeline,session:c.model.session)
                .withBranchEvidence(comparison?.choice == choice ? comparison?.report : nil,draft:draft)
            Divider()
            PullReadbackView(c:c,input:input) {
                let now = observedFiles
                return current && expanded && !stale && token == pin && choice == selection &&
                    authority == scope && ids.allSatisfy { versions[$0] == now[$0] } &&
                    privatePresentationProject(c.model.projects,id:c.project) != nil &&
                    (c.model.capabilities.contains("deliveryReadback.v1") || c.model.capabilities.contains("deliveryBranchReadback.v1") || c.model.capabilities.contains("deliveryActionsReadback.v1"))
            }.id(pin)
        } else if selection.policy == nil || selection.pipeline == nil {
            Text("Select the policy and CI inventory to review an available GitHub comparison through a local relay. Checking the latest run requires version 2 Actions history.")
                .font(.callout).foregroundStyle(.secondary)
        }
    }

    private func picker(_ label:String,_ kind:String,_ value:Binding<DeliveryCorrelationSource?>,optional:Bool = false) -> some View {
        Picker(label,selection:value) {
            Text(optional ? "None" : "Choose a snapshot").tag(nil as DeliveryCorrelationSource?)
            ForEach(available.filter { $0.kind == kind }) { row in
                Text(verbatim:row.label).tag(Optional(row))
            }
        }
    }

    @ViewBuilder private var cohorts:some View {
        Text("Metrics · choose up to three saved snapshots").font(.callout.bold())
        Text("Use separate version 1 cohort files or version 2 staging reports. Keep the formats separate in each comparison.")
            .font(.callout).foregroundStyle(.secondary)
        DisclosureGroup("Prepare a staging comparison") {
            VStack(alignment:.leading,spacing:6) {
                Text("Save the version 1 release record and matching build evidence. In Files, import each supplied staging report as Metrics. One report can show gaps. Agreement needs at least two distinct observers.")
                Text("Use schemaVersion 2, source “rollout_observation” and stage “staging”. Include observer, receiptId, observedAt in epoch milliseconds and the producer’s sourceDigest. Match the release’s repository, head digest, commit, build, artifact and deployment.")
                Text("Each report carries its own candidate, baseline and control readings as version 1 cohorts. Leave unavailable readings out. Rig compares each observer separately and never fills one report with another observer’s values.")
                Text("The stage and observer labels come from supplied records. Rig cannot verify a deployment or the independence of those sources.")
            }.font(.callout).padding(.top,4)
        }
        ForEach(available.filter { $0.kind == "metrics" }) { row in
            Toggle(isOn:Binding(get:{ selection.metrics.contains(row) },set:{ checked in
                if checked { selection.metrics.insert(row) } else { selection.metrics.remove(row) }
            })) { Text(verbatim:row.label) }
            .disabled(!selection.metrics.contains(row) && selection.metrics.count >= 3)
        }
        if selection.metrics.isEmpty {
            Text("Select metrics to compare release objectives.").font(.callout).foregroundStyle(.secondary)
        } else if selection.metrics.count < 3 {
            Text("Version 1 needs all three cohorts for full coverage. Version 2 checks coverage inside each report.")
                .font(.callout).foregroundStyle(.secondary)
        }
    }

    private var instructions:some View {
        let bundle = draft.obj("bundle")
        return DisclosureGroup("Match this patch and choose snapshot versions") {
            VStack(alignment:.leading,spacing:8) {
                Text(verbatim:bundle.str("repository")+" · "+bundle.str("head")+" → "+bundle.str("base")).bold()
                Text(verbatim:"Base digest · "+bundle.str("baseDigest")).font(.caption.monospaced())
                Text(verbatim:"Head digest · "+bundle.str("headDigest")).font(.caption.monospaced())
                Text("Use a v2 or v3 branch policy and a v2 CI inventory for the same target. GitHub Actions exports require a v3 policy. Identify these digests and the exact commits in both files.")
                Text("For independent branch observations, use v3 with branchTips.base and branchTips.head observed after the policy and inventory. Include the tested baseCommit on each attempt.")
                Text("Pair a v1 release with v1 cohort metrics or v2 staging reports. Forge readback and independent ledger use separate v2 Decisions. Compare without either witness to find the exact request identifiers.")
            }.font(.callout).textSelection(.enabled)
        }
    }
    private var githubInstructions:some View {
        DisclosureGroup("Use a GitHub Actions export") {
            VStack(alignment:.leading,spacing:7) {
                Text("In Files, choose Import snapshot and set Kind to CI. Paste one JSON record for a single pull request within the same repository. Select the saved file as the CI inventory above.")
                Text("Use schemaVersion 1, source “github_actions”, the same target as the v3 branch policy, observedAt in epoch milliseconds, the exported run object, perPage and jobPages. Include every page in order, each with page and response. Limit the export to 96 jobs and 96,000 bytes.")
                Text("Include testedBases with jobId and baseCommit for each required job. Branch associations alone cannot show which base a job tested. A single rerun export leaves prior attempts unverified.")
                Text("For history, use schemaVersion 2 with source, target, observedAt, a separate currentRun and every attempt in attempts. Include run, perPage, jobPages and testedBases for each, starting at attempt 1.")
                Text("For deployment evidence, add build with id, repository, repoId, workflowId, runId, attempt, jobId, commit, artifact and observedAt. Supply the latest successful job and its exact SHA-256 artifact digest.")
                Text("Remove secrets before import. Rig compares the supplied records locally. It does not sign in, query GitHub or publish a result.")
            }.font(.callout).textSelection(.enabled).padding(.top,4)
        }
    }
}

private struct CorrelationDetails: View {
    let report:Record
    let at:Date
    let metrics:Set<DeliveryCorrelationSource>
    private let groups = ["candidate","baseline","control"]
    private var ci:Record { report.obj("ci") }
    private var release:Record { report.obj("release") }
    private var forge:Record { report.obj("forge") }

    private func time(_ row:Record,_ key:String = "observedAt") -> String {
        guard let value = row[key] as? Int, value > 0 else { return "Time unavailable" }
        return Date(timeIntervalSince1970:Double(value)/1000).formatted(date:.abbreviated,time:.standard)
    }
    private func status(_ row:Record) -> String {
        row.str("status","unknown").replacingOccurrences(of:"_",with:" ")
    }
    @ViewBuilder private func heading(_ label:String,_ row:Record) -> some View {
        Divider()
        LabeledContent(label) {
            Text(verbatim:status(row)).fontWeight(.semibold)
                .foregroundStyle(["conflict","mismatch","reported_fail","reported_degraded","needs_review"].contains(row.str("status"))
                                 ? Color.orange : Color.primary)
        }.font(.headline)
        if !row.str("reason").isEmpty { Text(verbatim:row.str("reason")) }
    }
    @ViewBuilder private func detail(_ label:String,_ value:String) -> some View {
        if !value.isEmpty {
            VStack(alignment:.leading,spacing:2) {
                Text(verbatim:label).font(.caption).foregroundStyle(.secondary)
                Text(verbatim:value).font(.callout.monospaced()).fixedSize(horizontal:false,vertical:true)
            }
        }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            Text("Supplied observations · compared \(at.formatted(date:.abbreviated,time:.standard))")
                .font(.callout.bold()).accessibilityAddTraits(.updatesFrequently)
            pipeline
            deployment
            readback
        }.frame(maxWidth:.infinity,alignment:.leading).textSelection(.enabled)
    }
    @ViewBuilder private var pipeline:some View {
        heading("Required CI checks",ci)
        if let export = GitHubActionsSnapshot(ci.obj("githubActions")) { githubRun(export) }
        let tips = ci.obj("branchTips")
        if !tips.isEmpty {
            Text(verbatim:"Independent branch observations · "+status(tips))
            Text(verbatim:"Base · "+time(tips,"baseObservedAt")+"   Head · "+time(tips,"headObservedAt"))
                .font(.callout).foregroundStyle(.secondary)
        } else {
            Text(report.int("schemaVersion") == 3 ? "Independent branch comparison unavailable for this target." :
                 "This policy includes no independent branch observations.").font(.callout)
        }
        if ci["coverageComplete"] as? Bool != true {
            Text("Required check coverage is incomplete.").foregroundStyle(.orange)
        }
        if ci["observedAt"] != nil { Text(verbatim:"Inventory observed · "+time(ci)).font(.callout) }
        let target = ci.obj("target")
        DisclosureGroup("Supplied policy target") {
            VStack(alignment:.leading,spacing:6) {
                detail("Repository",target.str("repository"))
                detail("Provider · account · repository ID",[target.str("provider"),target.str("accountId"),target.str("repoId")].joined(separator:" · "))
                detail("Pull request",target.str("pullRequestId"))
                detail("Protection revision",target.str("protectionRevision"))
                ForEach(["base","head"],id:\.self) { key in
                    detail(key.capitalized+" · "+target.str(key),target.str(key+"Commit"))
                    detail(key.capitalized+" digest",target.str(key+"Digest"))
                }
            }.frame(maxWidth:.infinity,alignment:.leading)
        }
        AdaptiveRows(rows:ci.rows("checks")) { row in
            let attempts = row.rows("attempts")
            let title = row.str("name")+" · "+status(row)
            if attempts.isEmpty {
                Text(verbatim:title+" · No attempts").foregroundStyle(.orange)
            } else {
                DisclosureGroup {
                    if row.str("status") == "reported_rerun" {
                        Text("A later pass follows an earlier failure. Review both attempts.").foregroundStyle(.orange)
                    }
                    AdaptiveRows(rows:attempts) { attempt in
                        VStack(alignment:.leading,spacing:5) {
                            Text(verbatim:"Attempt \(attempt.int("attempt")) · "+attempt.str("result")+" · "+time(attempt)).bold()
                            detail("Job · run",attempt.str("jobId")+" · "+attempt.str("runId"))
                            detail("Tested base",attempt.str("baseCommit","Not supplied"))
                            detail("Head",attempt.str("headCommit"))
                            detail("Receipt",attempt.str("receipt"))
                        }.frame(maxWidth:.infinity,alignment:.leading).padding(.vertical,5)
                    }
                } label: {
                    Text(verbatim:title+" · \(attempts.count) "+(attempts.count == 1 ? "attempt" : "attempts"))
                }
            }
        }
    }
    private func githubRun(_ run:GitHubActionsSnapshot) -> some View {
        VStack(alignment:.leading,spacing:6) {
            Label("GitHub Actions · supplied export",systemImage:"doc.text").font(.headline)
            Text(verbatim:"Workflow "+run.workflowID+" · Run "+run.runID+" · Attempt \(run.attempt)")
                .monospacedDigit()
            Text(verbatim:"Reported run · "+run.status.replacingOccurrences(of:"_",with:" ")+" · " +
                (run.conclusion?.replacingOccurrences(of:"_",with:" ") ?? "no conclusion"))
            Text("Job pages · \(run.pages)    Jobs · \(run.jobs)    Supplied tested bases · \(run.testedBases)")
                .monospacedDigit()
            ForEach(run.history) { row in
                VStack(alignment:.leading,spacing:2) {
                    Text(verbatim:"Attempt \(row.id) · "+row.result+" · \(row.jobs) jobs · \(row.bases) reported bases")
                    Text(row.updated.formatted()).foregroundStyle(.secondary).font(.caption)
                }
            }
            if !run.build.isEmpty {
                let build = run.build
                detail("Build",build.str("id"))
                Text(verbatim:"Attempt \(build.int("attempt")) · Job "+build.str("jobId")+" · "+build.str("status").replacingOccurrences(of:"_",with:" "))
                if !build.str("reason").isEmpty { Text(verbatim:build.str("reason")) }
            }
            Text("The reported run and the required checks can differ. Rig has not verified execution or the tested bases with GitHub.")
                .foregroundStyle(.secondary)
        }.font(.callout).frame(maxWidth:.infinity,alignment:.leading)
            .padding(12).background(.secondary.opacity(0.06),in:RoundedRectangle(cornerRadius:10))
            .accessibilityIdentifier("rig.delivery.githubActions")
    }
    @ViewBuilder private var deployment:some View {
        heading(release["rollout"] == nil ? "Release" : "Release · supplied staging reports",release)
        if !release.str("signalStatus").isEmpty {
            detail("Release signals",release.str("signalStatus").replacingOccurrences(of:"_",with:" "))
            detail("CI",release.str("ciStatus").replacingOccurrences(of:"_",with:" "))
        }
        let lineage = release.obj("lineage"), context = release.obj("correlation")
        if !context.isEmpty {
            Text(verbatim:context.str("service")+" · "+context.str("environment")).fontWeight(.medium)
        }
        if !lineage.isEmpty {
            DisclosureGroup("Commit, build and deployment lineage") {
                VStack(alignment:.leading,spacing:6) {
                    detail("Commit",lineage.str("commit"))
                    detail("Build",lineage.str("build"))
                    detail("Artifact",lineage.str("artifact"))
                    detail("Deployment",lineage.str("deployment"))
                    if !context.isEmpty {
                        ForEach(groups,id:\.self) { key in
                            let cohort = context.obj(key)
                            Text(verbatim:key.capitalized+" · "+time(cohort,"start")+" – "+time(cohort,"end")).font(.callout)
                            if key != "candidate" {
                                detail("Deployment",cohort.str("deployment"))
                                detail("Artifact",cohort.str("artifact"))
                            }
                        }
                    }
                }.frame(maxWidth:.infinity,alignment:.leading)
            }
        }
        if let rollout = StagingRollout(release,metricFileIDs:metrics.map(\.id).sorted()) {
            RolloutDetails(rollout:rollout,metrics:metrics,minimum:release["minimumSamples"] as? Int)
        } else if release["rollout"] == nil, !release.rows("objectives").isEmpty {
            Text("At least \(release.int("minimumSamples")) samples per measurement. Missing or undersampled values appear as unavailable.")
                .font(.callout).foregroundStyle(.secondary)
            AdaptiveRows(rows:release.rows("objectives")) { row in
                let objective = row.obj("objective")
                let direction = objective.str("direction") == "atLeast" ? "≥" : "≤"
                VStack(alignment:.leading,spacing:5) {
                    Text(verbatim:objective.str("name")+" · "+status(row)).bold()
                    Text("Target \(direction) \(objective.int("limit")) · Maximum regression \(objective.int("maxRegression"))")
                    ForEach(groups,id:\.self) { key in
                        let metric = row.obj("values").obj(key)
                        LabeledContent(key.capitalized) {
                            if let value = metric["value"] as? Int, let samples = metric["samples"] as? Int {
                                Text("\(value) · \(samples) samples").monospacedDigit()
                            } else { Text("Unavailable").foregroundStyle(.secondary) }
                        }
                    }
                }.font(.callout).padding(.vertical,4)
            }
        }
    }
    @ViewBuilder private var readback:some View {
        heading("Forge",forge)
        if forge["recoveredFromLedger"] as? Bool == true {
            Text("The independent ledger supplied the receipt. No matching provider response was supplied.")
        }
        let receipt = forge.obj("receipt"), fence = forge.obj("fence"), intent = forge.obj("intent")
        if !receipt.isEmpty {
            detail("Reported pull request",receipt.str("pullRequestId"))
            detail("Receipt · "+time(receipt),receipt.str("receiptId"))
            detail("Response digest",receipt.str("responseDigest"))
        }
        if !fence.isEmpty {
            detail("Ledger reports no effect · "+time(fence),fence.str("receiptId"))
        }
        if !intent.isEmpty {
            DisclosureGroup("Forge witness identifiers") {
                VStack(alignment:.leading,spacing:6) {
                    detail("Target digest",intent.str("targetDigest"))
                    detail("Request digest",intent.str("requestDigest"))
                    detail("Operation key",intent.str("operationKey"))
                }.frame(maxWidth:.infinity,alignment:.leading)
            }
        }
        Text("Rig compared saved observations only. It did not authenticate receipts, submit a request or retry one.")
            .font(.callout).foregroundStyle(.secondary)
    }
}
