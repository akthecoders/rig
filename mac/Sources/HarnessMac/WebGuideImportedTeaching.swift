import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct WebGuideImportScope: Equatable {
    let profile, localRevision: String
    let task: GuideScope

    @MainActor init?(model: RigState) {
        guard let task = GuideScope(model: model), !model.profileID.isEmpty,
              let project = model.projects.first(where: { $0.str("id") == task.project }),
              project["lab"] as? Bool == false, project["detached"] as? Bool == false else { return nil }
        profile = model.profileID
        localRevision = project.str("localRevision")
        self.task = task
    }
}

struct WebGuideImportedTeaching: View {
    private struct SavedProcedure: Decodable, Identifiable, Equatable {
        let templateId, revision, name: String
        let steps: [WebGuideImportedAnchor]
        let history: [WebGuideProcedureRevision]
        var id: String { templateId }
        var summary: String { name+" · Revision "+revision+" · "+String(id.prefix(8)) }

        private var lineage: [WebGuideProcedureRevision] {
            [WebGuideProcedureRevision(revision:revision,name:name,steps:steps)] + history
        }

        func descends(from prior:SavedProcedure) -> Bool {
            id == prior.id && history.suffix(prior.history.count + 1).elementsEqual(prior.lineage)
        }

        func replacingSteps(_ revised: [WebGuideImportedAnchor]) -> Self? {
            guard let number = Int(revision), (1..<20).contains(number),
                  (1...8).contains(revised.count), revised != steps else { return nil }
            return Self(templateId:id,revision:String(number + 1),name:name,steps:revised,history:lineage)
        }
    }
    private struct RevisionConflict {
        let message: String
        let candidate: SavedProcedure?
    }
    private struct Reteach: Equatable {
        let id = UUID()
        let procedure: SavedProcedure
        let copies: ImportedLessonPlan.Copies
        let tab, project: String
    }
    private struct Remap: Equatable {
        let position: Int
        let original: WebGuideImportedAnchor
        let procedure: SavedProcedure?
        var replacement: WebGuideImportedObservation?
    }
    private struct MappedReplay:Identifiable {
        let id = UUID()
        let procedure:SavedProcedure
        let copies:ImportedLessonPlan.Copies
        let event:UUID
        let tab, project:String
    }
    private struct TableRun:Identifiable {
        let id = UUID()
        let copies:ImportedLessonPlan.Copies?
        let event:UUID
        let tab, project:String
    }
    @MainActor private struct SpokenReview {
        let voice = NativeVoice()
        let operation, page: UUID
        let pages: [UUID]
        let selected: String
        let origin: SavedProcedure?
        let steps: [WebGuideImportedAnchor]
        let position: Int?
    }

    let model: RigState
    let scope: WebGuideImportScope
    let close: () -> Void
    var beginSiteJourney = false
    @State private var acceptedInitialView = false
    @Environment(\.scenePhase) private var phase
    @State private var canvas = WebGuideImportedCanvas()
    @State private var pages: [WebGuideImportedPage] = []
    @State private var priorTargets: [String: [WebGuideImportedPage.Target]] = [:]
    @State private var pendingPages: [WebGuideImportedPage] = []
    // Only the private view knows where a copy came from. Page IDs, anchors,
    // the generated document and its WebKit address contain no source URL.
    @State private var origins: [String:GuidePageAddress] = [:]
    @State private var pendingOrigin: GuidePageAddress?
    @State private var readConsent: GuidePageReadConsent?
    @State private var journey:GuideJourneySession?
    @State private var pageKeys: [String] = []
    @State private var pageID = ""
    // Only a demonstration kept in this view can replay without a saved
    // revision. A picker change must never turn saved steps into that demo.
    @State private var localLesson: [WebGuideImportedAnchor] = []
    @State private var replayOrigin: SavedProcedure?
    @State private var templates: [SavedProcedure] = []
    @State private var selectedTemplate = ""
    @State private var procedureName = ""
    @State private var unconfirmedSave = false
    @State private var matchingSaves: [SavedProcedure] = []
    @State private var operation = UUID()
    @State private var listing = UUID()
    @State private var checking = false
    @State private var removing = false
    @State private var demonstration: [WebGuideImportedAnchor] = []
    @State private var reteaching: Reteach?
    @State private var revisionReceipt: SavedProcedure?
    @State private var revisionConflict: RevisionConflict?
    @State private var recording = false
    @State private var reviewing = false
    @State private var replayPosition: Int?
    @State private var observedDrift = false
    @State private var remap: Remap?
    @State private var mapped: MappedReplay?
    @State private var tableRun: TableRun?
    @State private var selection: UUID?
    @State private var status = ""
    @State private var spoken: SpokenReview?

    private var authorized: Bool { WebGuideImportScope(model: model) == scope }
    private var revisionLocked: Bool { unconfirmedSave || revisionReceipt != nil || revisionConflict != nil }
    private var foreground: Bool { authorized && phase == .active && model.guide.foreground && !model.busy }
    private var available: Bool { foreground && selection == nil && !checking && spoken == nil && readConsent == nil && mapped == nil && tableRun == nil && journey == nil }
    private var mayImport: Bool {
        available && !recording && !reviewing && !removing && remap == nil && pendingPages.isEmpty
    }
    private var canOrient: Bool {
        foreground && selection == nil && !checking && readConsent == nil && pendingPages.isEmpty && !recording && !reviewing &&
            !removing && remap == nil && mapped == nil && tableRun == nil && page != nil && canvas.ready && !canvas.unavailable
    }
    private var page: WebGuideImportedPage? { pages.first(where: { $0.id == pageID }) }
    private var saved: SavedProcedure? { templates.first(where: { $0.id == selectedTemplate }) }
    private var lesson: [WebGuideImportedAnchor] { replayOrigin?.steps ?? localLesson }
    private var selectedSteps: [WebGuideImportedAnchor] {
        saved?.steps ?? (selectedTemplate.isEmpty ? localLesson : [])
    }
    private var pageChoices: [String] { Set(selectedSteps.map(\.pageID)).sorted() }
    private var fit: WebGuideLessonReview {
        WebGuideLessonReview(steps:selectedSteps,pages:pages,previous:priorTargets)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Teach from local pages", systemImage: "doc.viewfinder").font(.headline)
                Spacer()
                if spoken == nil, !pages.isEmpty, readConsent == nil, pendingPages.isEmpty, mapped == nil, tableRun == nil {
                    Button("Local voice…") { openVoice() }
                        .disabled(!canOrient).accessibilityIdentifier("rig.imported.voice")
                }
                Button("Close", action: finish).keyboardShortcut(readConsent == nil ? .cancelAction : nil)
            }
            if let journey, authorized {
                journeyView(journey)
            } else if let readConsent, authorized {
                readReview(readConsent)
            } else if let spoken {
                ImportedPageVoice(voice:spoken.voice,replaying:spoken.position != nil,current:{ isCurrent(spoken) },
                    respond:{ await respond($0,to:spoken) },close:{ closeVoice(spoken) })
                    .id(ObjectIdentifier(spoken.voice))
            } else if pendingPages.isEmpty, authorized, mapped == nil, tableRun == nil {
                HStack {
                    Button(pages.isEmpty ? "Choose local pages…" : "Import pages or revisions…") { choosePages() }
                    Button(origins[pageID] == nil ? "Local test URL…" : "Review URL and read again…") {
                        guard mayImport else { return }
                        readConsent = GuidePageReadConsent(previous:origins[pageID])
                        status = ""
                    }.accessibilityIdentifier("rig.imported.localPage")
                    Button("Table lookups…") { openTables() }
                        .disabled(replayPosition != nil || (!pages.isEmpty && (!canvas.ready || canvas.unavailable)))
                        .accessibilityIdentifier("rig.imported.table.open")
                }.disabled(!mayImport)
                if pages.isEmpty {
                    Button("Walk a test site…") {
                        guard mayImport, pages.isEmpty, replayPosition == nil else { return }
                        status = ""
                        journey = GuideJourneySession(tab:model.taskTab,project:model.activeProject)
                    }.disabled(!mayImport || replayPosition != nil).accessibilityIdentifier("rig.journey.open")
                }
                Text("Click headings and controls to teach highlights. Use Table lookups to read a row or compare two offline copies.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            if authorized, readConsent == nil, journey == nil {
                if let tableRun {
                    if isCurrentTable(tableRun) { tables(tableRun) }
                } else if !pendingPages.isEmpty {
                    importReview
                } else if pages.isEmpty {
                    importHelp
                    teachingControls
                    Spacer()
                } else {
                    teachingControls.disabled(spoken != nil)
                    Divider()
                    outline.allowsHitTesting(spoken == nil)
                }
            }
            if !status.isEmpty { Text(status).font(.callout).accessibilityAddTraits(.updatesFrequently) }
        }
        .padding(24).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .privacySensitive()
        .task {
            if beginSiteJourney, !acceptedInitialView {
                acceptedInitialView = true
                // Setup only. No address, grant, read or replay is selected.
                if mayImport, pages.isEmpty, replayPosition == nil {
                    journey = GuideJourneySession(tab:model.taskTab,project:model.activeProject)
                    return
                }
            }
            if journey == nil { await refreshTemplates() }
        }
        .task {
            canvas.onSelection = { presentation, target in requestFocus(target,on:presentation) }
            await canvas.install()
        }
        .background(PrivateWindow(onDeactivate: { if selection == nil { finish() } }).accessibilityHidden(true))
        .onChange(of: authorized) { _, current in if !current { finish() } }
        .onChange(of: canOrient) { _, enabled in if !enabled, let spoken { closeVoice(spoken) } }
        .onChange(of: phase) { _, current in if current != .active { finish() } }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.willResignActiveNotification)) { _ in finish() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.willSleepNotification)) { _ in finish() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.screensDidSleepNotification)) { _ in finish() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.sessionDidResignActiveNotification)) { _ in finish() }
        .onDisappear { clear() }
        .onChange(of: foreground) { _, active in if !active { stopReading(); stopJourney() } }
        .onChange(of: model.taskTab) { _,_ in contextChanged() }
        .onChange(of: model.activeProject) { _,_ in contextChanged() }
        .onChange(of: pageID) { _,_ in stopReading() }
        .onChange(of: mapped.map { isCurrentMapping($0) }) { _,valid in
            if valid == false, let mapped { stopMapping(mapped,"The reviewed view changed. Replay stopped.") }
        }
        .onChange(of: tableRun.map { isCurrentTable($0) }) { _,valid in
            if valid == false { tableRun = nil; operation = UUID() }
        }
    }

    private func journeyView(_ run:GuideJourneySession) -> some View {
        let access = GuideJourneySession.Access(model:model,revision:scope.task.revision,foreground:{
            journey === run && foreground && model.taskTab == run.tab && model.activeProject == run.project &&
                selection == nil && pages.isEmpty && pendingPages.isEmpty && readConsent == nil && spoken == nil &&
                mapped == nil && tableRun == nil && !checking && !recording && !reviewing && !removing
        },verify:{ try await verifyImportedScope($0) })
        return GuideJourneyView(session:run,access:access,dismiss:{
            if journey === run {
                stopJourney()
                if beginSiteJourney { Task { await refreshTemplates() } }
            }
        }).id(run.id)
    }

    private func stopJourney() {
        journey?.end()
        journey = nil
    }

    private func stopReading() {
        guard let readConsent else { return }
        readConsent.revoke()
        self.readConsent = nil
    }

    private func contextChanged() {
        stopJourney()
        stopReading()
        if let spoken { closeVoice(spoken) }
        if replayPosition != nil { interruptReplay("The active view changed. Review the procedure again.") }
        if reteaching != nil {
            operation = UUID()
            checking = false
            discardDemonstration()
            selectedTemplate = ""
            status = "The view changed. Reload procedures to check the latest revision."
        }
    }

    private func readReview(_ consent:GuidePageReadConsent) -> some View {
        let ticket = operation
        let selected = pageID
        let permitted = { @MainActor in
            readConsent === consent && operation == ticket && foreground && pageID == selected &&
                !checking && spoken == nil && selection == nil && pendingPages.isEmpty &&
                !recording && !reviewing && !removing && remap == nil
        }
        return GuidePageReadReview(consent:consent,permitted:permitted,received:{ address, candidate in
            guard permitted() else { return }
            stopReading()
            pendingOrigin = address
            // Never derive a saved identifier from server text or a URL.
            let aliases = origins.filter { $0.value == address }
            let prior = aliases[selected] != nil ? selected : (aliases.count == 1 ? aliases.first?.key : nil)
            pendingPages = [candidate]
            pageKeys = [prior ?? ""]
        },cancel:{ if readConsent === consent { stopReading() } }).id(consent.id)
    }

    private func openVoice() {
        guard canOrient, spoken == nil, let page, canvas.isShowing(page) else { return }
        status = ""
        spoken = SpokenReview(operation:operation,page:page.presentation,pages:pages.map(\.presentation),
                              selected:selectedTemplate,origin:replayOrigin,steps:lesson,position:replayPosition)
    }

    private func isCurrent(_ review: SpokenReview) -> Bool {
        guard let page, canvas.isShowing(page) else { return false }
        return canOrient && spoken?.voice === review.voice && operation == review.operation &&
            page.presentation == review.page && pages.map(\.presentation) == review.pages &&
            selectedTemplate == review.selected && replayOrigin == review.origin &&
            lesson == review.steps && replayPosition == review.position
    }

    private func closeVoice(_ review: SpokenReview) {
        review.voice.cancel()
        if spoken?.voice === review.voice { spoken = nil }
    }

    private func respond(_ command: ImportedPageCommand, to review: SpokenReview) async -> ImportedPageAnswer? {
        guard isCurrent(review), let page, let number = review.pages.firstIndex(of:review.page) else { return nil }
        if command == .location { return .location(number + 1, pages.count, page.targets.count) }
        guard let index = review.position, review.steps.indices.contains(index) else { return .noReplay }
        if command == .stopReplay {
            closeVoice(review)
            interruptReplay("Replay stopped.")
            return nil
        }
        let step = review.steps[index]
        if command == .highlight, !observedDrift, step.resolve(in:pages) != nil,
           let targetPage = pages.first(where:{ $0.id == step.pageID }) {
            closeVoice(review)
            await run(step,at:index,presentation:targetPage.presentation)
            return nil
        }
        guard await currentOrigin(review.origin,at:index,ticket:review.operation,permitted:{ isCurrent(review) }) else {
            closeVoice(review)
            return nil
        }
        guard isCurrent(review), let row = fit.rows.first(where:{ $0.id == index && $0.step == step }) else { return nil }
        return .step(index + 1,review.steps.count,step.role,row.state)
    }

    private var importHelp: some View {
        DisclosureGroup("About imported pages") {
            Text("Choose saved HTML or review one GET to a test site on this Mac. Rig keeps supported text and structure and turns headings and controls into local selection targets. Use the same page ID when importing a revision.")
                .font(.callout).padding(.vertical, 6)
            Text("After reopening, choose a procedure to see the required page IDs. For a comparison, import the earlier copy first, then the new copy under the same ID. Page contents and target labels stay in this view.")
                .font(.callout)
        }
    }

    private var importReview: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Review page identities").font(.headline)
            Text("Choose a neutral page ID. Use the same ID for a revision. Start with a lowercase letter and use lowercase letters, digits and hyphens.")
                .font(.callout).foregroundStyle(.secondary)
            ScrollView {
                VStack(alignment: .leading, spacing: 9) {
                    ForEach(Array(pendingPages.enumerated()), id: \.element.presentation) { index, candidate in
                        importRow(index,candidate)
                    }
                }
            }.frame(maxHeight: 220)
            HStack {
                Button("Use reviewed pages") { addReviewedPages() }.buttonStyle(.borderedProminent)
                    .disabled(!available || !pageKeys.allSatisfy(WebGuideImportedPage.isPageID))
                Button("Cancel") { pendingPages = []; pageKeys = []; pendingOrigin = nil; status = "" }
            }
        }
    }

    private func keyBinding(_ index:Int, _ candidate:WebGuideImportedPage) -> Binding<String> {
        let valid = { @MainActor in
            pageKeys.indices.contains(index) && pendingPages.indices.contains(index) &&
                candidate.presentation == pendingPages[index].presentation
        }
        return Binding(get:{ valid() ? pageKeys[index] : "" },set:{ if valid() { pageKeys[index] = $0 } })
    }

    @ViewBuilder private func importRow(_ index:Int, _ candidate:WebGuideImportedPage) -> some View {
        let key = keyBinding(index,candidate), id = key.wrappedValue
        VStack(alignment:.leading,spacing:5) {
            if !candidate.tables.isEmpty {
                Text("Eligible data tables · \(candidate.tables.count)").font(.caption)
            }
            if let pendingOrigin {
                Text(verbatim:"Offline copy · GET " + pendingOrigin.url.absoluteString)
                    .font(.callout.monospaced()).fixedSize(horizontal:false,vertical:true)
                DisclosureGroup("Inspect \(candidate.targets.count) extracted targets") {
                    ForEach(candidate.targets) { target in
                        Text(verbatim:target.role.rawValue+" · "+target.label)
                            .frame(maxWidth:.infinity,alignment:.leading).font(.callout)
                    }
                }
            }
            HStack {
                Text(verbatim:candidate.title).lineLimit(2)
                TextField("Page ID",text:key)
                    .textFieldStyle(.roundedBorder)
                if !pageChoices.isEmpty {
                    Menu("Saved page ID") {
                        ForEach(pageChoices,id:\.self) { choice in
                            Button(choice) { key.wrappedValue = choice }
                        }
                    }.fixedSize()
                }
            }
            if let old = pages.first(where:{ $0.id == id }) {
                Text(verbatim:"Replaces \(old.title) · Page ID \(id)").font(.caption)
                if origins[id] != pendingOrigin {
                    Text(verbatim:"Different source. Previous copy · "+(origins[id]?.url.absoluteString ?? "Local file"))
                        .font(.callout).foregroundStyle(.orange)
                }
                WebGuideOutlineComparison(review:WebGuideOutlineReview(previous:old.targets,page:candidate.named(id)))
                    .id(id)
                if pendingOrigin == nil, origins[id] == nil, let replayPosition, fit.restartRequired(at:replayPosition,replacing:[id]) {
                    Text("This page was already highlighted. Replay will restart at step one.").foregroundStyle(.orange)
                }
            } else {
                Text("New page · \(candidate.targets.count) targets").font(.caption).foregroundStyle(.secondary)
            }
            if pendingOrigin != nil || origins[id] != nil {
                if replayPosition != nil { Text("Accepting this copy stops replay. Review the procedure again to continue.").foregroundStyle(.orange) }
                let anchors = selectedSteps.filter { $0.pageID == id }
                if !anchors.isEmpty {
                    let prior = pages.first { $0.id == id }?.targets ?? []
                    let review = WebGuideLessonReview(steps:anchors,pages:[candidate.named(id)],previous:[id:prior])
                    Text("This page matches \(review.exactCount) of \(anchors.count) steps. Changed steps need your review.")
                        .font(.callout.bold())
                }
            }
            Divider()
        }
    }

    @ViewBuilder private var teachingControls: some View {
        if let mapped {
            mappedReplay(mapped)
        } else if recording {
            if let reteaching {
                Text(verbatim:"Re-teaching " + reteaching.procedure.summary + " · Record the entire new sequence.")
            }
            HStack {
                Label("Recording \(demonstration.count) of 8 highlights", systemImage: "record.circle")
                Button("Review demonstration") { recording = false; reviewing = true; status = "" }
                    .disabled(!available || demonstration.isEmpty)
                Button("Undo last highlight") { undoHighlight() }.disabled(!available || demonstration.isEmpty)
                Button("Discard", action: discardDemonstration).disabled(!available)
            }
        } else if reviewing, let reteaching {
            revisionReview(reteaching,steps:demonstration)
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
                if !unconfirmedSave {
                    Button("Undo last highlight") { undoHighlight() }.disabled(!available || demonstration.isEmpty)
                    if demonstration.count < 8 {
                        Button("Continue recording") { reviewing = false; recording = true }.disabled(!available)
                    }
                }
                Button("Discard", action: discardDemonstration).disabled(!available)
            }
            TextField("Private procedure name", text: $procedureName).disabled(checking || unconfirmedSave)
            if unconfirmedSave {
                Button("Check saved procedures") { Task { await checkUnconfirmedSave() } }
                    .disabled(!available).accessibilityIdentifier("rig.imported.checkSave")
                if !matchingSaves.isEmpty {
                    Picker("Review a matching saved procedure",selection:Binding(get:{ "" },set:{ id in
                        guard available, unconfirmedSave, let match = matchingSaves.first(where:{ $0.id == id }),
                              templates.contains(match), match.steps == demonstration else { return }
                        discardDemonstration()
                        selectedTemplate = id
                        status = "Matching steps selected. Recheck the revision before replaying."
                    })) {
                        Text("Choose a procedure").tag("")
                        ForEach(matchingSaves) { match in Text(verbatim:match.summary).tag(match.id) }
                    }.disabled(!available)
                }
            } else {
                Button("Save reviewed private procedure") { Task { await saveDemonstration() } }
                    .disabled(!available || procedureName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Text("Saves the name, page IDs and target fingerprints in the active private task session.")
                    .font(.caption).foregroundStyle(.secondary)
            }
        } else if let remap {
            replacementControls(remap)
        } else if let index = replayPosition, lesson.indices.contains(index) {
            let step = lesson[index]
            let recovery = self.recovery(for: step)
            Text("Review step \(index + 1) of \(lesson.count)").font(.headline)
            Text(verbatim: "Highlight \(targetLabel(step)) · \(pageTitle(step.pageID))")
            if !pages.contains(where: { $0.id == step.pageID }) {
                Text(verbatim: "Choose a file or review a local test URL and assign page ID \(step.pageID) to check this step.")
            } else if recovery == .ambiguous {
                Text("This step has no unique match. Replay stopped. Import a revision with distinct targets.")
            } else if case let .replacement(target) = recovery {
                Text(verbatim: "Possible replacement · \(target.label). Review the change before continuing.")
            } else if recovery == .missing {
                Text("The taught target is missing. Import a matching revision or review a replacement.")
            }
            HStack {
                let presentation = pages.first(where: { $0.id == step.pageID })?.presentation
                Button("Highlight this step") { Task { await run(step, at: index, presentation: presentation) } }.buttonStyle(.borderedProminent)
                    .disabled(!available || observedDrift || step.resolve(in: pages) == nil)
                if recovery != .ambiguous {
                    Button(step.resolve(in: pages) == nil ? "Choose replacement…" : "Correct this step…") {
                        if presentation != nil { pageID = step.pageID }
                        remap = Remap(position: index, original: step, procedure: replayOrigin)
                        status = ""
                    }.disabled(!available || pages.isEmpty).accessibilityIdentifier("rig.imported.correctStep")
                }
                Button("Stop replay") { interruptReplay("Replay stopped.") }
            }
        } else if removing, let saved {
            Text("Remove the saved procedure \(saved.summary) and its revision history?")
            HStack {
                Button("Remove private procedure", role: .destructive) { Task { await remove(saved) } }.disabled(!available)
                Button("Cancel") { removing = false }
            }
        } else {
            HStack {
                Button("Record a demonstration") { startRecording() }.disabled(!available || !pages.contains { !$0.targets.isEmpty })
                if let saved {
                    Button("Review replay · \(saved.steps.count) steps") {
                        Task { await refreshTemplates(replaying:saved) }
                    }.disabled(!available)
                    Button("Re-teach…") { startRecording(replacing:saved) }
                        .disabled(!mayImport || saved.revision == "20" || !pages.contains { !$0.targets.isEmpty })
                        .accessibilityIdentifier("rig.imported.reteach")
                    Button("Remove…") { removing = true }.disabled(!available)
                } else if selectedTemplate.isEmpty, !localLesson.isEmpty {
                    Button("Review replay · \(localLesson.count) steps") { beginReplay(nil) }.disabled(!available)
                }
            }
            if saved?.revision == "20" {
                Text("This procedure has reached 20 revisions. Record a separate demonstration to save another sequence.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            HStack {
                if !templates.isEmpty {
                    Picker("Private procedures", selection: Binding(get: { selectedTemplate }, set: { id in
                        guard available, id != selectedTemplate else { return }
                        endReplay()
                        selectedTemplate = id
                        status = ""
                    })) {
                        Text("Choose a procedure").tag("")
                        ForEach(templates) { template in Text(verbatim:template.summary).tag(template.id) }
                    }.disabled(!available)
                }
                Button(saved == nil ? "Reload procedures" : "Recheck saved revision") {
                    Task { await refreshTemplates(report:true) }
                }.disabled(!available).accessibilityIdentifier("rig.imported.recheck")
            }
            if !selectedSteps.isEmpty {
                if let saved, !pages.isEmpty {
                    Button("Choose pages for one replay…") { chooseMapping(saved) }
                        .disabled(!available || !canvas.ready || canvas.unavailable)
                        .accessibilityIdentifier("rig.imported.choosePages")
                    Text("Choose pages to check expected labels after individual steps. These checks apply only to this replay.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                WebGuideProcedureReview(review:fit,revision:saved?.revision,history:saved?.history ?? [])
                    .id(selectedTemplate + "/" + (saved?.revision ?? "local"))
            }
        }
    }

    private func stepDescription(_ step: WebGuideImportedAnchor) -> String {
        let label: String
        if let target = step.resolve(in:pages) { label = target.label }
        else if case let .exact(previous) = step.match(in:priorTargets[step.pageID] ?? []) {
            label = previous.label + " (earlier copy)"
        } else { label = "Label unavailable" }
        return "\(step.pageID) · \(step.role.rawValue) · \(label) · \(step.fingerprint.prefix(12))"
    }

    @ViewBuilder private func revisionReview(_ review:Reteach, steps:[WebGuideImportedAnchor]) -> some View {
        let original = review.procedure
        let proposed = original.replacingSteps(steps)
        Text(verbatim:"Review changes to " + original.summary).font(.headline)
        ScrollView {
            VStack(alignment:.leading,spacing:6) {
                ForEach(0..<max(original.steps.count,steps.count),id:\.self) { index in
                    let before = original.steps.indices.contains(index) ? original.steps[index] : nil
                    let after = steps.indices.contains(index) ? steps[index] : nil
                    if let before, before == after {
                        Text(verbatim:"\(index+1). Unchanged · " + stepDescription(before)).foregroundStyle(.secondary)
                    } else {
                        VStack(alignment:.leading,spacing:2) {
                            if let before { Text(verbatim:"\(index+1). Before · " + stepDescription(before)) }
                            if let after { Text(verbatim:"\(index+1). After · " + stepDescription(after)).fontWeight(.medium) }
                            else { Text("\(index+1). Removed") }
                        }
                    }
                }
            }.font(.callout).frame(maxWidth:.infinity,alignment:.leading)
        }.frame(minHeight:80,maxHeight:170).id(review.id)
        if let revisionConflict {
            Text(verbatim:revisionConflict.message).font(.callout).foregroundStyle(.orange)
        } else if let revisionReceipt {
            Text("Revision \(revisionReceipt.revision) was saved. Check which revision is current before continuing.").font(.callout)
        } else if unconfirmedSave && !checking {
            Text("Save unconfirmed. Check the saved revision before deciding what to do.").font(.callout)
        } else if let proposed {
            Text("Replace all \(original.steps.count) steps with \(steps.count) highlights in revision \(proposed.revision). The earlier revision stays in private history. Only page IDs, roles and fingerprints identify the steps.")
                .font(.callout)
        } else {
            Text("The sequence is unchanged. Edit the highlights or discard this recording.").font(.callout)
        }
        HStack {
            if revisionLocked {
                Button("Check saved revision") { Task { await revise(review,steps:steps,checkOnly:true) } }
                    .accessibilityIdentifier("rig.imported.reteach.check")
                if let candidate = revisionConflict?.candidate {
                    Button("Review against revision \(candidate.revision)") {
                        Task { await reviewCurrent(candidate,review:review,steps:steps) }
                    }.accessibilityIdentifier("rig.imported.reteach.reviewCurrent")
                }
            } else {
                Button("Save reviewed revision") { Task { await revise(review,steps:steps,checkOnly:false) } }
                    .disabled(proposed == nil || page.map { canvas.isShowing($0) } != true)
                    .buttonStyle(.borderedProminent).accessibilityIdentifier("rig.imported.reteach.save")
                Button("Undo last highlight") { undoHighlight() }
                if steps.count < 8 {
                    Button("Continue recording") { reviewing = false; recording = true }
                }
            }
            Button(revisionLocked ? "Discard local recording" : "Discard",action:discardDemonstration)
        }.disabled(!available)
    }

    private func chooseMapping(_ procedure:SavedProcedure) {
        guard mayImport, replayPosition == nil, procedure == saved, let page, canvas.isShowing(page),
              let copies = ImportedLessonPlan.Copies(pages,origins:origins) else { return }
        operation = UUID()
        status = ""
        mapped = MappedReplay(procedure:procedure,copies:copies,event:canvas.unreviewedEvent,
                              tab:model.taskTab,project:model.activeProject)
    }

    private func isCurrentMapping(_ run:MappedReplay) -> Bool {
        mapped?.id == run.id && foreground && !checking && !canvas.unavailable &&
            model.taskTab == run.tab && model.activeProject == run.project &&
            run.event == canvas.unreviewedEvent && saved == run.procedure &&
            run.copies == ImportedLessonPlan.Copies(pages,origins:origins) &&
            replayPosition == nil && remap == nil && !reviewing && !recording && !removing &&
            selection == nil && spoken == nil && readConsent == nil && pendingPages.isEmpty
    }

    private func stopMapping(_ run:MappedReplay,_ message:String) {
        guard mapped?.id == run.id else { return }
        mapped = nil
        operation = UUID()
        if foreground, canvas.ready, let page { canvas.show(page,resetHighlight:true) }
        status = message
    }

    private func openTables() {
        guard mayImport, replayPosition == nil else { return }
        let copies = ImportedLessonPlan.Copies(pages,origins:origins)
        if !pages.isEmpty {
            guard copies != nil, let page, canvas.isShowing(page) else { return }
        }
        operation = UUID()
        status = ""
        tableRun = TableRun(copies:copies,event:canvas.unreviewedEvent,tab:model.taskTab,project:model.activeProject)
    }

    // The table view replaces WebKit. Only immutable copies reviewed in this
    // view are available there, and no page or guide commands can run.
    private func isCurrentTable(_ run:TableRun) -> Bool {
        tableRun?.id == run.id && foreground && !checking && run.event == canvas.unreviewedEvent &&
            model.taskTab == run.tab && model.activeProject == run.project &&
            pages.isEmpty == (run.copies == nil) && run.copies == ImportedLessonPlan.Copies(pages,origins:origins) &&
            replayPosition == nil && remap == nil && !recording && !reviewing && !removing && mapped == nil &&
            selection == nil && spoken == nil && readConsent == nil && pendingPages.isEmpty
    }

    private func tables(_ run:TableRun) -> some View {
        ImportedTableLookupView(model:model,taskRevision:scope.task.revision,pages:pages,origins:origins,
            current:{ isCurrentTable(run) },
            verify:{ try await verifyImportedScope { isCurrentTable(run) } },
            close:{
                guard tableRun?.id == run.id else { return }
                tableRun = nil
                operation = UUID()
            }).id(run.id)
    }

    private func verifyImportedScope(_ current:@MainActor () -> Bool) async throws {
        guard !Task.isCancelled, current() else { throw BridgeError.failed }
        let task = scope.task
        let work = try await model.rpc("work.get",scoped:true)
        guard !Task.isCancelled, current(), work.str("taskId") == task.task,
              work.str("workItemId") == task.work, work.str("taskRevision") == task.revision,
              work.rows("sessions").contains(where:{ $0.str("sessionId") == task.session }) else { throw BridgeError.failed }
        let project = try await model.rpc("project.get",project:task.project)
        guard !Task.isCancelled, current(), project.str("id") == task.project,
              project.str("authority") == "local", project["available"] as? Bool == true,
              project["detached"] as? Bool == false, project["lab"] as? Bool == false,
              project.str("grantRevision") == task.grantRevision, project.str("checkoutGeneration") == task.checkout,
              project.str("localRevision") == scope.localRevision else { throw BridgeError.failed }
    }

    private func recheck(_ run:MappedReplay) async -> Bool {
        do {
            try await verifyImportedScope { isCurrentMapping(run) }
            let current = try await readTemplates()
            guard !Task.isCancelled, isCurrentMapping(run) else { return false }
            guard current.contains(run.procedure) else {
                templates = current
                selectedTemplate = ""
                return false
            }
            return true
        } catch {
            if !Task.isCancelled, mapped?.id == run.id { templates = []; selectedTemplate = "" }
            return false
        }
    }

    private func mappedReplay(_ run:MappedReplay) -> some View {
        ImportedLessonReplay(name:run.procedure.name,revision:run.procedure.revision,steps:run.procedure.steps,
                             pages:pages,origins:origins,canvas:canvas,current:{ isCurrentMapping(run) },
                             recheck:{ await recheck(run) },present:{ copy in
            guard isCurrentMapping(run), run.copies.presentations[copy.id] == copy.presentation else { return }
            pageID = copy.id
            canvas.show(copy,resetHighlight:true)
        },visible:{ page },stop:{ stopMapping(run,$0) }).id(run.id)
    }

    @ViewBuilder private func replacementControls(_ review: Remap) -> some View {
        let original = review.original
        let affected = lesson.indices.filter { lesson[$0] == original }
        let valid = page.map { page in
            guard let observed = review.replacement, observed.matches(canvas.observation,on:page) else { return false }
            return correction(review,on:page,target:observed.target) != nil
        } ?? false
        Text("Review replacement for step \(review.position + 1)").font(.headline)
        Text(verbatim: "Taught \(original.role.rawValue) · \(targetLabel(original)) · Page ID \(original.pageID)")
        if affected.count > 1 {
            Text(verbatim:"This control repeats in steps "+affected.map { String($0+1) }.joined(separator:", ")+". The replacement applies to all \(affected.count) steps. Review each highlight again from step \(affected[0]+1).")
                .font(.callout).foregroundStyle(.orange)
        }
        if valid, let replacement = review.replacement {
            Text(verbatim: "Highlighted \(replacement.target.role.rawValue) · \(replacement.target.label) · Page ID \(replacement.pageID)")
        } else {
            if let page, page.id == original.pageID, case let .replacement(target) = recovery(for: original) {
                Button("Highlight suggestion · \(target.label)") {
                    requestFocus(target,on:page.presentation)
                }.disabled(!available)
            }
            Text("Click a replacement \(original.role.rawValue) on a reviewed page to inspect it.")
        }
        HStack {
            let single = review.procedure == nil ? "Use reviewed replacement" : "Save reviewed revision"
            let grouped = review.procedure == nil ? "Use replacement for \(affected.count) steps" : "Save revision for \(affected.count) steps"
            Button(affected.count > 1 ? grouped : single) {
                Task { await saveRemap(review) }
            }.buttonStyle(.borderedProminent).disabled(!available || !valid)
            Button("Cancel remap") { remap = nil; status = "" }.disabled(checking)
        }
    }

    private var outline: some View {
        VStack(alignment: .leading, spacing: 8) {
            Picker("Imported page", selection: Binding(get: { pageID }, set: { id in
                guard available, id != pageID else { return }
                if remap != nil { remap?.replacement = nil; status = "" }
                pageID = id
            })) {
                ForEach(pages) { page in Text(verbatim: "\(page.title) · \(page.id)").tag(page.id) }
            }.disabled(!available || reviewing || replayPosition != nil && remap == nil)
            if let page {
                if let origin = origins[page.id] {
                    Text(verbatim:"Offline copy · "+origin.url.absoluteString)
                        .font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(2)
                }
                ZStack(alignment: .topLeading) {
                    if let web = canvas.web {
                        WebGuideImportedWebView(web: web)
                            .accessibilityHidden(!canvas.ready || canvas.unavailable)
                    }
                    if canvas.unavailable {
                        ContentUnavailableView("Imported page unavailable", systemImage: "exclamationmark.triangle")
                            .frame(maxWidth: .infinity, maxHeight: .infinity).background(.background)
                    } else if !canvas.ready {
                        ProgressView("Opening saved page")
                            .frame(maxWidth: .infinity, maxHeight: .infinity).background(.background)
                    }
                }.frame(minHeight: 160).accessibilityIdentifier("rig.imported.page")
                    .task(id: page.presentation) {
                        guard !Task.isCancelled, authorized, mapped == nil, tableRun == nil,
                              self.page?.presentation == page.presentation, self.page?.id == page.id else { return }
                        canvas.show(page)
                    }
            }
        }
    }

    private func pageTitle(_ id: String) -> String { pages.first { $0.id == id }?.title ?? id }
    private func recovery(for anchor: WebGuideImportedAnchor) -> WebGuideImportedAnchor.Recovery {
        WebGuideLessonReview(steps:lesson,pages:pages,previous:priorTargets).recovery(for:anchor)
    }

    private func correction(_ review:Remap, on page:WebGuideImportedPage,
                            target:WebGuideImportedPage.Target) -> [WebGuideImportedAnchor]? {
        guard replayPosition == review.position, lesson.indices.contains(review.position),
              lesson[review.position] == review.original, replayOrigin == review.procedure,
              self.page?.presentation == page.presentation, page.targets.contains(target) else { return nil }
        let replacement = WebGuideImportedAnchor(pageID:page.id,target:target)
        return WebGuideLessonReview(steps:lesson,pages:pages,previous:priorTargets)
            .correcting(review.original,with:replacement,in:pages)
    }

    private func targetLabel(_ anchor: WebGuideImportedAnchor) -> String {
        if let target = anchor.resolve(in:pages) { return target.label }
        if case let .exact(target) = anchor.match(in: priorTargets[anchor.pageID] ?? []) { return target.label }
        return "saved \(anchor.role.rawValue)"
    }

    private func choosePages() {
        guard mayImport, let owner = NSApp.keyWindow else { return }
        let ticket = UUID()
        selection = ticket
        let panel = NSOpenPanel()
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowsMultipleSelection = true
        panel.resolvesAliases = false
        panel.allowedContentTypes = [.html, .xml]
        panel.prompt = "Import read-only pages"
        panel.beginSheetModal(for: owner) { result in
            Task { @MainActor in
                guard selection == ticket else { return }
                selection = nil
                guard result == .OK, foreground, owner === NSApp.keyWindow else { return }
                do {
                    let urls = panel.urls
                    guard !urls.isEmpty, urls.count <= WebGuideImportedPage.pageLimit else { throw WebGuideImportedPage.ImportIssue.pageLimit }
                    pendingPages = try urls.map(WebGuideImportedPage.read)
                    pendingOrigin = nil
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
        let stop = replayPosition != nil && (pendingOrigin != nil || ids.contains { origins[$0] != nil })
        if stop { endReplay() }
        let restart = replayPosition.map { fit.restartRequired(at:$0,replacing:ids) } ?? false
        for page in pages where ids.contains(page.id) { priorTargets[page.id] = page.targets }
        pages = (retained + imported).sorted(by: { $0.id < $1.id })
        for id in ids { origins[id] = pendingOrigin }
        if page == nil || pendingOrigin != nil, let first = imported.first { pageID = first.id }
        pendingOrigin = nil
        pendingPages = []
        pageKeys = []
        if restart { replayPosition = 0 }
        updateDrift()
        status = stop ? "Replay stopped. Inspect the new copy and review the procedure again." :
            restart ? "A previously confirmed page changed. Review each step again." :
            "Imported \(imported.count) local pages for review."
    }

    private func startRecording(replacing procedure:SavedProcedure? = nil) {
        guard mayImport, replayPosition == nil, pages.contains(where:{ !$0.targets.isEmpty }) else { return }
        if let procedure {
            guard procedure == saved, procedure.revision != "20",
                  let copies = ImportedLessonPlan.Copies(pages,origins:origins) else { return }
            reteaching = Reteach(procedure:procedure,copies:copies,tab:model.taskTab,project:model.activeProject)
        }
        operation = UUID()
        demonstration = []
        procedureName = ""
        recording = true
        status = "Select targets in the imported pages."
    }

    private func requestFocus(_ target: WebGuideImportedPage.Target, on presentation: UUID) {
        guard available, !reviewing, !removing, pendingPages.isEmpty, replayPosition == nil || remap != nil,
              page?.presentation == presentation else { return }
        let ticket = operation, event = canvas.unreviewedEvent
        let correction = remap, teaching = recording, steps = demonstration
        Task { @MainActor in
            guard operation == ticket, canvas.unreviewedEvent == event, remap == correction,
                  recording == teaching, demonstration == steps else { return }
            await focus(target,on:presentation,event:event)
        }
    }

    private func focus(_ target: WebGuideImportedPage.Target, on presentation: UUID, event: UUID) async {
        guard available, !reviewing, !removing, pendingPages.isEmpty, replayPosition == nil || remap != nil,
              let page, page.presentation == presentation, canvas.unreviewedEvent == event else { return }
        remap?.replacement = nil
        let anchor = WebGuideImportedAnchor(pageID: page.id, target: target)
        guard anchor.resolve(in: pages) == target else {
            status = "This target is ambiguous in the imported page. Choose a distinct target."
            return
        }
        let observedRemap = remap
        guard observedRemap?.original != anchor else {
            status = "This is the original target. Choose a different one or cancel the correction."
            return
        }
        if let observedRemap, observedRemap.original.role != anchor.role {
            status = "Choose a replacement \(observedRemap.original.role.rawValue)."
            return
        }
        if let observedRemap, correction(observedRemap,on:page,target:target) == nil {
            status = "This target overlaps another step or has an ambiguous match. Choose a distinct target."
            return
        }
        let ticket = operation
        checking = true
        defer {
            if operation == ticket {
                checking = false
                if foreground, canvas.unreviewedEvent != event {
                    status = "The selection changed during review. Choose the target again."
                }
            }
        }
        // A second click during a procedure lookup invalidates the first
        // even before the canvas has issued a highlight observation.
        @MainActor func current() -> Bool {
            !Task.isCancelled && foreground && operation == ticket && self.page?.presentation == presentation &&
                remap == observedRemap && canvas.unreviewedEvent == event
        }
        if let observedRemap {
            guard await currentOrigin(observedRemap.procedure,at:observedRemap.position,ticket:ticket,permitted:current) else { return }
        }
        guard current() else { return }
        let shown = await canvas.highlight(target, on: page, permitted: current)
        guard current() else { return }
        guard shown, let observation = canvas.observation, observation.target == target,
              observation.matches(canvas.observation, on: page), self.page?.presentation == presentation,
              remap == observedRemap else { status = "The page could not verify the highlighted target."; return }
        if observedRemap != nil {
            remap?.replacement = observation
            status = "Review the highlighted replacement before saving the step."
            return
        }
        guard recording, demonstration.count < 8 else { return }
        demonstration.append(anchor)
        if demonstration.count == 8 { recording = false; reviewing = true; status = "" }
    }

    private func discardDemonstration() {
        if let reteaching, revisionLocked {
            selectedTemplate = ""
            templates.removeAll { $0.id == reteaching.procedure.id }
            status = "Local recording discarded. Reload procedures to inspect the latest saved revision."
        } else { status = "Demonstration discarded." }
        reteaching = nil
        revisionConflict = nil
        revisionReceipt = nil
        unconfirmedSave = false
        matchingSaves = []
        recording = false
        reviewing = false
        demonstration = []
    }

    private func undoHighlight() {
        guard available, !revisionLocked, recording || reviewing, !demonstration.isEmpty else { return }
        demonstration.removeLast()
        reviewing = false
        recording = true
        status = "Last highlight removed. Select another target or review the remaining steps."
    }

    private func keepDemonstration() {
        guard available, reteaching == nil, reviewing, !demonstration.isEmpty, demonstration.allSatisfy({ $0.resolve(in: pages) != nil }) else { return }
        localLesson = demonstration
        selectedTemplate = ""
        discardDemonstration()
        status = "Highlight sequence ready in this view."
    }

    private func beginReplay(_ procedure: SavedProcedure?) {
        guard available, replayPosition == nil, procedure == saved, selectedTemplate == (procedure?.id ?? ""),
              !(procedure?.steps ?? localLesson).isEmpty else { return }
        operation = UUID()
        replayOrigin = procedure
        replayPosition = 0
        status = ""
        updateDrift()
    }

    private func endReplay() {
        replayPosition = nil
        replayOrigin = nil
        observedDrift = false
        remap = nil
    }

    private func interruptReplay(_ message:String) {
        operation = UUID()
        checking = false
        endReplay()
        if foreground, canvas.ready, let page { canvas.show(page,resetHighlight:true) }
        status = message
    }

    private func updateDrift() {
        observedDrift = replayPosition.map { !lesson.indices.contains($0) || lesson[$0].resolve(in: pages) == nil } ?? false
    }

    private func currentOrigin(_ origin: SavedProcedure?, at index: Int, ticket: UUID,
                               permitted: @MainActor () -> Bool = { true }) async -> Bool {
        @MainActor func current() -> Bool {
            !Task.isCancelled && permitted() && foreground && operation == ticket && replayPosition == index &&
                replayOrigin == origin && saved == origin && selectedTemplate == (origin?.id ?? "")
        }
        guard current() else { return false }
        do {
            try await verifyImportedScope { current() }
        } catch {
            if current() { interruptReplay("The private task or project could not be verified. Reopen the task before replaying.") }
            return false
        }
        guard current() else { return false }
        guard let origin else { return true }
        let latest = try? await readTemplates()
        guard current() else { return false }
        guard latest?.contains(origin) == true else {
            templates = latest ?? []
            selectedTemplate = ""
            interruptReplay(latest == nil ? "The saved procedure could not be verified. Reload procedures." :
                "The saved procedure changed or was removed. Select its current revision before continuing.")
            return false
        }
        return true
    }

    private func run(_ reviewed: WebGuideImportedAnchor, at index: Int, presentation: UUID?) async {
        guard available, replayPosition == index, lesson.indices.contains(index), lesson[index] == reviewed,
              let presentation, !observedDrift, remap == nil else { return }
        let ticket = operation, origin = replayOrigin, event = canvas.unreviewedEvent
        checking = true
        defer { if operation == ticket { checking = false } }
        guard await currentOrigin(origin,at:index,ticket:ticket) else { return }
        guard canvas.unreviewedEvent == event else { interruptReplay("The display changed. Review the procedure again."); return }
        guard foreground, !observedDrift, let target = reviewed.resolve(in: pages),
              let page = pages.first(where: { $0.id == reviewed.pageID && $0.presentation == presentation }) else {
            updateDrift()
            return
        }
        pageID = reviewed.pageID
        let permitted = { @MainActor in
            foreground && operation == ticket && replayPosition == index && self.page?.presentation == page.presentation &&
                replayOrigin == origin && canvas.unreviewedEvent == event && !Task.isCancelled
        }
        let shown = await canvas.highlight(target, on: page, permitted: permitted)
        guard foreground, operation == ticket, replayPosition == index else { return }
        guard shown, self.page?.presentation == page.presentation, let observation = canvas.observation,
              observation.target == target, observation.matches(canvas.observation, on: page)
            else { status = "The page could not verify the highlighted target. Replay paused."; return }
        // Loading another page may suspend for several seconds. A highlight
        // only counts while the reviewed procedure and display still match.
        guard await currentOrigin(origin,at:index,ticket:ticket) else { return }
        guard permitted(), await canvas.verify(observation,on:page,permitted:permitted), permitted() else {
            if operation == ticket { interruptReplay("The highlighted display changed. Review the procedure again.") }
            return
        }
        if lesson.indices.contains(index + 1) {
            replayPosition = index + 1
            updateDrift()
        } else { endReplay() }
        status = replayPosition == nil ? "All reviewed targets highlighted in offline copies. No site actions or result checks ran." :
            "Review the next target before highlighting it."
    }

    // A step correction and a full re-teach must prove the same lineage.
    // There is no create path if the expected revision is no longer current.
    private func saveRevision(_ procedure:SavedProcedure, steps:[WebGuideImportedAnchor]) async throws -> SavedProcedure {
        guard let expected = procedure.replacingSteps(steps) else { throw BridgeError.failed }
        let data = try JSONEncoder().encode(steps)
        let result = try await model.rpc("guide.template.save", ["kind": "imported", "templateId": procedure.id,
            "name": procedure.name, "expectedRevision": procedure.revision, "expectedTaskRevision": scope.task.revision,
            "steps": try JSONSerialization.jsonObject(with: data)], scoped: true)
        let updated = try JSONDecoder().decode(SavedProcedure.self, from: JSONSerialization.data(withJSONObject: result))
        guard updated == expected else { throw BridgeError.failed }
        return updated
    }

    private func currentRecording(_ review:Reteach, steps:[WebGuideImportedAnchor], ticket:UUID) -> Bool {
        !Task.isCancelled && foreground && operation == ticket && reviewing && reteaching == review &&
            saved == review.procedure && demonstration == steps && review.tab == model.taskTab &&
            review.project == model.activeProject && review.copies == ImportedLessonPlan.Copies(pages,origins:origins) &&
            steps.allSatisfy { $0.resolve(in:pages) != nil }
    }

    // A response can arrive after another window saved a newer revision.
    // Keep the original comparison and the recording until the exact result
    // is current or the user explicitly chooses a new review basis.
    private func inspectRevisions(_ latest:[SavedProcedure], original:SavedProcedure, expected:SavedProcedure) {
        status = ""
        if latest.contains(expected) {
            let confirmed = revisionReceipt == expected
            unconfirmedSave = false
            revisionReceipt = nil
            revisionConflict = nil
            discardDemonstration()
            templates = latest
            status = confirmed ? "Saved revision \(expected.revision). Review the new sequence before replaying." :
                "The current saved revision matches the reviewed sequence and its history."
            return
        }
        if latest.contains(original), revisionReceipt == nil, revisionConflict == nil {
            unconfirmedSave = false
            status = "The original revision is still current. Review the changes before deciding whether to save again."
            return
        }
        guard let found = latest.first(where:{ $0.id == original.id }) else {
            revisionConflict = RevisionConflict(message:"The saved procedure is unavailable. Your recording stays in this view and cannot recreate it.",candidate:nil)
            return
        }
        guard found.descends(from:revisionReceipt ?? original) else {
            revisionConflict = RevisionConflict(message:"The saved history no longer matches. Your recording stays in this view. Saving is blocked.",candidate:nil)
            return
        }
        let history = found.descends(from:expected) ?
            "The recording matches revision \(expected.revision) in the saved history. " : "The saved procedure changed. "
        let canReview = found.replacingSteps(expected.steps) != nil
        let message = found.steps == expected.steps ? "Revision \(found.revision) already has these steps." :
            canReview ? "Review your recording against revision \(found.revision) before saving." :
            "The procedure has reached 20 revisions."
        revisionConflict = RevisionConflict(message:history + message,candidate:canReview ? found : nil)
    }

    // A separate read-only choice. If the version changed again, present
    // that conflict instead of switching to an unreviewed revision.
    private func reviewCurrent(_ candidate:SavedProcedure, review:Reteach, steps:[WebGuideImportedAnchor]) async {
        guard available, revisionConflict?.candidate == candidate,
              let expected = review.procedure.replacingSteps(steps), let page else { return }
        let ticket = operation, event = canvas.unreviewedEvent
        @MainActor func current() -> Bool {
            currentRecording(review,steps:steps,ticket:ticket) && revisionConflict?.candidate == candidate
        }
        checking = true
        defer { if operation == ticket { checking = false } }
        do {
            try await verifyImportedScope { current() }
            let latest = try await readTemplates()
            guard current() else { return }
            guard latest.contains(candidate) else {
                inspectRevisions(latest,original:review.procedure,expected:expected)
                return
            }
            guard self.page?.presentation == page.presentation, canvas.isShowing(page),
                  canvas.unreviewedEvent == event else {
                status = "The display changed. Check the recording again."
                return
            }
            templates = latest
            reteaching = Reteach(procedure:candidate,copies:review.copies,tab:review.tab,project:review.project)
            revisionConflict = nil
            revisionReceipt = nil
            unconfirmedSave = false
            status = "Review each change against revision \(candidate.revision). This check saved nothing."
        } catch {
            if current() { status = "Could not verify the latest revision. Your recording stays in this view." }
        }
    }

    private func revise(_ review:Reteach, steps:[WebGuideImportedAnchor], checkOnly:Bool) async {
        let original = review.procedure
        guard available, revisionLocked == checkOnly, let expected = original.replacingSteps(steps), let page else { return }
        let ticket = operation, event = canvas.unreviewedEvent
        @MainActor func current() -> Bool { currentRecording(review,steps:steps,ticket:ticket) }
        checking = true
        defer { if operation == ticket { checking = false } }
        do {
            try await verifyImportedScope { current() }
            let latest = try await readTemplates()
            guard current() else { return }
            if checkOnly || !latest.contains(original) {
                inspectRevisions(latest,original:original,expected:expected)
                return
            }
            guard self.page?.presentation == page.presentation, canvas.isShowing(page),
                  canvas.unreviewedEvent == event else {
                status = "The display changed. Review the sequence again before saving."
                return
            }
            unconfirmedSave = true
            let updated = try await saveRevision(original,steps:steps)
            guard current() else { return }
            revisionReceipt = updated
            unconfirmedSave = false
            try await verifyImportedScope { current() }
            let refreshed = try await readTemplates()
            guard current() else { return }
            inspectRevisions(refreshed,original:original,expected:updated)
        } catch {
            if current() {
                status = revisionLocked ? "Could not verify the latest saved revision. Check again before continuing." :
                    "Could not verify the task and procedure. No revision was sent."
            }
        }
    }

    private func saveRemap(_ review: Remap) async {
        guard available, remap == review, let page, let observed = review.replacement,
              observed.matches(canvas.observation,on:page), saved == review.procedure,
              let revised = correction(review,on:page,target:observed.target),
              let first = lesson.firstIndex(of:review.original) else { return }
        let ticket = operation
        checking = true
        defer { if operation == ticket { checking = false } }
        guard await currentOrigin(review.procedure,at:review.position,ticket:ticket), remap == review else { return }
        let verified = await canvas.verify(observed, on: page, permitted: {
            foreground && operation == ticket && self.page?.presentation == page.presentation &&
                remap == review && replayPosition == review.position && saved == review.procedure
        })
        guard operation == ticket, remap == review else { return }
        guard verified, foreground, !Task.isCancelled, observed.matches(canvas.observation, on: page),
              correction(review,on:page,target:observed.target) == revised else {
            remap?.replacement = nil
            status = "The highlighted replacement is no longer verified. Select it again to review."
            return
        }
        if let procedure = review.procedure {
            do {
                let updated = try await saveRevision(procedure,steps:revised)
                guard foreground, operation == ticket, remap == review,
                      let index = templates.firstIndex(of:procedure) else { throw BridgeError.failed }
                templates[index] = updated
                replayOrigin = updated
            } catch {
                guard foreground, operation == ticket else { return }
                endReplay()
                selectedTemplate = ""
                templates.removeAll { $0.id == procedure.id }
                status = "The revision could not be confirmed. Reload procedures to inspect the saved revision."
                return
            }
        } else { localLesson = revised }
        remap = nil
        replayPosition = first
        updateDrift()
        status = review.procedure == nil ? "Replacement reviewed. Confirm the step to continue." :
            "Reviewed revision saved. Confirm the step to continue."
    }

    private func readTemplates() async throws -> [SavedProcedure] {
        let value = try await model.rpc("guide.template.list", ["kind": "imported"], scoped: true)
        // A missing or malformed list cannot establish that a save is absent.
        guard let rows = value["templates"] as? [Record], rows.count <= 20 else { throw BridgeError.failed }
        let result = try JSONDecoder().decode([SavedProcedure].self,from:JSONSerialization.data(withJSONObject:rows))
        guard Set(result.map(\.id)).count == result.count else { throw BridgeError.failed }
        for procedure in result {
            guard UUID(uuidString:procedure.id) != nil, (1...8).contains(procedure.steps.count),
                  procedure.history.count < 20, procedure.revision == String(procedure.history.count + 1),
                  procedure.history.enumerated().allSatisfy({ $0.element.revision == String(procedure.history.count - $0.offset) })
            else { throw BridgeError.failed }
        }
        return result
    }

    private func refreshTemplates(report: Bool = false, replaying requested: SavedProcedure? = nil) async {
        guard authorized, !Task.isCancelled, !checking, selection == nil, readConsent == nil, mapped == nil, tableRun == nil, pendingPages.isEmpty,
              !recording, !reviewing, !removing, replayPosition == nil, (!report && requested == nil) || foreground,
              requested == nil || requested == saved else { return }
        let ticket = operation
        let request = UUID()
        let original = saved
        listing = request
        checking = true
        defer { if operation == ticket, listing == request { checking = false } }
        do {
            let current = try await readTemplates()
            guard !Task.isCancelled, authorized, operation == ticket, listing == request, saved == original else { return }
            templates = current
            if let original, !current.contains(original) {
                selectedTemplate = ""
                status = "The saved procedure changed or was removed. Select its current revision before continuing."
                return
            }
            if let requested {
                guard foreground, selectedTemplate == requested.id, saved == requested else { return }
                checking = false
                beginReplay(requested)
            } else if report {
                status = original == nil ? "Reloaded \(current.count) private procedures." :
                    "Current saved revision verified. Review the step matches before highlighting."
            }
        } catch {
            if authorized, operation == ticket, listing == request {
                templates = []
                selectedTemplate = ""
                status = "Saved private procedures are unavailable. Reload procedures to check again."
            }
        }
    }

    // A lost create receipt cannot be retried as an update. A matching
    // procedure is evidence of saved steps, not proof of which call wrote it.
    private func checkUnconfirmedSave() async {
        guard available, reteaching == nil, reviewing, unconfirmedSave else { return }
        let ticket = operation
        let steps = demonstration
        let name = procedureName.trimmingCharacters(in:.whitespacesAndNewlines).precomposedStringWithCanonicalMapping
        @MainActor func current() -> Bool {
            !Task.isCancelled && foreground && operation == ticket && reviewing && unconfirmedSave && demonstration == steps
        }
        checking = true
        matchingSaves = []
        defer { if operation == ticket { checking = false } }
        do {
            try await verifyImportedScope { current() }
            let latest = try await readTemplates()
            guard current() else { return }
            templates = latest
            selectedTemplate = ""
            matchingSaves = latest.filter { $0.name == name && $0.steps == steps }
            unconfirmedSave = !matchingSaves.isEmpty
            status = unconfirmedSave ?
                "Found \(matchingSaves.count) current procedures with the same name and steps. Choose one to review. The original save remains unconfirmed." :
                "No matching current procedure found. Review the name and steps before deciding whether to save again."
        } catch {
            if current() { status = "Could not check saved procedures. The save is still unconfirmed." }
        }
    }

    private func saveDemonstration() async {
        guard available, reteaching == nil, reviewing, !unconfirmedSave, !demonstration.isEmpty, demonstration.allSatisfy({ $0.resolve(in: pages) != nil }) else { return }
        let ticket = operation
        let steps = demonstration
        let name = procedureName.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping
        let request = UUID()
        listing = request
        checking = true
        defer { if operation == ticket { checking = false } }
        unconfirmedSave = true
        do {
            let encoded = try JSONEncoder().encode(steps)
            let result = try await model.rpc("guide.template.save", ["kind": "imported", "name": name,
                "expectedTaskRevision": scope.task.revision, "steps": try JSONSerialization.jsonObject(with: encoded)], scoped: true)
            guard operation == ticket, foreground, listing == request, reviewing, demonstration == steps else { return }
            let id = result.str("templateId")
            guard UUID(uuidString:id) != nil, result.str("revision") == "1" else { throw BridgeError.failed }
            let expected = SavedProcedure(templateId:id, revision:"1", name:name, steps:steps, history:[])
            guard try JSONDecoder().decode(SavedProcedure.self, from:JSONSerialization.data(withJSONObject:result)) == expected
            else { throw BridgeError.failed }
            discardDemonstration()
            selectedTemplate = ""
            status = "Procedure saved. Checking the saved revision…"
            let refreshed = try? await readTemplates()
            guard operation == ticket, foreground, listing == request else { return }
            guard let refreshed else {
                status = "Procedure saved. Reopen this view to refresh the list before replaying it."
                return
            }
            templates = refreshed
            guard refreshed.contains(expected) else {
                status = "The procedure was saved but that revision is no longer available. Review the current list."
                return
            }
            selectedTemplate = id
            status = "Reviewed procedure saved in this private session."
        } catch {
            if foreground, operation == ticket { status = "The save could not be confirmed. Check saved procedures before saving again." }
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
            endReplay()
            removing = false
            status = "Private procedure removed."
        } catch {
            if foreground, operation == ticket { status = "The removal could not be confirmed. Reopen to inspect saved procedures." }
        }
    }

    private func clear() {
        stopJourney()
        stopReading()
        mapped = nil
        tableRun = nil
        pendingOrigin = nil
        origins = [:]
        if let spoken { closeVoice(spoken) }
        operation = UUID()
        listing = UUID()
        checking = false
        selection = nil
        canvas.onSelection = nil
        canvas.detach()
        pages = []
        priorTargets = [:]
        pendingPages = []
        pageKeys = []
        pageID = ""
        localLesson = []
        endReplay()
        templates = []
        selectedTemplate = ""
        procedureName = ""
        unconfirmedSave = false
        matchingSaves = []
        removing = false
        reteaching = nil
        revisionConflict = nil
        revisionReceipt = nil
        demonstration = []
        recording = false
        reviewing = false
        status = ""
    }

    private func finish() {
        clear()
        close()
    }
}
