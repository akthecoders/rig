import SwiftUI

private enum JourneyStage: String, Decodable, Identifiable {
    case ticket, diagnosis, questions, evidence, design, implementation, testing, critique, handover

    var id: String { rawValue }
    var label: String { rawValue.capitalized }
    var needsInvestigation: Bool { [.diagnosis, .evidence, .critique].contains(self) }
    var recordsVerdict: Bool { self == .testing || self == .critique }
}

private struct JourneySnapshot: Decodable {
    struct File: Decodable, Identifiable {
        let fileId, name, kind, revision, draftRevision: String
        var id: String { fileId }
    }

    struct Analysis: Decodable {
        struct Citation: Decodable {
            let name, revision, excerpt: String
            let line: Int
        }

        let investigationId, title, summary, text: String
        let gaps: [String]
        let citations: [Citation]
    }

    struct Stage: Decodable, Identifiable {
        enum Status: String, Decodable {
            case pending, accepted, changesRequested = "changes_requested", stale, waiting, ready
            var label: String {
                switch self {
                case .pending: "Needs review"
                case .changesRequested: "Changes requested"
                case .stale: "Evidence changed"
                default: rawValue.capitalized
                }
            }
        }
        struct Diff: Decodable, Identifiable {
            let fileId, name, diff: String
            var id: String { fileId }
        }
        struct TestingEvidence: Decodable {
            enum Status: String, Decodable { case manual, reported, conflict, incomplete }
            let status: Status
            let reason: String
            var label: String {
                switch status {
                case .manual: "Manual observations"
                case .reported: "Matched supplied comparison"
                case .conflict: "Conflicting test evidence"
                case .incomplete: "Incomplete test evidence"
                }
            }
            var blocked: Bool { status == .conflict || status == .incomplete }
        }

        let stage: JourneyStage
        let status: Status
        let questions, blockers: [String]
        let nextAction: String
        let text, verdict, note, approvalDigest, reviewToken: String?
        let files: [File]?
        let analysis: Analysis?
        let testingEvidence: TestingEvidence?
        let diffs: [Diff]?
        var id: JourneyStage { stage }
    }

    struct Event: Decodable, Identifiable {
        let revision, stage, action: String
        let at: Int64
        var id: String { revision }
    }

    let schemaVersion: Int
    let revision, kind: String?
    let currentStage: JourneyStage?
    let stages: [Stage]
    let history: [Event]
}

private struct JourneyFileChoice: Identifiable {
    let id, name, kind, revision: String
    let conflicted: Bool
}

private struct JourneyScope: Equatable {
    let context, project, work, task, session, taskRevision: String

    @MainActor init?(_ m: RigState) {
        guard m.selected, !m.context.isEmpty, !m.source.isEmpty else { return nil }
        context = m.context
        project = m.source
        work = m.work.str("workItemId")
        task = m.work.str("taskId")
        session = m.session
        taskRevision = m.taskRevision
    }
}

struct EngineeringJourneyView: View {
    let m: RigState
    let investigation: EngineeringProposalState
    @Environment(\.dismiss) private var dismiss
    @State private var view: JourneySnapshot?
    @State private var files: [JourneyFileChoice] = []
    @State private var selected: JourneyStage?
    @State private var ticket = ""
    @State private var selectedFiles = Set<String>()
    @State private var bodyText = ""
    @State private var reviewNote = ""
    @State private var includeInvestigation = false
    @State private var verdict = "not_run"
    @State private var busy = false
    @State private var status = ""
    @State private var needsRefresh = false
    @State private var restarting = false
    @State private var request = UUID()

    private var scope: JourneyScope? { JourneyScope(m) }
    private var reached: JourneySnapshot.Stage? { view?.stages.first { $0.stage == selected } }
    private var ticketFiles: [JourneyFileChoice] {
        files.filter { !$0.conflicted && ($0.kind == "ticket" || m.isIncident && $0.kind == "pager") }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Label("Engineering journey", systemImage: "point.topleft.down.to.point.bottomright.curvepath").font(.title2.bold())
                    Text(verbatim: m.work.taskDisplayTitle).foregroundStyle(.secondary)
                }
                Spacer()
                if busy { ProgressView().controlSize(.small) }
                Button("Refresh", systemImage: "arrow.clockwise") { if let scope { load(scope) } }.disabled(busy)
                Button("Close") { request = UUID(); dismiss() }.keyboardShortcut(.cancelAction)
            }
            if !status.isEmpty { Text(status).foregroundStyle(.secondary).accessibilityAddTraits(.updatesFrequently) }
            Divider()
            if let view, view.stages.isEmpty || restarting {
                start(view)
            } else if let view {
                timeline(view)
            } else if !busy {
                ContentUnavailableView("Journey unavailable", systemImage: "doc.text.magnifyingglass")
            }
        }
        .padding(24)
        .frame(minWidth: 725, idealWidth: 805, minHeight: 530, idealHeight: 635)
        .task(id: scope) {
            request = UUID()
            view = nil
            files = []
            selected = nil
            ticket = ""
            resetDraft()
            busy = false
            if let scope { load(scope) }
        }
        .onDisappear { request = UUID() }
    }

    private func start(_ snapshot: JourneySnapshot) -> some View {
        VStack(alignment: .leading, spacing: 13) {
            Text(restarting ? "Replace the ticket snapshot" : "Choose the ticket snapshot").font(.headline)
            if restarting {
                Text("Restarting reopens ticket review and the later stages. Previous actions remain in history.")
                    .foregroundStyle(.secondary)
            }
            if ticketFiles.isEmpty {
                Text("Import a ticket snapshot in Files before starting this journey.").foregroundStyle(.secondary)
            } else {
                Picker("Ticket snapshot", selection: $ticket) {
                    Text("Select a snapshot").tag("")
                    ForEach(ticketFiles) { Text(verbatim: "\($0.name) · Revision \($0.revision)").tag($0.id) }
                }
            }
            HStack {
                Button(restarting ? "Restart journey with this ticket" : "Start journey") {
                    guard let scope, let revision = snapshot.revision, ticketFiles.contains(where: { $0.id == ticket }) else { return }
                    mutate("journey.start", fields: ["kind": m.isIncident ? "incident" : "feature",
                         "expectedTaskRevision": scope.taskRevision, "expectedRevision": revision, "ticketFileId": ticket],
                           scope: scope)
                }.buttonStyle(.borderedProminent).disabled(ticket.isEmpty || needsRefresh || busy)
                if restarting { Button("Cancel") { restarting = false } }
            }
            Spacer()
        }
    }

    private func timeline(_ snapshot: JourneySnapshot) -> some View {
        HSplitView {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(snapshot.stages) { stage in
                        NavigationButton(action: { selected = stage.stage; resetDraft() }) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(stage.stage.label).font(.headline)
                                Text(stage.status.label).font(.caption).foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading).padding(6)
                            .background(selected == stage.stage ? Color.accentColor.opacity(0.15) : Color.clear,
                                        in: RoundedRectangle(cornerRadius: 6))
                        }.buttonStyle(.plain)
                    }
                    if snapshot.currentStage == nil {
                        Label("Journey accepted", systemImage: "checkmark.circle").foregroundStyle(.green)
                    }
                    Button("Replace ticket…") { restarting = true }.disabled(busy || needsRefresh)
                    DisclosureGroup("Review history") {
                        ForEach(snapshot.history) { event in
                            Text("Revision \(event.revision) · \(event.stage.capitalized) · \(event.action.replacingOccurrences(of: "_", with: " "))")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(8)
            }.frame(minWidth: 180, idealWidth: 205, maxWidth: 240)
            ScrollView {
                if let reached {
                    detail(reached, snapshot)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(8)
                }
            }.frame(minWidth: 410)
        }
    }

    private func detail(_ stage: JourneySnapshot.Stage, _ snapshot: JourneySnapshot) -> some View {
        let testing = stage.stage == .testing ? stage.testingEvidence : nil
        let blockers = stage.blockers.filter { $0 != testing?.reason }
        return VStack(alignment: .leading, spacing: 12) {
            Text(stage.stage.label).font(.title3.bold()).accessibilityAddTraits(.isHeader)
            Text(stage.nextAction).foregroundStyle(.secondary)
            if !stage.questions.isEmpty {
                GroupBox("Questions to resolve") { staticRows(stage.questions) }
            }
            if let text = stage.text, stage.status != .stale { Text(verbatim: text).textSelection(.enabled) }
            if let files = stage.files, !files.isEmpty {
                GroupBox("Linked snapshots") {
                    staticRows(files.map { "\($0.name) · Revision \($0.revision) · Draft \($0.draftRevision)" })
                }
            }
            if let analysis = stage.analysis { analysisCard(analysis) }
            if let diffs = stage.diffs {
                ForEach(diffs) { diff in
                    GroupBox(diff.name) { Text(verbatim: diff.diff).font(.system(.caption, design: .monospaced)).textSelection(.enabled) }
                }
            }
            if let verdict = stage.verdict { Text("Recorded outcome · \(verdictLabel(verdict))").font(.headline) }
            if let testing {
                GroupBox {
                    Text(verbatim:testing.reason).textSelection(.enabled)
                        .frame(maxWidth:.infinity,alignment:.leading)
                } label: {
                    Label(testing.label,systemImage:testing.blocked ? "exclamationmark.triangle" : "doc.text")
                        .foregroundStyle(testing.blocked ? Color.orange : Color.primary)
                }
            }
            if !blockers.isEmpty {
                GroupBox("Before acceptance") { staticRows(blockers).foregroundStyle(.orange) }
            }
            if let note = stage.note, !note.isEmpty {
                GroupBox("Review note") { Text(verbatim: note).textSelection(.enabled) }
            }
            if stage.status == .accepted, stage.approvalDigest != nil { Label("Accepted in this session", systemImage: "checkmark.seal") }
            if let token = stage.reviewToken {
                review(stage, snapshot, token)
            } else if stage.stage != .ticket, snapshot.currentStage == stage.stage,
                      stage.status == .ready || stage.status == .changesRequested || stage.status == .stale {
                submit(stage, snapshot)
            }
        }
    }

    private func analysisCard(_ analysis: JourneySnapshot.Analysis) -> some View {
        GroupBox("Investigation evidence") {
            VStack(alignment: .leading, spacing: 8) {
                Text(verbatim: analysis.title).font(.headline)
                Text(verbatim: analysis.summary)
                DisclosureGroup("Full analysis and citations") {
                    Text(verbatim: analysis.text).textSelection(.enabled)
                    ForEach(Array(analysis.citations.enumerated()), id: \.offset) { _, citation in
                        VStack(alignment: .leading, spacing: 3) {
                            Text(verbatim: "\(citation.name) · Revision \(citation.revision) · Line \(citation.line)").font(.caption.bold())
                            Text(verbatim: citation.excerpt).font(.caption).textSelection(.enabled)
                        }
                    }
                }
                if !analysis.gaps.isEmpty {
                    Text("Unresolved evidence").font(.headline)
                    staticRows(analysis.gaps)
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func review(_ stage: JourneySnapshot.Stage, _ snapshot: JourneySnapshot, _ token: String) -> some View {
        let hasGaps = stage.analysis?.gaps.isEmpty == false
        let note = reviewNote.trimmingCharacters(in: .whitespacesAndNewlines)
        return GroupBox("Your review") {
            VStack(alignment: .leading, spacing: 8) {
                TextField(hasGaps ? "Explain the unresolved evidence" : "Review note", text: $reviewNote, axis: .vertical)
                    .lineLimit(2...5)
                HStack {
                    Button("Request changes") { decide("revise", stage, snapshot, token, note) }
                        .disabled(note.isEmpty || busy || needsRefresh)
                    Button("Accept \(stage.stage.label.lowercased())") { decide("accept", stage, snapshot, token, note) }
                        .buttonStyle(.borderedProminent)
                        .disabled(!stage.blockers.isEmpty || stage.testingEvidence?.blocked == true || hasGaps && note.isEmpty || busy || needsRefresh)
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func submit(_ stage: JourneySnapshot.Stage, _ snapshot: JourneySnapshot) -> some View {
        let available = files.filter { file in
            !file.conflicted && (stage.stage != .implementation || ["source", "test", "contract", "ci"].contains(file.kind))
        }
        let analysisID = investigation.hasEvidence ? investigation.investigationID : ""
        let needsFiles = stage.stage == .implementation || stage.stage == .testing
        return GroupBox("Prepare submission") {
            VStack(alignment: .leading, spacing: 8) {
                TextField("Observations, decisions and outstanding work", text: $bodyText, axis: .vertical).lineLimit(3...8)
                if stage.stage.needsInvestigation {
                    if analysisID.isEmpty {
                        Text("Complete a scoped investigation in the plan first, then return to attach its evidence.").foregroundStyle(.secondary)
                    } else {
                        Toggle("Attach the current completed investigation", isOn: $includeInvestigation).toggleStyle(.checkbox)
                    }
                }
                if stage.stage.recordsVerdict {
                    Picker("Observed result", selection: $verdict) {
                        ForEach(["not_run", "passed", "failed", "blocked"], id: \.self) { Text(verdictLabel($0)).tag($0) }
                    }
                    if stage.stage == .testing {
                        Text("Attach your test observations or the current results for these drafts. Rig checks supplied evidence and does not execute tests.")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                }
                DisclosureGroup("Attach private snapshots (\(selectedFiles.count)/10)") {
                    if available.isEmpty { Text("No eligible snapshots are available.").foregroundStyle(.secondary) }
                    ForEach(available) { file in
                        Toggle(isOn: Binding(get: { selectedFiles.contains(file.id) }, set: { value in
                            if value { selectedFiles.insert(file.id) } else { selectedFiles.remove(file.id) }
                        })) {
                            Text(verbatim: "\(file.name) · \(file.kind) · Revision \(file.revision)")
                        }
                        .toggleStyle(.checkbox)
                        .disabled(!selectedFiles.contains(file.id) && selectedFiles.count >= 10)
                    }
                }
                Button("Submit for review") {
                    guard let scope, let revision = snapshot.revision else { return }
                    var fields: Record = ["expectedRevision": revision, "stage": stage.stage.rawValue, "text": bodyText,
                                          "fileIds": selectedFiles.sorted()]
                    if stage.stage.needsInvestigation { fields["investigationId"] = analysisID }
                    if stage.stage.recordsVerdict { fields["verdict"] = verdict }
                    mutate("journey.submit", fields: fields, scope: scope)
                }.buttonStyle(.borderedProminent)
                    .disabled(busy || needsRefresh || bodyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                              needsFiles && selectedFiles.isEmpty || stage.stage.needsInvestigation && (!includeInvestigation || analysisID.isEmpty))
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func staticRows(_ values: [String]) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            ForEach(Array(values.enumerated()), id: \.offset) { _, value in
                Text(verbatim: value).frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private func verdictLabel(_ value: String) -> String { value.replacingOccurrences(of: "_", with: " ").capitalized }

    private func decide(_ decision: String, _ stage: JourneySnapshot.Stage, _ snapshot: JourneySnapshot, _ token: String, _ note: String) {
        guard let scope, let revision = snapshot.revision else { return }
        mutate("journey.review", fields: ["expectedRevision": revision, "decision": decision,
                                          "stage": stage.stage.rawValue, "reviewToken": token, "note": note], scope: scope)
    }

    private func resetDraft() {
        selectedFiles = []
        bodyText = ""
        reviewNote = ""
        includeInvestigation = false
        verdict = "not_run"
    }

    private func load(_ original: JourneyScope) {
        guard !busy else { return }
        busy = true
        status = ""
        let id = UUID()
        request = id
        Task {
            do {
                let list = try await m.rpc("file.list", scoped: true)
                let journey = try await m.rpc("journey.get", scoped: true)
                guard request == id, scope == original else { return }
                files = list.rows("files").map {
                    JourneyFileChoice(id: $0.str("fileId"), name: $0.str("name"), kind: $0.str("kind"),
                                      revision: $0.str("revision"), conflicted: $0["conflict"] as? Bool == true)
                }
                try update(journey)
                needsRefresh = false
            } catch {
                guard request == id, scope == original else { return }
                needsRefresh = true
                status = error.localizedDescription
            }
            if request == id { busy = false }
        }
    }

    private func mutate(_ operation: String, fields: Record, scope original: JourneyScope) {
        guard !busy, !needsRefresh else { return }
        busy = true
        status = ""
        let id = UUID()
        request = id
        Task {
            do {
                guard request == id, scope == original else { return }
                let result = try await m.rpc(operation, fields, scoped: true)
                guard request == id, scope == original else { return }
                try update(result, selectCurrent: true)
                resetDraft()
                restarting = false
            } catch {
                guard request == id, scope == original else { return }
                needsRefresh = true
                status = error.localizedDescription + " Refresh and review the current journey before another change."
            }
            if request == id { busy = false }
        }
    }

    private func update(_ result: Record, selectCurrent: Bool = false) throws {
        let data = try JSONSerialization.data(withJSONObject: result)
        let snapshot = try JSONDecoder().decode(JourneySnapshot.self, from: data)
        guard snapshot.schemaVersion == 1, snapshot.revision != nil else { throw BridgeError.failed }
        view = snapshot
        if selectCurrent || !snapshot.stages.contains(where: { $0.stage == selected }) {
            selected = snapshot.currentStage ?? snapshot.stages.last?.stage
        }
    }
}
