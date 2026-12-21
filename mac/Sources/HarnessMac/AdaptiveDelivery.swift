import SwiftUI
import UniformTypeIdentifiers

// The daemon decides eligibility. Only display the exact private identifiers
// for the open selection, never a serialized delivery, task or profile.
enum DeliveryOperatorReference {
    static func text(_ record:Record, profileID:String, projectID:String, work:Record,
                     sessionID:String, taskRevision:String) -> String? {
        let ref = record.obj("operatorReference"), scope = ref.obj("scope"), review = ref.obj("review")
        let proof = record.obj("proof"), bundle = record.obj("bundle")
        let keys = ["projectId","workItemId","taskId","sessionId","deliveryId"]
        guard Set(ref.keys) == ["profileId","scope","review"], Set(scope.keys) == Set(keys),
              Set(review.keys) == ["proofId","expectedTaskRevision","expectedRevision"],
              record.str("status") == "reviewed", proof["current"] as? Bool == true,
              record["evidenceBlock"] == nil, bundle["snapshotRoot"] == nil,
              ref.str("profileId") == profileID, scope.str("projectId") == projectID,
              scope.str("workItemId") == work.str("workItemId"), scope.str("taskId") == work.str("taskId"),
              scope.str("sessionId") == sessionID, scope.str("deliveryId") == record.str("deliveryId"),
              review.str("proofId") == proof.str("proofId"), review.str("expectedTaskRevision") == taskRevision,
              taskRevision == bundle.str("taskRevision"), review.str("expectedRevision") == record.str("revision")
        else { return nil }
        if record["reviewedChecks"] != nil,
           Double(record.obj("reviewedChecks").int("expiresAt")) <= Date().timeIntervalSince1970 * 1000 { return nil }
        let ids = keys.map { scope.str($0) } + [profileID,proof.str("proofId")]
        guard ids.allSatisfy({ $0.wholeMatch(of:/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}/) != nil }),
              [taskRevision,record.str("revision")].allSatisfy({ $0.wholeMatch(of:/[1-9][0-9]{0,17}/) != nil }),
              let data = try? JSONSerialization.data(withJSONObject:ref,options:[.prettyPrinted,.sortedKeys]) else { return nil }
        return String(data:data,encoding:.utf8)
    }
}

// These are logical names from the private file list. Never resolve them
// against a folder or use them to infer a checkout for another repository.
enum DeliverySnapshotPaths {
    static func roots(_ names:[String]) -> [String] {
        guard let first = names.first, names.count <= 10,
              names.allSatisfy({ !$0.hasPrefix("/") && !$0.hasSuffix("/") && !$0.contains("//") }) else { return [] }
        var result = [String]()
        for index in first.indices where first[index] == "/" {
            let root = String(first[..<index])
            guard !root.isEmpty, names.allSatisfy({ repositoryPath($0,root:root) != nil }) else { break }
            result.append(root)
        }
        return result
    }

    static func repositoryPath(_ snapshot:String,root:String) -> String? {
        if root.isEmpty { return snapshot }
        let prefix = root + "/"
        guard snapshot.utf8.starts(with:prefix.utf8), snapshot.utf8.count > prefix.utf8.count else { return nil }
        return String(snapshot.dropFirst(prefix.count))
    }

    static func snapshot(_ path:String,root:String) -> String {
        root.isEmpty ? path : root + "/" + path
    }

    static func label(_ path:String,root:String) -> String {
        root.isEmpty ? path : snapshot(path,root:root) + " → " + path
    }
}

private struct DeliveryPathList: View {
    let root:String
    let paths:[String]

    var body:some View {
        VStack(alignment:.leading,spacing:4) {
            Text("Private snapshot → Repository path").font(.subheadline.bold())
            ForEach(paths.indices,id:\.self) { index in
                Text(verbatim:DeliverySnapshotPaths.label(paths[index],root:root))
                    .font(.callout.monospaced()).textSelection(.enabled)
            }
        }
    }
}

private struct ReviewPatchDocument: FileDocument {
    static var readableContentTypes: [UTType] { [UTType(filenameExtension: "patch") ?? .plainText] }
    let data: Data
    init(_ text: String) { data = Data(text.utf8) }
    init(configuration: ReadConfiguration) throws {
        guard let bytes = configuration.file.regularFileContents else { throw CocoaError(.fileReadCorruptFile) }
        data = bytes
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}

func patchRehearsalSummary(_ preview: Record) -> String? {
    let report = preview.obj("rehearsal"), hash = preview.str("sha256"), count = preview.rows("files").count
    guard Set(report.keys) == ["version","scope","files","patchSha256","roundTrip"],
          let version = report["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1,
          report.str("scope") == "selected_private_snapshots",
          let checked = report["roundTrip"] as? NSNumber, CFGetTypeID(checked) == CFBooleanGetTypeID(), checked.boolValue,
          hash.range(of:#"^[0-9a-f]{64}\z"#,options:.regularExpression) != nil, report.str("patchSha256") == hash,
          let files = report["files"] as? NSNumber, CFGetTypeID(files) != CFBooleanGetTypeID(),
          (1...10).contains(count), files == NSNumber(value:count) else { return nil }
    let noun = count == 1 ? "snapshot" : "snapshots"
    return "Rig verified both patch directions in memory against \(count) selected private \(noun). This check left the checkout untouched."
}

private struct ReviewedPatchView: View {
    let c: AdaptiveClient
    let draft: Record
    @State private var preview: Record = [:]
    @State private var comparison: Record = [:]
    @State private var exporting = false
    @State private var document: ReviewPatchDocument?
    @State private var filename = ""
    @State private var notice = ""

    private var bundle:Record { draft.obj("bundle") }
    private var mapped:Bool { bundle["snapshotRoot"] != nil }
    private var target: Record {
        ["deliveryId":draft.str("deliveryId"), "proofId":draft.obj("proof").str("proofId"),
         "expectedTaskRevision":c.revision, "expectedRevision":draft.str("revision")]
    }

    private func patch(_ direction: String, save: Bool = false, partial: Bool = false) {
        let shown = preview
        var fields = target.plus(["direction":direction])
        if save { fields["previewDigest"] = shown.str("previewDigest") }
        let recover = partial || (save && shown["recovery"] as? Bool == true)
        if recover {
            guard !mapped, !comparison.str("comparisonId").isEmpty else { return }
            fields["comparisonId"] = comparison.str("comparisonId")
            if save { fields["confirmId"] = shown.str("confirmId") }
        }
        c.perform {
            preview = [:]
            notice = ""
            let result: Record
            if recover {
                if save { comparison = [:] }
                result = try await c.call("delivery.recoveryPatch", fields, task:true)
            } else {
                result = try await c.call("delivery.patch", fields, task:true)
            }
            if mapped {
                let expected = bundle.rows("files"), paths = result.rows("files")
                guard result["checkoutComparisonAllowed"] as? Bool == false, result["snapshotRoot"] == nil,
                      result["recovery"] == nil, result.str("direction") == direction,
                      result.str("deliveryId") == draft.str("deliveryId"), result.str("revision") == draft.str("revision"),
                      result.str("proofId") == draft.obj("proof").str("proofId"),
                      result.str("bundleDigest") == bundle.str("bundleDigest"),
                      !expected.isEmpty, paths.count == expected.count,
                      zip(expected,paths).allSatisfy({ file,row in file.str("name").utf8.elementsEqual(row.str("name").utf8) })
                else { throw BridgeError.failed }
            }
            if !save { preview = result; return }
            guard !shown.isEmpty, !result.str("text").isEmpty,
                  result.str("text").utf8.elementsEqual(shown.str("text").utf8),
                  result.str("previewDigest") == shown.str("previewDigest"),
                  result.str("filename") == shown.str("filename") else { throw CocoaError(.fileReadCorruptFile) }
            document = ReviewPatchDocument(result.str("text"))
            filename = result.str("filename")
            exporting = true
        }
    }

    private func compare(confirm: Bool = false) {
        guard !mapped else { return }
        var fields = target
        if confirm {
            guard !comparison.str("consentId").isEmpty else { return }
            fields["consentId"] = comparison.str("consentId")
        }
        c.perform {
            comparison = [:]
            preview = [:]
            comparison = try await c.call("delivery.compareFiles", fields, task:true)
        }
    }

    var body: some View {
        Panel {
            Text("Git patch").font(.headline)
            Text("Review the code, paths and surrounding lines before saving a private copy. Rig leaves your checkout untouched.")
            if mapped {
                Text("Both patch directions use repository paths. The private prefix stays out of patch paths. Checkout comparison is unavailable.")
                    .font(.callout)
                DeliveryPathList(root:bundle.str("snapshotRoot"),paths:bundle.rows("files").map { $0.str("name") })
            }
            HStack {
                Button("Preview patch") { patch("forward") }.accessibilityIdentifier("rig.delivery.patchForward")
                Button("Preview reverse patch") { patch("reverse") }.accessibilityIdentifier("rig.delivery.patchReverse")
                if !mapped {
                    Button("Compare project files") { compare() }.accessibilityIdentifier("rig.delivery.compareFiles")
                }
            }
            if !mapped, !comparison.str("consentId").isEmpty {
                Text("Read these files once? Permission expires in one minute.")
                Text(verbatim:comparison.str("root")).textSelection(.enabled)
                ForEach(comparison["paths"] as? [String] ?? [],id:\.self) { Text(verbatim:$0) }
                HStack {
                    Button("Read and compare") { compare(confirm:true) }.accessibilityIdentifier("rig.delivery.compareConfirm")
                    Button("Cancel") { comparison = [:] }
                }
            } else if !mapped, !comparison.isEmpty {
                Text("Selected contents only. Git history and file modes were outside this check.").font(.caption)
                AdaptiveRows(rows:comparison.rows("files")) { file in
                    Text(verbatim:file.str("name")+" · "+file.str("state"))
                }
                Text(verbatim:comparison.str("message"))
                if !comparison.str("comparisonId").isEmpty {
                    Button("Preview remaining changes") { patch("forward",partial:true) }.accessibilityIdentifier("rig.delivery.finishPartial")
                    Button("Preview partial reversal") { patch("reverse",partial:true) }.accessibilityIdentifier("rig.delivery.reversePartial")
                }
                Button("Dismiss comparison") { comparison = [:]; preview = [:] }
            }
            if !preview.isEmpty {
                Text(verbatim:preview.str("filename")).bold()
                Text(verbatim:"SHA-256 · "+preview.str("sha256")).font(.caption).textSelection(.enabled)
                if let summary = patchRehearsalSummary(preview) {
                    Text(verbatim:summary).font(.callout).accessibilityIdentifier("rig.delivery.patchRehearsal")
                }
                Text(verbatim:preview.str("text")).font(.body.monospaced()).textSelection(.enabled)
                let recover = preview["recovery"] as? Bool == true
                if recover {
                    Text("Before saving, allow Rig to recheck all reviewed files once within a minute. A changed file cancels the export.")
                    Text(verbatim:preview.str("root")).textSelection(.enabled)
                    ForEach(preview["paths"] as? [String] ?? [],id:\.self) { Text(verbatim:$0) }
                }
                HStack {
                    Button(recover ? "Recheck files and save patch…" : "Save patch…") { patch(preview.str("direction"),save:true) }.accessibilityIdentifier("rig.delivery.patchSave")
                    Button("Close preview") { preview = [:] }
                }
            }
            if !notice.isEmpty { Text(verbatim:notice) }
        }
        .fileExporter(isPresented:$exporting,document:document,contentType:ReviewPatchDocument.readableContentTypes[0],
                      defaultFilename:filename) { result in
            switch result {
            case .success: notice = "Patch saved. No checkout change was applied."
            case .failure: notice = "Save unconfirmed. Check the destination before trying again."
            }
            document = nil
        }
    }
}

// Keep this fence above the manifest and evidence pickers. Changing a
// selection must not re-enable an older approval after an uncertain write.
private struct RunnerSaveState {
    var needsRefresh = false
    var uncertain = false
    var savedID = ""
}

struct AdaptiveDeliveryView: View {
    let c:AdaptiveClient
    @State private var list = [Record]()
    @State private var files = [Record]()
    @State private var predecessors = [Record]()
    // Keep the reviewed version in the selection. Refreshing the list must
    // never substitute a newer ticket or a different private review.
    private struct Pin: Hashable {
        let id, version: String
    }
    @State private var requirement: Pin?
    @State private var predecessor: Pin?
    @State private var refreshID = UUID()
    @State private var selected = [String:String]()
    @State private var snapshotRoot = ""
    @State private var draftPins = [String:String]()
    @State private var draftTaskRevision = ""
    @State private var selectionNotice = ""
    @State private var draft:Record = [:]
    @State private var repo = ""
    @State private var base = ""
    @State private var head = ""
    @State private var summary = ""
    @State private var checks = ""
    @State private var risks = ""
    @State private var findings = ""
    @State private var questions = ""
    @State private var title = ""
    @State private var bodyText = ""
    @State private var rollback = ""
    @State private var policy = ""
    @State private var ci = ""
    @State private var release = ""
    @State private var metrics = Set<String>()
    @State private var editing = false
    @State private var review = false
    @State private var coordinating = false
    @State private var runnerSave = RunnerSaveState()
    @State private var panelReviewExpiry:ContinuousClock.Instant?
    @State private var needsDeliveryCheck = false

    private var checksExpired:Bool {
        draft["reviewedChecks"] != nil && !(panelReviewExpiry.map { ContinuousClock.now < $0 } ?? false)
    }
    private var refreshRequired:Bool { needsDeliveryCheck || checksExpired }

    private var changes:[Record] { files.filter { ["source","contract","ci","test"].contains($0.str("kind")) &&
        $0["hasDraft"] as? Bool == true && $0["changed"] as? Bool == true && $0["conflict"] as? Bool == false } }
    private var selectedNames:[String] {
        changes.filter { selected[$0.str("fileId")] != nil }.map { $0.str("name") }
    }
    private var canPrepare:Bool {
        draftTaskRevision == c.revision && (1...10).contains(selected.count) &&
        selected.allSatisfy { draftPins[$0.key] == $0.value } &&
        (snapshotRoot.isEmpty || DeliverySnapshotPaths.roots(selectedNames).contains(snapshotRoot))
    }
    private func refreshDrafts(_ snapshots:Record) {
        defer { if selected.isEmpty { snapshotRoot = "" } }
        files = snapshots.rows("files")
        let offer = snapshots.obj("deliveryDraftPins")
        draftPins = [:]
        draftTaskRevision = ""
        selectionNotice = offer.isEmpty ? "Update the local daemon to prepare a bundle from exact draft revisions." :
            "The task or draft list could not be verified. Reopen the task and refresh the selection."
        guard let version = offer["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1,
              !c.revision.isEmpty, offer.str("taskRevision") == c.revision,
              let rows = offer["files"] as? [Record], rows.count == changes.count else { selected = [:]; return }
        var pins = [String:String]()
        for row in rows {
            let id = row.str("fileId"), pin = row.str("pin")
            guard !id.isEmpty, pins[id] == nil, pin.range(of:#"^[a-f0-9]{64}\z"#, options:.regularExpression) != nil
            else { selected = [:]; return }
            pins[id] = pin
        }
        guard Set(changes.map { $0.str("fileId") }) == Set(pins.keys) else { selected = [:]; return }
        draftPins = pins
        draftTaskRevision = c.revision
        selectionNotice = ""
        if selected.contains(where: { pins[$0.key] != $0.value }) {
            selected = [:]
            selectionNotice = "A selected draft changed or is unavailable. Check the current files and choose all drafts again."
        }
    }
    private func lines(_ s:String) -> [String] { s.components(separatedBy:.newlines).map { $0.trimmingCharacters(in:.whitespaces) }.filter { !$0.isEmpty } }
    private func load(refresh token:UUID = UUID()) async throws {
        refreshID = token
        let deliveries = try await c.call("delivery.list",task:true)
        let snapshots = try await c.call("file.list",task:true)
        guard refreshID == token else { throw CancellationError() }
        list = deliveries.rows("items")
        predecessors = deliveries.rows("predecessors").filter {
            !$0.str("deliveryId").isEmpty && !$0.str("proofId").isEmpty
        }
        refreshDrafts(snapshots)
    }
    private func bindAssessment(_ r:Record) {
        panelReviewExpiry = nil
        if let ms = r.obj("reviewedChecks")["expiresAt"] as? Int, (1...253402300799999).contains(ms) {
            panelReviewExpiry = ContinuousClock.now + .seconds(Date(timeIntervalSince1970:Double(ms)/1000).timeIntervalSinceNow)
        }
        draft = r
        needsDeliveryCheck = false
    }
    private func choose(_ r:Record) {
        refreshID = UUID()
        let same = !r.isEmpty && r.str("deliveryId") == draft.str("deliveryId") && r.str("revision") == draft.str("revision")
        runnerSave = RunnerSaveState(savedID:same ? runnerSave.savedID : "")
        bindAssessment(r)
        resetFields(r)
    }
    private func resetFields(_ r:Record) {
        let plan = r.obj("plan"), critique = r.obj("critique"), pr = r.obj("pr")
        summary = plan.str("summary"); checks = (plan["checks"] as? [String] ?? []).joined(separator:"\n")
        risks = (plan["risks"] as? [String] ?? []).joined(separator:"\n")
        findings = (critique["findings"] as? [String] ?? []).joined(separator:"\n")
        questions = (critique["openQuestions"] as? [String] ?? []).joined(separator:"\n")
        title = pr.str("title"); bodyText = pr.str("body"); rollback = pr.str("rollback")
        repo = r.obj("bundle").str("repository"); base = r.obj("bundle").str("base"); head = r.obj("bundle").str("head")
        policy = r.obj("ci").obj("policy").str("fileId"); ci = r.obj("ci").obj("source").str("fileId")
        release = r.obj("release").obj("source").str("fileId"); metrics = Set(r.obj("release").rows("metrics").map { $0.str("fileId") })
        selected = [:]; snapshotRoot = ""; editing = r.isEmpty; review = false
        requirement = nil; predecessor = nil
    }

    private func returnToDelivery() {
        // A lost save reply never reaches didSave. Fence the previous
        // selection even on that exit, without retrying a write.
        needsDeliveryCheck = !draft.isEmpty
        coordinating = false
        guard !draft.isEmpty, c.message.isEmpty, !runnerSave.needsRefresh else { return }
        c.perform { try await recheckSelection() }
    }
    private func recheckSelection() async throws {
        let id = draft.str("deliveryId"), revision = draft.str("revision"), selection = refreshID
        guard !id.isEmpty, !revision.isEmpty else { return }
        let current = try await c.call("delivery.get",["deliveryId":id],task:true)
        guard !coordinating, selection == refreshID, current.str("deliveryId") == id else { return }
        if current.str("status") == "unavailable" { choose(current); return }
        guard current.str("revision") == revision else {
            c.message = "This delivery has a newer revision. Keep a copy of any notes before opening it from Saved deliveries."
            return
        }
        // Only replace the saved assessment. Keep the user's edits and
        // attachment choices bound to the original delivery revision.
        bindAssessment(current)
    }
    private var requirements: [Record] {
        files.filter {
            ["ticket","decision"].contains($0.str("kind")) && $0["hasDraft"] as? Bool == false &&
                $0["conflict"] as? Bool == false && !$0.str("fileId").isEmpty && !$0.str("revision").isEmpty
        }
    }
    private var missingRequirement: Bool {
        guard let requirement else { return false }
        return !requirements.contains { $0.str("fileId") == requirement.id && $0.str("revision") == requirement.version }
    }
    private var missingPredecessor: Bool {
        guard let predecessor else { return false }
        return !predecessors.contains { $0.str("deliveryId") == predecessor.id && $0.str("proofId") == predecessor.version }
    }
    private var deliveryPlan: Record {
        var plan: Record = ["summary":summary, "checks":lines(checks), "risks":lines(risks)]
        guard draft.isEmpty else { return plan }
        if let requirement {
            plan["requirementFileId"] = requirement.id
            plan["requirementRevision"] = requirement.version
        }
        if let predecessor {
            plan["afterDeliveryId"] = predecessor.id
            plan["afterProofId"] = predecessor.version
        }
        return plan
    }
    @ViewBuilder private var linkPickers: some View {
        Text("Private reviews only").font(.subheadline.bold())
        Picker("Requirement", selection: $requirement) {
            Text("Use draft requirement if linked").tag(nil as Pin?)
            AdaptiveRows(rows:requirements) { file in
                let pin = Pin(id:file.str("fileId"), version:file.str("revision"))
                Text(verbatim:file.str("name")+" · Revision "+pin.version).tag(Optional(pin))
            }
            if missingRequirement { Text("Requirement changed or unavailable").tag(requirement) }
        }
        Picker("Review after", selection: $predecessor) {
            Text("No earlier review linked").tag(nil as Pin?)
            AdaptiveRows(rows:predecessors) { row in
                let pin = Pin(id:row.str("deliveryId"), version:row.str("proofId"))
                let label = row.str("repository")+" · Revision "+row.str("revision")+" · "+String(pin.id.prefix(8))
                Text(verbatim:label).tag(Optional(pin))
            }
            if missingPredecessor { Text("Earlier review changed or unavailable").tag(predecessor) }
        }
        if missingRequirement || missingPredecessor {
            Text("Choose a current version or clear the unavailable link before preparing this bundle.").foregroundStyle(.orange)
        } else {
            Text("Link a saved ticket or decision and a reviewed delivery from another task in this work item. Links are fixed when you prepare the bundle.")
                .font(.callout).foregroundStyle(.secondary)
        }
    }
    @ViewBuilder private var savedLinks: some View {
        let bundle = draft.obj("bundle")
        let ticket = bundle.obj("requirement"), earlier = bundle.obj("after")
        if !ticket.isEmpty || !earlier.isEmpty {
            Text("Private reviews only").font(.subheadline.bold())
            if !ticket.isEmpty {
                let id = ticket.str("fileId"), revision = ticket.obj("source").str("revision")
                let name = files.first { $0.str("fileId") == id && $0.str("revision") == revision }?.str("name") ?? id
                LabeledContent("Requirement", value:name+" · Revision "+revision).textSelection(.enabled)
            }
            if !earlier.isEmpty {
                let order = (earlier["order"] as? [String] ?? [earlier.str("deliveryId")]) + [draft.str("deliveryId")]
                LabeledContent("Earlier review", value:earlier.str("repository")+" · Revision "+earlier.str("revision"))
                LabeledContent("Delivery order", value:order.map { String($0.prefix(8)) }.joined(separator:" → "))
                    .textSelection(.enabled)
                Text(verbatim:"Earlier review receipt · "+earlier.str("proofId")).font(.caption).textSelection(.enabled)
            }
        }
    }
    private func save(_ op:String, _ fields:Record) {
        guard !refreshRequired, !runnerSave.needsRefresh else { return }
        var input = fields.plus(["expectedTaskRevision":c.revision])
        if !draft.isEmpty { input["deliveryId"] = draft.str("deliveryId"); input["expectedRevision"] = draft.str("revision") }
        c.perform { choose(try await c.call("delivery."+op,input,task:true)); try await load() }
    }
    private func recordReview(_ fields:Record) async throws {
        let selected = refreshID, id = draft.str("deliveryId"), revision = draft.str("revision")
        let digest = draft.str("reviewDigest"), bundle = draft.obj("bundle").str("bundleDigest")
        guard !refreshRequired, !runnerSave.needsRefresh, !id.isEmpty, !digest.isEmpty, !bundle.isEmpty,
              let prior = Int(revision), (1..<32).contains(prior), c.page == .delivery,
              fields.str("deliveryId") == id, fields.str("expectedRevision") == revision,
              fields.str("expectedTaskRevision") == c.revision, fields.str("reviewDigest") == digest
        else { throw BridgeError.failed }
        let saved = try await c.call("delivery.review",fields,task:true)
        guard refreshID == selected, c.page == .delivery, draft.str("deliveryId") == id,
              draft.str("revision") == revision else { return }
        let next = String(prior + 1)
        guard saved.str("deliveryId") == id, saved.str("revision") == next else {
            needsDeliveryCheck = true
            throw BridgeError.failed
        }
        // The receipt is durable even if refreshing fails. Only a matching
        // read may restore current evidence, patch controls and guidance.
        let proof = saved.obj("proof"), proofID = proof.str("proofId")
        let pin = fields["checkReview"] == nil ? digest : fields.obj("checkReview").str("pin")
        let matched = !proofID.isEmpty && !pin.isEmpty && proof.str("reviewedRevision") == revision &&
            proof.str("reviewDigest") == pin && proof.str("bundleDigest") == bundle
        choose(["deliveryId":id,"revision":next,"status":"unavailable","reviewReceipt":true,
                "receiptID":matched ? proofID : ""])
        guard matched else { return }
        let token = UUID()
        try await load(refresh:token)
        guard refreshID == token, c.page == .delivery else { return }
        let fresh = try await c.call("delivery.get",["deliveryId":id],task:true)
        guard refreshID == token, c.page == .delivery, draft.str("receiptID") == proofID,
              fresh.str("deliveryId") == id, fresh.str("revision") == next, fresh.str("status") == "reviewed",
              fresh.obj("proof")["current"] as? Bool == true, fresh.obj("proof").str("proofId") == proofID,
              fresh.obj("proof").str("reviewDigest") == pin, fresh.obj("bundle").str("bundleDigest") == bundle,
              fresh.obj("bundle").str("taskRevision") == c.revision else { return }
        choose(fresh)
    }
    var body:some View {
        if coordinating {
            AdaptiveCoordinatedChangeView(c:c,availableFiles:files,close:returnToDelivery,didSave:{
                needsDeliveryCheck = !draft.isEmpty
                try await load()
            })
        } else {
            deliveries
        }
        Color.clear.frame(height:0).onAppear { c.perform { try await load() } }
            .task(id:panelReviewExpiry) {
                guard let expiry = panelReviewExpiry else { return }
                do { try await ContinuousClock().sleep(until:expiry,tolerance:.zero) } catch { return }
                if !Task.isCancelled, panelReviewExpiry == expiry { panelReviewExpiry = nil }
            }
            .confirmationDialog("Record a private review of these exact drafts and observations?",isPresented:$review) {
                Button("Record private review") {
                    guard !refreshRequired, !runnerSave.needsRefresh, draft.str("evidenceBlock").isEmpty,
                          !draft.str("reviewDigest").isEmpty else { return }
                    let fields:Record = ["deliveryId":draft.str("deliveryId"),"expectedRevision":draft.str("revision"),
                                         "expectedTaskRevision":c.revision,"reviewDigest":draft.str("reviewDigest")]
                    c.perform { try await recordReview(fields) }
                }.accessibilityIdentifier("rig.delivery.recordReview")
            } message: { Text(verbatim:PanelConfirmation.recordReview.message) }
            .panelConfirmation(.recordReview,open:review,client:c)
    }
    @ViewBuilder private var deliveries: some View {
        HStack {
            Menu("Saved deliveries") {
                AdaptiveRows(rows:list) { r in Button(r.str("lastAction").capitalized+" · "+String(r.str("deliveryId").prefix(8))) {
                    c.perform { choose(try await c.call("delivery.get",["deliveryId":r.str("deliveryId")],task:true)) }
                } }
            }.disabled(list.isEmpty)
            Button("New delivery") { choose([:]) }.panelVoiceControl(.newDelivery)
            Button("Coordinate file changes") { coordinating = true }.panelVoiceControl(.coordinate)
            Spacer()
            Button("Refresh") { c.perform {
                needsDeliveryCheck = !draft.isEmpty
                try await load()
                if !draft.isEmpty {
                    if editing { try await recheckSelection() }
                    else { choose(try await c.call("delivery.get",["deliveryId":draft.str("deliveryId")],task:true)) }
                }
            } }.panelVoiceControl(.refresh)
        }
        if draft.isEmpty || editing { editor } else { detail }
    }
    @ViewBuilder private var draftPicker:some View {
        if !selectionNotice.isEmpty { Text(verbatim:selectionNotice).foregroundStyle(.orange) }
        if !draftTaskRevision.isEmpty && draftTaskRevision != c.revision {
            Text("The task changed. Refresh the draft list before preparing a bundle.").foregroundStyle(.orange)
        }
        if changes.isEmpty { Text("Save a changed source, test, contract or CI draft in Files to prepare a delivery.").foregroundStyle(.secondary) }
        AdaptiveRows(rows:changes) { f in
            let id = f.str("fileId"), pin = draftPins[id]
            Toggle(isOn:Binding(get:{ pin != nil && selected[id] == pin },set:{ on in
                guard let pin, draftPins[id] == pin, draftTaskRevision == c.revision else { return }
                selected[id] = on ? pin : nil
                selectionNotice = snapshotRoot.isEmpty ? "" : "The selection changed. Choose the snapshot directory again to shorten the paths."
                snapshotRoot = ""
            })) {
                Text(verbatim:f.str("name")+" · Snapshot "+f.str("revision")+" · Draft "+f.str("draftRevision"))
            }.disabled(pin == nil || draftTaskRevision != c.revision || (selected.count >= 10 && selected[id] == nil))
        }
        if !selected.isEmpty { pathPicker }
    }
    @ViewBuilder private var pathPicker:some View {
        let names = selectedNames, roots = DeliverySnapshotPaths.roots(names), selection = selected
        if !roots.isEmpty {
            Picker("Private snapshot directory",selection:Binding(get:{ snapshotRoot },set:{ root in
                guard selection == selected, draftTaskRevision == c.revision,
                      root.isEmpty || roots.contains(root) else { return }
                snapshotRoot = root
                selectionNotice = ""
            })) {
                Text("Keep full paths").tag("")
                ForEach(roots,id:\.self) { root in Text(verbatim:"Remove " + root + "/").tag(root) }
            }.disabled(draftTaskRevision != c.revision)
                .accessibilityIdentifier("rig.delivery.snapshotRoot")
        } else if names.count > 1, names.contains(where:{ $0.contains("/") }) {
            Text("These drafts share no directory. The patch will use their full paths.")
                .font(.callout).foregroundStyle(.secondary)
        }
        if !snapshotRoot.isEmpty {
            let paths = names.compactMap { DeliverySnapshotPaths.repositoryPath($0,root:snapshotRoot) }
            if paths.count == selected.count {
                DeliveryPathList(root:snapshotRoot,paths:paths)
                Text("This mapping stays with the delivery and its repairs. Review privately or export a portable patch. Checkout comparison is unavailable.")
                    .font(.callout).foregroundStyle(.secondary)
            } else {
                Text("The directory no longer matches every selected file. Reselect the drafts.").foregroundStyle(.orange)
            }
        }
    }
    private var editor:some View {
        Panel {
            Text(draft.isEmpty ? "Prepare a private delivery" : "Edit delivery notes").font(.headline)
            if !draft.isEmpty, refreshRequired || draft["canReviseEvidence"] as? Bool != true {
                Text("Refresh the assessment or prepare a new bundle. Keep a copy of any notes before leaving this editor.")
                    .foregroundStyle(.orange)
            }
            if draft.isEmpty {
                TextField("Repository label (owner/repository)",text:$repo)
                HStack { TextField("Base ref",text:$base); TextField("Head ref",text:$head) }
                draftPicker
                linkPickers
            } else if let root = draft.obj("bundle")["snapshotRoot"] as? String {
                DeliveryPathList(root:root,paths:draft.obj("bundle").rows("files").map { $0.str("name") })
            }
            TextField("Plan summary",text:$summary,axis:.vertical)
            TextField("Proposed checks, one per line",text:$checks,axis:.vertical)
            TextField("Risks, one per line",text:$risks,axis:.vertical)
            TextField("Critique findings, one per line",text:$findings,axis:.vertical)
            TextField("Open questions, one per line",text:$questions,axis:.vertical)
            TextField("Proposed PR title",text:$title)
            TextField("PR description",text:$bodyText,axis:.vertical)
            TextField("Rollback plan",text:$rollback,axis:.vertical)
            HStack {
                Button(draft.isEmpty ? "Prepare private bundle" : "Save revision") {
                    var fields:Record = ["plan":deliveryPlan,
                                         "critique":["findings":lines(findings),"openQuestions":lines(questions)],
                                         "pr":["title":title,"body":bodyText,"rollback":rollback]]
                    if draft.isEmpty {
                        guard canPrepare else { return }
                        let pins = selected.sorted { $0.key < $1.key }.map { ["fileId":$0.key,"pin":$0.value] }
                        fields = fields.plus(["repository":repo,"base":base,"head":head,
                                              "fileIds":selected.keys.sorted(),"draftPins":pins])
                        if !snapshotRoot.isEmpty { fields["snapshotRoot"] = snapshotRoot }
                    }
                    save(draft.isEmpty ? "prepare" : "update",fields)
                }.disabled([title,bodyText,rollback,summary].contains { $0.isEmpty } ||
                    !draft.isEmpty && (refreshRequired || draft["canReviseEvidence"] as? Bool != true) ||
                    draft.isEmpty && (!canPrepare || repo.isEmpty || base.isEmpty || head.isEmpty || missingRequirement || missingPredecessor))
                .buttonStyle(.borderedProminent)
                if !draft.isEmpty { Button("Cancel") { resetFields(draft) } }
            }
        }
    }
    private func sourcePicker(_ label:String,_ kind:String,_ value:Binding<String>) -> some View {
        Picker(label,selection:value) {
            Text("No attachment").tag("")
            AdaptiveRows(rows:files.filter { $0.str("kind") == kind }) { f in Text(verbatim:f.str("name")).tag(f.str("fileId")) }
        }
    }
    private var checkPanel:@MainActor (AdaptiveClient) async throws -> Bool {
        let id = draft.str("deliveryId"), revision = draft.str("revision"), status = draft.str("status")
        let digest = draft.str("reviewDigest"), proof = draft.obj("proof").str("proofId")
        let valid = draft.obj("proof")["current"] as? Bool
        let notes = draft.obj("critique")["assessment"] as? [String]
        return { client in
            guard !id.isEmpty, !revision.isEmpty else { return false }
            let live = try await client.call("delivery.get",["deliveryId":id],task:true)
            return live.str("deliveryId") == id && live.str("revision") == revision &&
                live.str("status") == status && live.str("reviewDigest") == digest &&
                live.obj("proof").str("proofId") == proof && (live.obj("proof")["current"] as? Bool) == valid &&
                (live.obj("critique")["assessment"] as? [String]) == notes
        }
    }
    private var panelEvidence:PanelEvidence {
        let count = draft.obj("bundle").rows("files").count
        let findings = (draft.obj("critique")["assessment"] as? [String] ?? []).count
        let state:PanelEvidence.State
        if runnerSave.needsRefresh || review {
            state = runnerSave.uncertain || review ? .pending : .stale
        } else if refreshRequired {
            state = .stale
        } else if draft.str("status") == "unavailable" {
            return PanelEvidence(state:.unavailable,count:0,attention:0)
        } else if draft.str("status") == "draft" {
            state = .draft
        } else if draft.str("status") == "reviewed", draft.obj("proof")["current"] as? Bool == true {
            state = .reviewed
        } else {
            state = .stale
        }
        return PanelEvidence(state:state,count:count,attention:runnerSave.needsRefresh || refreshRequired ? 0 : findings)
    }
    private func panelStatus(_ value:PanelEvidence) -> String {
        let prefix = value.state.rawValue.capitalized + " · Revision " + draft.str("revision")
        if value.state == .unavailable { return prefix }
        let files = value.count == 1 ? "1 file" : "\(value.count) files"
        let notes = value.attention == 1 ? "1 assessment note" : "\(value.attention) assessment notes"
        return prefix + " · " + files + " · " + (runnerSave.needsRefresh || refreshRequired ? "Refresh required" : notes)
    }
    @ViewBuilder private var operatorReference:some View {
        let model = c.model
        if c.current, c.work, !c.busy, c.message.isEmpty, model.source == c.project,
           !model.capabilities.contains("centralBoard.v1"),
           privatePresentationProject(model.projects,id:c.project) != nil,
           let text = DeliveryOperatorReference.text(draft,profileID:model.profileID,projectID:c.project,
                                                     work:model.work,sessionID:model.session,taskRevision:c.revision) {
            Panel {
                DisclosureGroup("Private operator reference") {
                    Text("Keep these identifiers on this device. The operator must recheck this selection. This fragment grants no execution or checkout access.")
                        .foregroundStyle(.secondary)
                    ForEach(draft["operatorGuidance"] as? [String] ?? [],id:\.self) { line in
                        Text(verbatim:line).font(.callout)
                    }
                    Text(verbatim:text).font(.callout.monospaced()).textSelection(.enabled)
                        .fixedSize(horizontal:false,vertical:true).privacySensitive()
                }.accessibilityIdentifier("rig.delivery.operatorReference")
            }.id(refreshID)
        }
    }
    private var detail:some View {
        VStack(alignment:.leading,spacing:13) {
            let fact = panelEvidence
            let showAssessment = !runnerSave.needsRefresh && !refreshRequired
            Panel {
                let expiry = fact.state == .reviewed ? panelReviewExpiry : nil
                let rows = draft.obj("bundle").rows("files")
                Text(verbatim:draft.obj("pr").str("title","Delivery")).font(.title3.bold())
                Text(verbatim:panelStatus(fact)).foregroundStyle(.tint)
                    .panelVoiceEvidence(fact,entity:refreshID,expiry:expiry,recheck:checkPanel)
                if draft["reviewReceipt"] as? Bool == true {
                    Text("Private review recorded. Refresh to check the latest evidence and any operator guidance. No need to submit the review again.")
                        .foregroundStyle(.orange)
                    if !draft.str("receiptID").isEmpty {
                        Text(verbatim:"Receipt · " + draft.str("receiptID")).font(.caption).textSelection(.enabled)
                    }
                }
                if runnerSave.needsRefresh {
                    Text(runnerSave.uncertain ?
                        "Checkpoint save unconfirmed. Refresh this delivery and inspect its saved history before any further review or save." :
                        "Checkpoint saved. Refresh this delivery before relying on an earlier review or recording another decision.")
                        .foregroundStyle(.orange)
                } else if refreshRequired {
                    Text(needsDeliveryCheck ?
                         "Refresh the delivery to check the current drafts and review." :
                         "The supplied checks expired. Refresh the delivery before reviewing the evidence.")
                        .foregroundStyle(.orange)
                }
                Text(verbatim:[repo,base,head].filter { !$0.isEmpty }.joined(separator:" · "))
                if draft.str("status") != "unavailable" {
                    if let root = draft.obj("bundle")["snapshotRoot"] as? String {
                        Text(verbatim:"Private snapshot → Repository path · Remove " + root + "/")
                            .font(.subheadline.bold())
                        Text("Private review and portable patches only. This mapping does not identify a checkout.")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                    savedLinks
                    Text(verbatim:summary); Text(verbatim:bodyText).textSelection(.enabled)
                    LabeledContent("Rollback",value:rollback)
                    ForEach(rows.indices,id:\.self) { index in
                        let f = rows[index]
                        let label = DeliverySnapshotPaths.label(f.str("name"),root:draft.obj("bundle").str("snapshotRoot"))
                        PanelDisclosure(page:.delivery,title:"Change \(index+1) of \(fact.count) · " + label,
                                        fact:fact,entity:refreshID,position:index+1,expiry:expiry) {
                            Text(verbatim:f.str("diff")).font(.body.monospaced()).textSelection(.enabled)
                        }.id(refreshID.uuidString + "-" + String(index))
                            .accessibilityIdentifier("rig.delivery.changeDisclosure")
                    }
                    if showAssessment {
                        ForEach(draft.obj("critique")["assessment"] as? [String] ?? [],id:\.self) { Text(verbatim:$0).foregroundStyle(.secondary) }
                    }
                }
                if showAssessment, draft.str("status") == "stale" {
                    Text(draft["canReviseEvidence"] as? Bool == true
                         ? "Review the updated evidence below. Saving a new revision requires a fresh review."
                         : "Review the current task, drafts and linked evidence before preparing a new bundle.")
                }
                if showAssessment, !draft.str("evidenceBlock").isEmpty { RunnerEvidenceBlock(reason:draft.str("evidenceBlock")) }
                HStack {
                    if showAssessment, draft["canReviseEvidence"] as? Bool == true {
                        Button("Edit plan and PR text") { editing = true }
                    }
                    if showAssessment, !draft.str("reviewDigest").isEmpty, draft.str("evidenceBlock").isEmpty {
                        Button("Review bundle") { review = true }
                    }
                }
            }
            if fact.state == .reviewed, !draft.obj("reviewedChecks").isEmpty {
                Panel {
                    Text("Supplied checks in this review").font(.headline)
                    Text("Rig ran no tests. Changes or expiry invalidate the private review.")
                    AdaptiveRows(rows:draft.obj("reviewedChecks").rows("observations")) { row in
                        Text(verbatim:["trial","stage","checkId","outcome","observer","receiptId"].map { row.str($0) }.joined(separator:" · "))
                        let totals = row.obj("testReport")
                        if !totals.isEmpty {
                            Text(verbatim:"\(totals.str("format")) · \(totals.int("total")) total · \(totals.int("passed")) passed · \(totals.int("failed")) failed · \(totals.int("skipped")) skipped").font(.caption)
                        }
                    }
                }
            }
            if fact.state == .reviewed {
                operatorReference
                ReviewedPatchView(c:c,draft:draft).id(draft.obj("proof").str("proofId"))
                if draft.obj("bundle")["snapshotRoot"] == nil, let checkout = SelectedCheckoutView(c:c,draft:draft) {
                    checkout.id(checkout.identity + [refreshID.uuidString])
                }
            }
            if showAssessment, draft.str("status") != "unavailable" {
                AdaptiveReversalView(c:c, draft:draft, hideReference:{ draft.removeValue(forKey:"operatorReference") }) {
                    let id = draft.str("deliveryId")
                    choose(try await c.call("delivery.get",["deliveryId":id],task:true))
                    try await load()
                    if !c.model.sourceFiles.hasPendingChanges { try await c.model.sourceFiles.load(c.model) }
                }.id(draft.str("deliveryId") + "/" + draft.str("revision") + "/" + refreshID.uuidString)
            }
            if !["stale","unavailable"].contains(draft.str("status")) {
                if showAssessment { DeliveryCorrelationView(c:c,draft:draft,files:files).id(refreshID) }
                AdaptiveVerificationView(c:c,draft:draft,files:$files,deliveries:list,refreshID:refreshID,
                                         runnerSave:$runnerSave,recordReview:recordReview) { deliveryId in
                    try await load()
                    choose(try await c.call("delivery.get",["deliveryId":deliveryId],task:true))
                }.id(draft.str("deliveryId")+"/"+draft.str("revision"))
                    .disabled(refreshRequired)
            }
            if showAssessment, draft["canReviseEvidence"] as? Bool == true {
                Panel {
                    Text("Supplied CI and release evidence").font(.headline)
                    ForEach(["ci","release"],id:\.self) { key in
                        let report = draft.obj(key)
                        Text(verbatim:key.uppercased()+" · "+report.str("status")+" "+report.str("reason")).bold()
                        AdaptiveRows(rows:report.rows("checks")) { check in Text(verbatim:check.str("name")+" · "+check.str("status")) }
                        AdaptiveRows(rows:report.rows("objectives")) { objective in Text(verbatim:objective.obj("objective").str("name")+" · "+objective.str("status")) }
                    }
                    DisclosureGroup("Update evidence attachments") {
                        sourcePicker("Branch policy","decision",$policy); sourcePicker("CI","ci",$ci); sourcePicker("Release","release",$release)
                        AdaptiveRows(rows:files.filter { $0.str("kind") == "metrics" }) { f in
                            let id = f.str("fileId")
                            Toggle(f.str("name"),isOn:Binding(get:{ metrics.contains(id) },set:{ if $0 { metrics.insert(id) } else { metrics.remove(id) } }))
                        }
                        Button("Save evidence revision") {
                            var fields:Record = ["metricFileIds":metrics.sorted()]
                            for (k,v) in [("ciFileId",ci),("policyFileId",policy),("releaseFileId",release)] { fields[k] = v.isEmpty ? NSNull() as Any : v as Any }
                            save("update",fields)
                        }
                    }
                }
            }
        }
    }
}

private struct AdaptiveVerificationView: View {
    private struct SimulationCheck: Identifiable {
        let stage, checkID: String
        var id: String { stage + "/" + checkID }
    }

    let c:AdaptiveClient
    let draft:Record
    @Binding var files: [Record]
    let deliveries: [Record]
    let refreshID: UUID
    @Binding var runnerSave:RunnerSaveState
    let recordReview: @MainActor (Record) async throws -> Void
    let didRepair: @MainActor (String) async throws -> Void
    @State private var toolchain = "node"
    @State private var normal = "unit"
    @State private var withheld = "negative-case"
    @State private var maxSteps = 3
    @State private var seconds = 60
    @State private var kb = 16
    @State private var manifest:Record = [:]
    @State private var results = [String:String]()
    @State private var attempts = 0
    @State private var simulation:Record = [:]
    @State private var evidence = Set<String>()
    @State private var previousDelivery = ""
    @State private var assessment:Record = [:]
    @State private var evidenceNotice = ""
    @State private var reviewingPin = ""
    private var target:Record { ["expectedTaskRevision":c.revision,"deliveryId":draft.str("deliveryId"),"expectedRevision":draft.str("revision")] }
    private var evidenceLimit: Int { previousDelivery.isEmpty ? 12 : 21 }
    private var evidenceRequest: Record {
        var fields: Record = ["policy":manifest.obj("policy"), "evidenceFileIds":evidence.sorted()]
        if !previousDelivery.isEmpty { fields["previousDeliveryId"] = previousDelivery }
        return target.plus(fields)
    }
    private var simulationChecks: [SimulationCheck] {
        let policy = manifest.obj("policy")
        return ["baseline", "candidate", "withheld"].flatMap { stage in
            let checks = policy[stage == "withheld" ? "withheld" : "checks"] as? [String] ?? []
            return checks.map { SimulationCheck(stage: stage, checkID: $0) }
        }
    }
    var body:some View {
        DisclosureGroup("Verification rehearsal") {
            VStack(alignment:.leading,spacing:8) {
                if manifest.isEmpty {
                    let repair = draft.obj("repair")
                    if !repair.isEmpty {
                        Text("Recheck this private repair against the earlier delivery.").font(.callout)
                        if !repair.str("runnerKey").isEmpty {
                            Text("The original runner attempt remains linked. Conflicting history can block a retest review even if the selected reports are unchanged.")
                                .font(.callout).foregroundStyle(.secondary)
                        }
                        Button("Use original verification policy") { c.perform {
                            manifest = try await c.call("delivery.manifest",target.plus(["policy":repair.obj("policy")]),task:true)
                            previousDelivery = repair.str("previousDeliveryId")
                            evidence = Set(repair["evidenceFileIds"] as? [String] ?? [])
                        } }
                    } else {
                        Picker("Toolchain",selection:$toolchain) {
                            ForEach(["node","go","python","swift","jvm"],id:\.self) { Text($0 == "jvm" ? "JVM" : $0.capitalized).tag($0) }
                        }.onChange(of:toolchain) { _,_ in normal = "unit" }
                        Picker("Baseline and candidate check",selection:$normal) {
                            ForEach(["unit","contract",["go","swift","jvm"].contains(toolchain) ? "build" : "typecheck"],id:\.self) { Text($0).tag($0) }
                        }
                        Picker("Independent case",selection:$withheld) {
                            ForEach(["negative-case","independent-unit","independent-contract"],id:\.self) { Text($0).tag($0) }
                        }
                        Stepper("Step limit   \(maxSteps)",value:$maxSteps,in:3...12)
                        Text("The minimum is 3 steps for baseline, candidate and independent checks. Choose 4 or more to allow both the candidate and independent case to fail. A repair repeats both checks and retests each failure.")
                            .font(.callout).foregroundStyle(.secondary)
                        Stepper("Time budget   \(seconds)s",value:$seconds,in:1...180)
                        Stepper("Output budget   \(kb) KiB",value:$kb,in:1...64)
                        Button("Preview verification manifest") { c.perform {
                            let policy:Record = ["toolchain":toolchain,"checks":[normal],"withheld":[withheld],
                                                 "maxSteps":maxSteps,"maxSeconds":seconds,"maxOutputBytes":kb*1024]
                            manifest = try await c.call("delivery.manifest",target.plus(["policy":policy]),task:true)
                        } }
                    }
                } else {
                    Text("Supplied simulation · "+manifest.obj("runtime").str("state")+" runtime").font(.headline)
                    Text("Step limit   \(manifest.obj("policy").int("maxSteps"))").font(.callout)
                    Text(verbatim:manifest.str("manifestDigest")).textSelection(.enabled).font(.caption.monospaced())
                    AdaptiveRows(rows:manifest.obj("reversal").rows("files")) { file in
                        let label = DeliverySnapshotPaths.label(file.str("path"),root:draft.obj("bundle").str("snapshotRoot"))
                        DisclosureGroup("Reversal · "+label) { Text(verbatim:file.str("diff")).textSelection(.enabled) }
                    }
                    ForEach(simulationChecks) { check in
                        Picker(check.stage.capitalized+" · "+check.checkID,
                               selection:Binding(get:{ results[check.id] ?? "" },set:{ results[check.id] = $0; simulation = [:] })) {
                            Text("Missing").tag("")
                            ForEach(["passed","failed","unavailable"],id:\.self) { Text($0.capitalized).tag($0) }
                        }
                    }
                    Stepper("Supplied repair attempts   \(attempts)",value:$attempts,in:0...1)
                        .onChange(of: attempts) { simulation = [:] }
                    HStack {
                        Button("Compare supplied outcomes") { c.perform {
                            let receipts:[Record] = simulationChecks.compactMap { check in
                                guard let value = results[check.id], !value.isEmpty else { return nil }
                                return ["stage":check.stage,"checkId":check.checkID,"outcome":value]
                            }
                            let fields:Record = ["policy":manifest.obj("policy"),"manifestDigest":manifest.str("manifestDigest"),"receipts":receipts,"repairAttempts":attempts]
                            simulation = try await c.call("delivery.simulate",target.plus(fields),task:true)
                        } }
                        if draft.obj("repair").isEmpty {
                            Button("Change manifest") {
                                manifest = [:]; simulation = [:]; results = [:]; attempts = 0
                                assessment = [:]; evidence = []; previousDelivery = ""; evidenceNotice = ""; reviewingPin = ""
                            }
                        }
                    }
                    if !simulation.isEmpty {
                        Text(verbatim:simulation.str("status")).bold()
                        ForEach(simulation["gaps"] as? [String] ?? [],id:\.self) { Text(verbatim:$0) }
                        Text(verbatim:simulation.obj("repair").str("recommendation"))
                    }
                    if !runnerSave.needsRefresh { checkEvidence }
                }
                SuppliedAttemptView(c:c, target:target, policy:manifest.obj("policy"), evidence:evidence.sorted(),
                                    manualComparison:!previousDelivery.isEmpty && draft.obj("repair").isEmpty,
                                    reviewDigest:draft.str("reviewDigest"),bundle:draft.obj("bundle"),
                                    runnerSave:$runnerSave,recordReview:recordReview,didRepair:didRepair) {
                    // Saving a conflicting sibling can invalidate a previously
                    // passing report selection without changing its file IDs.
                    assessment = [:]
                    reviewingPin = ""
                    evidenceNotice = "Reassess your reports against the updated checkpoint history."
                }.id(manifest.str("manifestDigest") + previousDelivery + evidence.sorted().joined() + refreshID.uuidString)
            }
        }.onChange(of: refreshID) {
            // The delivery revision can stay the same while its report snapshots change.
            assessment = [:]
            reviewingPin = ""
            evidenceNotice = ""
        }
    }

    @ViewBuilder private var evidenceSelection: some View {
        let repair = draft.obj("repair")
        let pins = Set(repair["evidenceFileIds"] as? [String] ?? [])
        let earlier = deliveries.filter { $0.str("deliveryId") != draft.str("deliveryId") }
        let missingDelivery = !previousDelivery.isEmpty && !earlier.contains { $0.str("deliveryId") == previousDelivery }
        Picker("Earlier delivery for repair comparison", selection: $previousDelivery) {
            Text("Assess this candidate").tag("")
            AdaptiveRows(rows: earlier) { item in
                Text(verbatim: item.obj("pr").str("title", item.str("deliveryId"))).tag(item.str("deliveryId"))
            }
            if missingDelivery { Text(verbatim: previousDelivery + " · Unavailable").tag(previousDelivery) }
        }.disabled(!repair.isEmpty).onChange(of: previousDelivery) { assessment = [:]; evidenceNotice = "" }
        let eligible = files.filter {
            $0.str("kind") == "ci" && $0["hasDraft"] as? Bool == false && $0["conflict"] as? Bool == false
        }
        let missing = evidence.subtracting(eligible.map { $0.str("fileId") })
        AdaptiveRows(rows: eligible) { file in
            let id = file.str("fileId")
            Toggle(file.str("name"), isOn: Binding(get: { evidence.contains(id) }, set: { chosen in
                if chosen { evidence.insert(id) } else { evidence.remove(id) }
                assessment = [:]; evidenceNotice = ""
            })).disabled(pins.contains(id) || (evidence.count >= evidenceLimit && !evidence.contains(id)))
        }
        ForEach(missing.sorted(), id: \.self) { id in
            let name = files.first { $0.str("fileId") == id }?.str("name") ?? id
            Toggle(name + " · Unavailable", isOn: Binding(get: { evidence.contains(id) }, set: { chosen in
                guard !chosen, !pins.contains(id) else { return }
                evidence.remove(id)
                assessment = [:]; evidenceNotice = ""
            })).disabled(pins.contains(id))
        }
        if !pins.isDisjoint(with: missing) || (missingDelivery && !repair.isEmpty) {
            Text("This repair requires the original delivery and its reports. Restore access and refresh.").font(.callout)
        } else if !missing.isEmpty || missingDelivery {
            Text("Clear unavailable selections or restore the reports and refresh.").font(.callout)
        } else if evidence.count > evidenceLimit {
            Text("Choose at most \(evidenceLimit) reports for this comparison.").font(.callout)
        } else if !evidenceNotice.isEmpty {
            Text(verbatim: evidenceNotice).font(.callout)
        }
        Button("Assess selected reports") { c.perform {
            assessment = [:]; evidenceNotice = ""
            let result = try await c.call("delivery.assessChecks", evidenceRequest, task:true)
            guard result.int("version") == 1, result.str("mode") == "supplied_check_evidence",
                  result["executionAllowed"] as? Bool == false, result["applicationAllowed"] as? Bool == false else {
                throw BridgeError.failed
            }
            assessment = result
        } }.disabled(!missing.isEmpty || missingDelivery || evidence.count > evidenceLimit)
    }

    private var checkEvidence: some View {
        DisclosureGroup("Assess saved check evidence") {
            VStack(alignment: .leading, spacing: 8) {
                Text("Compare supplied CI reports with the exact delivery and manifest. Results are for review.")
                    .font(.callout).foregroundStyle(.secondary)
                evidenceSelection
                if !assessment.isEmpty {
                    Text(verbatim: assessment.str("status").replacingOccurrences(of: "_", with: " ").capitalized).font(.headline)
                    let allowed = assessment.str("evidenceBlock").isEmpty
                    let limit = manifest.obj("policy").int("maxSteps")
                    let steps = assessment.int("repairSteps")
                    if !allowed { RunnerEvidenceBlock(reason:assessment.str("evidenceBlock")) }
                    if allowed, steps > limit {
                        Text("With these failures, a repair needs at least \(steps) steps. The limit is \(limit). Change the manifest and supply fresh reports for a new comparison.")
                            .font(.callout)
                    }
                    AdaptiveRows(rows: assessment.rows("observations")) { row in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(verbatim: [row.str("trial"), row.str("stage"), row.str("checkId"), row.str("outcome")].joined(separator: " · "))
                            let diagnostic = row.obj("diagnostic")
                            if !diagnostic.isEmpty {
                                let label = DeliverySnapshotPaths.label(diagnostic.str("name"),root:draft.obj("bundle").str("snapshotRoot"))
                                Text(verbatim: "\(label) line \(diagnostic.int("line")) · \(diagnostic.str("message"))")
                                    .font(.callout).foregroundStyle(.secondary)
                                if allowed, steps <= limit, previousDelivery.isEmpty, draft.obj("repair").isEmpty, row.str("outcome") == "failed",
                                   ["candidate","withheld"].contains(row.str("stage")) {
                                    AdaptiveRepairView(c:c, fields:target.plus(["policy":manifest.obj("policy"),
                                        "evidenceFileIds":evidence.sorted(), "receiptId":row.str("receiptId"),
                                        "assessmentDigest":assessment.str("assessmentDigest")]),bundle:draft.obj("bundle"),didRepair:didRepair)
                                        .id(assessment.str("assessmentDigest")+row.str("receiptId"))
                                }
                            }
                        }
                    }
                    let selected = assessment.obj("checkReview")
                    if allowed, !selected.str("pin").isEmpty && !draft.str("reviewDigest").isEmpty {
                        if reviewingPin == selected.str("pin") {
                            Text("Record the private review with these reports? Changes or expiry will invalidate it.")
                            HStack {
                                Button("Confirm review with reports") {
                                    let fields = target.plus(["reviewDigest":draft.str("reviewDigest"),"checkReview":selected])
                                    reviewingPin = ""
                                    c.perform { try await recordReview(fields) }
                                }.accessibilityIdentifier("rig.delivery.checkReview")
                                Button("Cancel") { reviewingPin = "" }
                            }
                        } else {
                            Button("Review with supplied checks") { reviewingPin = selected.str("pin") }
                        }
                    }
                    let gaps = assessment["gaps"] as? [String] ?? []
                    ForEach(gaps.indices, id: \.self) { index in Text(verbatim: gaps[index]).foregroundStyle(.secondary) }
                    DisclosureGroup("Report targets") {
                        AdaptiveRows(rows: assessment.rows("reportTargets")) { target in
                            if let data = try? JSONSerialization.data(withJSONObject: target, options: [.prettyPrinted, .sortedKeys]) {
                                Text(verbatim: String(decoding: data, as: UTF8.self)).font(.caption.monospaced()).textSelection(.enabled)
                            }
                        }
                    }
                    if ["node","go","python","swift","jvm"].contains(manifest.obj("policy").str("toolchain")), evidence.count < evidenceLimit {
                        let targets = assessment.rows("reportTargets").filter {
                            $0.str("deliveryId") == draft.str("deliveryId") && !AdaptiveTapImportView.testChecks($0).isEmpty
                        }
                        if !targets.isEmpty {
                            AdaptiveTapImportView(c: c, fields: evidenceRequest, targets: targets, patchFiles: draft.obj("bundle").rows("files")) { fileId in
                                evidence.insert(fileId)
                                assessment = [:]
                                evidenceNotice = "The imported report is selected. Assess selected reports to update the comparison."
                                files = try await c.call("file.list", task: true).rows("files")
                            }.id(assessment.str("assessmentDigest"))
                        }
                    }
                }
            }
        }
    }
}

private struct AdaptiveTapImportView: View {
    private struct Review {
        let input: Record
        let result: Record
    }

    let c: AdaptiveClient
    let fields: Record
    let targets: [Record]
    let patchFiles: [Record]
    let didImport: @MainActor (String) async throws -> Void
    @State private var stage = ""
    @State private var check = ""
    @State private var checkDigest = ""
    @State private var receipt = ""
    @State private var observer = ""
    @State private var observedAt = ""
    @State private var diagnosticFile = ""
    @State private var diagnosticLine = ""
    @State private var diagnosticMessage = ""
    @State private var raw = ""
    @State private var useJUnit = false
    @State private var review: Review?
    @State private var submitted = false

    static func testChecks(_ target: Record) -> [String] {
        (target["checks"] as? [String] ?? []).filter { !["build","typecheck"].contains($0) }
    }

    private var checks: [String] {
        Self.testChecks(targets.first { $0.str("stage") == stage } ?? [:])
    }

    private var reportToolchain: String { fields.obj("policy").str("toolchain") }
    private var nativeFormat: String? { ["node":"node-tap","python":"pytest-json","go":"go-json"][reportToolchain] }
    private var selectedFormat: String { useJUnit ? "junit-xml" : nativeFormat ?? "junit-xml" }
    private var reportHint: String {
        if selectedFormat == "junit-xml" { return "Paste complete JUnit XML with named suites, matching counts and all test cases." }
        return switch reportToolchain {
        case "go": "Paste complete go test -json output. Subtests and repeats count separately. An empty package counts as skipped."
        case "python": "Paste full pytest-json-report output with all tests and stages. Expected failures and unexpected passes count as skipped."
        default: "Paste complete, flat Node TAP v13 output including the plan and totals."
        }
    }

    private func isDigest(_ value: String) -> Bool {
        value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    private func matchesPreview(_ preview: Record, selection: Record) -> Bool {
        let report = preview.obj("report")
        let checks = report.rows("checks")
        let summary = preview.obj("summary")
        guard preview.int("version") == 1, isDigest(preview.str("previewDigest")),
              let target = targets.first(where: { $0.str("stage") == selection.str("stage") }),
              report.int("schemaVersion") == 1, report.str("kind") == "delivery-checks",
              ["deliveryId", "revision", "bundleDigest", "manifestDigest", "contentDigest", "stage"].allSatisfy({
                  report.str($0) == target.str($0)
              }),
              report.str("observer") == selection.str("observer"),
              checks.count == 1, let result = checks.first,
              ["checkId", "checkDigest", "receiptId"].allSatisfy({ result.str($0) == selection.str($0) }),
              result.int("observedAt") == selection.int("observedAt"),
              let total = summary["total"] as? Int, let passed = summary["passed"] as? Int,
              let failed = summary["failed"] as? Int, let skipped = summary["skipped"] as? Int,
              [total, passed, failed, skipped].allSatisfy({ (0...65_536).contains($0) }),
              total == passed + failed + skipped else { return false }
        let outcome = failed > 0 ? "failed" : skipped > 0 || total == 0 ? "unavailable" : "passed"
        let totals = result.obj("testReport")
        guard result.str("outcome") == outcome, summary.str("outcome") == outcome,
              totals.str("format") == selectedFormat,
              ["total", "passed", "failed", "skipped"].allSatisfy({ (totals[$0] as? Int) == (summary[$0] as? Int) }) else { return false }
        guard let expected = selection["diagnostic"] as? Record else { return result["diagnostic"] == nil }
        let diagnostic = result.obj("diagnostic")
        return outcome == "failed" && diagnostic.str("fileId") == expected.str("fileId") &&
            diagnostic.int("line") == expected.int("line") &&
            diagnostic.str("message").utf8.elementsEqual(expected.str("message").utf8)
    }

    private var selection: Record? {
        guard checks.contains(check), isDigest(checkDigest), !receipt.isEmpty, !observer.isEmpty,
              let timestamp = Int(observedAt), timestamp > 0, timestamp <= Int(Date.now.timeIntervalSince1970 * 1000),
              !raw.isEmpty, raw.utf16.count <= 65_536 else { return nil }
        var result: Record = [
            "stage":stage, "checkId":check, "checkDigest":checkDigest, "receiptId":receipt,
            "observer":observer, "observedAt":timestamp
        ]
        if selectedFormat == "junit-xml" { result["format"] = selectedFormat }
        if !diagnosticFile.isEmpty {
            guard patchFiles.contains(where: { $0.str("fileId") == diagnosticFile }),
                  let line = Int(diagnosticLine), line > 0, !diagnosticMessage.isEmpty else { return nil }
            result["diagnostic"] = ["fileId":diagnosticFile, "line":line, "message":diagnosticMessage] as Record
        }
        return result
    }

    var body: some View {
        DisclosureGroup("Import test report") {
            VStack(alignment: .leading, spacing: 8) {
                if submitted {
                    Text("Check saved reports for this receipt before importing again.").font(.callout)
                } else if let review {
                    reviewedImport(review)
                } else {
                    editor
                }
            }
        }
    }

    private var editor: some View {
        Group {
            if let nativeFormat {
                Picker("Report format", selection: $useJUnit) {
                    Text(verbatim: nativeFormat).tag(false)
                    Text("JUnit XML").tag(true)
                }.onChange(of: useJUnit) { review = nil }
            }
            Text(verbatim: reportHint).font(.callout)
            Text("Use this exact revision. Rig cannot verify who ran the tests.").font(.callout)
            Picker("Stage", selection: $stage) {
                Text("Choose stage").tag("")
                ForEach(targets.map { $0.str("stage") }, id: \.self) { Text($0.capitalized).tag($0) }
            }.onChange(of: stage) { check = "" }
            Picker("Check", selection: $check) {
                Text("Choose check").tag("")
                ForEach(checks, id: \.self) { Text(verbatim: $0).tag($0) }
            }.disabled(checks.isEmpty)
            TextField("Check definition digest (64 lowercase hex digits)", text: $checkDigest)
            TextField("Receipt ID", text: $receipt)
            TextField("Observer ID", text: $observer)
            TextField("Observation time in Unix milliseconds", text: $observedAt)
            Picker("Diagnostic file for a failed check", selection: $diagnosticFile) {
                Text("No diagnostic").tag("")
                AdaptiveRows(rows: patchFiles) { file in
                    Text(verbatim: file.str("name")).tag(file.str("fileId"))
                }
            }
            if !diagnosticFile.isEmpty {
                TextField("Line number in the reported version", text: $diagnosticLine)
                TextField("Diagnostic message without secrets", text: $diagnosticMessage)
            }
            Text("Test output").font(.callout)
            TextEditor(text: $raw).font(.body.monospaced()).frame(minHeight: 110)
                .accessibilityLabel("Test output")
            if raw.utf16.count > 65_536 {
                Text("Use a report of at most 65,536 UTF-16 units.").font(.callout).foregroundStyle(.orange)
            }
            Button("Preview test report") {
                guard let selection else { return }
                let input = fields.plus(["selection":selection, "raw":raw])
                c.perform {
                    let result = try await c.call("delivery.tapPreview", input, task:true)
                    guard matchesPreview(result, selection: selection) else { throw BridgeError.failed }
                    review = Review(input: input, result: result)
                }
            }.disabled(selection == nil)
        }
    }

    private func reviewedImport(_ reviewed: Review) -> some View {
        let report = reviewed.result.obj("report")
        let result = report.rows("checks").first ?? [:]
        let summary = reviewed.result.obj("summary")
        let diagnostic = result.obj("diagnostic")
        return VStack(alignment: .leading, spacing: 6) {
            Text("Review supplied check evidence").font(.headline)
            LabeledContent("Format", value: result.obj("testReport").str("format"))
            Text(verbatim: "\(result.str("checkId")) · \(report.str("stage")) · \(summary.str("outcome"))")
            Text("\(summary.int("total")) results · \(summary.int("passed")) passed · \(summary.int("failed")) failed · \(summary.int("skipped")) skipped or todo")
            LabeledContent("Observer", value: report.str("observer"))
            LabeledContent("Receipt", value: result.str("receiptId"))
            LabeledContent("Observed at", value: Date(timeIntervalSince1970: Double(result.int("observedAt")) / 1000)
                .formatted(date: .abbreviated, time: .standard))
            if !diagnostic.isEmpty {
                let name = patchFiles.first { $0.str("fileId") == diagnostic.str("fileId") }?.str("name") ?? diagnostic.str("fileId")
                Text(verbatim: "\(name) line \(diagnostic.int("line")) · \(diagnostic.str("message"))").textSelection(.enabled)
            }
            DisclosureGroup("Exact report binding") {
                LabeledContent("Delivery revision", value: report.str("deliveryId") + " / " + report.str("revision"))
                LabeledContent("Bundle digest", value: report.str("bundleDigest"))
                LabeledContent("Manifest digest", value: report.str("manifestDigest"))
                LabeledContent("Content digest", value: report.str("contentDigest"))
                LabeledContent("Check definition digest", value: result.str("checkDigest"))
                LabeledContent("Observation time in Unix milliseconds", value: String(result.int("observedAt")))
            }.font(.caption.monospaced()).textSelection(.enabled)
            Text("Save this normalized receipt in your private project Files, where it is available across tasks. Rig discards the pasted output.")
                .font(.callout).foregroundStyle(.secondary)
            HStack {
                Button("Save reviewed test evidence") { c.perform {
                    guard !submitted else { return }
                    submitted = true
                    let input = reviewed.input.plus(["previewDigest":reviewed.result.str("previewDigest")])
                    raw = ""
                    review = nil
                    let saved = try await c.call("delivery.tapSave", input, task:true)
                    let fileId = saved.str("fileId")
                    guard saved.int("version") == 1, saved.str("revision") == "1",
                          UUID(uuidString: fileId)?.uuidString.lowercased() == fileId else { throw BridgeError.failed }
                    try await didImport(fileId)
                } }.buttonStyle(.borderedProminent)
                Button("Edit import") { review = nil }
            }
        }
    }
}

private struct AdaptiveRepairView: View {
    let c: AdaptiveClient
    let fields: Record
    let bundle: Record
    let didRepair: @MainActor (String) async throws -> Void
    private struct CodeReview {
        let route: AdaptiveCoordinatedChangeView.CodeRoute
        let sendKey, instruction, context: String
    }

    @State private var text = ""
    @State private var failure: Record = [:]
    @State private var review: CodeReview?
    @State private var preview: Record = [:]
    @State private var submitted = false

    private var canRequestCode: Bool {
        c.current && !c.model.sourceFiles.hasPendingChanges && !submitted && preview.isEmpty &&
            failure.str("stage") == "candidate" && !failure.obj("modelRequest").isEmpty &&
            text.utf8.elementsEqual(failure.str("original").utf8)
    }

    private func matchesPath(_ result:Record) -> Bool {
        guard bundle["snapshotRoot"] != nil else { return result["snapshotName"] == nil }
        let root = bundle.str("snapshotRoot")
        guard !root.isEmpty, result.str("previousBundleDigest") == bundle.str("bundleDigest"),
              let file = bundle.rows("files").first(where:{ $0.str("fileId") == result.str("fileId") }),
              !file.str("name").isEmpty, result.str("name").utf8.elementsEqual(file.str("name").utf8) else { return false }
        return result.str("snapshotName").utf8.elementsEqual(DeliverySnapshotPaths.snapshot(file.str("name"),root:root).utf8)
    }

    private func matchesFailure(_ result: Record) -> Bool {
        matchesPath(result) && result.int("version") == 1 &&
            result.str("previousDeliveryId") == fields.str("deliveryId") &&
            result.str("previousRevision") == fields.str("expectedRevision") &&
            result.str("assessmentDigest") == fields.str("assessmentDigest") &&
            result.str("receiptId") == fields.str("receiptId") &&
            result.int("line") == failure.int("line") &&
            ["fileId","name","previousBundleDigest","stage","checkId"].allSatisfy {
                !result.str($0).isEmpty && result.str($0) == failure.str($0)
            }
    }

    private func reviewCode() {
        guard canRequestCode, review == nil else { return }
        c.perform {
            let route = try await AdaptiveCoordinatedChangeView.CodeRoute.current()
            guard !Task.isCancelled, canRequestCode else { throw CancellationError() }
            let input = fields.plus(["routeRevision":route.revision])
            let detail = try await c.call("delivery.repairPreview",input,task:true)
            let key = detail.str("sendKey"), request = detail.obj("modelRequest")
            let instruction = request.str("text"), context = request.str("context")
            guard canRequestCode, matchesFailure(detail), detail.str("original").utf8.elementsEqual(text.utf8),
                  UUID(uuidString:key)?.uuidString.lowercased() == key,
                  !instruction.isEmpty, instruction.utf16.count <= 1000, !context.isEmpty, context.utf16.count <= 6000,
                  instruction.utf8.elementsEqual(failure.obj("modelRequest").str("text").utf8),
                  context.utf8.elementsEqual(failure.obj("modelRequest").str("context").utf8) else { throw BridgeError.failed }
            review = CodeReview(route:route, sendKey:key, instruction:instruction, context:context)
        }
    }

    private func sendCode(_ request: CodeReview) {
        guard canRequestCode, review?.sendKey == request.sendKey else { return }
        c.perform {
            guard review?.sendKey == request.sendKey else { return }
            // Consume the local review even when the reply is lost. Only a
            // fresh review can authorize another model request.
            review = nil
            let route = try await AdaptiveCoordinatedChangeView.CodeRoute.current()
            guard route == request.route else {
                throw RequestError(code:"STALE_REVISION", reason:"The Code destination changed. Review the request again.")
            }
            guard !Task.isCancelled, canRequestCode else { throw CancellationError() }
            let input = fields.plus(["routeRevision":route.revision,"sendKey":request.sendKey])
            let result = try await c.call("delivery.repairSuggest",input,task:true)
            guard canRequestCode, matchesFailure(result),
                  let replacement = result["text"] as? String, !replacement.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,
                  !replacement.utf8.elementsEqual(text.utf8), !result.str("diff").isEmpty,
                  !result.str("previewDigest").isEmpty, let checks = SourceFileComparison.Checks(result.obj("checks")),
                  (checks.status == .issues) == !checks.issues.isEmpty else { throw BridgeError.failed }
            text = replacement
            preview = result
        }
    }

    private func reviewView(_ request: CodeReview) -> some View {
        VStack(alignment:.leading, spacing:8) {
            Text("Review the repair request").font(.headline)
            Text(verbatim:request.route.destination).font(.callout).textSelection(.enabled)
            Text("Code receives the instruction, saved candidate file and reported diagnostic below. You can edit the proposal before saving.")
            Text(verbatim:request.instruction).textSelection(.enabled)
            Text(verbatim:request.context).font(.body.monospaced()).textSelection(.enabled)
            HStack {
                Button("Back to editor") { review = nil }
                Button("Send reviewed repair request") { sendCode(request) }
                    .buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("rig.delivery.sendRepair")
                    .disabled(!canRequestCode)
            }
        }
    }

    var body: some View {
        if submitted {
            Text("Check Saved deliveries for the new bundle before making another change.").font(.callout)
        } else if failure.isEmpty {
            Button("Prepare repair") { c.perform {
                let detail = try await c.call("delivery.repairPreview",fields,task:true)
                guard detail.str("previousDeliveryId") == fields.str("deliveryId"),
                      detail.str("previousRevision") == fields.str("expectedRevision"),
                      detail.str("assessmentDigest") == fields.str("assessmentDigest"),
                      detail.str("receiptId") == fields.str("receiptId"),
                      !detail.str("fileId").isEmpty, detail.int("line") > 0, matchesPath(detail) else { throw BridgeError.failed }
                text = detail.str("original")
                failure = detail
            } }
        } else {
            let path = DeliverySnapshotPaths.label(failure.str("name"),root:bundle.str("snapshotRoot"))
            Text(verbatim:"\(failure.str("stage")) · \(failure.str("checkId")) · \(path) line \(failure.int("line"))")
            Text(verbatim:failure.str("diagnostic")).font(.callout).textSelection(.enabled)
            if let review {
                reviewView(review)
            } else if preview.isEmpty {
                TextEditor(text:$text).font(.body.monospaced()).frame(minHeight:200)
                    .accessibilityLabel("Complete replacement file")
                Button("Preview repair") { c.perform {
                    let candidate = text
                    let result = try await c.call("delivery.repairPreview",fields.plus(["text":candidate]),task:true)
                    guard text.utf8.elementsEqual(candidate.utf8), matchesFailure(result) else { throw BridgeError.failed }
                    preview = result
                } }
                if failure.str("stage") == "candidate", !failure.obj("modelRequest").isEmpty {
                    Button("Review Code repair request") { reviewCode() }
                        .accessibilityIdentifier("rig.delivery.reviewRepair")
                        .disabled(!canRequestCode)
                    if !canRequestCode {
                        Text("Finish pending file edits and restore the original candidate to request a Code repair.")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                }
            } else {
                if preview["usedFallback"] as? Bool == true {
                    Text("The reviewed fallback model proposed this repair.").font(.callout)
                }
                Text(verbatim:preview.str("diff")).font(.body.monospaced()).textSelection(.enabled)
                let checks = preview.obj("checks")
                Text(verbatim:checks.str("summary")).font(.callout)
                let issues = checks["issues"] as? [String] ?? []
                ForEach(issues,id:\.self) { issue in Text(verbatim:issue).foregroundStyle(.orange) }
                if issues.isEmpty, !preview.str("previewDigest").isEmpty {
                    Text("Update the saved draft and create a new private bundle for review and retesting. No checkout changes.").font(.callout)
                    Button("Save draft and new delivery") { c.perform {
                        guard !submitted, !c.model.sourceFiles.hasPendingChanges else { return }
                        submitted = true
                        let input = fields.plus(["text":text,"previewDigest":preview.str("previewDigest")])
                        let saved = try await c.call("delivery.repairSave",input,task:true)
                        try await didRepair(saved.str("deliveryId"))
                    } }.disabled(c.model.sourceFiles.hasPendingChanges)
                    if c.model.sourceFiles.hasPendingChanges {
                        Text("Finish pending edits in Files before replacing this saved draft.").foregroundStyle(.orange)
                    }
                }
                Button("Edit repair") { preview = [:] }
            }
            Button("Cancel repair") { text = ""; preview = [:]; review = nil; failure = [:] }
        }
    }
}

private struct RunnerEvidenceBlock: View {
    let reason: String
    private var message:String {
        switch reason {
        case "runtime":
            "A linked attempt has unresolved runtime or cleanup evidence. Inspect its checkpoints and add missing facts to that same attempt. Do not retry."
        case "conflict":
            "Conflicting runner receipts block review and repair with these reports. Compare the saved checkpoints. Do not retry this attempt."
        default:
            "A checkpoint or report is unavailable. Inspect the original evidence or start a separate comparison. Do not retry this attempt."
        }
    }
    var body: some View {
        Label(message,systemImage:"exclamationmark.triangle").foregroundStyle(.orange)
    }
}

// Runner recommendations are bound to the comparison that produced them.
// A second assessment supplies observations for display only. Its pin must
// never replace the runner-specific pin, even when every check still passes.
private struct RunnerRecommendationView: View {
    let c: AdaptiveClient
    let target, result: Record
    let reviewDigest: String
    let bundle: Record
    let recordReview: @MainActor (Record) async throws -> Void
    let didRepair: @MainActor (String) async throws -> Void
    @State private var observations: [Record] = []
    @State private var submitted = false

    private func matches(_ item: Record, selection: Record) -> Bool {
        ["deliveryId","expectedRevision","expectedTaskRevision"].allSatisfy {
            !target.str($0).isEmpty && item.str($0) == target.str($0)
        } && !selection.obj("runner").isEmpty &&
        (selection["evidenceFileIds"] as? [String]) == (result["evidenceFileIds"] as? [String])
    }

    private func inspect(_ selection: Record) {
        let fields = selection.filter { ["policy","evidenceFileIds","previousDeliveryId"].contains($0.key) }
        c.perform {
            observations = []
            let report = try await c.call("delivery.assessChecks",target.plus(fields),task:true)
            guard report.int("version") == 1, report.str("mode") == "supplied_check_evidence",
                  report["executionAllowed"] as? Bool == false, report["applicationAllowed"] as? Bool == false,
                  !report.obj("checkReview").str("pin").isEmpty, report.str("evidenceBlock").isEmpty,
                  !report.rows("observations").isEmpty, !report.str("assessmentDigest").isEmpty,
                  report.str("assessmentDigest") == result.str("assessmentDigest") else {
                throw RequestError(code:"STALE_REVISION",reason:"The reports changed or became blocked. Reconcile the same attempt again.")
            }
            observations = report.rows("observations")
        }
    }

    @ViewBuilder private func checkReview(_ fields: Record) -> some View {
        let selection = fields.obj("checkReview")
        if matches(fields,selection:selection), !reviewDigest.isEmpty, fields.str("reviewDigest") == reviewDigest,
           !selection.str("pin").isEmpty {
            if submitted {
                Text("Refresh the delivery to check whether the review was recorded.")
            } else if observations.isEmpty {
                Button("Inspect checks for this attempt") { inspect(selection) }
                    .accessibilityIdentifier("rig.delivery.runnerInspect")
            } else {
                Text("Compare the patch above with each supplied observation. Rig ran no tests. Changes or expiry invalidate the private review.")
                AdaptiveRows(rows:observations) { row in
                    Text(verbatim:["trial","stage","checkId","outcome","observer","receiptId"].map { row.str($0) }.joined(separator:" · "))
                        .textSelection(.enabled)
                }
                HStack {
                    Button("Confirm private review with these checks") { c.perform {
                        guard !submitted, !observations.isEmpty else { return }
                        submitted = true
                        try await recordReview(fields)
                    } }.accessibilityIdentifier("rig.delivery.runnerReview")
                    Button("Cancel") { observations = [] }
                }
            }
        }
    }

    var body: some View {
        let next = result.obj("next")
        if next.str("action") == "review_checks" {
            checkReview(next.obj("review"))
        } else if next.str("action") == "review_repair" {
            AdaptiveRows(rows:next.rows("repairs")) { item in
                if matches(item,selection:item), !item.str("receiptId").isEmpty, !item.str("assessmentDigest").isEmpty {
                    Text(verbatim:"Failed receipt · " + item.str("receiptId")).textSelection(.enabled)
                    AdaptiveRepairView(c:c, fields:item,bundle:bundle,didRepair:didRepair)
                        .id(item.str("assessmentDigest") + item.str("receiptId"))
                }
            }
        }
    }
}

// Leave parsing, including duplicate-key checks, to the daemon. Swift's
// canonical string equality is insufficient for an exact pasted record.
struct SuppliedRunnerHandoff {
    static let limit = 4096
    let text: String
    var withinLimit: Bool { text.utf8.count <= Self.limit }
    var fields: Record { text.isEmpty ? [:] : ["handoffText":text] }
    func matches(_ input: Record) -> Bool {
        if text.isEmpty { return input["handoffText"] == nil }
        guard withinLimit, let supplied = input["handoffText"] as? String else { return false }
        return supplied.utf8.elementsEqual(text.utf8)
    }
}

// Retain the exact record until the daemon has verified a separately
// confirmed save.
private struct SuppliedAttemptView: View {
    private struct Review: Identifiable {
        let id = UUID()
        let input, result: Record
        let details: String
        let runtime:RunnerRuntime
    }

    let c: AdaptiveClient
    let target, policy: Record
    let evidence: [String]
    let manualComparison: Bool
    let reviewDigest: String
    let bundle: Record
    @Binding var runnerSave:RunnerSaveState
    let recordReview: @MainActor (Record) async throws -> Void
    let didRepair: @MainActor (String) async throws -> Void
    let historyChanged: @MainActor () -> Void
    @State private var packet: Record = [:]
    @State private var review: Review?
    @State private var record = ""
    @State private var handoffText = ""
    @State private var checkpoint = ""
    @State private var extraReports = ""
    @State private var checkpoints: [Record] = []
    @State private var comparison: Review?
    @State private var acknowledged: UUID?

    private var fields: Record { target.plus(["policy":policy, "evidenceFileIds":evidence]) }
    private var resumed: Bool { !checkpoint.isEmpty && !packet.isEmpty }
    private var legacyCommit: Bool {
        resumed && packet["legacyCheckpoint"] as? Bool == true &&
            packet.rows("observations").contains { $0.str("kind") == "effectCommitted" }
    }
    private var handoff: SuppliedRunnerHandoff { SuppliedRunnerHandoff(text:handoffText) }
    private var request: Record {
        let base = resumed ? target.plus(["policy":packet.obj("policy"),
            "evidenceFileIds":extraReports.split(whereSeparator:\.isWhitespace).map(String.init)]) : fields
        let input = resumed ? "{\"checkpointFileId\":\"\(checkpoint)\",\"observations\":\(record)}" : record
        return base.plus(["packetDigest":packet.str("packetDigest"),"record":input]).plus(handoff.fields)
    }

    private var canReconcile: Bool {
        !record.isEmpty && !packet.isEmpty && !legacyCommit && handoff.withinLimit &&
            request.str("record").utf16.count <= 24000 && extraReports.utf16.count <= 1024
    }

    private func matchesInput(_ input: Record) -> Bool {
        guard canReconcile, handoff.matches(input) else { return false }
        let current = request
        return current.str("record").utf8.elementsEqual(input.str("record").utf8) &&
            current.str("packetDigest") == input.str("packetDigest") &&
            (current["evidenceFileIds"] as? [String]) == (input["evidenceFileIds"] as? [String])
    }

    private func invalidateReview() {
        review = nil
        comparison = nil
        acknowledged = nil
    }

    private func reset(_ id: String) {
        checkpoint = id.trimmingCharacters(in:.whitespacesAndNewlines).lowercased()
        invalidateReview()
        packet = [:]; record = ""; handoffText = ""; extraReports = ""
    }

    private func inspect(_ result: Record, input: Record) throws -> Review {
        guard result.str("deliveryId") == target.str("deliveryId"), result.str("revision") == target.str("expectedRevision"),
              result["executionAllowed"] as? Bool == false, result["applicationAllowed"] as? Bool == false,
              result["retryAllowed"] as? Bool == false, !result.str("packetDigest").isEmpty,
              !result.str("checkpointDigest").isEmpty, !result.obj("policy").isEmpty,
              !result.obj("attempt").isEmpty, result["observations"] is [Record],
              result["evidenceFileIds"] is [String], result.obj("attemptHistory").int("version") == 1,
              ["consistent","conflict","unavailable"].contains(result.obj("attemptHistory").str("status"))
        else { throw BridgeError.failed }
        let keys = ["deliveryId","revision","packetDigest","policy","attempt","observations","evidenceFileIds","assessmentDigest"]
        let data = try JSONSerialization.data(withJSONObject:result.filter { keys.contains($0.key) },
                                               options:[.prettyPrinted,.sortedKeys,.withoutEscapingSlashes])
        return try Review(input:input, result:result, details:String(decoding:data, as:UTF8.self),
                          runtime:RunnerRuntime(result))
    }

    private func resume() {
        let id = checkpoint
        guard UUID(uuidString:id) != nil else { return }
        c.perform {
            reset(id)
            // A checkpoint may have been prepared with a multi-check policy
            // the simple Mac manifest picker cannot describe.
            let input = target.plus(["checkpointFileId":id])
            let result = try await c.call("delivery.runnerReconcile",input,task:true)
            guard checkpoint == id else { throw BridgeError.failed }
            review = try inspect(result,input:input)
            packet = result
            record = "[]"
        }
    }

    private func reconcile() {
        guard canReconcile else { return }
        let input = request
        c.perform {
            guard matchesInput(input) else { return }
            invalidateReview()
            let result = try await c.call("delivery.runnerReconcile",input,task:true)
            guard matchesInput(input),
                  result.str("packetDigest") == packet.str("packetDigest") else { throw BridgeError.failed }
            review = try inspect(result,input:input)
        }
    }

    private func inspectCheckpoint(_ id: String) {
        guard UUID(uuidString:id) != nil else { return }
        c.perform {
            comparison = nil; acknowledged = nil
            let input = target.plus(["checkpointFileId":id])
            let result = try await c.call("delivery.runnerReconcile",input,task:true)
            guard result["checkpointUnchanged"] as? Bool == true else { throw BridgeError.failed }
            comparison = try inspect(result,input:input)
        }
    }

    private func save(_ approved: Review) {
        guard !runnerSave.needsRefresh, matchesInput(approved.input), approved.result["checkpointUnchanged"] as? Bool != true,
              approved.result.int("resultVersion") == 2, review?.id == approved.id else { return }
        let digest = approved.result.str("checkpointDigest")
        var input = approved.input.plus(["checkpointDigest":digest])
        switch approved.result.obj("attemptHistory").str("status") {
        case "conflict":
            guard acknowledged == approved.id, !approved.result.str("conflictDigest").isEmpty else { return }
            input["conflictDigest"] = approved.result.str("conflictDigest")
        case "consistent": guard approved.result.str("conflictDigest").isEmpty else { return }
        default: return
        }
        c.perform {
            guard !runnerSave.needsRefresh, review?.id == approved.id, matchesInput(approved.input) else { throw BridgeError.failed }
            invalidateReview()
            checkpoints = []
            runnerSave.needsRefresh = true
            runnerSave.uncertain = true
            historyChanged()
            let receipt = try await c.call("delivery.runnerSave",input,task:true)
            guard receipt.int("version") == 1, receipt.str("status") == "saved", receipt.str("checkpointDigest") == digest,
                  receipt.str("deliveryId") == target.str("deliveryId"),
                  teamUUID(receipt.str("fileId")) else { throw BridgeError.failed }
            runnerSave.savedID = receipt.str("fileId")
            runnerSave.uncertain = false
            reset(receipt.str("fileId"))
        }
    }

    @ViewBuilder private func confirmation(_ reviewed: Review) -> some View {
        let result = reviewed.result
        let history = result.obj("attemptHistory")
        let status = history.str("status")
        let permitted = status == "consistent" && !reviewed.runtime.blocked && !runnerSave.needsRefresh
        let message = guidance(reviewed)
        if !message.isEmpty { Text(verbatim:message).bold() }
        if permitted, result.obj("next").str("action") == "review_budget", result.obj("next").int("repairSteps") > 0 {
            Text("This repair needs \(result.obj("next").int("repairSteps")) steps. The original limit is \(result.obj("policy").int("maxSteps")). A new comparison needs fresh reports.")
                .font(.callout)
        }
        Text(verbatim:result.obj("attempt").str("attemptId")).textSelection(.enabled)
        Text(verbatim:"Supplied observations · \(result.rows("observations").count)  •  \(result.str("resultStatus"))")
        RunnerRuntimeDetails(runtime:reviewed.runtime,ceilings:result.obj("recipe").obj("ceilings"),actionMessage:message)
        if let supplied = reviewed.input["handoffText"] as? String {
            DisclosureGroup("Review the supplied producer handoff") {
                Text(verbatim:supplied).font(.caption.monospaced()).textSelection(.enabled)
            }
            Text("A matching digest checks consistency with the supplied reports. It cannot prove that checks ran or identify who produced the result.")
                .font(.callout).foregroundStyle(.secondary)
        }
        Text(verbatim:"Attempt history · \(status) · \(history.int("checkpointCount")) accessible checkpoints")
        if status != "consistent" {
            RunnerEvidenceBlock(reason:status)
        }
        checkpointList(history.rows("checkpoints"), title:"Compare checkpoints for this attempt")
        AdaptiveRows(rows:result.obj("next").rows("pending")) { item in
            Text(verbatim:["trial","stage","checkId","outcome"].map { item.str($0) }.joined(separator:" · "))
        }
        let gaps = result["gaps"] as? [String] ?? []
        if !gaps.isEmpty {
            DisclosureGroup("Evidence gaps · \(gaps.count)") {
                ForEach(gaps.indices,id:\.self) { i in Text(verbatim:gaps[i]) }
            }
        }
        if result["legacyCheckpoint"] as? Bool == true {
            Text("Legacy checkpoint · read-only comparison. Prepare a new packet for a new commitment.")
        }
        if permitted, !result.str("expectedResultDigest").isEmpty {
            Text(verbatim:"Expected result digest " + result.str("expectedResultDigest"))
                .font(.caption.monospaced()).textSelection(.enabled)
        }
        DisclosureGroup("Review policy, attempt, observations and report references") {
            Text(verbatim:reviewed.details).font(.caption.monospaced()).textSelection(.enabled)
        }
        if permitted, result.str("resultStatus") == "matched" {
            RunnerRecommendationView(c:c, target:target, result:result, reviewDigest:reviewDigest,
                                     bundle:bundle,recordReview:recordReview,didRepair:didRepair).id(reviewed.id)
        }
        if status == "unavailable" {
            Text("Saving is blocked until the saved history can be checked.").foregroundStyle(.orange)
        } else if result["checkpointUnchanged"] as? Bool == true {
            Text("The checkpoint is unchanged. Add reports or observations to review a new checkpoint.")
        } else if result.int("resultVersion") == 2, !runnerSave.needsRefresh {
            Text("Keep the attempt, observations and report references in your private project Files. They are accessible to your other tasks.")
            Text(verbatim:"If the save is interrupted, look for this digest in saved checkpoints · " + result.str("checkpointDigest"))
                .font(.caption.monospaced()).textSelection(.enabled)
            if status == "conflict" {
                Toggle("I understand that saving these conflicting records can invalidate private reviews. The conflict will remain unresolved.",
                       isOn:Binding(get:{ acknowledged == reviewed.id },set:{ acknowledged = $0 ? reviewed.id : nil }))
                    .accessibilityIdentifier("rig.delivery.runnerConflict")
            }
            Button(reviewed.runtime.needsSave && status == "consistent" ?
                   "Save supplemental runtime evidence" : "Save private rehearsal checkpoint") { save(reviewed) }
                .accessibilityIdentifier("rig.delivery.runnerSave")
                .disabled(status == "conflict" && (acknowledged != reviewed.id || result.str("conflictDigest").isEmpty))
        }
    }

    private func guidance(_ reviewed:Review) -> String {
        if runnerSave.needsRefresh { return "Refresh the delivery before reviewing this comparison." }
        if reviewed.runtime.blocked { return reviewed.runtime.blockingGuidance }
        return reviewed.result.obj("next").str("message")
    }

    private func checkpointWindowNote(_ row: Record) -> String? {
        guard row["attemptWindow"] != nil else { return nil }
        switch row.str("attemptWindow") {
        case "within_window": return nil
        case "expired": return "The seven-day window for this request has closed."
        case "future": return "A request or observation is ahead of the clock. Check the timestamps."
        default: return "The request window is unavailable."
        }
    }

    @ViewBuilder private func checkpointList(_ rows: [Record], title: String) -> some View {
        if !rows.isEmpty {
            DisclosureGroup(title) {
                AdaptiveRows(rows:rows) { row in
                    let id = row.str("fileId")
                    let counts = row.obj("reportedReceipts"), note = checkpointWindowNote(row)
                    VStack(alignment:.leading, spacing:4) {
                        Text(verbatim:"\(row.str("attemptId")) · Epoch \(row.int("epoch")) · \(row.str("state"))")
                        Text(verbatim:"v\(row.int("version")) · \(row.int("observations")) observations · \(row.int("selectedReports")) reports")
                        if !counts.isEmpty {
                            Text(verbatim:"Supplied receipts · \(counts.int("admissionDenied")) denials · \(counts.int("noEffectFinal")) final fences · \(counts.int("effectCommitted")) commitments · \(counts.int("runtime")) runtime observations")
                        }
                        if !row.str("checkpointDigest").isEmpty {
                            Text(verbatim:"Checkpoint digest · \(row.str("checkpointDigest"))").font(.caption.monospaced())
                        }
                        Text(verbatim:id).font(.caption.monospaced()).textSelection(.enabled)
                        if let note {
                            Text(verbatim:"History only. \(note) Inspect the saved inputs in project Files.")
                        } else {
                            HStack {
                                Button("Inspect saved record") { inspectCheckpoint(id) }
                                    .accessibilityIdentifier("rig.delivery.runnerHistory")
                                Button("Select checkpoint") { reset(id) }
                                    .disabled(checkpoint == id || hasInput)
                            }
                        }
                        if note == nil, let comparison, comparison.input.str("checkpointFileId") == id {
                            let message = guidance(comparison)
                            if !message.isEmpty { Text(verbatim:message) }
                            RunnerRuntimeDetails(runtime:comparison.runtime,
                                ceilings:comparison.result.obj("recipe").obj("ceilings"),actionMessage:message)
                            Text(verbatim:comparison.details).font(.caption.monospaced())
                            Button("Close saved record") { self.comparison = nil }
                        }
                    }.textSelection(.enabled)
                }
            }
        }
    }

    private var hasInput: Bool {
        !handoffText.isEmpty || !extraReports.isEmpty || (!record.isEmpty && !(resumed && record == "[]"))
    }

    private var producerHandoff: some View {
        VStack(alignment:.leading,spacing:5) {
            Text("Producer handoff (optional)").font(.headline)
            Text("Paste the complete JSON output of ./rig producer-result --handoff for this same attempt. Keep the attempt or resumed checkpoint above. Rig compares supplied results only. It runs no checks and cannot authenticate the producer.")
                .font(.callout).foregroundStyle(.secondary)
            TextField("Producer handoff JSON",
                      text:Binding(get:{ handoffText },set:{ invalidateReview(); handoffText = $0 }),axis:.vertical)
                .font(.body.monospaced()).textFieldStyle(.roundedBorder).lineLimit(2...7)
                .autocorrectionDisabled().accessibilityIdentifier("rig.delivery.runnerHandoff")
            if !handoff.withinLimit {
                Text("Handoff exceeds 4,096 UTF-8 bytes. Paste a single complete handoff.").foregroundStyle(.orange)
            }
            if !handoffText.isEmpty {
                Button("Clear handoff") { invalidateReview(); handoffText = "" }
            }
        }
    }

    private var runtimeInstructions:some View {
        DisclosureGroup("Add supplied runtime or cleanup facts") {
            VStack(alignment:.leading,spacing:6) {
                Text("Add a separate observation with kind “runtime”, observerId, a new receiptId, the same attemptId, epoch and packetDigest, and observedAt. Keep all times in epoch milliseconds.")
                Text("Include a runtime object with version 1, runId (UUID), the original requestedAt and startedAt. Include cancelRequestedAt only when known. A request alone cannot confirm a stop.")
                Text("When a stop was recorded, add stoppedAt and stopReason (completed, cancelled, timed_out or terminated). Supply cleanedAt when known. A final usage object needs steps, outputBytes, peakMemoryBytes and peakProcesses.")
                Text("Omit unknown facts. Add later observations under new receipts for the same run and attempt. A private save preserves the records without verifying their origin. Never retry the attempt to fill gaps.")
            }.font(.callout).foregroundStyle(.secondary).padding(.top,5).textSelection(.enabled)
        }
    }

    private func preparePacket() {
        guard !manualComparison else { return }
        c.perform {
            reset("")
            checkpoints = []
            let value = try await c.call("delivery.runnerPacket",fields,task:true)
            guard value.str("deliveryId") == target.str("deliveryId"),
                  value.str("revision") == target.str("expectedRevision"),
                  !value.str("packetDigest").isEmpty,
                  value["executionAllowed"] as? Bool == false, value["applicationAllowed"] as? Bool == false,
                  value["retryAllowed"] as? Bool == false else { throw BridgeError.failed }
            checkpoints = value.rows("runnerCheckpoints")
            packet = value
        }
    }

    var body: some View {
        DisclosureGroup("Reconcile a supplied attempt") {
            VStack(alignment:.leading, spacing:10) {
                Text("Resume a checkpoint for this delivery revision with its saved policy. Rig compares supplied records. No worker will start.")
                if runnerSave.uncertain {
                    Text("Checkpoint save unconfirmed. Refresh the delivery and inspect its checkpoint history before saving again.")
                        .foregroundStyle(.orange)
                }
                checkpointList(checkpoints, title:"Saved checkpoints for this delivery revision · \(checkpoints.count)")
                if hasInput {
                    Text("Inspect saved records alongside your input. Clear the input before switching checkpoints or preparing a new packet.")
                        .font(.callout).foregroundStyle(.secondary)
                    Button("Clear supplied input",role:.destructive) {
                        invalidateReview()
                        extraReports = ""; handoffText = ""; record = resumed ? "[]" : ""
                    }
                }
                TextField("Checkpoint file ID", text:Binding(get:{ checkpoint }, set:{ reset($0) }))
                    .textFieldStyle(.roundedBorder).disabled(hasInput)
                Button("Resume saved checkpoint") { resume() }
                    .accessibilityIdentifier("rig.delivery.runnerResume").disabled(UUID(uuidString:checkpoint) == nil || hasInput)
                if !runnerSave.savedID.isEmpty {
                    Text(verbatim:"Last confirmed checkpoint · " + runnerSave.savedID).textSelection(.enabled)
                }
                if manualComparison {
                    Text("Clear the earlier delivery selection before preparing a new packet. Rehearsal packets follow saved repair links.")
                } else if !policy.isEmpty {
                    Text("For a new packet, select reports under Assess saved check evidence.")
                    Button("Prepare packet and list checkpoints",action:preparePacket)
                        .accessibilityIdentifier("rig.delivery.runner").disabled(hasInput)
                } else if packet.isEmpty {
                    Text("Preview a verification manifest to prepare a new packet.")
                }
                if !packet.isEmpty {
                    if !resumed { Text(verbatim:packet.obj("next").str("message")) }
                    if !packet.str("evidenceBlock").isEmpty { RunnerEvidenceBlock(reason:packet.str("evidenceBlock")) }
                    Text(verbatim:packet.str("packetDigest")).font(.caption.monospaced()).textSelection(.enabled)
                    if !runnerSave.needsRefresh, packet.str("evidenceBlock").isEmpty, packet["runtimeBlock"] == nil,
                       review?.runtime.blocked != true, !packet.obj("producerPacket").isEmpty,
                       let data = try? JSONSerialization.data(withJSONObject:packet.obj("producerPacket"),options:[.prettyPrinted,.sortedKeys]) {
                        DisclosureGroup("Portable check packet · v2") {
                            Text("For ./rig producer-result --handoff, supply a version 2 JSON bundle with this producerPacket, attempt, completedAt, reports and a receipt containing observerId and receiptId. This packet grants no execution authority.")
                            Text(verbatim:String(decoding:data,as:UTF8.self)).font(.caption.monospaced()).textSelection(.enabled)
                        }
                    }
                    if legacyCommit {
                        Text("This version 1 checkpoint already includes a commitment. Start a separate comparison to use a producer handoff.")
                    } else {
                        if resumed {
                            Text("Add observations to this checkpoint as a JSON array. Leave [] to add only reports or a producer handoff.")
                            TextField("Additional saved report IDs, separated by spaces",
                                      text:Binding(get:{ extraReports },set:{ invalidateReview(); extraReports = $0 }))
                                .textFieldStyle(.roundedBorder)
                        } else {
                            Text("Paste a JSON object containing the original attempt and observations. With a handoff, observations may be an empty array.")
                        }
                        runtimeInstructions
                        TextField(resumed ? "Additional observations" : "Supplied attempt and observations",
                                  text:Binding(get:{ record },set:{ invalidateReview(); record = $0 }),axis:.vertical)
                            .textFieldStyle(.roundedBorder).lineLimit(2...10).autocorrectionDisabled()
                        producerHandoff
                        Button("Reconcile supplied observations") { reconcile() }
                            .accessibilityIdentifier("rig.delivery.runnerReconcile")
                            .disabled(!canReconcile)
                    }
                    if let review { confirmation(review) }
                }
            }
        }.onAppear {
            if checkpoint.isEmpty, !runnerSave.savedID.isEmpty, !hasInput, packet.isEmpty {
                checkpoint = runnerSave.savedID
            }
        }
    }
}
