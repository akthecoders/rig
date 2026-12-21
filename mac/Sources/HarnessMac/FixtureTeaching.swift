import AppKit
import SwiftUI

struct FixtureStep: Codable, Equatable {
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
    var demonstratedService: FixtureLogQuery.Service? {
        service.flatMap(FixtureLogQuery.Service.init(rawValue:))
    }

    func query(service replacement: FixtureLogQuery.Service?, revised: Bool) -> FixtureLogQuery? {
        guard route == .logs, parameter == "service",
              let level, let level = FixtureLogQuery.Level(rawValue: level),
              let defaultService = demonstratedService else { return nil }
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

struct FixtureTemplate: Decodable, Identifiable, Equatable {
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

struct FixtureReplay: Equatable {
    let template: FixtureTemplate
    private(set) var position = 0
    private(set) var acceptedUnexpectedResult = false
    private var services: [FixtureLogQuery.Service: FixtureLogQuery.Service] = [:]

    init?(template: FixtureTemplate) {
        guard !template.steps.isEmpty else { return nil }
        self.template = template
    }

    var step: FixtureStep { template.steps[position] }
    var service: FixtureLogQuery.Service? { step.demonstratedService.map { services[$0] ?? $0 } }
    var reusesCurrentService: Bool {
        guard let demonstrated = step.demonstratedService else { return false }
        return template.steps.dropFirst(position + 1).contains { $0.demonstratedService == demonstrated }
    }

    func query(revised: Bool) -> FixtureLogQuery? { step.query(service: service, revised: revised) }

    mutating func chooseService(_ replacement: FixtureLogQuery.Service) {
        guard let demonstrated = step.demonstratedService else { return }
        services[demonstrated] = replacement == demonstrated ? nil : replacement
    }

    mutating func advance(acceptingUnexpectedResult: Bool = false) -> Bool {
        acceptedUnexpectedResult = acceptedUnexpectedResult || acceptingUnexpectedResult
        guard position + 1 < template.steps.count else { return false }
        position += 1
        return true
    }
}

struct FixtureReplayObservation: Equatable {
    let replay: FixtureReplay
    let observed: FixtureStep
    let navigationTicket: UUID

    var matchesDemonstratedQuery: Bool {
        observed.target == replay.step.target && observed.service == replay.step.service &&
            observed.level == replay.step.level && observed.parameter == replay.step.parameter
    }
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
    @State private var replayState: FixtureReplay?
    @State private var drift: FixtureReplayObservation?
    @State private var status = ""
    @State private var service: FixtureLogQuery.Service = .routing
    @State private var level: FixtureLogQuery.Level = .error
    @State private var revised = false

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
                if let review = replayState, let selected, review.template == selected, drift == nil {
                    replayControls(review, selected)
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 8) {
                            controls
                            if !status.isEmpty { Text(status).foregroundStyle(.secondary).accessibilityAddTraits(.updatesFrequently) }
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(4)
                    }.frame(minHeight: 90, idealHeight: 140, maxHeight: 205)
                }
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
        .onChange(of: selected) { resetReplay() }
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
                Button("Review demonstration") { reviewRecording() }.disabled(steps.isEmpty || !enabled || model.webGuide.verifiedURL == nil)
                Button("Discard") { reset() }
            }
            Text("Open Overview or History manually or with Act. For Logs, choose a service and severity and search. Up to four completed steps are recorded.")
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
            Text("Replay stopped at step \(drift.replay.position + 1).").font(.headline)
            Text(drift.observed.description() + ". Expected \(drift.replay.step.outcomeLabel). Observed \(drift.observed.outcomeLabel).")
            HStack {
                if drift.matchesDemonstratedQuery {
                    Button("Save reviewed revision") { saveDrift(drift) }.disabled(!enabled || !stillObserved(drift))
                } else {
                    Button("Review demonstrated service") { reviewDemonstratedService(drift) }
                        .disabled(!enabled || !stillObserved(drift))
                }
                Button("Continue this replay") { acceptObservation(drift) }.disabled(!enabled || !stillObserved(drift))
                Button("Keep current template") { resetReplay(); status = "Current template retained." }
            }
        } else if proposedRemoval, let selected {
            Text("Remove \(selected.name) and its revision history?")
            HStack {
                Button("Remove template", role: .destructive) { remove(selected) }.disabled(!enabled)
                Button("Cancel") { proposedRemoval = false }
            }
        } else {
            HStack {
                Button("Record a demonstration") { startRecording() }
                    .disabled(!enabled || model.webGuide.verifiedURL == nil)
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
                        status = ""
                        replayState = FixtureReplay(template: selected)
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

    private func replayControls(_ review: FixtureReplay, _ selected: FixtureTemplate) -> some View {
        let index = review.position
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Review step \(index + 1) of \(selected.steps.count)").font(.headline)
                if review.step.route == .logs {
                    Text(revised ? "Revised fixture" : "Original fixture").font(.caption).foregroundStyle(.secondary)
                }
            }
            Text(review.step.description(service: review.service) + " · Expected \(review.step.outcomeLabel)").font(.callout)
            if let demonstrated = review.step.demonstratedService {
                HStack(spacing: 6) {
                    Text("Replay service").font(.caption)
                    ForEach(FixtureLogQuery.Service.allCases, id: \.rawValue) { replacement in
                        Button {
                            chooseReplayService(replacement, for: review)
                        } label: {
                            Text(replacement.rawValue.capitalized)
                                .fontWeight(review.service == replacement ? .semibold : .regular)
                        }
                        .buttonStyle(.bordered)
                        .tint(review.service == replacement ? Color.accentColor : nil)
                        .accessibilityLabel("\(replacement.rawValue.capitalized) replay service")
                        .accessibilityAddTraits(review.service == replacement ? .isSelected : [])
                        .accessibilityIdentifier("rig.fixture.replay.service.\(replacement.rawValue)")
                    }
                }.disabled(!enabled)
                if review.reusesCurrentService {
                    Text("Also applies to later steps demonstrated with \(demonstrated.rawValue).")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            HStack {
                Button("Confirm and run this step") { replay(selected, index) }.disabled(!enabled)
                    .accessibilityIdentifier("rig.fixture.replay.confirm")
                Button("Stop replay") { model.guide.revoke(); resetReplay() }
            }
        }.frame(maxWidth: .infinity, alignment: .leading).padding(4).fixedSize(horizontal: false, vertical: true)
    }

    private func servicePicker(_ label: String) -> some View {
        Picker(label, selection: $service) {
            ForEach(FixtureLogQuery.Service.allCases, id: \.rawValue) { Text($0.rawValue.capitalized).tag($0) }
        }
    }

    private func chooseReplayService(_ replacement: FixtureLogQuery.Service, for review: FixtureReplay) {
        guard enabled, drift == nil, replayState == review, selected == review.template else { return }
        var next = review
        next.chooseService(replacement)
        replayState = next
    }

    private func stepList(_ steps: [FixtureStep]) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            ForEach(Array(steps.enumerated()), id: \.offset) { offset, step in
                Text("\(offset + 1). \(step.description()) · \(step.outcomeLabel)").font(.callout)
            }
        }
    }

    private func resetReplay() {
        replayState = nil
        drift = nil
        proposedRemoval = false
    }

    private func reset() {
        model.webGuide.stopRecording(captureID)
        teaching = false
        captureID = UUID()
        reviewing = false
        steps = []
        name = ""
        status = ""
        resetReplay()
    }

    private func startRecording() {
        guard let current = scope, enabled, model.guide.foreground, model.webGuide.presentedPage != nil else { return }
        reset()
        let recording = captureID
        teaching = true
        model.webGuide.startRecording(recording) { page, outcome in
            guard teaching, captureID == recording, scope == current, model.guide.foreground,
                  page.attachment == current.attachment, model.webGuide.presentedPage == page,
                  steps.count < 4 else { return }
            steps.append(FixtureStep(route:page.route,query:page.query,outcome:outcome))
            if steps.count == 4 { reviewRecording() }
        }
    }

    private func reviewRecording() {
        guard teaching, !steps.isEmpty else { return }
        model.webGuide.stopRecording(captureID)
        teaching = false
        reviewing = true
    }

    private func manuallyOpen(_ route: WebGuideRoute, query: FixtureLogQuery? = nil) {
        guard let current = scope, enabled, model.guide.foreground, model.webGuide.isVisible(route) else { return }
        model.guide.revoke()
        resetReplay()
        let recording = teaching ? captureID : nil
        Task {
            let opened = await model.webGuide.activate(route, query: query, permitted: {
                model.guide.foreground && TeachingScope(model) == current && !model.busy
            })
            guard opened, scope == current else { return }
            model.webGuide.record(recording,route:route,query:query)
        }
    }

    private func replay(_ template: FixtureTemplate, _ position: Int) {
        guard let current = scope, enabled, model.guide.foreground, drift == nil,
              let review = replayState, review.position == position, review.template == template, selected == template,
              let target = GuideTarget(rawValue: review.step.target), let route = target.webRoute,
              model.webGuide.isVisible(route) else { return }
        let step = review.step
        let query = review.query(revised: revised)
        guard route != .logs || query != nil else { resetReplay(); status = "The template has an unavailable query."; return }
        model.guide.open(mode: .act, scope: current.guide, additionalTargets: [target], only: target)
        let replay = GuideReplayReference(templateId:template.templateId,revision:template.revision,position:position)
        model.guide.submit(target: target, scope: current.guide, model: model, attached: model.webGuide, query: query,
                           replay:replay,replayCurrent:{
            scope == current && replayState == review && selected == template && drift == nil &&
                query == review.query(revised: revised)
        },observed:{ outcome in
            guard scope == current, replayState == review, selected == template, drift == nil,
                  let ticket = model.webGuide.committedNavigationTicket, model.webGuide.isVisible(route),
                  model.webGuide.route == route, model.webGuide.logQuery == query, model.webGuide.outcome == outcome else { return }
            if outcome != step.expectedOutcome {
                drift = FixtureReplayObservation(replay: review, observed: FixtureStep(route: route, query: query, outcome: outcome),
                                                 navigationTicket: ticket)
            } else {
                advanceReplay(review)
            }
        })
    }

    private func advanceReplay(_ completed: FixtureReplay, acceptingUnexpectedResult: Bool = false) {
        var next = completed
        if next.advance(acceptingUnexpectedResult: acceptingUnexpectedResult) {
            drift = nil
            replayState = next
        } else {
            resetReplay()
            status = next.acceptedUnexpectedResult ? "Replay finished after reviewing unexpected results." :
                "All reviewed steps matched their expected results."
        }
    }

    private func acceptObservation(_ change: FixtureReplayObservation) {
        guard enabled, stillObserved(change) else { return }
        advanceReplay(change.replay, acceptingUnexpectedResult: true)
    }

    private func reviewDemonstratedService(_ change: FixtureReplayObservation) {
        guard enabled, stillObserved(change), let service = change.replay.step.demonstratedService else { return }
        var review = change.replay
        review.chooseService(service)
        drift = nil
        replayState = review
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

    private func saveDrift(_ change: FixtureReplayObservation) {
        guard let current = scope, enabled, change.matchesDemonstratedQuery, stillObserved(change) else {
            resetReplay()
            status = "The observed page changed. Replay the step before saving a revision."
            return
        }
        let template = change.replay.template
        var revisedSteps = template.steps
        revisedSteps[change.replay.position] = change.observed
        write(current, name: template.name, steps: revisedSteps, replacing: template, effect: change)
    }

    private func stillObserved(_ change: FixtureReplayObservation) -> Bool {
        guard let route = change.observed.route, drift == change, replayState == change.replay,
              model.guide.foreground,
              model.webGuide.committedNavigationTicket == change.navigationTicket,
              model.webGuide.isVisible(route), model.webGuide.route == route,
              model.webGuide.outcome == change.observed.expectedOutcome,
              selected == change.replay.template else { return false }
        return change.observed == FixtureStep(route:route,query:model.webGuide.logQuery,outcome:change.observed.expectedOutcome)
    }

    private func write(_ current: TeachingScope, name: String, steps: [FixtureStep], replacing: FixtureTemplate?, effect: FixtureReplayObservation? = nil) {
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
