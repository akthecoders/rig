import SwiftUI

private func checkoutDigest(_ value:String) -> Bool {
    value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
}

private func checkoutObjectID(_ value:String) -> Bool {
    value.range(of:#"^[a-f0-9]{40}(?:[a-f0-9]{24})?\z"#,options:.regularExpression) != nil &&
        value.contains(where:{ $0 != "0" })
}

private func checkoutFalse(_ value:Any?) -> Bool {
    guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return false }
    return !number.boolValue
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
    var readbackFields:Record { fields.plus(["selection":"readback"]) }
    var identity:[String] { [id,revision,proof,digest,taskRevision,generation] }
    var paths: [String] { files.map { $0.str("name") } }
}

struct SelectedCheckoutConsent {
    let root, id: String
    let expiry: Date
    let readback: Bool
    let identity:[String]

    init(_ row:Record, patch:SelectedCheckoutPatch, readback:Bool = false, now:Date = .now) throws {
        root = row.str("root")
        id = row.str("consentId")
        expiry = try checkoutExpiry(row,now:now)
        self.readback = readback
        identity = patch.identity
        guard row.int("version") == 1, row.str("status") == "consent", UUID(uuidString:id) != nil,
              readback ? row.str("mode") == "checkout_readback_only" && expiry.timeIntervalSince(now) <= 60 : row["mode"] == nil,
              let names = row["paths"] as? [String], names.count == patch.files.count,
              zip(names,patch.paths).allSatisfy({ !$0.isEmpty && $0.utf8.elementsEqual($1.utf8) }),
              root.hasPrefix("/"), ([root]+names).allSatisfy({
                  $0.range(of:#"[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]"#,options:.regularExpression) == nil
              }) else { throw BridgeError.failed }
        if readback {
            guard Set(row.keys) == ["version","status","mode","root","paths","expiresAt","consentId"],
                  patch.reviewExpiry.map({ $0 > now }) ?? true else { throw BridgeError.failed }
        }
    }
    func request(_ patch:SelectedCheckoutPatch) -> Record {
        (readback ? patch.readbackFields : patch.fields).plus(["consentId":id,"readGit":true])
    }
}

// Accept only the bounded comparison labels. Unavailable Git evidence
// cannot establish that the reviewed files or executable modes match.
struct SelectedPathComparison: Equatable {
    let content, head, index, mode:String
    let conflict:Bool
    var complete:Bool { index == "matches_head" }

    init(_ row:Record, original:Record, git:Record) throws {
        content = row.str("content")
        head = row.str("head")
        index = row.str("index")
        mode = row.str("mode")
        let status = git.str("status"), reason = git.str("reason")
        let labels = ["base","proposed","different"]
        guard Set(row.keys) == ["fileId","path","content","head","index","mode"],
              row.str("fileId") == original.str("fileId"), !row.str("fileId").isEmpty,
              row.str("path").utf8.elementsEqual(original.str("name").utf8), labels.contains(content)
        else { throw BridgeError.failed }
        if index == "matches_head" {
            guard labels.contains(head), ["same","changed"].contains(mode) else { throw BridgeError.failed }
            if status == "verified_clean" {
                guard head == content, mode == "same", reason.isEmpty else { throw BridgeError.failed }
            } else {
                guard status == "dirty", reason == "worktree_bytes_or_mode_differ_from_head",
                      mode == "changed" || head != content || head == "different" else { throw BridgeError.failed }
            }
            conflict = content == "different" || head == "different" || mode == "changed" ||
                (content == "base" && head == "proposed")
        } else {
            guard head == "unknown", mode == "unknown" else { throw BridgeError.failed }
            switch status {
            case "unknown": guard index == "unknown" else { throw BridgeError.failed }
            case "dirty":
                let staged = ["index_differs_from_head","selected_path_missing_from_index","selected_path_unmerged"]
                guard (index == "conflict" && staged.contains(reason)) ||
                    (index == "unknown" && reason == "selected_path_missing_from_head") else { throw BridgeError.failed }
            default: throw BridgeError.failed
            }
            conflict = content == "different" || status == "dirty"
        }
    }
}

struct SelectedCheckoutReport {
    enum Status: String { case preview, blocked, rechecked = "basis_rechecked" }
    let status: Status
    let root, digest, verifyID, provenance, reason: String
    let expiry: Date
    let target, cleanliness: Record
    let conflicts: [String]
    let comparisons:[SelectedPathComparison]
    let readback:String?
    private let identity:[String]

    init(_ reply:Record, patch:SelectedCheckoutPatch, consent:SelectedCheckoutConsent, now:Date = .now) throws {
        guard consent.identity == patch.identity, consent.expiry > now else { throw BridgeError.failed }
        try self.init(reply,patch:patch,root:consent.root,prior:nil,readbackExpiry:consent.readback ? consent.expiry : nil,now:now)
    }

    init(_ reply:Record, patch:SelectedCheckoutPatch, root:String, rechecking prior:Self? = nil, now:Date = .now) throws {
        try self.init(reply,patch:patch,root:root,prior:prior,readbackExpiry:prior?.readback == nil ? nil : prior?.expiry,now:now)
    }

    private init(_ reply:Record, patch:SelectedCheckoutPatch, root:String, prior:Self?, readbackExpiry:Date?, now:Date) throws {
        let git = reply.obj("cleanliness"), observed = reply.obj("target")
        let paths = git.rows("paths")
        let states = paths.map { $0.str("status") }
        let aggregate = states.contains("dirty") ? "dirty" : states.contains("unknown") ? "unknown" : "verified_clean"
        let origin = reply.str("provenance")
        let mode = readbackExpiry == nil ? "checkout_preview_only" : "checkout_readback_only"
        guard reply.int("schemaVersion") == 1, reply.str("mode") == mode,
              reply.str("coverage") == "selected_paths", checkoutFalse(reply["applicationAllowed"]),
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
        if aggregate == "verified_clean" || readbackExpiry != nil && state != .blocked {
            guard checkoutObjectID(git.str("tree")), git.str("tree").count == observed.str("observedCommit").count,
                  checkoutDigest(git.str("indexEvidenceDigest")), checkoutDigest(git.str("evidenceDigest"))
            else { throw BridgeError.failed }
        }
        expiry = try checkoutExpiry(reply,now:now)
        identity = patch.identity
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
            guard state == .rechecked, prior.status == .preview, prior.expiry > now, prior.digest == digest, prior.identity == patch.identity,
                  prior.root.utf8.elementsEqual(root.utf8), prior.provenance == origin,
                  (observed as NSDictionary).isEqual(to:prior.target), (git as NSDictionary).isEqual(to:prior.cleanliness)
            else { throw BridgeError.failed }
        } else if state == .rechecked { throw BridgeError.failed }
        if let readbackExpiry {
            let allowed:Set<String> = ["schemaVersion","mode","status","deliveryId","revision","bundleDigest","target",
                "provenance","cleanliness","coverage","applicationAllowed","executionAllowed","effects","readback","files",
                "notes","expiresAt","reason","previewDigest","verifyId"]
            guard Set(reply.keys).isSubset(of:allowed), expiry == readbackExpiry, expiry.timeIntervalSince(now) <= 60,
                  patch.reviewExpiry.map({ $0 > now }) ?? true,
                  checkoutDigest(observed.str("headEvidenceDigest")),
                  checkoutFalse(reply["executionAllowed"]),
                  Set(observed.keys).isSubset(of:["repository","base","head","checkoutGeneration","checkoutInstance",
                      "observedCommit","observedBranch","headEvidenceDigest"]),
                  Set(git.keys).isSubset(of:["status","paths","reason","tree","indexEvidenceDigest","evidenceDigest"]),
                  paths.allSatisfy({ Set($0.keys).isSubset(of:["path","status","reason"]) }),
                  let rows = reply["files"] as? [Record], rows.count == patch.files.count else { throw BridgeError.failed }
            if let branch = observed["observedBranch"], !(branch is NSNull) {
                guard let name = branch as? String,
                      name.range(of:#"^[A-Za-z0-9_][A-Za-z0-9_./-]{0,239}\z"#,options:.regularExpression) != nil
                else { throw BridgeError.failed }
            }
            for item in [git] + paths where item["reason"] != nil {
                guard item.str("reason").range(of:#"^[a-z_]{1,100}\z"#,options:.regularExpression) != nil
                else { throw BridgeError.failed }
            }
            let checked = try rows.indices.map { i in
                try SelectedPathComparison(rows[i],original:patch.files[i],git:paths[i])
            }
            let complete = checked.allSatisfy(\.complete)
            let outcome:String
            if checked.contains(where:\.conflict) { outcome = "conflict" }
            else if !complete { outcome = "unavailable" }
            else if checked.allSatisfy({ $0.content == "base" }) { outcome = "still_base" }
            else if checked.allSatisfy({ $0.content == "proposed" }) { outcome = "already_proposed" }
            else { outcome = "mixed" }
            guard outcome == reply.str("readback"), (state == .blocked) == !complete else { throw BridgeError.failed }
            if let prior {
                guard prior.comparisons == checked, prior.readback == outcome else { throw BridgeError.failed }
            }
            if state == .blocked {
                guard reason == "incomplete_selected_git_evidence", reply["verifyId"] == nil, reply["previewDigest"] == nil
                else { throw BridgeError.failed }
            } else {
                guard reply["reason"] == nil, checkoutDigest(digest),
                      state == .preview ? UUID(uuidString:verifyID) != nil : reply["verifyId"] == nil
                else { throw BridgeError.failed }
            }
            comparisons = checked
            readback = outcome
            return
        }
        guard reply["readback"] == nil else { throw BridgeError.failed }
        comparisons = []
        readback = nil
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
        guard status == .preview, identity == patch.identity, expiry > now,
              patch.reviewExpiry.map({ $0 > now }) ?? true else { return nil }
        let fields = readback == nil ? patch.fields : patch.readbackFields
        return fields.plus(["previewDigest":digest,"verifyId":verifyID,"readGit":true])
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

    private func request(_ displayed:UUID, readback:Bool = false) {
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
                let fields = readback ? patch.readbackFields : patch.fields
                let reply = try await c.call("delivery.checkoutPreview",fields,task:true)
                next = .consent(try SelectedCheckoutConsent(reply,patch:patch,readback:readback))
            case .consent(let consent):
                guard consent.identity == patch.identity else { return }
                let reply = try await c.call("delivery.checkoutPreview",consent.request(patch),task:true)
                next = .report(try SelectedCheckoutReport(reply,patch:patch,consent:consent))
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
                    Button("Compare with originals…") { request(displayed) }
                        .accessibilityIdentifier("rig.delivery.checkoutConsent")
                    Button("Compare with proposal…") { request(displayed,readback:true) }
                        .accessibilityIdentifier("rig.delivery.readbackConsent")
                    Text("Review the paths before allowing either read. The proposal comparison shows which files already match the proposed contents, including unstaged edits.")
                        .font(.callout).foregroundStyle(.secondary)
                case .consent(let consent):
                    permission(root:consent.root,readback:consent.readback,recheck:false,displayed:displayed)
                case .report(let report):
                    details(report)
                    if report.status == .preview {
                        Divider()
                        permission(root:report.root,readback:report.readback != nil,recheck:true,displayed:displayed)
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

    @ViewBuilder private func permission(root:String,readback:Bool,recheck:Bool,displayed:UUID) -> some View {
        Text(recheck ? "Allow one more read to check for changes?" : "Allow one local read?").font(.headline)
        Text(readback ? "Compare the files on disk with the originals and the reviewed proposal." :
            "Check whether the files on disk match the imported originals.")
        Text("Rig will read only these files, their executable modes, their committed contents and the Git metadata needed to compare them, including HEAD, refs, the index and commit trees.")
        checkoutRoot(root)
        Text("Selected paths").fontWeight(.medium)
        ForEach(patch.paths.indices,id:\.self) { index in
            Text(verbatim:patch.files[index].str("name")).font(.callout.monospaced()).textSelection(.enabled)
                .fixedSize(horizontal:false,vertical:true)
        }
        if let deadline { Text("Expires \(deadline.formatted(date:.abbreviated,time:.standard))").font(.caption) }
        HStack {
            if readback {
                Button(recheck ? "Recheck proposal comparison" : "Read once and compare with proposal") { request(displayed) }
                    .accessibilityIdentifier(recheck ? "rig.delivery.readbackVerify" : "rig.delivery.readbackRead")
            } else {
                Button(recheck ? "Read again and recheck" : "Read files and Git metadata once") { request(displayed) }
                    .accessibilityIdentifier(recheck ? "rig.delivery.checkoutVerify" : "rig.delivery.checkoutRead")
            }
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
        case "incomplete_selected_git_evidence": "Git evidence is incomplete. A second comparison requires a new review."
        default: value.replacingOccurrences(of:"_",with:" ")
        }
    }

    private func outcome(_ status:String) -> String {
        switch status {
        case "already_proposed": "All selected files match the proposal"
        case "still_base": "All selected files match the original files"
        case "mixed": "Some files match the proposal and others match the originals"
        case "conflict": "Conflicting changes found"
        default: "Proposal comparison unavailable"
        }
    }
    private func content(_ value:String) -> String {
        switch value {
        case "base": "Original"
        case "proposed": "Proposal"
        case "different": "Other content"
        default: "Unverified"
        }
    }
    private func comparison(_ row:SelectedPathComparison) -> some View {
        VStack(alignment:.leading,spacing:4) {
            if row.conflict { Text("Conflict").fontWeight(.semibold).foregroundStyle(.orange) }
            LabeledContent("On disk",value:content(row.content))
            LabeledContent("HEAD",value:content(row.head))
            LabeledContent("Git index",value:row.index == "matches_head" ? "Matches HEAD" :
                row.index == "conflict" ? "Conflict" : "Unverified")
            LabeledContent("Executable mode",value:row.mode == "same" ? "Matches HEAD and index" :
                row.mode == "changed" ? "Changed" : "Unverified")
        }.font(.callout)
    }

    @ViewBuilder private func details(_ result:SelectedCheckoutReport) -> some View {
        let git = result.cleanliness
        let branch = result.target["observedBranch"] is NSNull ? "Detached HEAD" : result.target.str("observedBranch","Unavailable")
        if let readback = result.readback {
            Text(verbatim:outcome(readback)).font(.headline)
                .foregroundStyle(readback == "conflict" || result.status == .blocked ? Color.orange : Color.primary)
            if result.status == .rechecked { Text("The second read found the same selected files and Git evidence.") }
            Text("Unstaged proposal changes can differ from HEAD. Matching contents cannot show who made the changes or when.")
                .font(.callout).foregroundStyle(.secondary)
        } else {
            switch result.status {
            case .blocked: Text("Comparison blocked").font(.headline).foregroundStyle(.orange)
            case .preview: Text("Selected files match the imported base").font(.headline)
            case .rechecked: Text("Selected observations rechecked · unchanged").font(.headline)
            }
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
                if result.readback != nil {
                    comparison(result.comparisons[index])
                } else {
                    Text(verbatim:state(row.str("status")))
                }
                if !row.str("reason").isEmpty && (result.readback == nil || !result.comparisons[index].complete) {
                    Text(verbatim:reason(row.str("reason"))).font(.callout)
                }
                if result.readback == nil && result.status != .blocked {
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
