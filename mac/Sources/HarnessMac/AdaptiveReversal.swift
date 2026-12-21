import SwiftUI

// Discovery and status reads are historical facts. Only the result of
// reviewing this visible preview can arm the separate discard confirmation.
struct AdaptiveReversalView: View {
    let c: AdaptiveClient
    let draft: Record
    let hideReference: @MainActor () -> Void
    let reload: @MainActor () async throws -> Void

    @State private var preview: Record = [:]
    @State private var approved: Record = [:]
    @State private var status: Record = [:]
    @State private var confirm = false
    @State private var uncertain = false

    private var target: Record {
        ["deliveryId":draft.str("deliveryId"),"expectedRevision":draft.str("revision"),"expectedTaskRevision":c.revision]
    }
    private var bundle: Record { draft.obj("bundle") }
    private var snapshotRoot: String { bundle.str("snapshotRoot") }
    private var known: Record { status.isEmpty ? draft.obj("reversal") : status }
    private var available: Bool {
        let files = c.model.sourceFiles
        return c.current && !files.hasPendingChanges && !files.checking && files.newer == nil
    }
    private func matches(_ value: Record) -> Bool {
        value.int("schemaVersion") == 1 && value.str("mode") == "private_snapshot_reversal" &&
            value.str("deliveryId") == target.str("deliveryId") &&
            value.str("bundleDigest") == bundle.str("bundleDigest") && !value.str("previewDigest").isEmpty &&
            value["applicationAllowed"] as? Bool == false && (value["externalEffects"] as? [Any])?.isEmpty == true
    }
    private func validFiles(_ rows: [Record]) -> Bool {
        let files = bundle.rows("files")
        guard !files.isEmpty, files.count == rows.count,
              bundle["snapshotRoot"] == nil || !snapshotRoot.isEmpty else { return false }
        return zip(rows,files).allSatisfy { row,file in
            let name = file.str("name")
            let repositoryMatches = snapshotRoot.isEmpty ? row["repositoryPath"] == nil :
                row.str("repositoryPath").utf8.elementsEqual(name.utf8)
            return !name.isEmpty && repositoryMatches && row.str("fileId") == file.str("fileId") &&
                row.str("path").utf8.elementsEqual(DeliverySnapshotPaths.snapshot(name,root:snapshotRoot).utf8) &&
                row.str("baseRevision") == file.str("revision") && row.str("draftRevision") == file.str("draftRevision") &&
                row.str("fromDigest") == file.str("afterDigest") && row.str("toDigest") == file.str("beforeDigest") &&
                !row.str("diff").isEmpty
        }
    }
    private func reset() {
        confirm = false
        preview = [:]
        approved = [:]
    }
    private func prepare() {
        guard available, !uncertain else { return }
        c.perform {
            reset()
            let value = try await c.call("delivery.reversalPreview",target,task:true)
            guard available, matches(value), value.str("status") == "preview",
                  value.str("revision") == draft.str("revision"), validFiles(value.rows("files")) else { throw BridgeError.failed }
            preview = value
        }
    }
    private func recordReview() {
        let digest = preview.str("previewDigest")
        guard available, !uncertain, !digest.isEmpty, approved.isEmpty else { return }
        c.perform {
            guard available, digest == preview.str("previewDigest") else { return }
            hideReference()
            uncertain = true
            let value = try await c.call("delivery.reversalReview",target.plus(["previewDigest":digest]),task:true)
            guard value["recovered"] as? Bool != true, available, matches(value),
                  value.str("status") == "reviewed", value.str("previewDigest") == digest,
                  UUID(uuidString:value.str("reviewId")) != nil, !expired(value) else {
                reset()
                throw RequestError(code:"STALE_REVISION",reason:"Refresh this delivery to inspect the saved review.")
            }
            uncertain = false
            status = value
            approved = value
        }
    }
    private func expired(_ row: Record) -> Bool {
        Double(row.int("expiresAt")) <= Date().timeIntervalSince1970 * 1000
    }
    private func checkStatus() {
        let id = known.str("reviewId")
        guard UUID(uuidString:id) != nil else { return }
        c.perform {
            reset()
            let fields: Record = ["deliveryId":target.str("deliveryId"),"reviewId":id]
            let value = try await c.call("delivery.reversalStatus",fields,task:true)
            guard matches(value), value.str("reviewId") == id else { throw BridgeError.failed }
            status = value
            uncertain = false
            if value.str("status") == "reversed" { try await reload() }
        }
    }
    private func discard() {
        let id = approved.str("reviewId")
        guard available, !uncertain, !id.isEmpty else { return }
        c.perform {
            guard available, !uncertain, approved.str("reviewId") == id, !expired(approved),
                  approved.str("previewDigest") == preview.str("previewDigest") else {
                reset()
                throw RequestError(code:"STALE_REVISION",reason:"Review the current reversal again.")
            }
            let digest = preview.str("previewDigest")
            reset()
            uncertain = true
            let result = try await c.call("delivery.reversalApply",target.plus(["reviewId":id]),task:true)
            let receipt = result.obj("receipt")
            guard matches(result), result.str("status") == "reversed", result.str("reviewId") == id,
                  result.str("previewDigest") == digest, receipt.str("reviewId") == id,
                  receipt.str("previewDigest") == digest else { throw BridgeError.failed }
            uncertain = false
            status = result
            try await reload()
        }
    }

    @ViewBuilder private func downstream(_ value: Record) -> some View {
        if !value.isEmpty {
            Text("Downstream deliveries · \(value.int("reversed")) reversed · \(value.int("clearedWithoutReceipt")) cleared without a receipt")
            Text(verbatim:value.str("orderDigest")).font(.caption.monospaced()).textSelection(.enabled)
        }
    }
    @ViewBuilder private func summary(_ value: Record) -> some View {
        let receipt = value.obj("receipt")
        if value.str("status") == "reversed" {
            let date = Date(timeIntervalSince1970:Double(receipt.int("reversedAt"))/1000)
            Text("Removed \(receipt.rows("files").count) private drafts · \(date.formatted())").bold()
            if let current = value["draftsCurrent"] as? Bool {
                Text(current ? "The draft revisions still match this receipt." :
                    "Historical receipt. The task or drafts have changed since this reversal.")
            }
            DisclosureGroup("Inspect reversal receipt") {
                AdaptiveRows(rows:receipt.rows("files")) { row in
                    let name = bundle.rows("files").first { $0.str("fileId") == row.str("fileId") }?.str("name")
                    let path = name.map { DeliverySnapshotPaths.label($0,root:snapshotRoot) } ?? row.str("fileId")
                    Text(verbatim:path + " · Draft revision " + row.str("draftRevision"))
                    Text(verbatim:row.str("resultDigest")).font(.caption.monospaced()).textSelection(.enabled)
                }
                downstream(receipt.obj("downstream"))
                Text(verbatim:"Unaffected files · " + receipt.str("unaffectedDigest")).font(.caption.monospaced()).textSelection(.enabled)
            }
        } else if value.str("status") == "reviewed", !expired(value) {
            let expiry = Date(timeIntervalSince1970:Double(value.int("expiresAt"))/1000)
            Text("Private reversal reviewed · Expires \(expiry.formatted())")
            if approved.isEmpty { Text("Preview and review again before discarding any drafts.") }
        } else {
            Text("This reversal review is stale or expired. No removal is authorized.").foregroundStyle(.orange)
        }
        Text(verbatim:"Review · " + value.str("reviewId")).font(.caption.monospaced()).textSelection(.enabled)
        if approved.isEmpty {
            Button("Check reversal status",action:checkStatus).accessibilityIdentifier("rig.delivery.reversalStatus")
        }
    }

    @ViewBuilder private var controls: some View {
        if !available {
            Text("Finish pending work in Files before reversing saved drafts.").foregroundStyle(.orange)
        }
        if preview.isEmpty {
            Button("Preview private draft reversal",action:prepare)
                .accessibilityIdentifier("rig.delivery.reversalPreview").disabled(!available)
        } else {
            downstream(preview.obj("downstream"))
            AdaptiveRows(rows:preview.rows("files")) { row in
                let label = snapshotRoot.isEmpty ? row.str("path") : DeliverySnapshotPaths.label(row.str("repositoryPath"),root:snapshotRoot)
                Text(verbatim:label + " · Draft revision " + row.str("draftRevision")).bold()
                Text(verbatim:row.str("diff")).font(.body.monospaced()).textSelection(.enabled)
            }
            Text(verbatim:"Preview · " + preview.str("previewDigest")).font(.caption.monospaced()).textSelection(.enabled)
            HStack {
                if approved.isEmpty {
                    Button("Record private reversal review",action:recordReview)
                        .accessibilityIdentifier("rig.delivery.reversalReview").disabled(!available)
                } else {
                    Button("Discard reviewed drafts…",role:.destructive) { confirm = true }
                        .disabled(!available || expired(approved))
                        .confirmationDialog("Discard \(preview.rows("files").count) saved private drafts?",isPresented:$confirm) {
                            Button("Discard saved private drafts",role:.destructive,action:discard)
                                .accessibilityIdentifier("rig.delivery.reversalApply")
                        } message: { Text(verbatim:PanelConfirmation.discardDrafts.message) }
                        .panelConfirmation(.discardDrafts,open:confirm,client:c)
                }
                Button("Close preview",action:reset)
            }
        }
    }

    var body: some View {
        Panel {
            Text("Private draft reversal").font(.headline)
            Text("Reversal removes saved drafts for this bundle. It leaves your checkout and Git history untouched.")
            if !snapshotRoot.isEmpty {
                Text("Private snapshot → Repository path. Only the draft on the left is removed.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            if uncertain {
                Text("Write unconfirmed. Refresh this delivery or check the review status before continuing.").foregroundStyle(.orange)
            }
            if matches(known) { summary(known) }
            // A changed link can stale a delivery even when the exact
            // saved drafts remain reversible. The daemon checks both
            // the draft versions and downstream order for every preview.
            if !uncertain, known.str("status") != "reversed", !bundle.rows("files").isEmpty {
                controls
            }
        }
    }
}
