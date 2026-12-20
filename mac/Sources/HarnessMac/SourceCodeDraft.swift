import AppKit
import SwiftUI

struct CodeDraftBasis: Identifiable {
    let id = UUID()
    let snapshot: SourceFileSnapshot
    private let scope: [String]
    private let taskRevision: String

    @MainActor init?(model: RigState, state: SourceFileState) {
        guard model.selected, let snapshot = state.file, ["source", "test", "contract"].contains(snapshot.entry.kind),
              !snapshot.text.isEmpty, snapshot.text.utf16.count <= 5400, state.matchesCodeBasis(snapshot),
              let project = model.projects.first(where: { $0.str("id") == model.source }),
              project.str("authority") == "local", project["available"] as? Bool == true else { return nil }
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

    @MainActor func preview(_ candidate: String, _ model: RigState) async throws -> String {
        let file = snapshot.entry
        let fields: Record = ["fileId": file.id, "baseDigest": file.baseDigest, "expectedRevision": file.draftRevision, "text": candidate]
        let response = try await model.rpc("file.previewEdit", fields, scoped: true)
        guard response.str("fileId") == file.id, response.str("baseDigest") == file.baseDigest,
              response.str("draftRevision") == file.draftRevision, let diff = response["diff"] as? String, !diff.isEmpty else {
            throw RequestError(code: "CODE_DRAFT", reason: "The draft returned no valid changes to review.")
        }
        return diff
    }
}

struct SourceCodeDraftView: View {
    let model: RigState
    let state: SourceFileState
    let basis: CodeDraftBasis
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var provider: Provider?
    @State private var instructions = ""
    @State private var proposal: Proposal?
    @State private var busy = false
    @State private var issue = ""
    @State private var request: Task<Void, Never>?
    @State private var ticket = UUID()

    private struct Provider: Equatable {
        let revision, destination: String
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
            return Provider(revision: revision, destination: destination)
        }
    }
    private struct Proposal {
        let text, diff: String
    }

    private var active: Bool { phase == .active && NSApp.isActive && basis.current(model, state) }
    private let instruction = "Return the complete proposed file contents only. Preserve unaffected text and line endings. Do not use Markdown fences, execute anything, or claim execution."
    private var prompt: String { instruction + "\n\nRequested change:\n" + instructions.trimmingCharacters(in: .whitespacesAndNewlines) }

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
            if let proposal {
                Text("Review the exact proposed changes").font(.headline)
                ScrollView([.horizontal, .vertical]) {
                    Text(verbatim: proposal.diff).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                HStack {
                    Button("Discard proposal") { self.proposal = nil }.disabled(busy)
                    Spacer()
                    Button("Use as unsaved edit") { apply(proposal) }.buttonStyle(.borderedProminent).disabled(busy || !active)
                }
            } else if let provider {
                Text(verbatim: "Destination: \(provider.destination)").font(.headline)
                Text("Rig sends the request and this file’s saved text. Review both before sending.")
                    .foregroundStyle(.secondary)
                TextField("Requested change", text: $instructions, axis: .vertical).lineLimit(3...6).disabled(busy)
                ScrollView {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Exact request").font(.headline)
                        inputText(prompt)
                        Text("Exact source text").font(.headline)
                        inputText(basis.snapshot.text)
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

    private func inputText(_ text: String) -> some View {
        Text(verbatim: text).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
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
        }
    }

    private func cancel() {
        ticket = UUID()
        request?.cancel()
        request = nil
        proposal = nil
        provider = nil
        instructions = ""
        busy = false
        issue = "This review closed when the window lost focus. Reopen it from Files."
    }

    private func generate(_ reviewed: Provider) {
        let approvedPrompt = prompt
        run { id in
            try await basis.verify(model, state)
            let current = try await Provider.current()
            try eligible(id)
            guard current == reviewed else {
                provider = current
                throw RequestError(code: "CODE_DRAFT", reason: "The provider changed. Review the destination before sending.")
            }
            let request = try JSONEncoder().encode(["revision": reviewed.revision, "text": approvedPrompt, "context": basis.snapshot.text])
            let text = try await NativeVoice.text("code", request, revision: reviewed.revision)
            try eligible(id)
            guard text.utf16.count <= 12000, !text.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("```") else {
                throw RequestError(code: "CODE_DRAFT", reason: "The model returned formatting or too much text. Request a complete plain-text file.")
            }
            try await basis.verify(model, state)
            let diff = try await basis.preview(text, model)
            try eligible(id)
            proposal = Proposal(text: text, diff: diff)
        }
    }

    private func apply(_ reviewed: Proposal) {
        run { id in
            try await basis.verify(model, state)
            let diff = try await basis.preview(reviewed.text, model)
            try eligible(id)
            guard diff.utf8.elementsEqual(reviewed.diff.utf8), state.applyCodeDraft(reviewed.text, baseline: basis.snapshot) else {
                throw RequestError(code: "STALE_REVISION", reason: "The proposed change is stale. Reopen the draft from the current file.")
            }
            cancel()
            dismiss()
        }
    }
}
