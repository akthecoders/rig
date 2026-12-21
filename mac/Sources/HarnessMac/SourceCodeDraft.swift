import AppKit
import SwiftUI

extension RigState {
    // Source identifiers stay in the local review. Only the one-use receipt
    // accompanies the exact request through the voice transport.
    func reviewedSourcePayload(route: String, revision: String, selection: Record, request: Record) async throws -> Data {
        try Task.checkCancellation()
        guard UUID(uuidString: revision)?.uuidString.lowercased() == revision, selected, !context.isEmpty else {
            throw BridgeError.failed
        }
        let receipt = try await rpc("assistant.reviewSource", ["route": route, "routeRevision": revision,
                                                              "selection": selection, "request": request], scoped: true)
        try Task.checkCancellation()
        guard Set(receipt.keys) == Set(["version", "contextId", "reviewId"]), receipt.int("version") == 1,
              receipt.str("contextId") == context,
              UUID(uuidString: receipt.str("reviewId"))?.uuidString.lowercased() == receipt.str("reviewId") else {
            throw BridgeError.failed
        }
        return try JSONSerialization.data(withJSONObject: request.plus(["sourceReview": receipt]), options: .withoutEscapingSlashes)
    }
}

struct CodeDraftBasis: Identifiable {
    let id = UUID()
    let snapshot: SourceFileSnapshot
    private let scope: [String]
    private let taskRevision: String

    @MainActor init?(model: RigState, state: SourceFileState) {
        guard model.selected, let snapshot = state.file, ["source", "test", "contract"].contains(snapshot.entry.kind),
              !snapshot.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, snapshot.text.utf16.count <= 5400, state.matchesCodeBasis(snapshot),
              let project = model.projects.first(where: { $0.str("id") == model.source }),
              project.str("authority") == "local", project["available"] as? Bool == true,
              project["detached"] as? Bool != true, project["lab"] as? Bool != true else { return nil }
        self.snapshot = snapshot
        scope = Self.currentScope(model)
        taskRevision = model.taskRevision
    }

    @MainActor private static func currentScope(_ model: RigState) -> [String] {
        [model.profileID, model.context, model.source, model.work.str("workItemId"), model.work.str("taskId"), model.session]
    }

    @MainActor func current(_ model: RigState, _ state: SourceFileState) -> Bool {
        Self.currentScope(model) == scope && model.taskRevision == taskRevision && state.matchesCodeBasis(snapshot)
    }

    func selection(references: [SourceFileSnapshot], correction: Bool) -> Record {
        func pin(_ file: SourceFileSnapshot) -> Record {
            let entry = file.entry
            return ["fileId": entry.id, "revision": entry.revision, "draftRevision": entry.draftRevision, "baseDigest": entry.baseDigest]
        }
        var value: Record = ["kind": "file", "target": pin(snapshot), "expectedTaskRevision": taskRevision]
        if !references.isEmpty { value["references"] = references.map(pin) }
        if correction { value["correction"] = true }
        return value
    }

    @MainActor func verify(_ model: RigState, _ state: SourceFileState) async throws {
        let stale = RequestError(code: "STALE_REVISION", reason: "The task, selected source or editor changed. Reopen the draft from the current file.")
        try Task.checkCancellation()
        guard current(model, state) else { throw stale }
        let task = try await model.rpc("work.get", scoped: true)
        guard current(model, state), task.str("taskRevision") == taskRevision, task.str("taskId") == model.work.str("taskId"),
              task.str("workItemId") == model.work.str("workItemId") else { throw stale }
        try await state.verifyCodeBasis(model, snapshot)
        guard current(model, state) else { throw stale }
    }

    @MainActor func preview(_ candidate: String, _ model: RigState) async throws -> SourceFileComparison {
        let file = snapshot.entry
        let fields: Record = ["fileId": file.id, "baseDigest": file.baseDigest, "expectedRevision": file.draftRevision, "text": candidate]
        let response = try await model.rpc("file.previewEdit", fields, scoped: true)
        guard response.str("fileId") == file.id, response.str("baseDigest") == file.baseDigest,
              response.str("draftRevision") == file.draftRevision,
              let comparison = SourceFileComparison(response), !comparison.patch.isEmpty else {
            throw RequestError(code: "CODE_DRAFT", reason: "The draft returned no valid changes to review.")
        }
        return comparison
    }
}

// This negotiation covers only the original and proposed file sent for a
// separate Chat critique. It cannot increase Code or reference input limits.
enum SourceComparisonPolicy: Equatable {
    case compact, connected, unavailable

    init(status: Record) {
        func flag(_ key: String) -> Bool? {
            guard let n = status[key] as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return nil }
            return n.boolValue
        }
        guard !status.str("pairDestination").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              status["chat"] == nil || flag("chat") == true else {
            self = .unavailable
            return
        }
        guard let advertised = status["connectedComparison"] else {
            self = .compact
            return
        }
        guard flag("chat") == true, flag("chatLocal") == false,
              let limits = advertised as? Record, Set(limits.keys) == ["version", "candidate", "combined"],
              ["version": 2, "candidate": 12000, "combined": 24000].allSatisfy({ key, value in
                  guard let n = limits[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return false }
                  return n == NSNumber(value: value)
              }) else {
            self = .unavailable
            return
        }
        self = .connected
    }

    func version(original: String, candidate: String) -> Int? {
        guard self != .unavailable, candidate.utf16.count <= 12000 else { return nil }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        guard let data = try? encoder.encode(["original": original, "candidate": candidate]),
              let json = String(data: data, encoding: .utf8) else { return nil }
        let size = json.utf16.count
        if size <= 6000 { return 1 }
        return self == .connected && size <= 24000 ? 2 : nil
    }
}

struct SourceCodeDraftView: View {
    let model: RigState
    let state: SourceFileState
    let basis: CodeDraftBasis
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var provider: Provider?
    @State private var pairReview = false
    @State private var instructions = ""
    @State private var proposal: Proposal?
    @State private var followUp: FollowUp?
    @State private var feedback = ""
    @State private var referenceOptions: [SourceFileEntry] = []
    @State private var references: [SourceFileSnapshot] = []
    @State private var busy = false
    @State private var issue = ""
    @State private var request: Task<Void, Never>?
    @State private var ticket = UUID()

    private struct Provider: Equatable {
        let revision, destination: String
        let pairDestination: String?
        let comparison: SourceComparisonPolicy

        static func current() async throws -> Provider {
            let data = try await Bridge.transport(Data("{}".utf8), voice: "status")
            guard let reply = try JSONSerialization.jsonObject(with: data) as? Record, reply["code"] as? Bool == true else {
                throw RequestError(code: "CODE_DRAFT", reason: "Enable a code model in Rig Settings to prepare a draft.")
            }
            let revision = reply.str("revision")
            let destination = reply.str("codeDestination")
            guard UUID(uuidString: revision)?.uuidString.lowercased() == revision, !destination.isEmpty else {
                throw BridgeError.failed
            }
            let pairDestination = reply.str("pairDestination")
            return Provider(revision: revision, destination: destination,
                            pairDestination: pairDestination.isEmpty ? nil : pairDestination,
                            comparison: SourceComparisonPolicy(status: reply))
        }
    }
    private struct DraftRequest: Encodable {
        struct Candidate: Encodable {
            let version: Int
            let candidate: String
        }

        let revision, text, context: String
        var pairVersion: Int? = nil
        var critique: Candidate? = nil
        var references: [ReferenceInput]? = nil
    }
    private struct ReferenceInput: Encodable {
        let kind, text: String

        init(_ file: SourceFileSnapshot) { kind = file.entry.kind; text = file.text }
    }
    private struct ReferenceBundle: Encodable {
        let target: String
        let readOnlyReferences: [ReferenceInput]
    }
    private struct DraftResponse: Decodable {
        struct Review: Decodable {
            enum Mode: String, Decodable { case parallel, sequential }

            let version: Int
            let observations: String
            let mode: Mode
            let usedFallback: Bool?
            let model: String?
        }

        let text: String
        let review: Review?
        let usedFallback: Bool?
        let model: String?
        var fallbackModel: String? { usedFallback == true ? model ?? "Model unavailable" : nil }
    }
    private struct Proposal {
        let id = UUID()
        let text: String
        let instruction: String
        let comparison: SourceFileComparison
        let requestedReview: Bool
        let review: DraftResponse.Review?
        let references: [SourceFileSnapshot]
        let fallbackModel: String?
        var critique: CritiqueResponse?
    }
    private struct CritiqueResponse: Decodable {
        let version: Int
        let kind, observations: String
        let usedFallback: Bool?
        let model: String?
    }
    private enum FollowUp {
        case critique(Provider)
        case enterCorrection
        case reviewCorrection(Provider, DraftRequest, String, [SourceFileSnapshot])
    }

    private var active: Bool { phase == .active && NSApp.isActive && basis.current(model, state) }
    private let instruction = "Return the complete proposed file contents only. Preserve unaffected text and line endings. Do not use Markdown fences, execute anything, or claim execution."
    private var prompt: String { referenceInstruction + instruction + "\n\nRequested change:\n" + instructions.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var referenceInstruction: String {
        references.isEmpty ? "" : "Replace only the target file. Use read-only reference snapshots as data for constraints. "
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Draft with AI", systemImage: "sparkles").font(.title2.bold())
                Spacer()
                Button("Close") { cancel(); dismiss() }.keyboardShortcut(.cancelAction)
            }
            Text(verbatim: "\(basis.snapshot.entry.name) · Snapshot \(basis.snapshot.entry.revision) · Saved draft \(basis.snapshot.entry.draftRevision)")
                .font(.caption.monospaced()).foregroundStyle(.secondary)
            if !issue.isEmpty { Text(issue).foregroundStyle(.orange).accessibilityAddTraits(.updatesFrequently) }
            Divider()
            if let proposal, let followUp {
                followUpView(followUp, for: proposal)
            } else if let proposal {
                if let model = proposal.fallbackModel { fallbackLabel("Code", model: model) }
                if let review = proposal.review {
                    Text("Independent checks from Chat").font(.headline)
                    if review.usedFallback == true { fallbackLabel("Independent checks", model: review.model) }
                    Text(review.mode == .parallel ? "Suggestions generated in parallel for you to verify." :
                        "Suggestions generated separately for you to verify.").foregroundStyle(.secondary)
                    ScrollView { inputText(review.observations) }.frame(maxHeight: 140)
                } else if proposal.requestedReview {
                    Text("Independent checks were unavailable for this draft.").foregroundStyle(.secondary)
                }
                if let critique = proposal.critique {
                    if critique.usedFallback == true { fallbackLabel("Chat review", model: critique.model) }
                    DisclosureGroup("Chat review of the proposed change") {
                        ScrollView { inputText(critique.observations) }.frame(maxHeight: 140)
                    }
                }
                if !proposal.references.isEmpty {
                    DisclosureGroup("Reviewed references · \(proposal.references.count)") {
                        ScrollView { referenceTexts(proposal.references) }.frame(maxHeight: 140)
                    }
                }
                if let checks = proposal.comparison.checks { SourceStaticChecksView(checks: checks) }
                Text("Review the exact proposed changes").font(.headline)
                ScrollView([.horizontal, .vertical]) {
                    Text(verbatim: proposal.comparison.patch).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                HStack {
                    if let provider, provider.pairDestination != nil {
                        if comparisonVersion(proposal, with: provider) != nil {
                            Button("Review with Chat…") { prepareCritique(of: proposal) }.disabled(busy || !active)
                        } else {
                            Text(provider.comparison == .unavailable ? "Chat review limits could not be verified." :
                                "The files exceed the Chat review limit.").font(.callout).foregroundStyle(.secondary)
                        }
                    }
                    if proposal.text.utf16.count <= 5400 {
                        Button("Request a correction…") { feedback = ""; references = []; followUp = .enterCorrection }.disabled(busy || !active)
                    }
                }
                HStack {
                    Button("Discard proposal") { self.proposal = nil; pairReview = false; feedback = "" }.disabled(busy)
                    Spacer()
                    Button("Use as unsaved edit") { apply(proposal) }.buttonStyle(.borderedProminent).disabled(busy || !active)
                }
            } else if let provider {
                Text(verbatim: "Code · \(provider.destination)").font(.headline)
                if let pairDestination = provider.pairDestination {
                    Toggle("Ask Chat for independent checks", isOn: $pairReview).disabled(busy)
                    if pairReview {
                        Text(verbatim: "Chat · \(pairDestination)").font(.headline)
                    }
                }
                Text(pairReview ?
                     "Rig sends the request, target and selected references to both routes. Chat suggests checks based on these inputs." :
                     "Rig sends the request, target and any selected references to Code. Review the exact inputs before sending.")
                    .foregroundStyle(.secondary)
                TextField("Requested change", text: $instructions, axis: .vertical).lineLimit(3...6).disabled(busy)
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        referencePicker(for: basis.snapshot.text)
                        Text("Exact request").font(.headline)
                        inputText(prompt)
                        Text("Exact source text").font(.headline)
                        inputText(basis.snapshot.text)
                        referenceTexts(references)
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
                HStack {
                    Spacer()
                    Button("Send reviewed inputs") { generate(provider) }.buttonStyle(.borderedProminent)
                        .disabled(busy || !active || prompt.utf16.count > 1000 ||
                                  instructions.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            } else {
                Spacer()
            }
            if busy { ProgressView().controlSize(.small) }
        }
        .padding(24).frame(minWidth: 660, idealWidth: 735, minHeight: 520, idealHeight: 610)
        .privacySensitive()
        .background(PrivateWindow(onDeactivate: cancel).accessibilityHidden(true))
        .task { refresh() }
        .onDisappear { cancel() }
        .onChange(of: phase) { _, value in if value != .active { cancel() } }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.willSleepNotification)) { _ in cancel() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.screensDidSleepNotification)) { _ in cancel() }
    }

    @ViewBuilder private func followUpView(_ followUp: FollowUp, for proposal: Proposal) -> some View {
        switch followUp {
        case .critique(let reviewed):
            Text("Review what Chat will receive").font(.headline)
            Text(verbatim: reviewed.pairDestination ?? "").font(.callout)
            Text("Chat will receive the instruction, original file and proposed text for advisory review.").foregroundStyle(.secondary)
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    reviewText("Exact instruction", proposal.instruction)
                    reviewText("Original file", basis.snapshot.text)
                    reviewText("Proposed text", proposal.text)
                }
            }
            HStack {
                Button("Back to diff", action: dismissFollowUp).disabled(busy)
                Spacer()
                Button("Send for Chat review") { critique(proposal, with: reviewed) }
                    .buttonStyle(.borderedProminent).disabled(busy || !active)
            }
        case .enterCorrection:
            Text("Request a correction to this proposal").font(.headline)
            TextField("Describe the correction in your own words", text: $feedback, axis: .vertical)
                .lineLimit(3...7).disabled(busy)
            ScrollView { referencePicker(for: proposal.text) }
            Spacer()
            HStack {
                Button("Back to diff", action: dismissFollowUp).disabled(busy)
                Spacer()
                Button("Review correction") { prepareCorrection(to: proposal) }.buttonStyle(.borderedProminent)
                    .disabled(busy || !active || feedback.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        case .reviewCorrection(let reviewed, let fields, let correction, let reviewedReferences):
            Text("Review what Code will receive").font(.headline)
            Text(verbatim: reviewed.destination).font(.callout)
            Text("Code will receive your correction, the previous proposal and any selected references.").foregroundStyle(.secondary)
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    reviewText("Exact request", fields.text)
                    reviewText("Previous proposal", fields.context)
                    referenceTexts(reviewedReferences)
                }
            }
            HStack {
                Button("Back to diff", action: dismissFollowUp).disabled(busy)
                Spacer()
                Button("Send reviewed correction") {
                    sendCorrection(fields, correction: correction, to: reviewed, replacing: proposal, references: reviewedReferences)
                }
                    .buttonStyle(.borderedProminent).disabled(busy || !active)
            }
        }
    }

    private func referencePicker(for target: String) -> some View {
        DisclosureGroup("Read-only references · \(references.count) of 4") {
            VStack(alignment: .leading, spacing: 6) {
                if referenceOptions.isEmpty { Text("No eligible reference snapshots.").foregroundStyle(.secondary) }
                ForEach(referenceOptions) { entry in
                    let picked = references.contains { $0.entry.id == entry.id }
                    Toggle("\(entry.name) · \(entry.kind)", isOn: Binding(get: { picked }, set: { checked in
                        if checked { selectReference(entry, for: target) }
                        else { references.removeAll { $0.entry.id == entry.id } }
                    })).disabled(busy || !active || !picked && references.count >= 4)
                }
                Button("Refresh available references") { run { id in try await loadReferenceOptions(id: id) } }
                    .disabled(busy || !active)
            }.padding(.vertical, 5)
        }
    }

    @ViewBuilder private func referenceTexts(_ files: [SourceFileSnapshot]) -> some View {
        ForEach(files, id: \.entry.id) { file in
            reviewText("Reference · \(file.entry.name) · \(file.entry.kind)", file.text)
        }
    }

    private func reviewText(_ title: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title).font(.headline)
            inputText(text)
        }
    }

    private func inputText(_ text: String) -> some View {
        Text(verbatim: text).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func fallbackLabel(_ role: String, model: String?) -> some View {
        Text(verbatim: role + " · Fallback · " + (model ?? "Model unavailable"))
            .font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
    }

    private func run(_ operation: @escaping @MainActor (UUID) async throws -> Void) {
        guard active && !busy else { return }
        busy = true
        issue = ""
        let id = UUID()
        ticket = id
        request = Task {
            do { try await operation(id) }
            catch {
                if ticket == id && !Task.isCancelled { issue = error.localizedDescription }
            }
            if ticket == id { busy = false; request = nil }
        }
    }

    private func eligible(_ id: UUID) throws {
        try Task.checkCancellation()
        guard ticket == id, active else { throw CancellationError() }
    }

    private func refresh() {
        run { id in
            let current = try await Provider.current()
            try eligible(id)
            provider = current
            try await loadReferenceOptions(id: id)
        }
    }

    private func cancel() {
        ticket = UUID()
        request?.cancel()
        request = nil
        proposal = nil
        followUp = nil
        feedback = ""
        referenceOptions = []
        references = []
        provider = nil
        pairReview = false
        instructions = ""
        busy = false
        issue = "This review closed when the window lost focus. Reopen it from Files."
    }

    private func send(_ fields: DraftRequest, to reviewed: Provider, id: UUID,
                      references files: [SourceFileSnapshot], candidate: Proposal? = nil) async throws -> Data {
        try eligible(id)
        guard fields.revision == reviewed.revision,
              let payload = try JSONSerialization.jsonObject(with: JSONEncoder().encode(fields)) as? Record else {
            throw BridgeError.failed
        }
        let correction = candidate != nil && fields.critique == nil
        let selection = basis.selection(references: files, correction: correction)
        let data = try await model.reviewedSourcePayload(route: "code", revision: reviewed.revision,
                                                         selection: selection, request: payload)
        try eligible(id)
        guard provider == reviewed, proposal?.id == candidate?.id else { throw CancellationError() }
        if let critique = fields.critique {
            // Pins for the original references invalidate a stale proposal.
            // Their contents are never included in this Chat request.
            guard case .critique(let shown)? = followUp, shown == reviewed, let candidate,
                  comparisonVersion(candidate, with: reviewed) == critique.version,
                  fields.text.utf8.elementsEqual(candidate.instruction.utf8),
                  candidate.text.utf8.elementsEqual(critique.candidate.utf8),
                  fields.context.utf8.elementsEqual(basis.snapshot.text.utf8) else { throw CancellationError() }
        } else {
            guard references.elementsEqual(files, by: { a, b in
                a.entry.id == b.entry.id && a.entry.revision == b.entry.revision &&
                a.entry.draftRevision == b.entry.draftRevision && a.entry.baseDigest == b.entry.baseDigest &&
                a.text.utf8.elementsEqual(b.text.utf8)
            }) else { throw CancellationError() }
            if let candidate {
                guard case .reviewCorrection(let shown, let request, _, _)? = followUp, shown == reviewed,
                      request.text.utf8.elementsEqual(fields.text.utf8), fields.context.utf8.elementsEqual(candidate.text.utf8)
                else { throw CancellationError() }
            } else {
                guard followUp == nil, pairReview == (fields.pairVersion == 1),
                      fields.text.utf8.elementsEqual(prompt.utf8) else { throw CancellationError() }
            }
        }
        return try await Bridge.transport(data, voice: "code", revision: reviewed.revision)
    }

    private func generate(_ reviewed: Provider) {
        let approvedPrompt = prompt
        let paired = pairReview
        let reviewedReferences = references
        guard (!paired || reviewed.pairDestination != nil), fitsReferences(reviewedReferences, target: basis.snapshot.text) else { return }
        run { id in
            try await verifyReferences(reviewedReferences, id: id)
            try await basis.verify(model, state)
            let current = try await Provider.current()
            try eligible(id)
            guard current == reviewed else {
                provider = current
                pairReview = false
                throw RequestError(code: "CODE_DRAFT", reason: "The provider changed. Review the destination before sending.")
            }
            let request = DraftRequest(revision: reviewed.revision, text: approvedPrompt, context: basis.snapshot.text,
                                       pairVersion: paired ? 1 : nil, references: referenceInputs(reviewedReferences))
            let data = try await send(request, to: reviewed, id: id, references: reviewedReferences)
            try eligible(id)
            let response = try JSONDecoder().decode(DraftResponse.self, from: data)
            let text = response.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !response.text.isEmpty, response.text.utf16.count <= 12000, !text.hasPrefix("```") else {
                throw RequestError(code: "CODE_DRAFT", reason: "The model returned formatting or too much text. Request a complete plain-text file.")
            }
            let review = paired ? response.review : nil
            guard !paired || review != nil else {
                throw RequestError(code: "CODE_DRAFT", reason: "The requested independent review is missing.")
            }
            if let review {
                guard review.version == 1, !review.observations.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                      review.observations.utf16.count <= 1600 else {
                    throw RequestError(code: "CODE_DRAFT", reason: "The independent review returned an invalid response.")
                }
            }
            try await basis.verify(model, state)
            try await verifyReferences(reviewedReferences, id: id)
            let comparison = try await basis.preview(response.text, model)
            try eligible(id)
            proposal = Proposal(text: response.text, instruction: instructions.trimmingCharacters(in: .whitespacesAndNewlines),
                                comparison: comparison, requestedReview: paired, review: review, references: reviewedReferences,
                                fallbackModel: response.fallbackModel)
            references = []
        }
    }

    private func dismissFollowUp() {
        followUp = nil
        feedback = ""
        references = []
    }

    private func comparisonVersion(_ candidate: Proposal, with provider: Provider) -> Int? {
        provider.comparison.version(original: basis.snapshot.text, candidate: candidate.text)
    }

    private func fitsJSONBudget(_ value: some Encodable) -> Bool {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        guard let data = try? encoder.encode(value), let json = String(data: data, encoding: .utf8) else { return false }
        return json.utf16.count <= 6000
    }

    private func referenceInputs(_ files: [SourceFileSnapshot]) -> [ReferenceInput]? {
        files.isEmpty ? nil : files.map(ReferenceInput.init)
    }

    private func fitsReferences(_ files: [SourceFileSnapshot], target: String) -> Bool {
        guard let inputs = referenceInputs(files) else { return true }
        return files.count <= 4 && fitsJSONBudget(ReferenceBundle(target: target, readOnlyReferences: inputs))
    }

    private func loadReferenceOptions(id: UUID) async throws {
        try eligible(id)
        let list = try await model.rpc("file.list", scoped: true)
        try eligible(id)
        referenceOptions = list.rows("files").compactMap(SourceFileEntry.init).filter {
            $0.id != basis.snapshot.entry.id && !$0.conflict && ["test", "source", "ticket", "contract", "decision"].contains($0.kind)
        }
    }

    private func readReference(_ entry: SourceFileEntry, id: UUID) async throws -> SourceFileSnapshot {
        try eligible(id)
        let row = try await model.rpc("file.open", ["fileId": entry.id], scoped: true)
        try eligible(id)
        let current = try SourceFileSnapshot(row)
        guard !current.entry.conflict, current.entry.id == entry.id, current.entry.name == entry.name,
              current.entry.kind == entry.kind, current.entry.baseDigest == entry.baseDigest,
              current.entry.revision == entry.revision, current.entry.draftRevision == entry.draftRevision,
              !current.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw RequestError(code: "STALE_REVISION", reason: "A reference is empty or changed. Refresh the list and review the reference again.")
        }
        return current
    }

    private func selectReference(_ entry: SourceFileEntry, for target: String) {
        guard references.count < 4, !references.contains(where: { $0.entry.id == entry.id }) else { return }
        run { id in
            let current = try await readReference(entry, id: id)
            let selected = references + [current]
            guard fitsReferences(selected, target: target) else {
                throw RequestError(code: "CODE_DRAFT", reason: "The target and references exceed 6,000 characters together. Choose fewer or shorter references.")
            }
            references = selected
        }
    }

    private func verifyReferences(_ files: [SourceFileSnapshot], id: UUID) async throws {
        for saved in files {
            let current = try await readReference(saved.entry, id: id)
            guard current.text.utf8.elementsEqual(saved.text.utf8) else {
                throw RequestError(code: "STALE_REVISION", reason: "A saved reference changed. Review a new source selection.")
            }
        }
    }

    private func prepareCritique(of candidate: Proposal) {
        guard let current = provider, comparisonVersion(candidate, with: current) != nil else { return }
        run { id in
            try await basis.verify(model, state)
            let reviewed = try await Provider.current()
            try eligible(id)
            guard proposal?.id == candidate.id else { throw CancellationError() }
            provider = reviewed
            guard reviewed.pairDestination != nil else {
                throw RequestError(code: "CODE_DRAFT", reason: "Enable the Chat route in Rig Settings to review a proposal.")
            }
            guard comparisonVersion(candidate, with: reviewed) != nil else {
                throw RequestError(code: "CODE_DRAFT", reason: "The current Chat route cannot review this proposal.")
            }
            followUp = .critique(reviewed)
        }
    }

    private func critique(_ candidate: Proposal, with reviewed: Provider) {
        guard reviewed.pairDestination != nil, let version = comparisonVersion(candidate, with: reviewed) else { return }
        let fields = DraftRequest(revision: reviewed.revision, text: candidate.instruction, context: basis.snapshot.text,
                                  critique: .init(version: version, candidate: candidate.text))
        run { id in
            try await verifyFollowUp(candidate, with: reviewed, id: id)
            let data = try await send(fields, to: reviewed, id: id, references: candidate.references, candidate: candidate)
            try eligible(id)
            let reply = try JSONDecoder().decode(CritiqueResponse.self, from: data)
            guard reply.version == 1, reply.kind == "candidate_review", reply.observations.utf16.count <= 1600,
                  !reply.observations.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                throw RequestError(code: "CODE_DRAFT", reason: "Chat did not return a usable review.")
            }
            try await verifyFollowUp(candidate, with: reviewed, id: id)
            proposal?.critique = reply
            dismissFollowUp()
        }
    }

    private func prepareCorrection(to candidate: Proposal) {
        let correction = feedback.trimmingCharacters(in: .whitespacesAndNewlines)
        let request = referenceInstruction + instruction + "\n\nCorrect the previous proposal as requested below.\n" + correction
        let reviewedReferences = references
        guard !correction.isEmpty, request.utf16.count <= 1000, candidate.text.utf16.count <= 5400 else {
            issue = "Enter a shorter correction to review this proposal."
            return
        }
        run { id in
            guard fitsReferences(reviewedReferences, target: candidate.text) else { throw BridgeError.failed }
            try await basis.verify(model, state)
            try await verifyReferences(reviewedReferences, id: id)
            let reviewed = try await Provider.current()
            try eligible(id)
            guard proposal?.id == candidate.id else { throw CancellationError() }
            provider = reviewed
            let fields = DraftRequest(revision: reviewed.revision, text: request, context: candidate.text,
                                      references: referenceInputs(reviewedReferences))
            followUp = .reviewCorrection(reviewed, fields, correction, reviewedReferences)
        }
    }

    private func sendCorrection(_ fields: DraftRequest, correction: String, to reviewed: Provider, replacing candidate: Proposal,
                                references reviewedReferences: [SourceFileSnapshot]) {
        guard fitsReferences(reviewedReferences, target: fields.context) else { return }
        run { id in
            try await verifyReferences(reviewedReferences, id: id)
            try await verifyFollowUp(candidate, with: reviewed, id: id)
            let data = try await send(fields, to: reviewed, id: id, references: reviewedReferences, candidate: candidate)
            try eligible(id)
            let reply = try JSONDecoder().decode(DraftResponse.self, from: data)
            guard !reply.text.isEmpty, reply.text.utf16.count <= 12000, !reply.text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("```") else {
                throw RequestError(code: "CODE_DRAFT", reason: "Code did not return a complete plain-text file.")
            }
            try await verifyFollowUp(candidate, with: reviewed, id: id)
            try await verifyReferences(reviewedReferences, id: id)
            if reply.text.utf8.elementsEqual(candidate.text.utf8) {
                dismissFollowUp()
                issue = "Code returned the same proposal." + (reply.fallbackModel.map { " Fallback · " + $0 } ?? "")
                return
            }
            let comparison = try await basis.preview(reply.text, model)
            try eligible(id)
            proposal = Proposal(text: reply.text, instruction: correction, comparison: comparison, requestedReview: false,
                                review: nil, references: reviewedReferences, fallbackModel: reply.fallbackModel)
            dismissFollowUp()
        }
    }

    private func verifyFollowUp(_ candidate: Proposal, with reviewed: Provider, id: UUID) async throws {
        try await basis.verify(model, state)
        let current = try await Provider.current()
        try eligible(id)
        guard proposal?.id == candidate.id else { throw CancellationError() }
        guard current == reviewed else {
            provider = current
            dismissFollowUp()
            throw RequestError(code: "CODE_DRAFT", reason: "The model route changed. Review the current destination.")
        }
    }

    private func apply(_ reviewed: Proposal) {
        run { id in
            try await basis.verify(model, state)
            try await verifyReferences(reviewed.references, id: id)
            let comparison = try await basis.preview(reviewed.text, model)
            try eligible(id)
            guard comparison.patch.utf8.elementsEqual(reviewed.comparison.patch.utf8),
                  state.applyCodeDraft(reviewed.text, baseline: basis.snapshot) else {
                throw RequestError(code: "STALE_REVISION", reason: "The proposed change is stale. Reopen the draft from the current file.")
            }
            cancel()
            dismiss()
        }
    }
}
