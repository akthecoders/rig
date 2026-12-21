import SwiftUI

private func checkoutDigest(_ value:String) -> Bool {
    value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
}

private func checkoutObjectID(_ value:String) -> Bool {
    value.range(of:#"^[a-f0-9]{40}(?:[a-f0-9]{24})?\z"#,options:.regularExpression) != nil &&
        value.contains(where:{ $0 != "0" })
}

private func checkoutExpiry(_ reply:Record, now:Date) throws -> Date {
    guard let ms = reply["expiresAt"] as? Int, (1...9_007_199_254_740_991).contains(ms) else { throw BridgeError.failed }
    let expiry = Date(timeIntervalSince1970:Double(ms)/1000)
    guard expiry > now else { throw BridgeError.failed }
    return expiry
}

// A proof selects all and only the already-reviewed files. The client never
// sends a root, pathname, file text or a general folder grant.
struct SelectedCheckoutPatch {
    let id, revision, proof, digest, taskRevision, generation: String
    let repository, base, head: String
    let files: [Record]
    let reviewExpiry: Date?

    init?(_ draft:Record, taskRevision:String, generation:String) {
        let review = draft.obj("proof"), bundle = draft.obj("bundle")
        guard draft.str("status") == "reviewed", draft.str("actionMode") == "local_review_only",
              review["current"] as? Bool == true, review.str("type") == "private_review",
              UUID(uuidString:draft.str("deliveryId")) != nil, UUID(uuidString:review.str("proofId")) != nil,
              !draft.str("revision").isEmpty, !taskRevision.isEmpty,
              generation.range(of:#"^(?:0|[1-9][0-9]{0,18})\z"#,options:.regularExpression) != nil,
              bundle.str("format") == "private-text-patch.v1", bundle.str("taskRevision") == taskRevision,
              checkoutDigest(bundle.str("bundleDigest")), bundle.str("bundleDigest") == review.str("bundleDigest"),
              (1...10).contains(bundle.rows("files").count) else { return nil }
        id = draft.str("deliveryId")
        revision = draft.str("revision")
        proof = review.str("proofId")
        digest = bundle.str("bundleDigest")
        self.taskRevision = taskRevision
        self.generation = generation
        repository = bundle.str("repository")
        base = bundle.str("base")
        head = bundle.str("head")
        files = bundle.rows("files")
        reviewExpiry = (draft.obj("reviewedChecks")["expiresAt"] as? Int).map { Date(timeIntervalSince1970:Double($0)/1000) }
    }

    var fields: Record {
        ["deliveryId":id,"expectedRevision":revision,"proofId":proof,"expectedTaskRevision":taskRevision,"selection":"reviewed"]
    }
    var paths: [String] { files.map { $0.str("name") } }
}

struct SelectedCheckoutConsent {
    let root, id: String
    let expiry: Date

    init(_ row:Record, patch:SelectedCheckoutPatch, now:Date = .now) throws {
        root = row.str("root")
        id = row.str("consentId")
        expiry = try checkoutExpiry(row,now:now)
        guard row.int("version") == 1, row.str("status") == "consent", UUID(uuidString:id) != nil,
              let names = row["paths"] as? [String], names.count == patch.files.count,
              zip(names,patch.paths).allSatisfy({ !$0.isEmpty && $0.utf8.elementsEqual($1.utf8) }),
              root.hasPrefix("/"), ([root]+names).allSatisfy({
                  $0.range(of:#"[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]"#,options:.regularExpression) == nil
              }) else { throw BridgeError.failed }
    }
    func request(_ patch:SelectedCheckoutPatch) -> Record {
        patch.fields.plus(["consentId":id,"readGit":true])
    }
}

struct SelectedCheckoutReport {
    enum Status: String { case preview, blocked, rechecked = "basis_rechecked" }
    let status: Status
    let root, digest, verifyID, provenance, reason: String
    let expiry: Date
    let target, cleanliness: Record
    let conflicts: [String]

    init(_ reply:Record, patch:SelectedCheckoutPatch, root:String, rechecking prior:Self? = nil, now:Date = .now) throws {
        let git = reply.obj("cleanliness"), observed = reply.obj("target")
        let paths = git.rows("paths")
        let states = paths.map { $0.str("status") }
        let aggregate = states.contains("dirty") ? "dirty" : states.contains("unknown") ? "unknown" : "verified_clean"
        let origin = reply.str("provenance")
        guard reply.int("schemaVersion") == 1, reply.str("mode") == "checkout_preview_only",
              reply.str("coverage") == "selected_paths", reply["applicationAllowed"] as? Bool == false,
              (reply["effects"] as? [Any])?.isEmpty == true,
              reply.str("deliveryId") == patch.id, reply.str("revision") == patch.revision,
              reply.str("bundleDigest") == patch.digest, origin == "authorized_checkout",
              observed.str("checkoutGeneration") == patch.generation, checkoutDigest(observed.str("checkoutInstance")),
              observed.str("repository") == patch.repository, observed.str("base") == patch.base, observed.str("head") == patch.head,
              checkoutObjectID(observed.str("observedCommit")),
              paths.count == patch.files.count, git.str("status") == aggregate,
              states.allSatisfy({ ["dirty","unknown","verified_clean"].contains($0) }),
              zip(paths,patch.paths).allSatisfy({ $0.str("path").utf8.elementsEqual($1.utf8) }),
              let state = Status(rawValue:reply.str("status")) else { throw BridgeError.failed }
        if aggregate == "verified_clean" {
            guard checkoutObjectID(git.str("tree")), git.str("tree").count == observed.str("observedCommit").count,
                  checkoutDigest(git.str("indexEvidenceDigest")), checkoutDigest(git.str("evidenceDigest"))
            else { throw BridgeError.failed }
        }
        expiry = try checkoutExpiry(reply,now:now)
        status = state
        self.root = root
        target = observed
        cleanliness = git
        provenance = origin
        reason = reply.str("reason")
        digest = reply.str("previewDigest")
        verifyID = reply.str("verifyId")
        conflicts = reply["paths"] as? [String] ?? []
        if let prior {
            guard state == .rechecked, prior.status == .preview, prior.expiry > now, prior.digest == digest,
                  prior.root.utf8.elementsEqual(root.utf8), prior.provenance == origin,
                  (observed as NSDictionary).isEqual(to:prior.target), (git as NSDictionary).isEqual(to:prior.cleanliness)
            else { throw BridgeError.failed }
        } else if state == .rechecked { throw BridgeError.failed }
        if state == .blocked {
            guard !conflicts.isEmpty, conflicts.allSatisfy({ conflict in
                patch.paths.contains { $0.utf8.elementsEqual(conflict.utf8) }
            }),
                  digest.isEmpty, verifyID.isEmpty, reply["files"] == nil else { throw BridgeError.failed }
            return
        }
        let files = reply.rows("files")
        guard aggregate != "dirty", conflicts.isEmpty, checkoutDigest(digest),
              state == .preview ? UUID(uuidString:verifyID) != nil : verifyID.isEmpty,
              files.count == patch.files.count, zip(files,patch.files).allSatisfy({ row, original in
                  row.str("fileId") == original.str("fileId") && row.str("path").utf8.elementsEqual(original.str("name").utf8) &&
                  row.str("beforeDigest") == original.str("beforeDigest") && row.str("afterDigest") == original.str("afterDigest") &&
                  row.str("diff").utf8.elementsEqual(original.str("diff").utf8)
              }) else { throw BridgeError.failed }
    }

    func recheck(_ patch:SelectedCheckoutPatch, now:Date = .now) -> Record? {
        guard status == .preview, expiry > now else { return nil }
        return patch.fields.plus(["previewDigest":digest,"verifyId":verifyID,"readGit":true])
    }
}

struct SelectedCheckoutView: View {
    private enum Stage {
        case idle, consent(SelectedCheckoutConsent), report(SelectedCheckoutReport)
        var expiry:Date? {
            switch self {
            case .idle: nil
            case .consent(let consent): consent.expiry
            case .report(let result): result.expiry
            }
        }
    }

    let c: AdaptiveClient
    let patch: SelectedCheckoutPatch
    private let authority: [String]
    @State private var stage = Stage.idle
    @State private var generation = UUID()
    @State private var notice = ""

    private static func scope(_ c:AdaptiveClient) -> [String]? {
        let model = c.model
        guard c.work, model.selected, model.source == c.project, c.revision == model.taskRevision,
              let project = privatePresentationProject(model.projects,id:c.project),
              project["detached"] as? Bool == false else { return nil }
        return [model.profileID,model.context,c.project,model.work.str("workItemId"),model.work.str("taskId"),
                model.session,c.revision,project.str("grantRevision"),project.str("localRevision"),project.str("checkoutGeneration")]
    }

    init?(c:AdaptiveClient,draft:Record) {
        guard let authority = Self.scope(c), let checkout = authority.last,
              let patch = SelectedCheckoutPatch(draft,taskRevision:c.revision,generation:checkout) else { return nil }
        self.c = c
        self.patch = patch
        self.authority = authority
    }

    private var current: Bool {
        c.current && authority == Self.scope(c) && !c.model.sourceFiles.hasPendingChanges &&
            (patch.reviewExpiry.map { $0 > Date.now } ?? true)
    }
    var identity: [String] { authority + [patch.id, patch.revision, patch.proof, patch.digest] }
    private var deadline: Date? { [patch.reviewExpiry,stage.expiry].compactMap { $0 }.min() }
    private func clear(_ message:String = "") {
        generation = UUID()
        stage = .idle
        notice = message
    }

    private func request(_ displayed:UUID) {
        guard !c.busy, current, generation == displayed else { return }
        let shown = stage
        c.perform {
            guard current, generation == displayed, !Task.isCancelled else { return }
            guard shown.expiry.map({ $0 > Date.now }) ?? true else { clear("Review expired. Start again."); return }
            // Consume each displayed permission before the one authorized call.
            // A failed or lost reply always returns to the initial review.
            clear()
            let token = generation
            let next: Stage
            switch shown {
            case .idle:
                let reply = try await c.call("delivery.checkoutPreview",patch.fields,task:true)
                next = .consent(try SelectedCheckoutConsent(reply,patch:patch))
            case .consent(let consent):
                let reply = try await c.call("delivery.checkoutPreview",consent.request(patch),task:true)
                next = .report(try SelectedCheckoutReport(reply,patch:patch,root:consent.root))
            case .report(let report):
                guard let fields = report.recheck(patch) else { return }
                let reply = try await c.call("delivery.checkoutVerify",fields,task:true)
                next = .report(try SelectedCheckoutReport(reply,patch:patch,root:report.root,rechecking:report))
            }
            guard current, generation == token, !Task.isCancelled else { return }
            generation = UUID()
            stage = next
        }
    }

    var body: some View {
        let displayed = generation
        Panel {
            Label("Compare selected Git paths",systemImage:"arrow.triangle.branch").font(.headline)
            Text("Read-only comparison for this approved patch. Rig checks selected paths only. No checkout writes, staging, test runs or changes to project permissions.")
                .font(.callout).foregroundStyle(.secondary)
            if !current {
                Text("Reopen the approved delivery with current project access and saved drafts.")
            } else {
                switch stage {
                case .idle:
                    if !notice.isEmpty { Text(verbatim:notice).foregroundStyle(.secondary) }
                    Button("Review Git read scope") { request(displayed) }
                        .accessibilityIdentifier("rig.delivery.checkoutConsent")
                case .consent(let consent):
                    permission(root:consent.root,recheck:false,displayed:displayed)
                case .report(let report):
                    details(report)
                    if report.status == .preview {
                        Divider()
                        permission(root:report.root,recheck:true,displayed:displayed)
                    } else {
                        Button("Dismiss Git comparison") { clear() }
                            .accessibilityIdentifier("rig.delivery.checkoutDismiss")
                    }
                }
            }
        }
        .privacySensitive()
        .onDisappear { clear() }
        .onChange(of:current) { _,valid in if !valid { clear() } }
        .task(id:deadline) {
            guard let expiry = deadline else { return }
            do { try await Task.sleep(for:.seconds(max(0,expiry.timeIntervalSinceNow))) }
            catch { return }
            guard !Task.isCancelled, deadline == expiry else { return }
            clear("The comparison expired. Review the scope again.")
        }
    }

    @ViewBuilder private func permission(root:String,recheck:Bool,displayed:UUID) -> some View {
        Text(recheck ? "Allow one more read to check for changes?" : "Allow one local read?").font(.headline)
        Text("Rig will read only these files, their committed contents and the Git metadata needed to compare them, including HEAD, the index and commit trees.")
        checkoutRoot(root)
        Text("Selected paths").fontWeight(.medium)
        ForEach(patch.paths.indices,id:\.self) { index in
            Text(verbatim:patch.files[index].str("name")).font(.callout.monospaced()).textSelection(.enabled)
                .fixedSize(horizontal:false,vertical:true)
        }
        if let deadline { Text("Expires \(deadline.formatted(date:.abbreviated,time:.standard))").font(.caption) }
        HStack {
            Button(recheck ? "Read again and recheck" : "Read files and Git metadata once") { request(displayed) }
                .accessibilityIdentifier(recheck ? "rig.delivery.checkoutVerify" : "rig.delivery.checkoutRead")
            Button("Cancel") { clear() }.accessibilityIdentifier("rig.delivery.checkoutDismiss")
        }
    }

    private func checkoutRoot(_ root:String) -> some View {
        VStack(alignment:.leading,spacing:4) {
            Text("Checkout root").fontWeight(.medium)
            Text(verbatim:root).font(.callout.monospaced()).textSelection(.enabled)
                .fixedSize(horizontal:false,vertical:true)
        }
    }

    private func state(_ value:String) -> String {
        switch value {
        case "dirty": "Git differences found"
        case "verified_clean": "Matches Git index and HEAD"
        default: "Git status unknown"
        }
    }
    private func reason(_ value:String) -> String {
        switch value {
        case "selected_path_differs_from_imported_base": "Selected file contents differ from the imported base."
        case "selected_path_differs_from_head_or_index": "Selected paths differ from HEAD or the Git index."
        case "selected_path_unmerged": "Unresolved merge conflict"
        case "selected_path_missing_from_head": "Path absent from HEAD"
        case "selected_path_missing_from_index": "Path absent from the Git index"
        case "index_differs_from_head": "The Git index differs from HEAD."
        case "git_index_unavailable": "Rig couldn’t read the Git index."
        case "selected_path_git_state_unverified": "Rig couldn’t verify every selected path."
        case "worktree_bytes_or_mode_differ_from_head": "File contents or executable mode differ from HEAD."
        default: value.replacingOccurrences(of:"_",with:" ")
        }
    }

    @ViewBuilder private func details(_ result:SelectedCheckoutReport) -> some View {
        let git = result.cleanliness
        let branch = result.target["observedBranch"] is NSNull ? "Detached HEAD" : result.target.str("observedBranch","Unavailable")
        switch result.status {
        case .blocked: Text("Comparison blocked").font(.headline).foregroundStyle(.orange)
        case .preview: Text("Selected files match the imported base").font(.headline)
        case .rechecked: Text("Selected observations rechecked · unchanged").font(.headline)
        }
        if !result.reason.isEmpty { Text(verbatim:reason(result.reason)) }
        if result.status != .preview {
            checkoutRoot(result.root)
            if let deadline { Text("Expires \(deadline.formatted(date:.abbreviated,time:.standard))").font(.caption) }
        }
        LabeledContent("Observed branch") { Text(verbatim:branch).textSelection(.enabled) }
        LabeledContent("Observed commit") {
            Text(verbatim:result.target.str("observedCommit")).font(.callout.monospaced()).textSelection(.enabled)
        }
        Text(verbatim:"Selected paths · " + state(git.str("status"))).fontWeight(.semibold)
        if !git.str("reason").isEmpty && git.str("reason") != result.reason {
            Text(verbatim:reason(git.str("reason"))).foregroundStyle(.secondary)
        }
        Text("Other files and Git filters are outside this check. An unknown result leaves cleanliness unverified, even after a recheck.")
            .font(.callout).foregroundStyle(.secondary)
        let paths = git.rows("paths")
        ForEach(paths.indices,id:\.self) { index in
            let row = paths[index], path = row.str("path")
            VStack(alignment:.leading,spacing:6) {
                Text(verbatim:path).font(.body.monospaced().bold()).textSelection(.enabled)
                if result.conflicts.contains(path) { Text("Conflicts with the reviewed patch").foregroundStyle(.orange) }
                Text(verbatim:state(row.str("status")))
                if !row.str("reason").isEmpty { Text(verbatim:reason(row.str("reason"))).font(.callout) }
                if result.status != .blocked {
                    DisclosureGroup("Reviewed patch diff") {
                        Text(verbatim:patch.files[index].str("diff")).font(.callout.monospaced()).textSelection(.enabled)
                    }
                }
            }.frame(maxWidth:.infinity,alignment:.leading)
        }
        if !result.digest.isEmpty {
            Text(verbatim:"Preview digest · " + result.digest).font(.caption.monospaced()).textSelection(.enabled)
        }
    }
}
