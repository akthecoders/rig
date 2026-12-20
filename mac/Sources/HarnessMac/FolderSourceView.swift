import SwiftUI

@MainActor
struct FolderSourceView: View {
    private struct Location: Equatable {
        let context, project, work, task, session: String

        @MainActor init(_ model: RigState) {
            context = model.context
            project = model.source
            work = model.work.str("workItemId")
            task = model.work.str("taskId")
            session = model.session
        }
    }
    private struct Entry: Identifiable {
        let id, name: String
        let directory: Bool

        init?(_ row: Record) {
            id = row.str("entryId")
            name = row.str("name")
            let kind = row.str("kind")
            guard !id.isEmpty, !name.isEmpty, ["directory", "file"].contains(kind) else { return nil }
            directory = kind == "directory"
        }
    }
    private struct Review {
        let id, name, version, text: String
        let base: SourceFileSnapshot?

        init(_ row: Record, base: SourceFileSnapshot?) throws {
            id = row.str("previewId")
            name = row.str("name")
            version = row.str("version")
            guard ![id, name, version].contains(""), let text = row["text"] as? String else {
                throw BridgeError.failed
            }
            self.text = text
            self.base = base
        }
    }

    let model: RigState
    let files: SourceFileState
    let close: () -> Void
    @State private var location: Location
    @State private var root = ""
    @State private var consent = ""
    @State private var grant = ""
    @State private var expiry: Date?
    @State private var directory = ""
    @State private var parent = ""
    @State private var entries: [Entry] = []
    @State private var truncated = false
    @State private var review: Review?
    @State private var kind = "source"
    @State private var notice = ""
    @State private var busy = false
    @State private var visible = true

    private let kinds = ["source", "test", "contract", "ticket", "ci", "release", "metrics", "logs", "pager", "directory", "decision"]

    init(model: RigState, files: SourceFileState, close: @escaping () -> Void) {
        self.model = model
        self.files = files
        self.close = close
        _location = State(initialValue: Location(model))
    }

    private var current: Bool { visible && location == Location(model) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Project folder").font(.title2.bold())
            if !consent.isEmpty {
                Text("Allow read access to this project folder?")
                Text(verbatim: root).font(.system(.body, design: .monospaced)).textSelection(.enabled)
                Text("Browse for five minutes in this task. Review each file before saving a private snapshot.")
                    .foregroundStyle(.secondary)
            } else if !grant.isEmpty {
                browser
                if let review { reviewPanel(review) }
            } else if busy {
                ProgressView()
            }
            if !notice.isEmpty { Text(notice).foregroundStyle(.orange) }
            HStack {
                Button(grant.isEmpty ? "Close" : "End access", role: .cancel, action: close)
                Spacer()
                if !consent.isEmpty {
                    Button("Allow for five minutes") { run { try await allow() } }.buttonStyle(.borderedProminent)
                } else if grant.isEmpty && !busy {
                    Button("Review folder permission") { run { try await prompt() } }
                }
            }
        }
        .padding(24)
        .frame(width: 620)
        .disabled(busy)
        .interactiveDismissDisabled(busy)
        .task { await perform { try await prompt() } }
        .task(id: expiry) {
            guard let expiry else { return }
            do { try await Task.sleep(for: .seconds(max(0, expiry.timeIntervalSinceNow))) }
            catch { return }
            resetGrant()
            notice = "Folder access expired."
        }
        .onChange(of: Location(model)) { _, newValue in
            if location != newValue { close() }
        }
        .onDisappear {
            visible = false
            consent = ""; root = ""
            let prior = grant
            resetGrant()
            if !prior.isEmpty {
                let target = location
                Task {
                    guard target == Location(model) else { return }
                    _ = try? await model.rpc("folder.revoke", ["grantId": prior], scoped: true)
                }
            }
        }
    }

    private var browser: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                if !parent.isEmpty {
                    Button("Up one folder", systemImage: "arrow.up") {
                        run { try await list(parent) }
                    }
                }
                Button("Refresh folder", systemImage: "arrow.clockwise") {
                    run { try await list(directory) }
                }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(entries) { entry in
                        Button {
                            run {
                                if entry.directory { try await list(entry.id) }
                                else { try await open(entry.id) }
                            }
                        } label: {
                            Label(entry.name, systemImage: entry.directory ? "folder" : "doc.text")
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }.buttonStyle(.plain)
                    }
                    if entries.isEmpty { Text("No available files or folders.").foregroundStyle(.secondary) }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(6)
            }.frame(maxHeight: 140)
            if truncated { Text("The folder listing reached its limit.").font(.caption).foregroundStyle(.secondary) }
        }
    }

    private func reviewPanel(_ reviewed: Review) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: reviewed.name).font(.system(.body, design: .monospaced)).textSelection(.enabled)
            if let base = reviewed.base {
                DisclosureGroup("Inspect current imported base · revision \(base.entry.revision)") {
                    sourceText(base.base).frame(maxHeight: 120)
                }
                if base.entry.hasDraft {
                    Text("Replacement will require reviewing the saved draft against the new base.").foregroundStyle(.secondary)
                }
            }
            Text("Checkout text").font(.headline)
            sourceText(reviewed.text).frame(height: 160)
            HStack {
                if reviewed.base == nil {
                    Picker("Source kind", selection: $kind) {
                        ForEach(kinds, id: \.self) { Text($0.capitalized).tag($0) }
                    }
                }
                Spacer()
                Button(reviewed.base == nil ? "Import reviewed snapshot" : "Replace imported base") {
                    run { try await commit(reviewed) }
                }.buttonStyle(.borderedProminent)
                    .disabled(files.hasPendingChanges || files.newer != nil)
            }
        }
    }

    private func sourceText(_ text: String) -> some View {
        ScrollView([.horizontal, .vertical]) {
            Text(verbatim: text.isEmpty ? "(empty)" : text)
                .font(.system(.body, design: .monospaced))
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(8)
        }.background(.quaternary, in: RoundedRectangle(cornerRadius: 6))
    }

    private func run(_ action: @escaping @MainActor () async throws -> Void) {
        Task { await perform(action) }
    }

    private func perform(_ action: @MainActor () async throws -> Void) async {
        guard current, !busy else { return }
        busy = true
        notice = ""
        defer { busy = false }
        do { try await action() }
        catch is CancellationError {}
        catch {
            if current { notice = error.localizedDescription }
        }
    }

    private func prompt() async throws {
        let result = try await model.rpc("folder.prompt", scoped: true)
        guard current else { return }
        root = result.str("root")
        consent = result.str("consentId")
        guard !root.isEmpty, !consent.isEmpty else { throw BridgeError.failed }
    }

    private func allow() async throws {
        let request = consent
        let result = try await model.rpc("folder.grant", ["consentId": request], scoped: true)
        let granted = result.str("grantId")
        guard current else {
            if !granted.isEmpty && location == Location(model) {
                _ = try? await model.rpc("folder.revoke", ["grantId": granted], scoped: true)
            }
            return
        }
        consent = ""; root = ""
        grant = granted
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        expiry = formatter.date(from: result.str("expiresAt")) ?? Date()
        try await list(result.str("rootDirectoryId"))
    }

    private func list(_ id: String) async throws {
        let granted = grant
        review = nil
        directory = id
        let result = try await model.rpc("folder.list", ["grantId": granted, "directoryId": id], scoped: true)
        guard current, grant == granted else { return }
        let rows = result.rows("entries")
        let listed = rows.compactMap(Entry.init)
        guard listed.count == rows.count else { throw BridgeError.failed }
        directory = result.str("directoryId")
        parent = result.str("parentDirectoryId")
        entries = listed
        truncated = result["truncated"] as? Bool == true
    }

    private func open(_ id: String) async throws {
        let granted = grant
        review = nil
        let result = try await model.rpc("folder.preview", ["grantId": granted, "entryId": id], scoped: true)
        guard current, grant == granted else { return }
        let listing = try await model.rpc("file.list", scoped: true)
        guard current, grant == granted else { return }
        let match = listing.rows("files").first { $0.str("name").utf8.elementsEqual(result.str("name").utf8) }
        let base: SourceFileSnapshot?
        if let match {
            base = try SourceFileSnapshot(await model.rpc("file.open", ["fileId": match.str("fileId")], scoped: true))
        } else { base = nil }
        guard current, grant == granted else { return }
        review = try Review(result, base: base)
        kind = "source"
    }

    private func commit(_ reviewed: Review) async throws {
        guard current, !grant.isEmpty else { return }
        var fields: Record = ["grantId": grant, "previewId": reviewed.id, "version": reviewed.version,
                              "kind": reviewed.base?.entry.kind ?? kind]
        if let base = reviewed.base?.entry {
            fields["fileId"] = base.id
            fields["expectedRevision"] = base.revision
            fields["baseDigest"] = base.baseDigest
        }
        review = nil
        try await files.importFolder(model, fields: fields, contents: reviewed.text)
        if current { close() }
    }

    private func resetGrant() {
        grant = ""; expiry = nil; directory = ""; parent = ""
        entries = []; truncated = false; review = nil; kind = "source"
    }
}
