import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct WebGuideImportScope: Equatable {
    let profile: String
    let task: GuideScope

    @MainActor init?(model: RigState) {
        guard let task = GuideScope(model: model), !model.profileID.isEmpty,
              let project = model.projects.first(where: { $0.str("id") == task.project }),
              project["lab"] as? Bool == false, project["detached"] as? Bool == false else { return nil }
        profile = model.profileID
        self.task = task
    }
}

struct WebGuideImportedTeaching: View {
    private struct SavedProcedure: Decodable, Identifiable, Equatable {
        let templateId, revision, name: String
        let steps: [WebGuideImportedAnchor]
        var id: String { templateId }
    }

    let model: RigState
    let scope: WebGuideImportScope
    let close: () -> Void
    @Environment(\.scenePhase) private var phase
    @AccessibilityFocusState private var accessibleTarget: String?
    @State private var pages: [WebGuideImportedPage] = []
    @State private var pendingPages: [WebGuideImportedPage] = []
    @State private var pageKeys: [String] = []
    @State private var pageID = ""
    @State private var highlight: WebGuideImportedAnchor?
    @State private var lesson: [WebGuideImportedAnchor] = []
    @State private var templates: [SavedProcedure] = []
    @State private var selectedTemplate = ""
    @State private var procedureName = ""
    @State private var operation = UUID()
    @State private var listing = UUID()
    @State private var checking = false
    @State private var removing = false
    @State private var demonstration: [WebGuideImportedAnchor] = []
    @State private var recording = false
    @State private var reviewing = false
    @State private var replayPosition: Int?
    @State private var observedDrift = false
    @State private var selection: UUID?
    @State private var status = ""

    private var authorized: Bool { WebGuideImportScope(model: model) == scope }
    private var foreground: Bool { authorized && phase == .active && model.guide.foreground && !model.busy }
    private var available: Bool { foreground && selection == nil && !checking }
    private var page: WebGuideImportedPage? { pages.first(where: { $0.id == pageID }) }
    private var saved: SavedProcedure? { templates.first(where: { $0.id == selectedTemplate }) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Teach from saved pages", systemImage: "doc.viewfinder").font(.headline)
                Spacer()
                Button(pages.isEmpty ? "Choose local pages…" : "Import pages or revisions…") { choosePages() }
                    .disabled(!available || recording || reviewing)
                Button("Close", action: finish).keyboardShortcut(.cancelAction)
            }
            Text("Browse a read-only outline of selected local HTML files. A demonstration records which targets to highlight.")
                .font(.callout).foregroundStyle(.secondary)
            if authorized {
                if !pendingPages.isEmpty {
                    importReview
                } else if pages.isEmpty {
                    importHelp
                    if !templates.isEmpty { teachingControls }
                    Spacer()
                } else {
                    teachingControls
                    Divider()
                    outline
                }
            }
            if !status.isEmpty { Text(status).font(.callout).accessibilityAddTraits(.updatesFrequently) }
        }
        .padding(24).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .privacySensitive()
        .task { await refreshTemplates() }
        .background(PrivateWindow(onDeactivate: { if selection == nil { finish() } }).accessibilityHidden(true))
        .onChange(of: authorized) { _, current in if !current { finish() } }
        .onChange(of: phase) { _, current in if current != .active { finish() } }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.willResignActiveNotification)) { _ in finish() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.willSleepNotification)) { _ in finish() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.screensDidSleepNotification)) { _ in finish() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.sessionDidResignActiveNotification)) { _ in finish() }
        .onDisappear { clear() }
    }

    private var importHelp: some View {
        DisclosureGroup("About imported pages") {
            Text("Choose ordinary saved HTML pages. Rig extracts labeled headings, sections, links and buttons into a local outline. Use the same page ID when importing a revision to compare it with a taught sequence.")
                .font(.callout).padding(.vertical, 6)
        }
    }

    private var importReview: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Review page identities").font(.headline)
            Text("Use the same page ID for a revision. Page IDs use lowercase letters, digits and hyphens and start with a letter.")
                .font(.callout).foregroundStyle(.secondary)
            ScrollView {
                VStack(alignment: .leading, spacing: 9) {
                    ForEach(pendingPages.indices, id: \.self) { index in
                        LabeledContent(pendingPages[index].title) {
                            TextField("Page ID", text: Binding(get: { pageKeys[index] }, set: { pageKeys[index] = $0 }))
                                .multilineTextAlignment(.trailing)
                        }
                    }
                }
            }.frame(maxHeight: 220)
            HStack {
                Button("Use reviewed outlines") { addReviewedPages() }.buttonStyle(.borderedProminent).disabled(!available)
                Button("Cancel") { pendingPages = []; pageKeys = [] }
            }
        }
    }

    @ViewBuilder private var teachingControls: some View {
        if recording {
            HStack {
                Label("Recording \(demonstration.count) of 8 highlights", systemImage: "record.circle")
                Button("Review demonstration") { recording = false; reviewing = true }
                    .disabled(!available || demonstration.isEmpty)
                Button("Discard", action: discardDemonstration)
            }
        } else if reviewing {
            Text("Review the highlight sequence").font(.headline)
            ScrollView {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(demonstration.indices, id: \.self) { index in
                        let step = demonstration[index]
                        Text(verbatim: "\(index + 1). \(pageTitle(step.pageID)) · \(targetLabel(step))")
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }.frame(maxHeight: 120)
            HStack {
                Button("Use in this view") { keepDemonstration() }.disabled(!available)
                Button("Discard", action: discardDemonstration)
            }
            TextField("Private procedure name", text: $procedureName).disabled(checking)
            Button("Save reviewed private procedure") { Task { await saveDemonstration() } }
                .disabled(!available || procedureName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            Text("Saves the name, page IDs and target fingerprints in the active private task session.")
                .font(.caption).foregroundStyle(.secondary)
        } else if let index = replayPosition, lesson.indices.contains(index) {
            let step = lesson[index]
            Text("Review step \(index + 1) of \(lesson.count)").font(.headline)
            Text(verbatim: "Highlight \(targetLabel(step)) · \(pageTitle(step.pageID))")
            if observedDrift || step.resolve(in: pages) == nil {
                Text("The taught target is missing, ambiguous or changed. Import a matching revision, or record an updated demonstration.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            HStack {
                Button("Highlight this step") { Task { await run(step, at: index) } }.buttonStyle(.borderedProminent)
                    .disabled(!available || observedDrift || step.resolve(in: pages) == nil)
                Button("Stop replay") { replayPosition = nil; observedDrift = false; highlight = nil }
            }
        } else if removing, let saved {
            Text("Remove the saved procedure \(saved.name)?")
            HStack {
                Button("Remove private procedure", role: .destructive) { Task { await remove(saved) } }.disabled(!available)
                Button("Cancel") { removing = false }
            }
        } else {
            HStack {
                Button("Record a demonstration") { startRecording() }.disabled(!available || pages.isEmpty)
                if let saved {
                    Button("Review replay · \(saved.steps.count) steps") { beginReplay(saved.steps) }.disabled(!available)
                    Button("Remove…") { removing = true }.disabled(!available)
                } else if !lesson.isEmpty {
                    Button("Review replay · \(lesson.count) steps") { beginReplay(lesson) }.disabled(!available)
                }
            }
            if !templates.isEmpty {
                Picker("Private procedures", selection: $selectedTemplate) {
                    Text("Choose a procedure").tag("")
                    ForEach(templates) { template in Text(verbatim: template.name).tag(template.id) }
                }.disabled(!available)
            }
        }
    }

    private var outline: some View {
        VStack(alignment: .leading, spacing: 8) {
            Picker("Imported page", selection: Binding(get: { pageID }, set: { id in
                guard available else { return }
                pageID = id
                highlight = nil
            })) {
                ForEach(pages) { page in Text(verbatim: page.title).tag(page.id) }
            }.disabled(!available || reviewing || replayPosition != nil)
            if let page {
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(page.targets) { target in
                                let anchor = WebGuideImportedAnchor(pageID: page.id, target: target)
                                let selected = highlight == anchor
                                NavigationButton { focus(anchor, target: target) } label: {
                                    Label(target.label, systemImage: target.role.symbol)
                                        .frame(maxWidth: .infinity, alignment: .leading).padding(6)
                                        .background(selected ? Color.accentColor.opacity(0.2) : Color.clear, in: RoundedRectangle(cornerRadius: 5))
                                }.buttonStyle(.plain).id(target.id)
                                    .accessibilityLabel("\(target.label), imported \(target.role.rawValue)")
                                    .accessibilityAddTraits(selected ? .isSelected : [])
                                    .accessibilityFocused($accessibleTarget, equals: target.id)
                                    .disabled(!available || reviewing || replayPosition != nil)
                            }
                        }.padding(2)
                    }.onChange(of: highlight) { _, target in
                        if let target, target.pageID == pageID {
                            if let match = target.resolve(in: pages) {
                                proxy.scrollTo(match.id, anchor: .center)
                                accessibleTarget = match.id
                            }
                        }
                    }
                }
            }
        }
    }

    private func pageTitle(_ id: String) -> String { pages.first { $0.id == id }?.title ?? id }
    private func targetLabel(_ anchor: WebGuideImportedAnchor) -> String { anchor.resolve(in: pages)?.label ?? "saved \(anchor.role.rawValue)" }

    private func choosePages() {
        guard available, !recording, !reviewing, let owner = NSApp.keyWindow else { return }
        let ticket = UUID()
        selection = ticket
        highlight = nil
        accessibleTarget = nil
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowsMultipleSelection = true
        panel.resolvesAliases = false
        panel.allowedContentTypes = [.html, .xml]
        panel.prompt = "Import read-only outlines"
        panel.beginSheetModal(for: owner) { result in
            Task { @MainActor in
                guard selection == ticket else { return }
                selection = nil
                guard result == .OK, foreground, owner === NSApp.keyWindow else { return }
                do {
                    let urls = panel.urls
                    guard !urls.isEmpty, urls.count <= WebGuideImportedPage.pageLimit else { throw WebGuideImportedPage.ImportIssue.pageLimit }
                    pendingPages = try urls.map(WebGuideImportedPage.read)
                    pageKeys = pendingPages.map(\.id)
                    status = ""
                } catch { status = (error as? WebGuideImportedPage.ImportIssue)?.localizedDescription ?? "The selected HTML could not be imported." }
            }
        }
    }

    private func addReviewedPages() {
        guard available, pageKeys.count == pendingPages.count else { return }
        guard pageKeys.allSatisfy(WebGuideImportedPage.isPageID) else {
            status = WebGuideImportedPage.ImportIssue.invalidPageID.localizedDescription
            return
        }
        let imported = zip(pendingPages, pageKeys).map { $0.0.named($0.1) }
        let ids = Set(imported.map(\.id))
        guard ids.count == imported.count else { status = WebGuideImportedPage.ImportIssue.duplicatePage.localizedDescription; return }
        let retained = pages.filter { !ids.contains($0.id) }
        guard retained.count + imported.count <= WebGuideImportedPage.pageLimit else {
            status = WebGuideImportedPage.ImportIssue.pageLimit.localizedDescription
            return
        }
        pages = (retained + imported).sorted(by: { $0.id < $1.id })
        if page == nil, let first = imported.first { pageID = first.id }
        highlight = nil
        pendingPages = []
        pageKeys = []
        updateDrift()
        status = "Imported \(imported.count) local page outlines for review."
    }

    private func startRecording() {
        guard available else { return }
        demonstration = []
        procedureName = ""
        recording = true
        status = "Select targets in the imported outlines."
    }

    private func focus(_ anchor: WebGuideImportedAnchor, target: WebGuideImportedPage.Target) {
        guard available, !reviewing, replayPosition == nil, pageID == anchor.pageID else { return }
        guard anchor.resolve(in: pages) == target else {
            status = "This target is ambiguous in the imported outline. Choose a distinct target."
            return
        }
        highlight = anchor
        guard recording, demonstration.count < 8 else { return }
        demonstration.append(anchor)
        if demonstration.count == 8 { recording = false; reviewing = true }
    }

    private func discardDemonstration() {
        recording = false
        reviewing = false
        demonstration = []
        status = "Demonstration discarded."
    }

    private func keepDemonstration() {
        guard available, reviewing, !demonstration.isEmpty, demonstration.allSatisfy({ $0.resolve(in: pages) != nil }) else { return }
        lesson = demonstration
        selectedTemplate = ""
        discardDemonstration()
        status = "Highlight sequence ready in this view."
    }

    private func beginReplay(_ steps: [WebGuideImportedAnchor]) {
        guard available, !steps.isEmpty else { return }
        lesson = steps
        replayPosition = 0
        highlight = nil
        status = ""
        updateDrift()
    }

    private func updateDrift() {
        observedDrift = replayPosition.map { lesson[$0].resolve(in: pages) == nil } ?? false
    }

    private func run(_ reviewed: WebGuideImportedAnchor, at index: Int) async {
        guard available, replayPosition == index, lesson.indices.contains(index), lesson[index] == reviewed else { return }
        let ticket = operation
        if let saved {
            checking = true
            defer { if operation == ticket { checking = false } }
            do {
                let current = try await readTemplates()
                guard foreground, operation == ticket, replayPosition == index, self.saved == saved else { return }
                guard current.contains(saved) else {
                    templates = current
                    selectedTemplate = ""
                    lesson = []
                    replayPosition = nil
                    status = "The saved procedure changed. Review its current steps."
                    return
                }
            } catch {
                if operation == ticket { status = "The saved procedure could not be verified." }
                return
            }
        }
        guard foreground, !observedDrift, reviewed.resolve(in: pages) != nil else { observedDrift = true; return }
        pageID = reviewed.pageID
        highlight = reviewed
        replayPosition = lesson.indices.contains(index + 1) ? index + 1 : nil
        updateDrift()
        status = replayPosition == nil ? "All reviewed targets highlighted." : "Review the next target before highlighting it."
    }

    private func readTemplates() async throws -> [SavedProcedure] {
        let value = try await model.rpc("guide.template.list", ["kind": "imported"], scoped: true)
        let rows = try JSONSerialization.data(withJSONObject: value.rows("templates"))
        return try JSONDecoder().decode([SavedProcedure].self, from: rows)
    }

    private func refreshTemplates() async {
        let ticket = operation
        let request = UUID()
        listing = request
        do {
            let current = try await readTemplates()
            guard !Task.isCancelled, authorized, operation == ticket, listing == request else { return }
            templates = current
        } catch {
            if authorized, operation == ticket, listing == request { status = "Saved private procedures are unavailable." }
        }
    }

    private func saveDemonstration() async {
        guard available, reviewing, !demonstration.isEmpty, demonstration.allSatisfy({ $0.resolve(in: pages) != nil }) else { return }
        let ticket = operation
        let steps = demonstration
        let name = procedureName.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping
        checking = true
        defer { if operation == ticket { checking = false } }
        do {
            let encoded = try JSONEncoder().encode(steps)
            let result = try await model.rpc("guide.template.save", ["kind": "imported", "name": name,
                "expectedTaskRevision": scope.task.revision, "steps": try JSONSerialization.jsonObject(with: encoded)], scoped: true)
            guard operation == ticket, foreground, reviewing, demonstration == steps else { return }
            discardDemonstration()
            await refreshTemplates()
            guard operation == ticket, foreground else { return }
            selectedTemplate = result.str("templateId")
            status = "Reviewed procedure saved in this private session."
        } catch {
            if foreground, operation == ticket { status = "The save could not be confirmed. Reopen the view to inspect saved procedures." }
        }
    }

    private func remove(_ saved: SavedProcedure) async {
        guard available, removing, self.saved == saved else { return }
        let ticket = operation
        checking = true
        defer { if operation == ticket { checking = false } }
        do {
            _ = try await model.rpc("guide.template.remove", ["kind": "imported", "templateId": saved.id,
                "expectedRevision": saved.revision, "expectedTaskRevision": scope.task.revision], scoped: true)
            guard operation == ticket, foreground else { return }
            templates.removeAll { $0.id == saved.id }
            selectedTemplate = ""
            lesson = []
            removing = false
            status = "Private procedure removed."
        } catch {
            if foreground, operation == ticket { status = "The removal could not be confirmed. Reopen to inspect saved procedures." }
        }
    }

    private func clear() {
        operation = UUID()
        listing = UUID()
        checking = false
        selection = nil
        accessibleTarget = nil
        highlight = nil
        pages = []
        pendingPages = []
        pageKeys = []
        pageID = ""
        lesson = []
        templates = []
        selectedTemplate = ""
        procedureName = ""
        removing = false
        demonstration = []
        replayPosition = nil
        recording = false
        reviewing = false
        observedDrift = false
        status = ""
    }

    private func finish() {
        clear()
        close()
    }
}
