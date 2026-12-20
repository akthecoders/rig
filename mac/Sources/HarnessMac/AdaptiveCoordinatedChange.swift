import SwiftUI

struct AdaptiveCoordinatedChangeView: View {
    let c: AdaptiveClient
    let availableFiles: [Record]
    let close: () -> Void
    let didSave: @MainActor () async throws -> Void

    private struct Selection: Equatable {
        let fileIDs: [String]
        let requirementID, instruction: String

        func fields(revision: String) -> Record {
            var fields: Record = ["fileIds": fileIDs, "expectedTaskRevision": revision]
            if !requirementID.isEmpty { fields["requirementFileId"] = requirementID }
            if !instruction.isEmpty { fields["instruction"] = instruction }
            return fields
        }
    }

    private struct Snapshot: Decodable, Identifiable {
        let fileId, name, kind, text, revision, draftRevision: String
        var id: String { fileId }
    }

    private struct Requirement: Decodable {
        let fileId, name, text, revision, draftRevision: String
    }

    private struct ModelRequest: Decodable, Equatable {
        let text, context: String
        let format: String?

        var isSupported: Bool { format == "coordinated-v1" }

        static func == (left: Self, right: Self) -> Bool {
            left.format == right.format && left.text.utf8.elementsEqual(right.text.utf8) &&
                left.context.utf8.elementsEqual(right.context.utf8)
        }
    }

    private struct Opened: Decodable {
        let version: Int
        let basis: String
        let files: [Snapshot]
        let requirement: Requirement?
        let modelRequest: ModelRequest?
    }

    private struct Edit: Equatable {
        let fileId, text: String

        static func == (left: Self, right: Self) -> Bool {
            left.fileId == right.fileId && left.text.utf8.elementsEqual(right.text.utf8)
        }

        var wire: Record { ["fileId": fileId, "text": text] }
    }

    private struct Preview: Decodable {
        struct File: Decodable, Identifiable {
            struct Checks: Decodable {
                enum Status: String, Decodable { case issues, clear, unavailable }

                let version: Int
                let executed: Bool
                let summary: String
                let status: Status
                let issues: [String]

                var valid: Bool { version == 1 && !executed && ((status == .issues) == !issues.isEmpty) }
            }

            let fileId, name, kind, diff, text: String
            let checks: Checks
            var id: String { fileId }
        }

        let version: Int
        let basis, previewDigest: String
        let files: [File]
    }

    private struct ReviewedChange {
        let preview: Preview
        let edits: [Edit]
    }

    private struct CodeRoute: Equatable {
        let revision, destination: String

        static func current() async throws -> Self {
            let bytes = try await Bridge.transport(Data("{}".utf8), voice: "status")
            guard let result = try JSONSerialization.jsonObject(with: bytes) as? Record, result["code"] as? Bool == true,
                  let revision = result["revision"] as? String, UUID(uuidString: revision)?.uuidString.lowercased() == revision,
                  let destination = result["codeDestination"] as? String, !destination.isEmpty else {
                throw RequestError(code: "COORDINATED_CHANGE", reason: "Enable a coding model in Rig Settings to draft this change.")
            }
            return Self(revision: revision, destination: destination)
        }
    }

    private struct ModelReview {
        let basis: String
        let request: ModelRequest
        let route: CodeRoute
    }

    private struct ModelReply: Decodable { let text: String }
    private enum ExitIntent { case delivery, chooseFiles }

    private static let kinds = ["source", "test", "contract"]
    private static let requirementKinds = ["ticket", "decision"]

    @State private var selected = Set<String>()
    @State private var requirementID = ""
    @State private var instruction = ""
    @State private var opened: Opened?
    @State private var text: [String: String] = [:]
    @State private var focusedFile = ""
    @State private var reviewed: ReviewedChange?
    @State private var modelReview: ModelReview?
    @State private var receipt = ""
    @State private var saveUnconfirmed = false
    @State private var exitIntent: ExitIntent?

    private var selection: Selection {
        Selection(fileIDs: selected.sorted(), requirementID: requirementID,
                  instruction: instruction.trimmingCharacters(in: .whitespacesAndNewlines))
    }
    private var canUseSavedFiles: Bool { c.current && !c.model.sourceFiles.hasPendingChanges }

    var body: some View {
        Panel {
            HStack {
                Label("Coordinate file changes", systemImage: "square.stack.3d.up").font(.headline)
                Spacer()
                Button("Back to delivery") { requestExit(.delivery) }
            }
            if !receipt.isEmpty {
                Text(receipt).accessibilityAddTraits(.updatesFrequently)
                Button("Start another change", action: reset)
            } else if saveUnconfirmed {
                Text("The save could not be confirmed. Open Files to inspect the current drafts before starting another change.")
                    .foregroundStyle(.orange).accessibilityAddTraits(.updatesFrequently)
                if let opened {
                    DisclosureGroup("Proposed text for recovery") {
                        ForEach(opened.files) { file in
                            DisclosureGroup(file.name) { readable(text[file.id] ?? file.text) }
                        }
                    }
                }
            } else if let modelReview {
                modelReviewView(modelReview)
            } else if let opened, let reviewed {
                previewView(reviewed, opened: opened)
            } else if let opened {
                editView(opened)
            } else {
                chooseFiles
            }
        }.privacySensitive()
            .confirmationDialog("Discard the proposed file changes?", isPresented: Binding(
                get: { exitIntent != nil }, set: { if !$0 { exitIntent = nil } }), presenting: exitIntent) { intent in
                Button("Discard proposed changes", role: .destructive) {
                    leave(intent)
                }
            }
    }

    private var chooseFiles: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Select one to six current source, test or contract snapshots. Reviewed changes are saved together as private drafts.")
                .foregroundStyle(.secondary)
            let choices = availableFiles.filter { Self.kinds.contains($0.str("kind")) && $0["conflict"] as? Bool == false }
            if choices.isEmpty { Text("Import eligible snapshots in Files to prepare a change.").foregroundStyle(.secondary) }
            AdaptiveRows(rows: choices) { file in
                let id = file.str("fileId")
                Toggle(file.str("name"), isOn: Binding(get: { selected.contains(id) }, set: { enabled in
                    if enabled, selected.count < 6 { selected.insert(id) }
                    else if !enabled { selected.remove(id) }
                })).disabled(selected.count >= 6 && !selected.contains(id))
            }
            Picker("Requirement snapshot", selection: $requirementID) {
                Text("Choose an optional requirement").tag("")
                AdaptiveRows(rows: availableFiles.filter {
                    Self.requirementKinds.contains($0.str("kind")) && $0["conflict"] as? Bool == false
                }) { file in Text(verbatim: file.str("name")).tag(file.str("fileId")) }
            }
            TextField("Requested change for Code (optional)", text: $instruction, axis: .vertical).lineLimit(2...4)
            if !canUseSavedFiles { Text("Resolve unsaved file edits in Files before opening the selection.").foregroundStyle(.secondary) }
            Button("Open selected snapshots") { openSelection() }.buttonStyle(.borderedProminent)
                .disabled(selected.isEmpty || !canUseSavedFiles || selection.instruction.utf16.count > 400)
        }
    }

    private func editView(_ opened: Opened) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if let requirement = opened.requirement {
                DisclosureGroup("Requirement · \(requirement.name)") { readable(requirement.text) }
            }
            Picker("Proposed file", selection: $focusedFile) {
                ForEach(opened.files) { file in
                    Text(file.name + (isChanged(file) ? " · Edited" : "")).tag(file.id)
                }
            }
            if let file = opened.files.first(where: { $0.id == focusedFile }) {
                Text("Complete proposed contents · Snapshot \(file.revision) · Draft \(file.draftRevision)")
                    .font(.caption).foregroundStyle(.secondary)
                TextEditor(text: Binding(get: { text[file.id] ?? file.text }, set: { value in
                    text[file.id] = value
                    reviewed = nil
                })).font(.system(.body, design: .monospaced)).autocorrectionDisabled()
                    .accessibilityLabel("Complete proposed contents of \(file.name)").frame(minHeight: 235)
                    .border(.quaternary).id(file.id)
            }
            HStack {
                Button("Preview combined diff") { previewEdits(opened) }.buttonStyle(.borderedProminent)
                    .disabled(!opened.files.contains(where: isChanged))
                if opened.modelRequest != nil, !opened.files.contains(where: isChanged) {
                    Button("Review coding model request") { prepareModelReview(opened) }
                }
                Button("Choose other files") { requestExit(.chooseFiles) }
            }
        }
    }

    private func previewView(_ review: ReviewedChange, opened: Opened) -> some View {
        let hasIssues = review.preview.files.contains { !$0.diff.isEmpty && $0.checks.status == .issues }
        return VStack(alignment: .leading, spacing: 12) {
            Text("Review the combined change").font(.headline)
            Text("Compare each diff with the requirement. Static checks do not test behavior.").font(.callout)
            if let requirement = opened.requirement {
                DisclosureGroup(requirement.name) { readable(requirement.text) }
            }
            if !selection.instruction.isEmpty { Text(verbatim: selection.instruction).textSelection(.enabled) }
            ForEach(review.preview.files) { file in
                VStack(alignment: .leading, spacing: 5) {
                    Text(verbatim: file.name).font(.headline)
                    Text(verbatim: "Static checks · \(file.checks.status.rawValue.capitalized) · \(file.checks.summary)").font(.callout)
                    ForEach(file.checks.issues.indices, id: \.self) { index in
                        Text(verbatim: file.checks.issues[index]).font(.caption).foregroundStyle(.secondary)
                    }
                    readable(file.diff.isEmpty ? "No change in this file." : file.diff)
                }
            }
            if hasIssues { Text("Resolve the static findings in the changed files before saving.").foregroundStyle(.orange) }
            HStack {
                Button("Back to proposed contents") { reviewed = nil }
                Spacer()
                Button("Save reviewed private drafts") { save(review, opened: opened) }.buttonStyle(.borderedProminent)
                    .disabled(hasIssues || !canUseSavedFiles || review.edits != edits(opened))
            }
        }
    }

    private func modelReviewView(_ review: ModelReview) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            Text("Review what Code will receive").font(.headline)
            Text(verbatim: review.route.destination).font(.callout)
            LabeledContent("Response format", value: review.request.format ?? "")
            Text("Code receives the exact request and context below. You’ll review its proposed changes before saving any drafts.")
                .foregroundStyle(.secondary)
            Text("Exact request").font(.headline)
            readable(review.request.text)
            Text("Exact context").font(.headline)
            readable(review.request.context)
            HStack {
                Button("Back to proposed contents") { modelReview = nil }
                Spacer()
                Button("Send reviewed request") { sendModel(review) }.buttonStyle(.borderedProminent)
            }
        }
    }

    private func readable(_ value: String) -> some View {
        ScrollView(.horizontal) {
            Text(verbatim: value).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading).padding(6)
        }.background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 4))
    }

    private func decode<T: Decodable>(_ record: Record, as type: T.Type) throws -> T {
        try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: record))
    }

    private func validDigest(_ value: String) -> Bool {
        value.utf8.count == 64 && value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    private func open(_ selection: Selection) async throws -> Opened {
        let result = try await c.call("delivery.changeOpen", selection.fields(revision: c.revision), task: true)
        let opened = try decode(result, as: Opened.self)
        guard opened.version == 1, validDigest(opened.basis), opened.files.map(\.id).sorted() == selection.fileIDs,
              opened.files.allSatisfy({ Self.kinds.contains($0.kind) && !$0.revision.isEmpty && !$0.draftRevision.isEmpty }),
              (opened.requirement?.fileId ?? "") == selection.requirementID else { throw BridgeError.failed }
        return opened
    }

    private func openSelection() {
        let selected = selection
        guard canUseSavedFiles, (1...6).contains(selected.fileIDs.count), selected.instruction.utf16.count <= 400 else { return }
        c.perform {
            let value = try await open(selected)
            guard selected == selection else { throw CancellationError() }
            opened = value
            text = Dictionary(uniqueKeysWithValues: value.files.map { ($0.id, $0.text) })
            focusedFile = value.files.first?.id ?? ""
        }
    }

    private func isChanged(_ file: Snapshot) -> Bool { !(text[file.id] ?? file.text).utf8.elementsEqual(file.text.utf8) }

    private func edits(_ opened: Opened) -> [Edit] {
        opened.files.map { Edit(fileId: $0.id, text: text[$0.id] ?? $0.text) }.sorted { $0.fileId < $1.fileId }
    }

    private func preview(_ opened: Opened, selected: Selection, payload: Record) async throws -> Preview {
        let fields = selected.fields(revision: c.revision).plus(["basis": opened.basis]).plus(payload)
        let result = try await c.call("delivery.changePreview", fields, task: true)
        let preview = try decode(result, as: Preview.self)
        guard preview.version == 1, preview.basis == opened.basis, validDigest(preview.previewDigest),
              preview.files.map(\.id).sorted() == selected.fileIDs, preview.files.contains(where: { !$0.diff.isEmpty }),
              preview.files.allSatisfy({ file in
                  guard file.checks.valid, let original = opened.files.first(where: { $0.id == file.id }) else { return false }
                  return original.name == file.name && original.kind == file.kind &&
                      (file.diff.isEmpty == original.text.utf8.elementsEqual(file.text.utf8))
              }) else { throw BridgeError.failed }
        return preview
    }

    private func previewEdits(_ opened: Opened) {
        let selected = selection, exactEdits = edits(opened)
        c.perform {
            reviewed = nil
            let value = try await preview(opened, selected: selected, payload: ["edits": exactEdits.map(\.wire)])
            guard self.opened?.basis == opened.basis, selection == selected, edits(opened) == exactEdits else { throw CancellationError() }
            let canonicalEdits = value.files.map { Edit(fileId: $0.id, text: $0.text) }.sorted { $0.fileId < $1.fileId }
            guard canonicalEdits == exactEdits else { throw BridgeError.failed }
            reviewed = ReviewedChange(preview: value, edits: canonicalEdits)
        }
    }

    private func prepareModelReview(_ opened: Opened) {
        guard canUseSavedFiles, let input = opened.modelRequest, !opened.files.contains(where: isChanged) else { return }
        c.perform {
            guard input.isSupported else {
                throw RequestError(code: "COORDINATED_CHANGE", reason: "Rig cannot send this coding request format. You can still edit the selected files.")
            }
            guard !input.text.isEmpty, input.text.utf16.count <= 1000, !input.context.isEmpty,
                  input.context.utf16.count <= 6000 else { throw BridgeError.failed }
            let route = try await CodeRoute.current()
            guard c.current, !Task.isCancelled, self.opened?.basis == opened.basis else { throw CancellationError() }
            modelReview = ModelReview(basis: opened.basis, request: input, route: route)
        }
    }

    private func sendModel(_ review: ModelReview) {
        guard canUseSavedFiles, let format = review.request.format, review.request.isSupported,
              let opened, opened.basis == review.basis, !opened.files.contains(where: isChanged) else { return }
        let selected = selection
        c.perform {
            let live = try await open(selected)
            guard live.basis == review.basis, live.modelRequest == review.request else {
                modelReview = nil
                throw RequestError(code: "STALE_REVISION", reason: "The reviewed inputs changed. Reopen the current snapshots.")
            }
            let route = try await CodeRoute.current()
            guard canUseSavedFiles, !Task.isCancelled, self.opened?.basis == review.basis, selection == selected else { throw CancellationError() }
            guard route == review.route else {
                modelReview = nil
                throw RequestError(code: "COORDINATED_CHANGE", reason: "The coding route changed. Review the current destination.")
            }
            modelReview = nil
            let fields = ["revision": route.revision, "text": review.request.text, "context": review.request.context, "format": format]
            let data = try await Bridge.transport(JSONEncoder().encode(fields), voice: "code", revision: route.revision)
            guard c.current, !Task.isCancelled else { throw CancellationError() }
            let proposal = try JSONDecoder().decode(ModelReply.self, from: data).text
            guard !proposal.isEmpty, proposal.utf16.count <= 12000 else { throw BridgeError.failed }
            let value = try await preview(opened, selected: selected, payload: ["proposal": proposal])
            guard self.opened?.basis == review.basis, selection == selected else { throw CancellationError() }
            let replacements = value.files.map { Edit(fileId: $0.id, text: $0.text) }
            text = Dictionary(uniqueKeysWithValues: replacements.map { ($0.fileId, $0.text) })
            reviewed = ReviewedChange(preview: value, edits: replacements.sorted { $0.fileId < $1.fileId })
        }
    }

    private func save(_ review: ReviewedChange, opened: Opened) {
        let selected = selection
        guard canUseSavedFiles, review.preview.basis == opened.basis, review.edits == edits(opened),
              !review.preview.files.contains(where: { !$0.diff.isEmpty && $0.checks.status == .issues }) else { return }
        c.perform {
            reviewed = nil
            let fields = selected.fields(revision: c.revision).plus(["basis": opened.basis, "previewDigest": review.preview.previewDigest,
                                                                    "edits": review.edits.map(\.wire)])
            let result: Record
            do {
                result = try await c.call("delivery.changeSave", fields, task: true)
                let files = result.rows("files")
                let changed = review.preview.files.filter { !$0.diff.isEmpty }.map(\.id).sorted()
                guard result.int("version") == 1, result.str("status") == "saved", !files.isEmpty,
                      files.map({ $0.str("fileId") }).sorted() == changed,
                      files.allSatisfy({ saved in
                          guard let original = opened.files.first(where: { $0.id == saved.str("fileId") }),
                                let prior = Int64(original.draftRevision), prior >= 0, prior < Int64.max else { return false }
                          return saved.str("revision") == String(prior + 1)
                      }) else { throw BridgeError.failed }
                receipt = "Saved \(files.count) reviewed private drafts."
            } catch let error as RequestError where ["STALE_REVISION", "INVALID_REQUEST", "NOT_AVAILABLE", "ACCESS_DENIED", "LIMIT_EXCEEDED"].contains(error.code) {
                throw error
            } catch {
                saveUnconfirmed = true
                throw error
            }
            self.opened = nil
            text = [:]
            try await didSave()
        }
    }

    private func requestExit(_ intent: ExitIntent) {
        if !saveUnconfirmed, let opened, opened.files.contains(where: isChanged) { exitIntent = intent }
        else { leave(intent) }
    }

    private func leave(_ intent: ExitIntent) {
        exitIntent = nil
        switch intent {
        case .delivery: close()
        case .chooseFiles: reset()
        }
    }

    private func reset() {
        selected = []; requirementID = ""; instruction = ""; opened = nil; text = [:]; focusedFile = ""
        reviewed = nil; modelReview = nil; receipt = ""; saveUnconfirmed = false
    }
}
