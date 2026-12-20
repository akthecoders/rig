import SwiftUI

/// Explicit fixture searches only. Results and pending requests belong to this work session.
struct LabDiscoveryPanel: View {
    let m: RigState
    private enum Mode: String, CaseIterable {
        case work = "Work", people = "People", capabilities = "Capabilities"
        var hint: String {
            switch self {
            case .work: "Search work by keyword or ID"
            case .people: "Email or username"
            case .capabilities: "Rank by topic or service (optional)"
            }
        }
        var examples: [String] {
            switch self {
            case .work: ["PR-71", "review"]
            case .people: ["@sam", "sam@north.example"]
            case .capabilities: ["incident", "build", "git"]
            }
        }
    }

    @State private var expanded = false
    @State private var mode = Mode.work
    @State private var query = ""
    @State private var summary = ""
    @State private var rows = [Record]()
    @State private var request: UUID?
    @State private var catalogVersion = ""

    private var scope: [String] {
        [m.context, m.source, m.work.str("workItemId"), m.work.str("taskId"), m.session]
    }
    private var term: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var valid: Bool {
        term.utf16.count <= 200 && (!term.isEmpty || mode == .capabilities)
    }

    var body: some View {
        Panel {
            DisclosureGroup(isExpanded: $expanded) {
                VStack(alignment: .leading, spacing: 12) {
                    Picker("Search in", selection: $mode) {
                        ForEach(Mode.allCases, id: \.self) { Text($0.rawValue).tag($0) }
                    }.pickerStyle(.segmented).labelsHidden()
                    HStack {
                        TextField(mode.hint, text: $query)
                            .onSubmit { search() }
                        Button(mode == .capabilities ? "Discover & rank" : "Search") { search() }
                            .buttonStyle(.borderedProminent).disabled(!valid)
                    }
                    HStack {
                        Text("Try").foregroundStyle(.secondary)
                        ForEach(mode.examples, id: \.self) { value in
                            Button(value) { query = value }.controlSize(.small)
                        }
                        Spacer()
                        if term.utf16.count > 200 {
                            Text("Shorten the query to 200 characters.").foregroundStyle(.orange)
                        } else {
                            Text(mode == .capabilities ? "Relay catalog" : "Work dataset").foregroundStyle(.secondary)
                        }
                    }.font(.caption)
                    if mode == .work {
                        HStack {
                            Button("Check PR-71") { consult("work","ci") }
                            Button("Preview handover") { consult("work","handover") }
                            Button("Caller impact") { consult("media","impact") }
                            Button("Staging rollout") { consult("media","release") }
                        }.controlSize(.small)
                    }
                    if !summary.isEmpty {
                        Text(verbatim: summary).textSelection(.enabled)
                    }
                    ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
                        Divider()
                        if mode == .capabilities {
                            capability(row, rank: index + 1)
                        } else {
                            HStack {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(verbatim: row.str("name")).fontWeight(.medium)
                                    Text(verbatim: "@\(row.str("username")) · \(row.str("team"))")
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                Text(verbatim: row.str("email"))
                            }.textSelection(.enabled)
                        }
                    }
                }.padding(.top, 12)
            } label: {
                HStack {
                    Label("Explore services", systemImage: "magnifyingglass").font(.headline)
                    Spacer()
                    Text("Fictional lab · scripted locally").font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .onChange(of: query) { clearResults() }
        .onChange(of: mode) { query = ""; clearResults() }
        .onChange(of: expanded) { if !expanded { reset() } }
        .onChange(of: scope) { reset() }
        .onDisappear { reset() }
    }

    private func capability(_ row: Record, rank: Int) -> some View {
        let key = row.str("capability")
        let vote = row["helpful"] as? Bool
        let match = row.str("match")
        return HStack {
            Text("\(rank)").monospacedDigit().foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: key).font(.body.monospaced())
                Text("\(match == "none" ? "No match" : match.capitalized + " match") · \(row.int("evidenceCount")) observations")
                    .font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            ForEach([true, false], id: \.self) { helpful in
                let title = helpful ? "Helpful" : "Unhelpful"
                Button(title, systemImage: helpful ? "hand.thumbsup" : "hand.thumbsdown") {
                    search(vote: (key, helpful))
                }
                .controlSize(.small)
                .tint(vote == helpful ? Color.rig : Color.secondary)
                .disabled(vote == helpful)
                .accessibilityLabel("\(title) for \(key)")
                .accessibilityValue(vote == helpful ? "Selected" : "Not selected")
            }
        }
    }

    private func clearResults() {
        request = nil
        catalogVersion = ""
        summary = ""
        rows = []
    }

    private func reset() {
        clearResults()
        query = ""
        mode = .work
        expanded = false
    }

    private func consult(_ dataset:String, _ scenario:String) {
        guard expanded, m.isLab, m.selected, !m.busy, request == nil else { return }
        let id = UUID(), origin = scope
        clearResults()
        request = id
        m.run {
            defer { if request == id { request = nil } }
            guard request == id, scope == origin else { return }
            let text = try await m.consult(dataset,scenario)
            if request == id, scope == origin { summary = text }
        }
    }

    private func search(vote: (String, Bool)? = nil) {
        guard expanded, m.isLab, m.selected, valid, !m.busy, request == nil else { return }
        let id = UUID(), origin = scope, project = m.source, kind = mode, text = term
        let version = catalogVersion
        clearResults()
        request = id
        m.run {
            @MainActor func current() -> Bool {
                request == id && scope == origin && m.isLab && expanded && mode == kind && term == text
            }
            guard current() else { return }
            defer { if request == id { request = nil } }
            do {
                if kind != .capabilities {
                    let op = kind == .people ? "identity.resolve" : "knowledge.search"
                    let result = try await m.rpc(op, ["query":text, "dataset":"work"], project: project)
                    guard current(), result["synthetic"] as? Bool == true, result.str("dataset") == "work" else { return }
                    summary = result.str("summary")
                    if kind == .people { rows = Array(result.rows("people").prefix(10)) }
                    return
                }
                if let (key, helpful) = vote {
                    try await m.rpc("catalog.feedback", ["catalogVersion":version, "capability":key, "helpful":helpful], project: project)
                } else {
                    let discovered = try await m.rpc("catalog.discover", project: project)
                    guard discovered["synthetic"] as? Bool == true, discovered.str("dataset") == "relay" else { return }
                }
                guard current() else { return }
                let ranked = try await m.rpc("catalog.rank", ["query":text], project: project)
                guard current() else { return }
                let items = ranked.rows("items")
                guard !items.isEmpty, items.allSatisfy({ $0.str("dataset") == "relay" }) else {
                    summary = "No current Relay catalog. Discover again to refresh."
                    return
                }
                catalogVersion = ranked.str("catalogVersion")
                rows = Array(items.prefix(10))
                summary = "Approved reads · Feedback changes local ranking only."
            } catch {
                if current() { m.handle(error) }
            }
        }
    }
}
