import AppKit
import SwiftUI

private struct FixtureStep: Codable, Equatable {
    let target: String
    let expectedOutcome: String
    let service: String?
    let level: String?
    let parameter: String?

    init(route: WebGuideRoute, query: FixtureLogQuery?, outcome: String) {
        target = "attached." + route.rawValue
        expectedOutcome = outcome
        service = query?.service.rawValue
        level = query?.level.rawValue
        parameter = query == nil ? nil : "service"
    }

    var route: WebGuideRoute? { GuideTarget(rawValue: target)?.webRoute }

    func query(service replacement: FixtureLogQuery.Service?, revised: Bool) -> FixtureLogQuery? {
        guard route == .logs, parameter == "service",
              let service, let level, let level = FixtureLogQuery.Level(rawValue: level),
              let defaultService = FixtureLogQuery.Service(rawValue: service) else { return nil }
        return FixtureLogQuery(service: replacement ?? defaultService, level: level, revised: revised)
    }

    func description(service override: FixtureLogQuery.Service? = nil) -> String {
        if let service, let level { return "Search logs for \(override?.rawValue ?? service) at \(level) severity" }
        return route.map { "Open \($0.label)" } ?? "Unavailable view"
    }

    var outcomeLabel: String {
        switch expectedOutcome {
        case "overview.v1": "Overview shown"
        case "history.v1": "History shown"
        case "logs.matches.v1": "Match found in the original fixture"
        case "logs.empty.v1": "No match in the original fixture"
        case "logs.matches.v2": "Match found in the revised fixture"
        case "logs.empty.v2": "No match in the revised fixture"
        default: "Unrecognized result"
        }
    }
}

private struct FixtureTemplate: Decodable, Identifiable, Equatable {
    struct Version: Decodable, Identifiable, Equatable {
        let revision, name: String
        let steps: [FixtureStep]
        var id: String { revision }
    }

    let templateId, name, revision: String
    let steps: [FixtureStep]
    let history: [Version]
    var id: String { templateId }
}

private struct TeachingScope: Equatable {
    let guide: GuideScope
    let attachment: UUID
    @MainActor init?(_ model: RigState) {
        guard let guide = GuideScope(model: model), let attachment = model.webGuide.attachmentID else { return nil }
        self.guide = guide
        self.attachment = attachment
    }
}

struct FixtureTeachingView: View {
    let model: RigState
    @Environment(\.scenePhase) private var phase
    @State private var teaching = false
    @State private var captureID = UUID()
    @State private var reviewing = false
    @State private var steps: [FixtureStep] = []
    @State private var name = ""
    @State private var templates: [FixtureTemplate] = []
    @State private var selectedId = ""
    @State private var proposedRemoval = false
    @State private var index: Int?
    @State private var drift: Drift?
    @State private var status = ""
    @State private var service: FixtureLogQuery.Service = .routing
    @State private var level: FixtureLogQuery.Level = .error
    @State private var revised = false

    private struct Drift: Equatable {
        let template: FixtureTemplate
        let position: Int
        let observed: FixtureStep
        let navigationTicket: UUID
    }

    private var scope: TeachingScope? { phase == .active ? TeachingScope(model) : nil }
    private var selected: FixtureTemplate? { templates.first { $0.id == selectedId } }
    private var enabled: Bool { scope != nil && !model.busy && model.guide.pending == nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 14) {
                Label(model.webGuide.localSite ? "Local test site" : "Attached fixture", systemImage: "macwindow").font(.headline)
                Text(verbatim: model.webGuide.originLabel).font(.caption.monospaced()).foregroundStyle(.secondary)
                Spacer()
                ForEach(WebGuideRoute.allCases, id: \.rawValue) { route in
                    if let target = GuideTarget(rawValue: "attached." + route.rawValue) {
                        Button(route.label) { manuallyOpen(route) }
                            .disabled(model.webGuide.attachmentID == nil || model.busy)
                            .guideControl(target, model: model, activate: { false }, verify: { model.webGuide.route == route })
                    }
                }
            }
            if model.webGuide.route == .logs {
                HStack {
                    servicePicker("Service")
                    Picker("Severity", selection: $level) {
                        ForEach(FixtureLogQuery.Level.allCases, id: \.rawValue) { Text($0.rawValue.capitalized).tag($0) }
                    }
                    Toggle("Revised fixture", isOn: $revised).toggleStyle(.checkbox)
                    Button("Search fixture logs") { manuallyOpen(.logs, query: FixtureLogQuery(service: service, level: level, revised: revised)) }
                }.disabled(!enabled)
            }
            GroupBox("Teach a fixture workflow") {
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        controls
                        if !status.isEmpty { Text(status).foregroundStyle(.secondary).accessibilityAddTraits(.updatesFrequently) }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(4)
                }.frame(minHeight: 90, idealHeight: 140, maxHeight: 205)
            }
            WebGuideView(session: model.webGuide)
        }
        .padding(.horizontal, 30).padding(.vertical, 16)
        .task(id: scope?.attachment) {
            reset()
            templates = []
            selectedId = ""
            if let scope { await load(scope) }
        }
        .onChange(of: scope?.guide) {
            reset()
            templates = []
            selectedId = ""
            if let scope { Task { await load(scope) } }
        }
        .onChange(of: selectedId) { resetReplay() }
        .onChange(of: model.webGuide.committedNavigationTicket) {
            if let drift, drift.navigationTicket != model.webGuide.committedNavigationTicket {
                resetReplay()
                status = "The observed page changed. Replay the step before saving a revision."
            }
        }
        .background(PrivateWindow(onDeactivate: { reset() }).accessibilityHidden(true))
        .onDisappear { reset() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.willSleepNotification)) { _ in reset() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.screensDidSleepNotification)) { _ in reset() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.sessionDidResignActiveNotification)) { _ in reset() }
    }

    @ViewBuilder
    private var controls: some View {
        if teaching {
            HStack {
                Label("Recording fixture actions", systemImage: "record.circle").foregroundStyle(.red)
                Button("Review demonstration") { teaching = false; reviewing = true }.disabled(steps.isEmpty)
                Button("Discard") { reset() }
            }
            Text("Open Overview or History, or search Logs with a service and severity. Up to four completed steps are recorded.")
                .foregroundStyle(.secondary)
            stepList(steps)
        } else if reviewing {
            TextField("Template name", text: $name)
            if steps.contains(where: { $0.parameter == "service" }) {
                Text("Service is a parameter. The demonstrated severity stays fixed.").foregroundStyle(.secondary)
            }
            stepList(steps)
            HStack {
                Button("Save reviewed template") { save() }
                    .disabled(!enabled || model.webGuide.verifiedURL == nil || name.trimmingCharacters(in: .whitespaces).isEmpty)
                Button("Discard") { reset() }
            }
        } else if let drift {
            Text("Replay stopped at step \(drift.position + 1).").font(.headline)
            Text("Expected \(drift.template.steps[drift.position].outcomeLabel). Observed \(drift.observed.outcomeLabel).")
            HStack {
                Button("Save reviewed revision") { saveDrift(drift) }.disabled(!enabled || !stillObserved(drift))
                Button("Keep current template") { resetReplay(); status = "Current template retained." }
            }
        } else if proposedRemoval, let selected {
            Text("Remove \(selected.name) and its revision history?")
            HStack {
                Button("Remove template", role: .destructive) { remove(selected) }.disabled(!enabled)
                Button("Cancel") { proposedRemoval = false }
            }
        } else if let index, let selected, selected.steps.indices.contains(index) {
            let step = selected.steps[index]
            Text("Review step \(index + 1) of \(selected.steps.count)").font(.headline)
            Text(step.description(service: service) + " · Expected result: " + step.outcomeLabel)
            if step.parameter == "service" { servicePicker("Replay service").pickerStyle(.segmented).disabled(!enabled) }
            HStack {
                Button("Confirm and run this step") { replay(selected, index) }.disabled(!enabled)
                Button("Stop replay") { model.guide.revoke(); resetReplay() }
            }
        } else {
            HStack {
                Button("Record a demonstration") {
                    reset()
                    teaching = true
                }.disabled(!enabled || model.webGuide.verifiedURL == nil)
                if !templates.isEmpty {
                    Picker("Saved templates", selection: $selectedId) {
                        Text("Select a template").tag("")
                        ForEach(templates) { Text(verbatim: $0.name).tag($0.id) }
                    }
                }
            }
            if let selected {
                stepList(selected.steps)
                HStack {
                    Button("Review replay") {
                        resetReplay()
                        prepareReplayStep(selected, position: 0)
                    }.disabled(!enabled)
                    Button("Remove…") { proposedRemoval = true }.disabled(!enabled)
                    Button("Reload templates") {
                        if let scope { Task { await load(scope) } }
                    }
                }
                if !selected.history.isEmpty {
                    DisclosureGroup("Earlier reviewed revisions") {
                        ForEach(selected.history) { revision in
                            VStack(alignment: .leading) {
                                Text("Revision \(revision.revision) · \(revision.name)").font(.headline)
                                stepList(revision.steps)
                            }
                        }
                    }
                }
            }
        }
    }

    private func servicePicker(_ label: String) -> some View {
        Picker(label, selection: $service) {
            ForEach(FixtureLogQuery.Service.allCases, id: \.rawValue) { Text($0.rawValue.capitalized).tag($0) }
        }
    }

    private func stepList(_ steps: [FixtureStep]) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            ForEach(Array(steps.enumerated()), id: \.offset) { offset, step in
                Text("\(offset + 1). \(step.description()) · \(step.outcomeLabel)").font(.callout)
            }
        }
    }

    private func resetReplay() {
        index = nil
        drift = nil
        proposedRemoval = false
    }

    private func reset() {
        teaching = false
        captureID = UUID()
        reviewing = false
        steps = []
        name = ""
        status = ""
        resetReplay()
    }

    private func manuallyOpen(_ route: WebGuideRoute, query: FixtureLogQuery? = nil) {
        guard let current = scope, enabled, model.guide.foreground, model.webGuide.isVisible(route) else { return }
        model.guide.revoke()
        resetReplay()
        let capture = teaching && (route != .logs || query != nil)
        let recording = captureID
        Task {
            let opened = await model.webGuide.activate(route, query: query, permitted: {
                model.guide.foreground && TeachingScope(model) == current && !model.busy
            })
            guard opened, capture, teaching, captureID == recording, scope == current, steps.count < 4,
                  let outcome = model.webGuide.outcome else { return }
            steps.append(FixtureStep(route: route, query: query, outcome: outcome))
            if steps.count == 4 { teaching = false; reviewing = true }
        }
    }

    private func replay(_ template: FixtureTemplate, _ position: Int) {
        guard let current = scope, enabled, model.guide.foreground, index == position,
              template.steps.indices.contains(position),
              let target = GuideTarget(rawValue: template.steps[position].target), let route = target.webRoute,
              model.webGuide.isVisible(route) else { return }
        let step = template.steps[position]
        let query = step.query(service: service, revised: revised)
        guard route != .logs || query != nil else { resetReplay(); status = "The template has an unavailable query."; return }
        model.guide.open(mode: .act, scope: current.guide, additionalTargets: [target], only: target)
        let replay = GuideReplayReference(templateId:template.templateId,revision:template.revision,position:position)
        model.guide.submit(target: target, scope: current.guide, model: model, attached: model.webGuide, query: query,
                           replay:replay,replayCurrent:{
            scope == current && index == position && selected == template && query == step.query(service:service,revised:revised)
        },observed:{ outcome in
            guard scope == current, index == position, selected == template,
                  let ticket = model.webGuide.committedNavigationTicket, model.webGuide.isVisible(route),
                  model.webGuide.route == route, model.webGuide.logQuery == query, model.webGuide.outcome == outcome else { return }
            if outcome != step.expectedOutcome {
                index = nil
                drift = Drift(template: template, position: position, observed: FixtureStep(route: route, query: query, outcome: outcome),
                              navigationTicket: ticket)
            } else if position + 1 == template.steps.count {
                index = nil
                status = "All reviewed steps matched their expected results."
            } else {
                prepareReplayStep(template, position: position + 1)
            }
        })
    }

    private func prepareReplayStep(_ template: FixtureTemplate, position: Int) {
        guard template.steps.indices.contains(position) else { return }
        if let parameter = template.steps[position].service, let original = FixtureLogQuery.Service(rawValue: parameter) {
            service = original
        }
        index = position
    }

    private func load(_ current: TeachingScope, choosing choice: String? = nil) async {
        guard scope == current else { return }
        do {
            let result = try await model.rpc("guide.template.list", scoped: true)
            let data = try JSONSerialization.data(withJSONObject: result.rows("templates"))
            let remote = try JSONDecoder().decode([FixtureTemplate].self, from: data)
            guard !Task.isCancelled, scope == current else { return }
            templates = remote
            if let choice { selectedId = choice }
            else if selected == nil { selectedId = "" }
        } catch {
            if !Task.isCancelled, scope == current { status = "Saved templates are unavailable." }
        }
    }

    private func save() {
        guard let current = scope, enabled, reviewing, !steps.isEmpty else { return }
        let title = name.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping
        write(current, name: title, steps: steps, replacing: nil)
    }

    private func saveDrift(_ change: Drift) {
        guard let current = scope, enabled, stillObserved(change) else {
            resetReplay()
            status = "The observed page changed. Replay the step before saving a revision."
            return
        }
        var revisedSteps = change.template.steps
        revisedSteps[change.position] = change.observed
        write(current, name: change.template.name, steps: revisedSteps, replacing: change.template, effect: change)
    }

    private func stillObserved(_ change: Drift) -> Bool {
        guard let route = change.observed.route, model.guide.foreground,
              model.webGuide.committedNavigationTicket == change.navigationTicket,
              model.webGuide.isVisible(route), model.webGuide.route == route,
              model.webGuide.outcome == change.observed.expectedOutcome,
              selected == change.template else { return false }
        return change.observed == FixtureStep(route:route,query:model.webGuide.logQuery,outcome:change.observed.expectedOutcome)
    }

    private func write(_ current: TeachingScope, name: String, steps: [FixtureStep], replacing: FixtureTemplate?, effect: Drift? = nil) {
        let recording = captureID
        model.run {
            guard captureID == recording, scope == current, model.guide.foreground, model.webGuide.verifiedURL != nil else { return }
            if let effect {
                guard drift == effect, stillObserved(effect) else { return }
            } else {
                guard reviewing, self.steps == steps,
                      self.name.trimmingCharacters(in:.whitespacesAndNewlines).precomposedStringWithCanonicalMapping == name else { return }
            }
            let data = try JSONEncoder().encode(steps)
            var input: Record = ["name": name, "expectedTaskRevision": current.guide.revision,
                                 "steps": try JSONSerialization.jsonObject(with: data)]
            if let replacing {
                input["templateId"] = replacing.id
                input["expectedRevision"] = replacing.revision
            }
            let result = try await model.rpc("guide.template.save", input, scoped: true)
            guard scope == current, captureID == recording, model.guide.foreground else { return }
            reset()
            await load(current, choosing: result.str("templateId"))
            status = "Reviewed template saved in this task session."
        }
    }

    private func remove(_ template: FixtureTemplate) {
        guard let current = scope, enabled, proposedRemoval else { return }
        let recording = captureID
        model.run {
            guard scope == current, model.guide.foreground, captureID == recording, proposedRemoval, selected == template else { return }
            let input = ["templateId": template.id, "expectedRevision": template.revision, "expectedTaskRevision": current.guide.revision]
            _ = try await model.rpc("guide.template.remove", input, scoped: true)
            guard scope == current, model.guide.foreground, captureID == recording else { return }
            reset()
            await load(current)
            status = "Template and revision history removed."
        }
    }
}
