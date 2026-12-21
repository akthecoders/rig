import SwiftUI

@MainActor @Observable
final class EngineeringProposalState {
    private(set) var plan: Record = [:]
    private(set) var investigationID = ""
    private(set) var result: Record = [:]
    private(set) var card: Record = [:]
    private(set) var pollingPaused = false
    private(set) var savedID = ""
    private(set) var documentNeedsCheck = false
    var evidencePresentation: EvidencePresentation?
    private var readGeneration = UUID()
    var status: String { result.str("status") }
    var finished: Bool { ["complete","partial","cancelled","unavailable"].contains(status) }
    var hasEvidence: Bool { ["complete","partial"].contains(status) }
    var pollID: String { !pollingPaused && !finished ? investigationID : "" }

    func reset() {
        plan = [:]; result = [:]; card = [:]; investigationID = ""; savedID = ""
        pollingPaused = false; documentNeedsCheck = false; evidencePresentation = nil; readGeneration = UUID()
    }
    func restore(_ id:String,documentID:String,needsCheck:Bool) {
        investigationID = id
        savedID = documentID
        documentNeedsCheck = needsCheck
    }

    func prepare(_ model:RigState, purpose:String, transport:String, fileIDs:[String]?, serviceSet:String? = nil) async throws {
        try await model.leave()
        var input: Record = ["purpose":purpose,"expectedTaskRevision":model.taskRevision,"transport":transport]
        if let fileIDs { input["fileIds"] = fileIDs }
        if model.isLab, let serviceSet { input["serviceSet"] = serviceSet }
        reset()
        let response = try await model.rpc("assistant.prepare",input,scoped:true)
        guard !response.str("planId").isEmpty, !response.str("planDigest").isEmpty,
              !response.str("manifestDigest").isEmpty, response["steps"] is [Record] else {
            throw BridgeError.failed
        }
        plan = response
    }
    func dropPlan() { plan = [:] }
    func start(_ model:RigState) async throws {
        let id = plan.str("planId"), digest = plan.str("planDigest")
        guard !id.isEmpty, !digest.isEmpty else { return }
        plan = [:]
        investigationID = id
        pollingPaused = true
        let response = try await model.rpc("investigation.start",["planId":id,"planDigest":digest],scoped:true)
        try assign(response,id:id)
        pollingPaused = false
    }
    private func assign(_ response:Record,id:String) throws {
        guard investigationID == id, response.str("investigationId") == id,
              ["running","complete","partial","cancelled"].contains(response.str("status")),
              response["steps"] is [Record] else { throw BridgeError.failed }
        result = response
    }
    func progress(_ model:RigState,id:String) async throws {
        guard !id.isEmpty, id == investigationID else { return }
        let generation = readGeneration
        do {
            let response = try await model.rpc("investigation.get",["investigationId":id],scoped:true)
            try Task.checkCancellation()
            guard generation == readGeneration, id == investigationID else { return }
            try assign(response,id:id)
            pollingPaused = false
        } catch let error as RequestError where error.code == "NOT_AVAILABLE" {
            guard !Task.isCancelled, generation == readGeneration, id == investigationID else { return }
            if documentNeedsCheck || !savedID.isEmpty {
                pollingPaused = true
                result = ["status":"unavailable"]
            } else { reset() }
            model.notice = "This investigation is no longer available."
        } catch {
            guard !Task.isCancelled, generation == readGeneration, id == investigationID else { return }
            pollingPaused = true
            throw error
        }
    }
    func cancel(_ model:RigState) async throws {
        guard status == "running", !pollingPaused, !investigationID.isEmpty else { return }
        let id = investigationID
        readGeneration = UUID()
        pollingPaused = true
        let response = try await model.rpc("investigation.cancel",["investigationId":id],scoped:true)
        try assign(response,id:id)
        pollingPaused = false
    }
    func inspect(_ model:RigState) async throws {
        guard hasEvidence else { return }
        card = [:]
        let response = try await model.rpc("assistant.card",["investigationId":investigationID],scoped:true)
        guard !response.str("title").isEmpty, response["text"] is String, !response.str("previewId").isEmpty,
              !response.str("previewDigest").isEmpty else { throw BridgeError.failed }
        card = response
    }
    func createDocument(_ model:RigState) async throws {
        guard !card.isEmpty, !documentNeedsCheck, savedID.isEmpty else { return }
        try await model.leave()
        let input: Record = ["expectedRevision":"0","previewId":card.str("previewId"),"previewDigest":card.str("previewDigest")]
        card = [:]
        do {
            let receipt = try await model.rpc("document.create",input,scoped:true)
            savedID = receipt.str("documentId")
            guard !savedID.isEmpty else { throw BridgeError.failed }
        } catch {
            let code = (error as? RequestError)?.code
            documentNeedsCheck = !["STALE_REVISION","INVALID_REQUEST","LIMIT_EXCEEDED"].contains(code ?? "")
            throw error
        }
        try await openDocument(model)
    }
    func openDocument(_ model:RigState) async throws {
        guard !savedID.isEmpty else { return }
        try await model.leave()
        try await model.loadDocuments()
        try await model.readDocument(savedID)
    }
}

struct EngineeringProposalView: View {
    let model: RigState
    let files: SourceFileState
    @Bindable var state: EngineeringProposalState
    let dismiss: () -> Void
    @State private var purpose = "feature"
    @State private var transport = "local"
    @State private var serviceSet = ""
    @State private var explicit = false
    @State private var chosen = Set<String>()
    @State private var search = ""
    @State private var personal = false
    @State private var journey = false

    private var hasFixtureAccess: Bool {
        model.isLab && model.projects.first(where:{ $0.str("id") == model.source })?["enabled"] as? Bool == true
    }
    private var selectionValid: Bool {
        !explicit || (chosen.count <= 10 && chosen.isSubset(of:Set(files.entries.filter { !$0.conflict }.map(\.id))))
    }
    var body: some View {
        VStack(alignment:.leading,spacing:14) {
            HStack {
                VStack(alignment:.leading,spacing:5) {
                    Label(model.work.str("projectName"),systemImage:"folder").foregroundStyle(.secondary)
                    Text("Engineering investigation").font(.title2.bold())
                    Text(model.work.taskDisplayTitle).foregroundStyle(.secondary)
                }
                Spacer()
                if PersonalPresentationScope(model) != nil {
                    Button("Personal preferences",systemImage:"slider.horizontal.3") { personal = true }
                        .labelStyle(.iconOnly).help("Personal preferences")
                }
                Button("Engineering journey", systemImage: "list.bullet.rectangle") { journey = true }
                Button("Close",action:dismiss)
            }
            Divider()
            if let settings = files.presentation.current(model), !settings.reminder.isEmpty {
                Button { personal = true } label: {
                    Label(settings.reminder,systemImage:"bell")
                }.buttonStyle(.plain).foregroundStyle(.tint)
            }
            if !model.notice.isEmpty { Text(model.notice).foregroundStyle(.orange) }
            if !state.card.isEmpty {
                reviewCard
            } else if !state.investigationID.isEmpty {
                progress
            } else if !state.plan.isEmpty {
                preview
            } else {
                setup
            }
        }.padding(24).frame(width:710,height:615)
            .disabled(model.runningAction).interactiveDismissDisabled(model.runningAction)
            .onAppear {
                switch model.kind {
                case "incident","design": purpose = model.kind
                default: purpose = "feature"
                }
            }
            .task(id:state.pollID) {
                let id = state.pollID
                while !id.isEmpty && state.pollID == id && !Task.isCancelled {
                    do {
                        try await state.progress(model,id:id)
                        if state.pollID != id { break }
                        try await Task.sleep(for:.milliseconds(500))
                    } catch {
                        if !Task.isCancelled { model.handle(error) }
                        break
                    }
                }
            }
            .sheet(isPresented:$personal) {
                if PersonalPresentationScope(model) != nil {
                    PersonalPresentationView(model:model,state:files.presentation,close:{ personal = false })
                }
            }
            .sheet(isPresented: $journey) {
                EngineeringJourneyView(m: model, investigation: state)
            }
    }

    private var setup: some View {
        VStack(alignment:.leading,spacing:12) {
            Picker("Purpose",selection:$purpose) {
                Text("Feature proposal").tag("feature")
                Text("Design outline").tag("design")
                Text("Change review").tag("review")
                Text("Incident review").tag("incident")
            }
            if hasFixtureAccess {
                Picker("Read transport",selection:$transport) {
                    Text("Local snapshots").tag("local")
                    Text("Fictional direct services").tag("direct")
                    Text("Fictional mixed services").tag("mixed")
                    Text("Fictional current services").tag("current")
                    Text("Fictional legacy services").tag("legacy")
                }
                Picker("Independent fixture data", selection: $serviceSet) {
                    Text("None").tag("")
                    Text("Work services").tag("work")
                    Text("Media services").tag("media")
                    Text("Relay services").tag("relay")
                }
            }
            Toggle("Choose exact snapshots",isOn:$explicit).toggleStyle(.checkbox)
            if explicit {
                HStack {
                    TextField("Find snapshots",text:$search)
                    Text("\(chosen.count) of 10 selected").font(.caption).foregroundStyle(.secondary)
                }
                ScrollView {
                    VStack(alignment:.leading,spacing:10) {
                        ForEach(files.entries.filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) }) { entry in
                            Toggle(isOn:Binding(get:{ chosen.contains(entry.id) },set:{ checked in
                                if checked { chosen.insert(entry.id) } else { chosen.remove(entry.id) }
                            })) {
                                Text(verbatim:entry.name)
                                Text(entry.conflict ? "Changed base" : "\(entry.kind.capitalized) · Revision \(entry.revision)")
                                    .font(.caption).foregroundStyle(.secondary)
                            }.toggleStyle(.checkbox)
                                .disabled(!chosen.contains(entry.id) && (chosen.count >= 10 || entry.conflict))
                        }
                    }.frame(maxWidth:.infinity,alignment:.leading)
                }
                if files.entries.isEmpty {
                    Text("No imported snapshots are available.").foregroundStyle(.secondary)
                } else if !selectionValid {
                    Button("Clear unavailable selections") {
                        chosen.formIntersection(files.entries.filter { !$0.conflict }.map(\.id))
                    }
                }
            } else {
                Text("Rig ranks the imported snapshots for this purpose. Review the exact inputs before starting the reads.")
                    .foregroundStyle(.secondary)
            }
            Spacer()
            HStack {
                Spacer()
                Button("Preview plan") {
                    let ids = explicit ? chosen.sorted() : nil
                    model.run {
                        let service = hasFixtureAccess && !serviceSet.isEmpty ? serviceSet : nil
                        try await state.prepare(model,purpose:purpose,transport:hasFixtureAccess ? transport : "local",fileIDs:ids,serviceSet:service)
                    }
                }.buttonStyle(.borderedProminent).disabled(!selectionValid)
            }
        }
    }
    private var preview: some View {
        let omitted = state.plan.int("omitted")
        let steps = state.plan.rows("steps")
        return VStack(alignment:.leading,spacing:12) {
            Text("Review planned reads").font(.headline)
            Text("Transport: " + state.plan.str("transport","local")).foregroundStyle(.secondary)
            if omitted > 0 { Text("\(omitted) additional snapshots will be omitted.").foregroundStyle(.secondary) }
            if steps.isEmpty { Text("No snapshots are included.").foregroundStyle(.secondary) }
            ScrollView { stepRows(steps) }
            HStack {
                Button("Edit selection") { state.dropPlan() }
                Spacer()
                Button("Start investigation") { model.run { try await state.start(model) } }
                    .buttonStyle(.borderedProminent)
            }
        }
    }
    private var progress: some View {
        VStack(alignment:.leading,spacing:12) {
            HStack {
                if state.status == "running" && !state.pollingPaused { ProgressView().controlSize(.small) }
                Text(state.status.isEmpty ? "Check investigation status" : state.status.capitalized).font(.headline)
                Spacer()
                if !state.result.isEmpty { Text("\(state.result.int("calls")) reads").foregroundStyle(.secondary) }
            }
            ScrollView {
                VStack(alignment:.leading,spacing:12) {
                    stepRows(state.result.rows("steps"))
                    gaps(state.result)
                }
            }
            HStack {
                if state.documentNeedsCheck {
                    Text("Check Documents for the proposal before creating another copy.").foregroundStyle(.orange)
                    Button("Open Documents") {
                        model.run {
                            try await model.loadDocuments()
                            model.taskTab = "documents"
                            dismiss()
                        }
                    }
                } else if state.finished {
                    Button("New plan") { state.reset() }
                } else if state.pollingPaused {
                    Button("Check status") { model.run { try await state.progress(model,id:state.investigationID) } }
                } else if state.status == "running" {
                    Button("Cancel investigation",role:.destructive) { model.run { try await state.cancel(model) } }
                }
                Spacer()
                if !state.savedID.isEmpty {
                    Button("Open saved proposal") {
                        model.run { try await state.openDocument(model); dismiss() }
                    }.buttonStyle(.borderedProminent)
                } else if state.hasEvidence && !state.documentNeedsCheck {
                    Button("Review proposal") { model.run { try await state.inspect(model) } }
                        .buttonStyle(.borderedProminent)
                }
            }
        }
    }
    private var reviewCard: some View {
        let citations = state.card.rows("citations")
        let reviewed = state.card.rows("reviewed")
        return VStack(alignment:.leading,spacing:12) {
            Text(state.card.str("title")).font(.headline)
            if !state.card.str("summary").isEmpty { Text(state.card.str("summary")).foregroundStyle(.secondary) }
            TimelineView(.periodic(from:.now,by:15)) { tick in
                let preferences = files.presentation.current(model)
                let saved = preferences?.savedStyle(at:tick.date)
                let current = PersonalPresentationScope(model) == nil ? nil : state.evidencePresentation
                let detail = current ?? saved ?? .expanded
                ScrollView {
                    VStack(alignment:.leading,spacing:14) {
                        Text(verbatim:state.card.str("text")).textSelection(.enabled)
                        gaps(state.card)
                        if !citations.isEmpty {
                            Text("Citations").font(.headline)
                            if let preferences { evidenceChoices(preferences,detail:detail,saved:saved) }
                            ForEach(Array(citations.enumerated()),id:\.offset) { index,citation in
                                citationRow(citation,index:index,reviewed:reviewed,detail:detail)
                            }
                        }
                    }.frame(maxWidth:.infinity,alignment:.leading)
                }
            }
            HStack {
                Spacer()
                Button("Create private document") {
                    model.run { try await state.createDocument(model); dismiss() }
                }.buttonStyle(.borderedProminent)
            }
        }
    }
    private func evidenceChoices(_ preferences:PersonalPresentationSnapshot,detail:EvidencePresentation,
                                 saved:EvidencePresentation?) -> some View {
        VStack(alignment:.leading,spacing:7) {
            HStack {
                ForEach(EvidencePresentation.allCases) { style in
                    Button(style.title) {
                        state.evidencePresentation = style
                        if preferences.learning { model.run { try await files.presentation.observe(style,model:model) } }
                    }.buttonStyle(.bordered)
                        .accessibilityAddTraits(detail == style ? .isSelected : [])
                        .disabled(state.evidencePresentation == style)
                }
                if state.evidencePresentation != nil {
                    Button("Use project detail") { state.evidencePresentation = nil }
                }
                Spacer()
                if let style = state.evidencePresentation, style != saved {
                    Button("Keep \(style.title.lowercased()) for this project") {
                        model.run {
                            try await files.presentation.keep(style,model:model,revision:preferences.revision)
                            if files.presentation.current(model)?.savedStyle() == style { state.evidencePresentation = nil }
                        }
                    }
                }
            }
            if state.evidencePresentation != nil {
                Text("This proposal only").font(.caption).foregroundStyle(.secondary)
            } else if saved != nil, let expiry = preferences.expiry {
                Text("Project preference · Expires \(expiry,style:.date)").font(.caption).foregroundStyle(.secondary)
            }
        }
    }
    private func citationRow(_ citation:Record,index:Int,reviewed:[Record],detail:EvidencePresentation) -> some View {
        HStack(alignment:.top) {
            VStack(alignment:.leading,spacing:4) {
                Text(verbatim:"[\(index+1)] \(citation.str("name")) · Revision \(citation.str("revision")) · Line \(citation.int("line"))")
                    .font(.caption.monospaced())
                if detail == .expanded {
                    Text(verbatim:citation.str("excerpt")).foregroundStyle(.secondary).textSelection(.enabled)
                }
            }
            Spacer()
            if let snapshot = reviewed.first(where:{
                $0.str("fileId") == citation.str("fileId") && $0.str("revision") == citation.str("revision")
            }) {
                Button("Go to line") {
                    model.run {
                        try await files.openCitation(model,reviewed:snapshot,line:citation.int("line"))
                        dismiss()
                    }
                }
            }
        }
    }
    private func stepRows(_ rows:[Record]) -> some View {
        VStack(alignment:.leading,spacing:10) {
            ForEach(Array(rows.enumerated()),id:\.offset) { index,step in
                let dependencies = (step["after"] as? [Int] ?? []).map { String($0+1) }.joined(separator:", ")
                VStack(alignment:.leading,spacing:5) {
                    HStack(alignment:.firstTextBaseline) {
                        Text(verbatim:step.str("name",step.str("source"))).fontWeight(.semibold)
                        Spacer()
                        Text(step.str("state","waiting").capitalized).font(.caption)
                    }
                    Text(verbatim:step.str("reason")).foregroundStyle(.secondary)
                    Text(verbatim:"Step \(index+1) · \(step.str("source")) · Revision \(step.str("revision"))")
                        .font(.caption.monospaced()).foregroundStyle(.secondary)
                    if !step.str("baseDigest").isEmpty {
                        Text(verbatim:step.str("baseDigest")).font(.caption.monospaced()).textSelection(.enabled)
                    }
                    if !dependencies.isEmpty {
                        Text("Waits for steps \(dependencies)").font(.caption).foregroundStyle(.secondary)
                    }
                }.padding(10).background(.quaternary.opacity(0.3),in:RoundedRectangle(cornerRadius:8))
            }
        }.frame(maxWidth:.infinity,alignment:.leading)
    }
    @ViewBuilder private func gaps(_ container:Record) -> some View {
        let gaps = container["gaps"] as? [String] ?? []
        if !gaps.isEmpty {
            VStack(alignment:.leading,spacing:7) {
                Label("Evidence gaps",systemImage:"exclamationmark.triangle").font(.headline)
                ForEach(Array(gaps.enumerated()),id:\.offset) { _, gap in Text(verbatim:gap) }
            }.foregroundStyle(.orange)
        }
    }
}
