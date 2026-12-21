import SwiftUI

struct AdaptiveCoordinatedChangeView: View {
    let c: AdaptiveClient
    let availableFiles: [Record]
    let close: () -> Void
    let didSave: @MainActor () async throws -> Void
    var voiceProposal: VoiceCodeProposal? = nil

    private struct Selection: Equatable {
        let fileIDs: [String]
        let requirementID, instruction: String
        let design: DesignSelection?
        var focus: ChangeLineFocus?

        func fields(revision: String) -> Record {
            var fields: Record = ["fileIds": fileIDs, "expectedTaskRevision": revision]
            if !requirementID.isEmpty { fields["requirementFileId"] = requirementID }
            if !instruction.isEmpty { fields["instruction"] = instruction }
            if let design { fields["design"] = design.wire }
            if let focus { fields["focus"] = focus.fields }
            return fields
        }
    }

    private struct DesignList: Decodable {
        struct Document: Decodable {
            let documentId, title, revision: String
        }
        let version: Int
        let documents: [Document]
        let truncated: Bool
    }

    private struct DesignDocument: Decodable {
        struct Discussion: Decodable {
            let threadId, revision, quote: String
            let messages: [String]
        }
        struct Passage: Decodable, Identifiable {
            let id, text, kind: String
            let threads: [Discussion]
        }
        let version, omittedBlocks, omittedThreads: Int
        let documentId, title, revision: String
        let sections: [Passage]
    }

    private struct DesignSelection: Decodable, Equatable {
        struct Discussion: Decodable, Equatable {
            let threadId, revision: String
        }
        let version: Int
        let documentId, revision: String
        let blockIds: [String]
        let threads: [Discussion]

        var wire: Record {
            ["version": version, "documentId": documentId, "revision": revision, "blockIds": blockIds,
             "threads": threads.map { ["threadId": $0.threadId, "revision": $0.revision] }]
        }
    }

    private struct OpenedDesign: Decodable {
        let title, revision, text, pin: String
        let selection: DesignSelection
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

        func supports(_ focus: ChangeLineFocus?) -> Bool {
            format == (focus == nil ? "coordinated-v1" : "regions-v1")
        }

        static func == (left: Self, right: Self) -> Bool {
            left.format == right.format && left.text.utf8.elementsEqual(right.text.utf8) &&
                left.context.utf8.elementsEqual(right.context.utf8)
        }
    }

    private struct Opened: Decodable {
        let version: Int
        let basis: String
        let files: [Snapshot]
        let focus: ChangeLineFocus?
        let requirement: Requirement?
        let design: OpenedDesign?
        let modelRequest: ModelRequest?
        let sendKey: String?
    }

    private struct Edit: Equatable {
        let fileId, text: String

        static func == (left: Self, right: Self) -> Bool {
            left.fileId == right.fileId && left.text.utf8.elementsEqual(right.text.utf8)
        }

        var wire: Record { ["fileId": fileId, "text": text] }
    }

    private struct Preview: Decodable {
        struct TypeCheck: Decodable {
            struct Finding: Decodable {
                enum Status: String, Decodable { case added, remaining, resolved }
                let name, message: String
                let line, column, code: Int
                let status: Status
            }

            struct Repair: Decodable, Equatable {
                let key: String
                let request: ModelRequest
            }

            enum Status: String, Decodable { case clear, errors, incomplete, unavailable }
            let version, baselineCount, candidateCount: Int
            let typedFiles, syntaxOnlyFiles, droppedDependencies, missingDependencies: Int
            let compiler, summary: String
            let status: Status
            let findings: [Finding]
            let truncated: Bool
            let repair: Repair?
        }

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
            let designRefresh, requirementRefresh: Bool?
            var id: String { fileId }
            var writesDraft: Bool { !diff.isEmpty || designRefresh == true || requirementRefresh == true }
            var refreshLabel: String? {
                switch (designRefresh == true, requirementRefresh == true) {
                case (true, true): "Refresh the design and requirement links"
                case (true, false): "Refresh the design link"
                case (false, true): "Refresh the requirement link"
                case (false, false): nil
                }
            }
        }

        let version: Int
        let basis, previewDigest: String
        let files: [File]
        let focus: ChangeLineFocus?
        let typeCheck: TypeCheck?
        let usedFallback: Bool?
        var hasBlockingIssues: Bool { files.contains { $0.writesDraft && $0.checks.status == .issues } }
    }

    private struct ReviewedChange {
        let preview: Preview
        let edits: [Edit]
    }

    struct CodeRoute: Equatable {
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
        let selection: Selection
        let basis, sendKey: String
        let request: ModelRequest
        let route: CodeRoute
        let repair: Preview.TypeCheck.Repair?
    }

    private enum ExitIntent { case delivery, chooseFiles }

    private static let kinds = ["source", "test", "contract"]
    private static let requirementKinds = ["ticket", "decision"]

    @State private var selected = Set<String>()
    @State private var requirementID = ""
    @State private var designList: DesignList?
    @State private var designDocument: DesignDocument?
    @State private var showPassages = true
    @State private var passages = Set<String>()
    @State private var discussions = Set<String>()
    @State private var instruction = ""
    @State private var opened: Opened?
    @State private var choosingLines = false
    @State private var text: [String: String] = [:]
    @State private var focusedFile = ""
    @State private var reviewed: ReviewedChange?
    @State private var modelReview: ModelReview?
    @State private var repairSent = false
    @State private var receipt = ""
    @State private var saveUnconfirmed = false
    @State private var exitIntent: ExitIntent?
    @State private var checkedVoiceProposal = false

    private var selection: Selection {
        // Spoken file order determines the original slots and basis.
        if let voiceProposal {
            return Selection(fileIDs:voiceProposal.fileIDs,requirementID:"",instruction:voiceProposal.instruction,design:nil)
        }
        return Selection(fileIDs: selected.sorted(), requirementID: requirementID,
                  instruction: instruction.trimmingCharacters(in: .whitespacesAndNewlines), design: designSelection,
                  focus: opened?.focus)
    }
    private var designSelection: DesignSelection? {
        guard let document = designDocument else { return nil }
        let chosen = document.sections.filter { passages.contains($0.id) }
        let threads = chosen.flatMap(\.threads).filter { discussions.contains($0.threadId) }
        return DesignSelection(version: 1, documentId: document.documentId, revision: document.revision,
                               blockIds: chosen.map(\.id), threads: threads.map {
                                   DesignSelection.Discussion(threadId: $0.threadId, revision: $0.revision)
                               })
    }
    private var designReady: Bool {
        guard let design = designSelection else { return passages.isEmpty && discussions.isEmpty }
        return (1...8).contains(design.blockIds.count) && design.blockIds.count == passages.count &&
            design.threads.count <= 4 && design.threads.count == discussions.count
    }
    private var canUseSavedFiles: Bool {
        c.current && !c.model.sourceFiles.hasPendingChanges && (voiceProposal?.current(c.model) ?? true)
    }

    var body: some View {
        Panel {
            HStack {
                Label("Coordinate file changes", systemImage: "square.stack.3d.up").font(.headline)
                Spacer()
                Button(voiceProposal == nil ? "Back to delivery" : "Close editor") { requestExit(.delivery) }
            }
            if voiceProposal != nil, !canUseSavedFiles, receipt.isEmpty, opened != nil {
                Text("The Files selection or draft changed. This unsaved copy stays open for inspection. Preview and save are unavailable.")
                    .foregroundStyle(.orange)
            }
            if !receipt.isEmpty {
                Text(receipt).accessibilityAddTraits(.updatesFrequently)
                if voiceProposal == nil { Button("Start another change", action: reset) }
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
            } else if let opened, choosingLines {
                ChangeLinePicker(files: opened.files.map { file in
                    .init(id:file.id, name:file.name, text:file.text,
                          span:opened.focus?.ranges.first(where:{ $0.fileId == file.id }))
                }, apply:{ changeFocus($0, from:opened) }, cancel:{ choosingLines = false })
            } else if let opened {
                editView(opened)
            } else if let voiceProposal {
                Text(c.busy || !checkedVoiceProposal ? "Checking the original snapshots and proposed text…" :
                        "This proposal could not be verified. Close the editor and review the current files.")
                    .onAppear { admitVoiceProposal(voiceProposal) }
            } else {
                chooseFiles
            }
        }.privacySensitive()
            .confirmationDialog("Discard the proposed file changes?", isPresented: Binding(
                get: { exitIntent != nil }, set: { if !$0 { exitIntent = nil } }), presenting: exitIntent) { intent in
                Button("Discard proposed changes", role: .destructive) {
                    leave(intent)
                }
            } message: { _ in Text(verbatim:PanelConfirmation.discardProposal.message) }
            .panelConfirmation(.discardProposal,open:exitIntent != nil,client:c)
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
            let requirements = availableFiles.filter {
                Self.requirementKinds.contains($0.str("kind")) && $0["conflict"] as? Bool == false && $0["hasDraft"] as? Bool == false
            }
            Picker("Requirement snapshot", selection: $requirementID) {
                Text("Choose an optional requirement").tag("")
                ForEach(Array(requirements.enumerated()), id: \.offset) { _, file in
                    Text(verbatim: file.str("name") + " · Revision " + file.str("revision")).tag(file.str("fileId"))
                }
            }
            designPicker
            TextField("Requested change for Code (optional)", text: $instruction, axis: .vertical).lineLimit(2...4)
            Text("Open private snapshots first to choose specific lines. Sending any text to Code requires a separate review.")
                .font(.callout).foregroundStyle(.secondary)
            if !canUseSavedFiles { Text("Resolve unsaved file edits in Files before opening the selection.").foregroundStyle(.secondary) }
            Button("Open selected snapshots") { openSelection() }.buttonStyle(.borderedProminent)
                .disabled(selected.isEmpty || !canUseSavedFiles || !designReady || selection.instruction.utf16.count > 400)
        }
    }

    @ViewBuilder private var designPicker: some View {
        if let document = designDocument {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    Text(verbatim: "\(document.title) · Revision \(document.revision)").font(.headline)
                    Spacer()
                    Button("Remove design", action: clearDesign)
                }
                if document.sections.isEmpty {
                    Text("No passages are available. Remove this design to continue.").foregroundStyle(.secondary)
                } else {
                    Text("Choose one to eight passages and up to four whole discussions. Your selection stays private until you review and send a Code request.")
                        .font(.callout).foregroundStyle(.secondary)
                }
                if document.omittedBlocks > 0 || document.omittedThreads > 0 {
                    Text("Unavailable passages \(document.omittedBlocks) · Unavailable discussions \(document.omittedThreads)")
                        .font(.callout).foregroundStyle(.orange)
                }
                if !document.sections.isEmpty {
                    DisclosureGroup("Passages \(passages.count)/8 · Discussions \(discussions.count)/4", isExpanded: $showPassages) {
                        LazyVStack(alignment: .leading, spacing: 8) {
                            ForEach(document.sections) { passage in
                                Divider()
                                passageView(passage)
                            }
                        }
                    }
                }
            }
        } else if let list = designList {
            HStack {
                if list.documents.isEmpty {
                    Text("No saved designs available in this task.").foregroundStyle(.secondary)
                } else {
                    Menu("Choose a saved design") {
                        ForEach(list.documents, id: \.documentId) { document in
                            Button { readDesign(document) } label: {
                                Text(verbatim: "\(document.title) · Revision \(document.revision)")
                            }
                        }
                    }.accessibilityIdentifier("rig.delivery.designRead")
                }
                Button("Cancel", action: clearDesign)
            }
            if list.truncated { Text("Only part of the saved design list is available.").foregroundStyle(.orange) }
        } else {
            Button("Add saved design…", action: listDesigns).accessibilityIdentifier("rig.delivery.designList")
        }
    }

    private func passageView(_ passage: DesignDocument.Passage) -> some View {
        let included = passages.contains(passage.id)
        let hasDiscussion = passage.threads.contains { discussions.contains($0.threadId) }
        return VStack(alignment: .leading, spacing: 5) {
            Toggle(isOn: Binding(get: { passages.contains(passage.id) }, set: { enabled in
                if enabled && passages.count < 8 { passages.insert(passage.id) }
                else if !enabled && !hasDiscussion { passages.remove(passage.id) }
            })) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(verbatim: "\(passage.kind.capitalized) · Discussions \(passage.threads.count)")
                        .font(.caption).foregroundStyle(.secondary)
                    Text(verbatim: passage.text).lineLimit(included ? nil : 2).fixedSize(horizontal: false, vertical: true)
                }
            }.disabled(hasDiscussion || (!included && passages.count >= 8))
            if included {
                if hasDiscussion {
                    Text("Deselect this passage’s discussions to remove the passage.").font(.caption).foregroundStyle(.secondary)
                }
                ForEach(passage.threads, id: \.threadId) { thread in
                    discussionView(thread).padding(.leading, 20)
                }
            }
        }
    }

    private func discussionView(_ thread: DesignDocument.Discussion) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Toggle(isOn: Binding(get: { discussions.contains(thread.threadId) }, set: { enabled in
                if enabled && discussions.count < 4 { discussions.insert(thread.threadId) }
                else if !enabled { discussions.remove(thread.threadId) }
            })) {
                Text(verbatim: thread.quote.isEmpty ? "Include discussion on this passage" : "Include discussion on “\(thread.quote)”")
            }.disabled(!discussions.contains(thread.threadId) && discussions.count >= 4)
            DisclosureGroup("Messages \(thread.messages.count) · Revision \(thread.revision)") {
                ForEach(thread.messages.indices, id: \.self) { index in
                    Text(verbatim: thread.messages[index]).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, 3)
                }
            }.font(.callout)
        }
    }

    @ViewBuilder private func designReview(_ opened: Opened) -> some View {
        if let design = opened.design {
            DisclosureGroup("Design · \(design.title) · Revision \(design.revision)") {
                Text(verbatim: design.text).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private func editView(_ opened: Opened) -> some View {
        let canRefreshLinks = (opened.design != nil || opened.requirement != nil) && opened.files.contains { file in
            availableFiles.contains { $0.str("fileId") == file.id && $0["changed"] as? Bool == true }
        }
        let edited = opened.files.contains(where: isChanged)
        return VStack(alignment: .leading, spacing: 10) {
            if let voiceProposal {
                Text(verbatim:"Original proposal · " + voiceProposal.source.label).font(.headline)
                Text(verbatim:voiceProposal.instruction).textSelection(.enabled)
            }
            HStack {
                Text(opened.focus == nil ? "Whole files" : "Selected lines only").font(.headline)
                Spacer()
                if opened.focus != nil {
                    Button("Use whole files") { changeFocus(nil, from:opened) }.disabled(edited || !canUseSavedFiles)
                }
                if voiceProposal == nil {
                    Button(opened.focus == nil ? "Choose lines…" : "Change ranges…") { choosingLines = true }
                        .disabled(edited || !canUseSavedFiles)
                        .accessibilityIdentifier("rig.delivery.chooseRanges")
                }
            }
            if opened.focus != nil {
                Text("Edit only the selected lines in the full private contents. Keep the line endings and final newline. Type repair is unavailable for line ranges.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            if let requirement = opened.requirement {
                DisclosureGroup("Requirement · \(requirement.name) · Revision \(requirement.revision)") { readable(requirement.text) }
            }
            designReview(opened)
            if voiceProposal == nil, (opened.design != nil || opened.requirement != nil || !selection.instruction.isEmpty) && opened.modelRequest == nil {
                Text("Code is unavailable for these inputs. Try a smaller selection or edit the proposed contents here.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            Picker("Proposed file", selection: $focusedFile) {
                ForEach(opened.files) { file in
                    Text(file.name + (isChanged(file) ? " · Edited" : "")).tag(file.id)
                }
            }
            if let file = opened.files.first(where: { $0.id == focusedFile }) {
                if let span = opened.focus?.ranges.first(where:{ $0.id == file.id }) {
                    DisclosureGroup(span.label + " · Original text") {
                        readable(ChangeSourceLines(file.text).excerpt(span) ?? "")
                    }
                }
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
                Button(canRefreshLinks && !edited ? "Preview link refresh" : "Preview combined diff") { previewEdits(opened) }
                    .buttonStyle(.borderedProminent).disabled(!canUseSavedFiles || !edited && !canRefreshLinks)
                if voiceProposal == nil, opened.modelRequest != nil, !edited {
                    Button("Review coding model request") { prepareModelReview(opened) }
                }
                if voiceProposal == nil { Button("Choose other files") { requestExit(.chooseFiles) } }
            }
        }
    }

    private func previewView(_ review: ReviewedChange, opened: Opened) -> some View {
        let hasIssues = review.preview.hasBlockingIssues
        return VStack(alignment: .leading, spacing: 12) {
            Text("Review the combined change").font(.headline)
            if let voiceProposal {
                Text(verbatim:"Original proposal · " + voiceProposal.source.label).font(.callout)
            }
            if opened.focus != nil {
                Text("Range numbers refer to the original snapshots. Diff context and static checks use the full private files.")
                    .font(.callout)
            }
            if review.preview.usedFallback == true {
                Text("The configured fallback Code model returned this proposal.").font(.callout)
            }
            Text("Compare each change with your selected inputs. Static checks do not test behavior.").font(.callout)
            if let requirement = opened.requirement {
                DisclosureGroup("Requirement · \(requirement.name) · Revision \(requirement.revision)") { readable(requirement.text) }
            }
            designReview(opened)
            if !selection.instruction.isEmpty { Text(verbatim: selection.instruction).textSelection(.enabled) }
            if let check = review.preview.typeCheck {
                typeCheckView(check, opened: opened)
            }
            ForEach(review.preview.files) { file in
                VStack(alignment: .leading, spacing: 5) {
                    Text(verbatim: file.name).font(.headline)
                    if let span = review.preview.focus?.ranges.first(where:{ $0.id == file.id }) {
                        Text(verbatim:span.label).font(.callout)
                    }
                    Text(verbatim: "Static checks · \(file.checks.status.rawValue.capitalized) · \(file.checks.summary)").font(.callout)
                    ForEach(file.checks.issues.indices, id: \.self) { index in
                        Text(verbatim: file.checks.issues[index]).font(.caption).foregroundStyle(.secondary)
                    }
                    if let label = file.refreshLabel {
                        Label(label, systemImage: "link")
                        Text("Saving advances this draft’s revision and keeps the file text unchanged.")
                    } else {
                        readable(file.diff.isEmpty ? "No change in this file." : file.diff)
                    }
                }
            }
            if hasIssues { Text("Resolve the static findings in the drafts being saved.").foregroundStyle(.orange) }
            HStack {
                Button("Back to proposed contents") { reviewed = nil }
                Spacer()
                Button("Save reviewed private drafts") { save(review, opened: opened) }.buttonStyle(.borderedProminent)
                    .disabled(hasIssues || !canUseSavedFiles || review.edits != edits(opened))
            }
        }
    }

    private func typeCheckView(_ check: Preview.TypeCheck, opened: Opened) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: "Static comparison · \(check.status.rawValue.capitalized)").font(.headline)
            if check.status != .unavailable {
                Text(verbatim: "\(check.compiler) · \(check.baselineCount) errors before · \(check.candidateCount) proposed")
                    .font(.caption).foregroundStyle(.secondary)
            }
            Text(verbatim: check.summary)
            Text(verbatim: "Type checked \(check.typedFiles) · Parsing only \(check.syntaxOnlyFiles) · Missing references \(check.missingDependencies) · Removed references \(check.droppedDependencies)")
                .font(.caption)
            Text("Selected snapshots only. No tests ran and no checkout changed.")
                .font(.callout).foregroundStyle(.secondary)
            ForEach(check.findings.indices, id: \.self) { index in
                let finding = check.findings[index]
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: "\(finding.status.rawValue.capitalized) · \(finding.name):\(finding.line):\(finding.column) · TS\(finding.code)")
                        .font(.system(.caption, design: .monospaced))
                    Text(verbatim: finding.message).font(.callout)
                }.textSelection(.enabled)
            }
            if check.truncated { Text("Only part of the diagnostics list is shown.").foregroundStyle(.orange) }
            if check.candidateCount > 0 {
                Text("You can edit the proposed contents or keep a private draft once file checks allow saving.")
                    .font(.callout)
            }
            if voiceProposal == nil, opened.focus == nil, !repairSent, let repair = check.repair {
                Button("Review type repair") { prepareModelReview(opened, repair: repair) }
                    .accessibilityIdentifier("rig.delivery.reviewTypeRepair")
                    .disabled(!canUseSavedFiles)
            }
        }
    }

    private func modelReviewView(_ review: ModelReview) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            Text("Review what Code will receive").font(.headline)
            if review.repair != nil {
                Text("This one-time request includes the proposed contents, error codes and locations. Review the new diff before saving.")
            }
            Text(verbatim: review.route.destination).font(.callout)
            LabeledContent("Response format", value: review.request.format ?? "")
            if let focus = review.selection.focus, let opened {
                Text("Only these lines from each implementation file go to Code, along with the instruction and any chosen requirement or design text. File labels and line numbers below stay private.")
                    .font(.callout)
                ForEach(Array(focus.ranges.enumerated()),id:\.element.id) { slot, span in
                    if let file = opened.files.first(where:{ $0.id == span.fileId }),
                       let excerpt = ChangeSourceLines(file.text).excerpt(span) {
                        Text(verbatim:"Slot \(slot+1) · \(file.name) · \(span.label)").bold()
                        Text(verbatim:"\(excerpt.utf8.count) bytes · " + (excerpt.hasSuffix("\r\n") ? "Ends in CRLF" :
                            excerpt.hasSuffix("\n") ? "Ends in LF" : "No trailing newline")).font(.caption)
                        readable(excerpt)
                    }
                }
            }
            Text("Code receives the exact request and context below. You’ll review its proposed changes before saving any drafts.")
                .foregroundStyle(.secondary)
            Text("Exact request").font(.headline)
            readable(review.request.text)
            Text("Exact context").font(.headline)
            readable(review.request.context)
            HStack {
                Button(review.repair == nil ? "Back to proposed contents" : "Back to combined diff") { modelReview = nil }
                Spacer()
                Button("Send reviewed request") { sendModel(review) }.buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("rig.delivery.sendChange")
                    .disabled(!canUseSavedFiles)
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

    private func listDesigns() {
        c.perform {
            let result = try await c.call("delivery.designList", task: true)
            let list = try decode(result, as: DesignList.self)
            guard list.version == 1, Set(list.documents.map(\.documentId)).count == list.documents.count,
                  list.documents.allSatisfy({ !$0.documentId.isEmpty && !$0.revision.isEmpty && !$0.title.isEmpty })
            else { throw BridgeError.failed }
            designList = list
        }
    }

    private func readDesign(_ document: DesignList.Document) {
        c.perform {
            let result = try await c.call("delivery.designRead", [
                "documentId": document.documentId, "documentRevision": document.revision
            ], task: true)
            let value = try decode(result, as: DesignDocument.self)
            let threads = value.sections.flatMap(\.threads)
            guard value.version == 1, value.documentId == document.documentId,
                  value.revision == document.revision, value.title == document.title,
                  value.omittedBlocks >= 0, value.omittedThreads >= 0,
                  Set(value.sections.map(\.id)).count == value.sections.count,
                  Set(threads.map(\.threadId)).count == threads.count,
                  value.sections.allSatisfy({ !$0.id.isEmpty && !$0.text.isEmpty }),
                  threads.allSatisfy({ !$0.threadId.isEmpty && !$0.revision.isEmpty && !$0.messages.isEmpty })
            else { throw BridgeError.failed }
            designDocument = value
        }
    }

    private func clearDesign() {
        designList = nil
        designDocument = nil
        showPassages = true
        passages = []
        discussions = []
    }

    private func open(_ selection: Selection, repairKey: String? = nil, routeRevision: String? = nil) async throws -> Opened {
        var fields = selection.fields(revision: c.revision)
        if let repairKey { fields["repairKey"] = repairKey }
        if let routeRevision { fields["routeRevision"] = routeRevision }
        let result = try await c.call("delivery.changeOpen", fields, task: true)
        let opened = try decode(voiceProposal == nil ? result : result.filter { $0.key != "modelRequest" }, as: Opened.self)
        guard opened.version == 1, validDigest(opened.basis), opened.files.map(\.id) == selection.fileIDs,
              opened.focus == selection.focus,
              opened.files.allSatisfy({ Self.kinds.contains($0.kind) && !$0.revision.isEmpty && !$0.draftRevision.isEmpty }),
              opened.design?.selection == selection.design,
              (opened.requirement?.fileId ?? "") == selection.requirementID else { throw BridgeError.failed }
        if let design = opened.design {
            guard validDigest(design.pin), design.revision == design.selection.revision,
                  design.title == designDocument?.title, !design.text.isEmpty else { throw BridgeError.failed }
        }
        if let focus = opened.focus {
            guard repairKey == nil, focus.version == 1, focus.ranges.map(\.fileId) == selection.fileIDs,
                  opened.files.map(\.id) == selection.fileIDs,
                  zip(focus.ranges,opened.files).allSatisfy({ span,file in ChangeSourceLines(file.text).excerpt(span) != nil })
            else { throw BridgeError.failed }
        }
        return opened
    }

    // A different range is a new private open, never a reuse of the
    // previous model request. Never apply line numbers to a newer draft.
    private func changeFocus(_ focus:ChangeLineFocus?, from original:Opened) {
        let previous = selection
        var requested = previous
        requested.focus = focus
        guard canUseSavedFiles, self.opened?.basis == original.basis, !original.files.contains(where:isChanged) else { return }
        c.perform {
            let next = try await open(requested)
            guard selection == previous, self.opened?.basis == original.basis, canUseSavedFiles,
                  !original.files.contains(where:isChanged) else { throw CancellationError() }
            guard original.design?.pin == next.design?.pin, original.requirement?.revision == next.requirement?.revision,
                  original.requirement?.draftRevision == next.requirement?.draftRevision,
                  (original.requirement?.text ?? "").utf8.elementsEqual((next.requirement?.text ?? "").utf8),
                  next.files.allSatisfy({ file in
                      guard let saved = original.files.first(where:{ $0.id == file.id }) else { return false }
                      return saved.name == file.name && saved.kind == file.kind && saved.revision == file.revision &&
                          saved.draftRevision == file.draftRevision && saved.text.utf8.elementsEqual(file.text.utf8)
                  }) else {
                throw RequestError(code:"STALE_REVISION",reason:"The snapshots or supporting text changed. Reopen the current selection before choosing lines.")
            }
            opened = next
            modelReview = nil
            reviewed = nil
            repairSent = false
            choosingLines = false
        }
    }

    private func openSelection() {
        let selected = selection
        guard canUseSavedFiles, designReady, (1...6).contains(selected.fileIDs.count),
              selected.instruction.utf16.count <= 400 else { return }
        c.perform {
            let value = try await open(selected)
            guard selected == selection else { throw CancellationError() }
            opened = value
            text = Dictionary(uniqueKeysWithValues: value.files.map { ($0.id, $0.text) })
            focusedFile = value.files.first?.id ?? ""
        }
    }

    private func verifyVoiceProject() async throws {
        guard let voiceProposal else { return }
        let project = try await c.call("project.get")
        guard canUseSavedFiles, voiceProposal.current(c.model,verified:project) else {
            throw RequestError(code:"STALE_REVISION",reason:"Project access or the Files selection changed. Nothing was saved.")
        }
    }

    private func admitVoiceProposal(_ copy: VoiceCodeProposal) {
        guard !checkedVoiceProposal, voiceProposal != nil, opened == nil, text.isEmpty else { return }
        checkedVoiceProposal = true
        let selected = selection
        c.perform {
            let stale = RequestError(code:"STALE_REVISION",reason:"The project, task, drafts or proposed text changed. Nothing was saved.")
            try await verifyVoiceProject()
            let original = try await open(selected)
            guard canUseSavedFiles, original.basis == copy.basis, original.sendKey == nil,
                  original.files.allSatisfy({ $0.kind == "source" }) else { throw stale }
            // Review exact replacements as manual input, including proposals
            // after a correction. No provider request or repair key is used.
            let fields = selected.fields(revision:c.revision).plus(["basis":original.basis,"edits":copy.edits.map(\.fields)])
            let result = try await c.call("delivery.changePreview",fields,task:true)
            let verified = try validatedPreview(result,opened:original,selected:selected)
            guard verified.previewDigest == copy.previewDigest,
                  zip(verified.files,copy.edits).allSatisfy({ file,edit in
                      file.id == edit.fileID && file.text.utf8.elementsEqual(edit.text.utf8)
                  }) else { throw stale }
            try await verifyVoiceProject()
            guard opened == nil, text.isEmpty, reviewed == nil, modelReview == nil,
                  canUseSavedFiles, selection == selected else { throw stale }
            opened = original
            text = Dictionary(uniqueKeysWithValues:verified.files.map { ($0.id,$0.text) })
            focusedFile = verified.files.first(where:\.writesDraft)?.id ?? ""
            // Preview again after editing. Never carry the voice approval
            // or offer a save from the automatic comparison.
        }
    }

    private func isChanged(_ file: Snapshot) -> Bool { !(text[file.id] ?? file.text).utf8.elementsEqual(file.text.utf8) }

    private func edits(_ opened: Opened) -> [Edit] {
        opened.files.map { Edit(fileId: $0.id, text: text[$0.id] ?? $0.text) }.sorted { $0.fileId < $1.fileId }
    }

    private func validatedPreview(_ result: Record, opened: Opened, selected: Selection) throws -> Preview {
        var local = result
        if voiceProposal != nil, let check = result["typeCheck"] as? Record {
            local["typeCheck"] = check.filter { $0.key != "repair" }
        }
        let preview = try decode(local, as: Preview.self)
        guard preview.version == 1, preview.basis == opened.basis, validDigest(preview.previewDigest),
              preview.focus == selected.focus, opened.focus == selected.focus,
              preview.focus == nil || (preview.typeCheck?.repair == nil && preview.files.map(\.id) == selected.fileIDs),
              preview.typeCheck.map({ $0.version == 1 && $0.baselineCount >= 0 && $0.candidateCount >= 0 }) ?? true,
              preview.files.map(\.id) == selected.fileIDs, preview.files.contains(where: \.writesDraft),
              preview.files.allSatisfy({ file in
                  guard file.checks.valid, let original = opened.files.first(where: { $0.id == file.id }) else { return false }
                  if let focus = preview.focus {
                      guard let span = focus.ranges.first(where:{ $0.id == file.id }),
                            ChangeSourceLines(original.text).preservesOutside(span,candidate:file.text) else { return false }
                  }
                  if file.designRefresh == true || file.requirementRefresh == true {
                      guard file.designRefresh != true || opened.design != nil,
                            file.requirementRefresh != true || opened.requirement != nil,
                            file.diff.isEmpty, (Int64(original.draftRevision) ?? 0) > 0 else { return false }
                  }
                  return original.name == file.name && original.kind == file.kind &&
                      (file.diff.isEmpty == original.text.utf8.elementsEqual(file.text.utf8))
              }) else { throw BridgeError.failed }
        return preview
    }

    private func previewEdits(_ opened: Opened) {
        guard canUseSavedFiles else { return }
        let selected = selection, exactEdits = edits(opened)
        c.perform {
            reviewed = nil
            let fields = selected.fields(revision: c.revision).plus(["basis": opened.basis, "edits": exactEdits.map(\.wire)])
            let result = try await c.call("delivery.changePreview", fields, task: true)
            let value = try validatedPreview(result, opened: opened, selected: selected)
            try await verifyVoiceProject()
            guard canUseSavedFiles, self.opened?.basis == opened.basis, selection == selected, edits(opened) == exactEdits else { throw CancellationError() }
            let canonicalEdits = value.files.map { Edit(fileId: $0.id, text: $0.text) }.sorted { $0.fileId < $1.fileId }
            guard canonicalEdits == exactEdits else { throw BridgeError.failed }
            reviewed = ReviewedChange(preview: value, edits: canonicalEdits)
        }
    }

    private func matchesInput(_ opened: Opened, repair: Preview.TypeCheck.Repair?) -> Bool {
        guard voiceProposal == nil, canUseSavedFiles, self.opened?.basis == opened.basis, !choosingLines, selection.focus == opened.focus else { return false }
        if let repair {
            return opened.focus == nil && UUID(uuidString: repair.key)?.uuidString.lowercased() == repair.key &&
                reviewed?.preview.basis == opened.basis && reviewed?.preview.typeCheck?.repair == repair &&
                reviewed?.edits == edits(opened)
        }
        return reviewed == nil && !opened.files.contains(where: isChanged)
    }

    private func verifyRegions(_ input:ModelRequest, opened:Opened, selection:Selection) throws {
        guard let focus = opened.focus else { return }
        guard let payload = try JSONSerialization.jsonObject(with:Data(input.context.utf8)) as? Record,
              Set(payload.keys).isSubset(of:["requirement","targets"]),
              let targets = payload["targets"] as? [Record], targets.count == focus.ranges.count,
              selection.instruction.isEmpty || input.text.utf8.elementsEqual(selection.instruction.utf8)
        else { throw BridgeError.failed }
        let requirement = opened.design.map { design in
            [opened.requirement?.text ?? "",design.text].filter { !$0.isEmpty }.joined(separator:"\n\n")
        } ?? opened.requirement?.text
        if let requirement {
            guard let included = payload["requirement"] as? String, included.utf8.elementsEqual(requirement.utf8)
            else { throw BridgeError.failed }
        } else if payload["requirement"] != nil { throw BridgeError.failed }
        for (i,span) in focus.ranges.enumerated() {
            let file = opened.files[i], target = targets[i]
            guard Set(target.keys) == ["slot","kind","language","text"], target.int("slot") == i+1,
                  target.str("kind") == file.kind, target.str("language").range(of:#"^[a-z]+$"#,options:.regularExpression) != nil,
                  let sent = target["text"] as? String, let spanText = ChangeSourceLines(file.text).excerpt(span),
                  sent.utf8.elementsEqual(spanText.utf8) else { throw BridgeError.failed }
        }
    }

    private func prepareModelReview(_ opened: Opened, repair: Preview.TypeCheck.Repair? = nil) {
        guard matchesInput(opened, repair: repair), repair == nil || !repairSent,
              let input = repair?.request ?? opened.modelRequest else { return }
        let selected = selection
        c.perform {
            guard input.supports(selected.focus) else {
                throw RequestError(code: "COORDINATED_CHANGE", reason: "Rig cannot send this coding request format. You can still edit the selected files.")
            }
            guard !input.text.isEmpty, input.text.utf16.count <= 1000, !input.context.isEmpty,
                  input.context.utf16.count <= 6000 else { throw BridgeError.failed }
            try verifyRegions(input, opened:opened, selection:selected)
            let route = try await CodeRoute.current()
            let live = try await open(selected, repairKey: repair?.key, routeRevision: route.revision)
            guard !Task.isCancelled, selection == selected, matchesInput(opened, repair: repair) else { throw CancellationError() }
            guard live.basis == opened.basis, live.design?.pin == opened.design?.pin, live.modelRequest == input else {
                throw RequestError(code: "STALE_REVISION", reason: "The reviewed inputs changed. Reopen the current snapshots.")
            }
            guard let key = live.sendKey, UUID(uuidString: key)?.uuidString.lowercased() == key else { throw BridgeError.failed }
            modelReview = ModelReview(selection: selected, basis: live.basis, sendKey: key, request: input, route: route, repair: repair)
        }
    }

    private func sendModel(_ review: ModelReview) {
        guard modelReview?.sendKey == review.sendKey, review.selection == selection, review.repair == nil || !repairSent,
              let opened, opened.basis == review.basis, matchesInput(opened, repair: review.repair) else { return }
        let selected = review.selection
        c.perform {
            modelReview = nil
            let route = try await CodeRoute.current()
            guard route == review.route else {
                throw RequestError(code: "COORDINATED_CHANGE", reason: "The coding route changed. Review the current destination.")
            }
            guard !Task.isCancelled, selection == selected, matchesInput(opened, repair: review.repair) else { throw CancellationError() }
            // The daemon rechecks the bound sources before each disclosure.
            // Never retry a lost reply or reopen a consumed repair.
            var fields = selected.fields(revision: c.revision).plus([
                "basis": review.basis, "routeRevision": route.revision, "sendKey": review.sendKey
            ])
            if let repair = review.repair {
                fields["repairKey"] = repair.key
                repairSent = true
            }
            let result = try await c.call("delivery.changeSuggest", fields, task: true)
            guard selection == selected, matchesInput(opened, repair: review.repair) else { throw CancellationError() }
            let value = try validatedPreview(result, opened: opened, selected: selected)
            guard review.repair == nil || value.typeCheck != nil else { throw BridgeError.failed }
            let replacements = value.files.map { Edit(fileId: $0.id, text: $0.text) }
            text = Dictionary(uniqueKeysWithValues: replacements.map { ($0.fileId, $0.text) })
            reviewed = ReviewedChange(preview: value, edits: replacements.sorted { $0.fileId < $1.fileId })
        }
    }

    private func save(_ review: ReviewedChange, opened: Opened) {
        let selected = selection
        guard canUseSavedFiles, review.preview.basis == opened.basis, review.edits == edits(opened),
              review.preview.focus == selected.focus, opened.focus == selected.focus,
              !review.preview.hasBlockingIssues else { return }
        c.perform {
            try await verifyVoiceProject()
            guard canUseSavedFiles, selection == selected, self.opened?.basis == opened.basis,
                  reviewed?.preview.previewDigest == review.preview.previewDigest, review.edits == edits(opened)
            else { throw CancellationError() }
            reviewed = nil
            let fields = selected.fields(revision: c.revision).plus(["basis": opened.basis, "previewDigest": review.preview.previewDigest,
                                                                    "edits": review.edits.map(\.wire)])
            let result: Record
            do {
                result = try await c.call("delivery.changeSave", fields, task: true)
                let files = result.rows("files")
                let changed = review.preview.files.filter(\.writesDraft).map(\.id).sorted()
                guard result.int("version") == 1, result.str("status") == "saved", !files.isEmpty,
                      files.map({ $0.str("fileId") }).sorted() == changed,
                      files.allSatisfy({ saved in
                          guard let original = opened.files.first(where: { $0.id == saved.str("fileId") }),
                                let prior = Int64(original.draftRevision), prior >= 0, prior < Int64.max else { return false }
                          return saved.str("revision") == String(prior + 1)
                      }) else { throw BridgeError.failed }
                receipt = files.count == 1 ? "Saved one reviewed private draft." : "Saved \(files.count) reviewed private drafts."
            } catch let error as RequestError where ["STALE_REVISION", "INVALID_REQUEST", "NOT_AVAILABLE", "ACCESS_DENIED", "LIMIT_EXCEEDED"].contains(error.code) {
                throw error
            } catch {
                saveUnconfirmed = true
                throw error
            }
            self.opened = nil
            clearDesign()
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
        clearDesign()
        choosingLines = false
        selected = []; requirementID = ""; instruction = ""; opened = nil; text = [:]; focusedFile = ""
        reviewed = nil; modelReview = nil; repairSent = false; receipt = ""; saveUnconfirmed = false
    }
}
