import AppKit
import SwiftUI

private func sameBytes(_ first: String,_ second: String) -> Bool {
    first.utf8.elementsEqual(second.utf8)
}

struct SourceFileEntry: Identifiable {
    let id, name, kind, revision, draftRevision, baseDigest: String
    let hasDraft, changed, conflict: Bool
    var voiceBasis:[String] { [id, revision, draftRevision] }
    @MainActor func screenBasis(_ model:RigState) -> [String] {
        [model.context,model.source,model.work.str("workItemId"),model.work.str("taskId"),model.session] + voiceBasis
    }

    init?(_ row: Record) {
        id = row.str("fileId"); name = row.str("name"); kind = row.str("kind")
        revision = row.str("revision"); draftRevision = row.str("draftRevision"); baseDigest = row.str("baseDigest")
        guard ![id,name,kind,revision,draftRevision,baseDigest].contains("") else { return nil }
        hasDraft = row["hasDraft"] as? Bool == true
        changed = row["changed"] as? Bool == true
        conflict = row["conflict"] as? Bool == true
    }
}

struct SourceFileSnapshot {
    let entry: SourceFileEntry
    let text, base, originalBase: String
    init(_ row: Record) throws {
        guard let entry = SourceFileEntry(row), let text = row["text"] as? String,
              let base = row["base"] as? String, let originalBase = row["originalBase"] as? String else {
            throw BridgeError.failed
        }
        self.entry = entry; self.text = text; self.base = base; self.originalBase = originalBase
    }
}

struct SourceFileComparison {
    struct Checks {
        enum Status: String { case issues, clear, unavailable }

        let summary: String
        let issues: [String]
        let status: Status

        init?(_ row: Record) {
            let summary = row.str("summary")
            guard row.int("version") == 1, row["executed"] as? Bool == false, !summary.isEmpty,
                  let status = Status(rawValue: row.str("status")), let issues = row["issues"] as? [String] else { return nil }
            self.summary = summary
            self.issues = issues
            self.status = status
        }
    }

    let patch: String
    let checks: Checks?

    init?(_ row: Record) {
        guard let patch = row["diff"] as? String else { return nil }
        let compact = row.str("reviewDiff")
        self.patch = patch.isEmpty || compact.isEmpty ? patch : compact
        checks = Checks(row.obj("checks"))
    }
}

struct SourceStaticChecksView: View {
    let checks: SourceFileComparison.Checks

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Local static checks · Advisory").font(.caption.bold())
            Text(verbatim: checks.summary)
                .font(.callout).foregroundStyle(checks.status == .issues ? Color.orange : Color.secondary)
            if !checks.issues.isEmpty {
                DisclosureGroup("Check details") {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 4) {
                            ForEach(Array(checks.issues.enumerated()), id: \.offset) { _, issue in
                                Text(verbatim: issue).textSelection(.enabled)
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }.frame(maxHeight: 100)
                }.font(.callout)
            }
        }
    }
}

@MainActor @Observable
final class SourceFileState {
    private struct Cursor {
        let revision, draftRevision: String
        let range: NSRange
    }
    private struct Location {
        var tabs: [String] = []
        var selected = ""
        var ranges: [String:Cursor] = [:]
        var investigationID = ""
        var proposalDocumentID = ""
        var proposalDocumentNeedsCheck = false
    }
    private var history: [[String]:Location] = [:]
    private var scope: [String] = []
    private var location = Location()
    private(set) var entries: [SourceFileEntry] = []
    private(set) var file: SourceFileSnapshot?
    private(set) var newer: SourceFileSnapshot? {
        didSet { mergeReview = nil }
    }
    struct MergeReview {
        let text, patch: String?
        let reason: String
    }
    private(set) var mergeReview: MergeReview?
    private var comparisonTask = ""
    private var comparisonScope: [String] = []
    private(set) var comparison: SourceFileComparison?
    var diff: String? { comparison?.patch }
    private(set) var checking = false
    private(set) var needsRecheck = false
    let proposal = EngineeringProposalState()
    let presentation = PersonalPresentationState()
    var text = ""
    var selection: NSRange {
        get {
            guard let entry = file?.entry, let cursor = location.ranges[selected],
                  entry.id == selected, cursor.revision == entry.revision,
                  cursor.draftRevision == entry.draftRevision else { return NSRange(location:0,length:0) }
            return cursor.range
        }
        set {
            guard let entry = file?.entry, entry.id == selected else { return }
            location.ranges[selected] = Cursor(revision:entry.revision, draftRevision:entry.draftRevision, range:newValue)
        }
    }
    var tabs: [String] { location.tabs }
    var selected: String { location.selected }
    var dirty: Bool { file.map { !sameBytes(text,$0.text) } ?? false }
    var hasPendingChanges: Bool { dirty || needsRecheck }
    var screenBasis:[String] { scope + (file?.entry.voiceBasis ?? []) }

    func closeScope() {
        if !scope.isEmpty {
            if history.count >= 24 && history[scope] == nil { history.removeAll() }
            location.investigationID = proposal.investigationID
            location.proposalDocumentID = proposal.savedID
            location.proposalDocumentNeedsCheck = proposal.documentNeedsCheck
            history[scope] = location
            presentation.clear()
        }
        proposal.reset()
        scope = []
        location = Location()
        entries = []; file = nil; newer = nil; comparison = nil; text = ""
        needsRecheck = false; checking = false
    }
    func clear() {
        closeScope()
        presentation.clear()
        history.removeAll()
    }

    func load(_ model:RigState) async throws {
        let target = [model.context,model.source,model.work.str("workItemId"),model.work.str("taskId"),model.session]
        if scope != target {
            closeScope()
            scope = target
            location = history[target] ?? Location()
            proposal.restore(location.investigationID,documentID:location.proposalDocumentID,
                             needsCheck:location.proposalDocumentNeedsCheck)
        }
        guard !checking else { return }
        checking = true
        defer { if scope == target { checking = false } }
        let response = try await model.rpc("file.list",scoped:true)
        guard let rows = response["files"] as? [Record], !response.str("manifestDigest").isEmpty else {
            throw BridgeError.failed
        }
        let listed = rows.compactMap(SourceFileEntry.init)
        guard listed.count == rows.count else { throw BridgeError.failed }
        try Task.checkCancellation()
        guard scope == target else { return }
        entries = listed
        let ids = Set(listed.map(\.id))
        location.tabs = location.tabs.filter { ids.contains($0) }
        if !ids.contains(selected) {
            location.selected = ""
            file = nil; text = ""; newer = nil; comparison = nil
        }
        if !selected.isEmpty && !hasPendingChanges {
            let current = try await read(model,id:selected)
            guard scope == target, current.entry.id == selected, !hasPendingChanges else { return }
            admit(current,resetDiff:false)
        }
    }
    private func read(_ model:RigState,id:String) async throws -> SourceFileSnapshot {
        let snapshot = try SourceFileSnapshot(await model.rpc("file.open",["fileId":id],scoped:true))
        try Task.checkCancellation()
        guard snapshot.entry.id == id else { throw BridgeError.failed }
        return snapshot
    }
    private func admit(_ snapshot:SourceFileSnapshot,resetDiff:Bool = true) {
        let sameVersion = file.map { sameCodeBasis($0,snapshot) } ?? false
        location.selected = snapshot.entry.id
        if !tabs.contains(selected) { location.tabs.append(selected) }
        if let index = entries.firstIndex(where:{ $0.id == selected }) { entries[index] = snapshot.entry }
        file = snapshot; text = snapshot.text; newer = nil; needsRecheck = false
        if resetDiff || !sameVersion { comparison = nil }
    }
    func open(_ model:RigState,id:String) async throws {
        if id == selected && file != nil { return }
        try await flush(model)
        admit(try await read(model,id:id))
    }
    func close(_ model:RigState,id:String) async throws {
        if id == selected {
            try await flush(model)
            if let next = tabs.first(where:{ $0 != id }) { try await open(model,id:next) }
            else { location.selected = ""; file = nil; comparison = nil; text = "" }
        }
        location.tabs.removeAll { $0 == id }
        location.ranges.removeValue(forKey:id)
    }
    func add(_ model:RigState,name:String,kind:String,contents:String) async throws {
        try await flush(model)
        let receipt = try await model.rpc("file.import",["name":name,"kind":kind,"text":contents],scoped:true)
        try await load(model)
        try await open(model,id:receipt.str("fileId"))
    }
    func importFolder(_ model:RigState,fields:Record,contents:String) async throws {
        guard !hasPendingChanges, newer == nil else { throw unresolved }
        let at = scope
        let receipt = try await model.rpc("folder.import",fields,scoped:true)
        try await load(model)
        guard scope == at, !hasPendingChanges else { throw unresolved }
        let snapshot = try await read(model,id:receipt.str("fileId"))
        guard scope == at, !hasPendingChanges, snapshot.entry.revision == receipt.str("revision"),
              sameBytes(snapshot.base,contents) else { throw unresolved }
        admit(snapshot)
    }
    func currentSnapshot(_ model:RigState,id:String) async throws -> SourceFileSnapshot {
        let latest = try await read(model,id:id)
        guard selected == id, !hasPendingChanges else { throw unresolved }
        admit(latest)
        return latest
    }
    func openCitation(_ model:RigState, reviewed:Record, line:Int) async throws {
        try await flush(model)
        let file = try await read(model,id:reviewed.str("fileId"))
        let entry = file.entry
        guard line > 0, entry.revision == reviewed.str("revision"), entry.baseDigest == reviewed.str("baseDigest"),
              entry.draftRevision == reviewed.str("draftRevision"), !entry.conflict else {
            throw RequestError(code:"STALE_REVISION",reason:"This source changed after the review. Prepare a fresh investigation.")
        }
        var first = 0
        let bytes = Array(file.text.utf16)
        for _ in 1..<line {
            guard let newline = bytes[first...].firstIndex(of:10) else { throw BridgeError.failed }
            first = newline + 1
        }
        let end = bytes[first...].firstIndex(of:10) ?? bytes.count
        let trim = end > first && bytes[end-1] == 13 ? 1 : 0
        admit(file)
        selection = NSRange(location:first,length:end-first-trim)
    }
    func replace(_ model:RigState,base:SourceFileSnapshot,contents:String) async throws {
        let entry = base.entry
        guard selected == entry.id, !hasPendingChanges else { throw unresolved }
        let receipt = try await model.rpc("file.replace",["fileId":entry.id,"baseDigest":entry.baseDigest,
            "expectedRevision":entry.revision,"text":contents],scoped:true)
        let latest = try await currentSnapshot(model,id:entry.id)
        guard receipt.str("fileId") == entry.id, receipt.str("revision") == latest.entry.revision,
              sameBytes(latest.base,contents) else { throw unresolved }
    }
    func flush(_ model:RigState) async throws {
        guard !needsRecheck else { throw unresolved }
        guard dirty, let file else { return }
        guard newer == nil, !file.entry.conflict else {
            throw RequestError(code:"FILE_REVIEW",reason:"Review the changed source snapshot before saving or switching files.")
        }
        try await save(model,against:file,reviewed:false)
    }
    func review(_ model:RigState) async throws {
        guard let file else { return }
        let at = scope, taskRevision = model.taskRevision
        let current = try await read(model,id:file.entry.id)
        guard scope == at, selected == file.entry.id, model.taskRevision == taskRevision else { throw unresolved }
        comparison = nil
        comparisonTask = taskRevision
        comparisonScope = at
        newer = current
    }
    var canPreviewMerge: Bool {
        guard let current = newer, current.entry.conflict else { return false }
        return !dirty && sameBytes(text, current.text)
    }
    private func stillComparing(_ current:SourceFileSnapshot, _ model:RigState) -> Bool {
        let active = [model.context,model.source,model.work.str("workItemId"),model.work.str("taskId"),model.session]
        guard let latest = newer else { return false }
        return comparisonScope == scope && scope == active && model.taskRevision == comparisonTask &&
            selected == current.entry.id && latest.entry.voiceBasis == current.entry.voiceBasis &&
            latest.entry.baseDigest == current.entry.baseDigest
    }
    func previewMerge(_ model:RigState) async throws {
        guard let current = newer, stillComparing(current,model), canPreviewMerge else { throw unresolved }
        let entry = current.entry
        let result = try await model.rpc("file.diff",["fileId":entry.id],scoped:true)
        let preview = result.obj("rebasePreview")
        guard stillComparing(current,model), canPreviewMerge, result["conflict"] as? Bool == true,
              preview.int("version") == 1, preview.str("fileId") == entry.id,
              preview.str("baseDigest") == entry.baseDigest, preview.str("revision") == entry.revision,
              preview.str("draftRevision") == entry.draftRevision else { throw unresolved }
        let reason = preview.str("reason")
        switch preview.str("status") {
        case "conflict", "unavailable":
            mergeReview = MergeReview(text:nil,patch:nil,reason:reason)
        case "ready":
            guard let candidate = preview["text"] as? String, let patch = preview["diff"] as? String else { throw unresolved }
            mergeReview = MergeReview(text:candidate,patch:patch,reason:reason)
        default: throw unresolved
        }
    }
    func stageMerge(_ model:RigState) async throws {
        guard let current = newer, let candidate = mergeReview?.text,
              stillComparing(current,model), canPreviewMerge else { throw unresolved }
        let latest = try await read(model,id:current.entry.id)
        guard stillComparing(current,model), canPreviewMerge, latest.entry.conflict,
              latest.entry.voiceBasis == current.entry.voiceBasis, latest.entry.baseDigest == current.entry.baseDigest,
              sameBytes(latest.text,current.text) else { throw unresolved }
        text = candidate
        selection = NSRange(location:0,length:0)
        mergeReview = nil
    }
    func keepSaved() {
        if let latest = newer { admit(latest) }
    }
    func saveReviewed(_ model:RigState) async throws {
        guard let baseline = newer, stillComparing(baseline,model) else { throw unresolved }
        try await save(model,against:baseline,reviewed:true)
    }
    private var unresolved: RequestError {
        RequestError(code:"FILE_REVIEW",reason:"Check the saved version before submitting another change.")
    }
    private func mutationFields(_ entry:SourceFileEntry) -> Record {
        ["fileId":entry.id,"baseDigest":entry.baseDigest,"expectedRevision":entry.draftRevision]
    }
    private func save(_ model:RigState,against baseline:SourceFileSnapshot,reviewed:Bool) async throws {
        let entry = baseline.entry
        let submitted = text, savedScope = scope
        var request = mutationFields(entry).plus(["expectedTaskRevision":model.taskRevision,"text":submitted])
        if reviewed && entry.conflict { request["rebase"] = true }
        do {
            let receipt = try await model.rpc("file.saveDraft",request,scoped:true)
            let current = try await read(model,id:entry.id)
            guard receipt.str("fileId") == entry.id, current.entry.draftRevision == receipt.str("revision"),
                  current.entry.baseDigest == entry.baseDigest, sameBytes(current.text,submitted) else {
                throw unresolved
            }
            guard scope == savedScope, selected == entry.id else { return }
            let pending = text, cursor = selection
            admit(current)
            if !sameBytes(pending,submitted) { text = pending }
            selection = cursor
        } catch {
            guard scope == savedScope, selected == entry.id else { throw error }
            let code = (error as? RequestError)?.code
            if !(error is CancellationError) && code != "INVALID_REQUEST" && code != "LIMIT_EXCEEDED" {
                needsRecheck = true
                newer = nil
            }
            throw error
        }
    }
    func discard(_ model:RigState) async throws {
        guard let file, !needsRecheck else { throw unresolved }
        if !file.entry.hasDraft { admit(file); return }
        do {
            try await model.rpc("file.discardDraft",mutationFields(file.entry),scoped:true)
            admit(try await read(model,id:file.entry.id))
        } catch {
            if !(error is CancellationError) { needsRecheck = true; newer = nil }
            throw error
        }
    }
    // A voice request can originate on a different tab. Stage the complete
    // read before changing the selection, including its reviewed comparison.
    func voiceOpen(_ model:RigState, id:String, comparison:Bool, revision:String, draftRevision:String, admit check:() throws -> Void) async throws {
        let target = [model.context,model.source,model.work.str("workItemId"),model.work.str("taskId"),model.session]
        guard !checking, !hasPendingChanges else { throw unresolved }
        let listing = try await model.rpc("file.list",scoped:true)
        let rows = listing.rows("files"), listed = rows.compactMap(SourceFileEntry.init)
        let manifest = listing.str("manifestDigest")
        guard !manifest.isEmpty, rows.count == listed.count, let item = listed.first(where: { $0.id == id }) else { throw unresolved }
        let snapshot = try await read(model,id:id)
        guard !snapshot.entry.conflict, snapshot.entry.revision == item.revision, snapshot.entry.draftRevision == item.draftRevision,
              revision == item.revision, draftRevision == item.draftRevision else { throw unresolved }
        var inspected: SourceFileComparison?
        if comparison {
            let response = try await model.rpc("file.diff",["fileId":id],scoped:true)
            guard response.str("manifestDigest") == manifest, let result = SourceFileComparison(response) else { throw unresolved }
            inspected = result
        }
        try check()
        guard !checking, !hasPendingChanges else { throw unresolved }
        if scope != target {
            closeScope()
            scope = target
            location = history[target] ?? Location()
            proposal.restore(location.investigationID, documentID:location.proposalDocumentID,
                             needsCheck:location.proposalDocumentNeedsCheck)
        }
        entries = listed
        location.tabs = location.tabs.filter { tab in listed.contains { $0.id == tab } }
        admit(snapshot)
        self.comparison = inspected
    }

    func showDiff(_ model:RigState) async throws {
        try await flush(model)
        guard let baseline = file else { return }
        let item = baseline.entry
        let listing = try await model.rpc("file.list",scoped:true)
        guard let listed = listing.rows("files").first(where:{ $0.str("fileId") == item.id }),
              listed.str("revision") == item.revision, listed.str("draftRevision") == item.draftRevision,
              listed.str("baseDigest") == item.baseDigest, !listing.str("manifestDigest").isEmpty else { throw unresolved }
        let response = try await model.rpc("file.diff",["fileId":item.id],scoped:true)
        guard let live = file?.entry, selected == item.id, live.revision == item.revision,
              live.draftRevision == item.draftRevision, !hasPendingChanges, newer == nil,
              response.str("manifestDigest") == listing.str("manifestDigest"),
              let result = SourceFileComparison(response) else { throw unresolved }
        comparison = result
    }
    func edit() { comparison = nil }

    func matchesCodeBasis(_ baseline: SourceFileSnapshot) -> Bool {
        guard let file, selected == baseline.entry.id, !hasPendingChanges, !checking, newer == nil, diff == nil else { return false }
        return sameCodeBasis(file, baseline) && sameBytes(text, baseline.text)
    }

    func verifyCodeBasis(_ model: RigState, _ baseline: SourceFileSnapshot) async throws {
        let current = try await read(model, id: baseline.entry.id)
        guard matchesCodeBasis(baseline), sameCodeBasis(current, baseline) else {
            throw RequestError(code:"STALE_REVISION",reason:"The file or saved draft changed. Review the current editor before trying again.")
        }
    }

    func applyCodeDraft(_ candidate: String, baseline: SourceFileSnapshot) -> Bool {
        guard matchesCodeBasis(baseline) else { return false }
        text = candidate
        selection = NSRange(location: 0, length: 0)
        return true
    }

    private func sameCodeBasis(_ left: SourceFileSnapshot, _ right: SourceFileSnapshot) -> Bool {
        let current = left.entry, original = right.entry
        return !current.conflict && current.id == original.id && current.kind == original.kind &&
            current.revision == original.revision && current.baseDigest == original.baseDigest &&
            current.draftRevision == original.draftRevision && sameBytes(left.text, right.text)
    }
}

private struct SourceTreeNode: Identifiable {
    let id, title: String
    let entry: SourceFileEntry?
    var children: [SourceTreeNode]?

    static func tree(_ files:[SourceFileEntry],prefix:String = "") -> [Self] {
        let groups = Dictionary(grouping:files) { file in
            file.name.dropFirst(prefix.count).split(separator:"/",maxSplits:1).first.map(String.init) ?? file.name
        }
        return groups.keys.sorted().compactMap { title in
            guard let group = groups[title], let first = group.first else { return nil }
            let id = prefix + title
            if first.name == id { return Self(id:id,title:title,entry:first,children:nil) }
            return Self(id:id,title:title,entry:nil,children:tree(group,prefix:id + "/"))
        }
    }
}

struct SourceFilesView: View {
    let model: RigState
    @Bindable var state: SourceFileState
    @Environment(\.voiceScreen) private var voiceScreen
    @State private var search = ""
    @State private var importing = false
    @State private var discard = false
    @State private var showChanged = false
    @State private var replacing = false
    @State private var planning = false
    @State private var personal = false
    @State private var browsing = false
    @State private var codeDraft: CodeDraftBasis?

    private var canBrowse: Bool {
        guard model.capabilities.contains("folder.v1"),
              let project = model.projects.first(where:{ $0.str("id") == model.source }) else { return false }
        return project.str("authority") == "local" && project["available"] as? Bool == true &&
            project["lab"] as? Bool != true && project["detached"] as? Bool != true
    }

    var body: some View {
        VStack(alignment:.leading,spacing:10) {
            HStack {
                Label("Files",systemImage:"folder").font(.headline)
                Spacer()
                if PersonalPresentationScope(model) != nil {
                    Button("Personal preferences",systemImage:"slider.horizontal.3") { personal = true }
                        .labelStyle(.iconOnly).help("Personal preferences")
                }
                if model.capabilities.contains("adaptiveAssistant.v1") {
                    Button(state.proposal.investigationID.isEmpty ? "Plan investigation" : "Investigation",
                           systemImage:"sparkles") { planning = true }
                        .guideControl(model.isIncident ? .investigate : nil,model:model,activate:{
                            guard !model.busy, !state.hasPendingChanges, !planning else { return false }
                            planning = true
                            return true
                        },verify:{ planning })
                }
                Button("Refresh snapshots",systemImage:"arrow.clockwise") {
                    model.run { try await state.flush(model); try await state.load(model) }
                }.labelStyle(.iconOnly).help("Refresh snapshots")
                if canBrowse {
                    Button("Browse folder",systemImage:"folder") { browsing = true }
                        .disabled(state.hasPendingChanges || state.newer != nil || model.runningAction)
                }
                Button("Import snapshot",systemImage:"plus") { importing = true }
            }
            if let settings = state.presentation.current(model), !settings.reminder.isEmpty {
                Button { personal = true } label: {
                    Label(settings.reminder,systemImage:"bell")
                }.buttonStyle(.plain).foregroundStyle(.tint)
            }
            HSplitView {
                sidebar.frame(minWidth:163,idealWidth:200,maxWidth:280,maxHeight:.infinity)
                editor.frame(minWidth:250,maxWidth:.infinity,maxHeight:.infinity)
            }.frame(height:415)
        }
        .disabled(state.checking)
        .task(id:model.session) {
            do { try await state.load(model) }
            catch { if !Task.isCancelled { model.handle(error) } }
        }
        .task(id:state.presentation.preferenceRequest(model)) {
            guard let request = state.presentation.preferenceRequest(model) else {
                state.presentation.clear()
                return
            }
            while !Task.isCancelled && state.presentation.preferenceRequest(model) == request {
                await state.presentation.refresh(model)
                do { try await Task.sleep(for:.seconds(45)) } catch { return }
            }
        }
        .sheet(isPresented:$importing) {
            ImportSourceFile(model:model,state:state,dismiss:{ importing = false })
        }
        .sheet(isPresented:$browsing) {
            FolderSourceView(model:model,files:state,close:{ browsing = false })
        }
        .sheet(item: $codeDraft) { basis in
            SourceCodeDraftView(model: model, state: state, basis: basis)
        }
        .sheet(isPresented:$replacing) {
            if let file = state.file {
                ReplaceSourceFile(model:model,state:state,baseline:file,dismiss:{ replacing = false })
            }
        }
        .sheet(isPresented:$planning) {
            EngineeringProposalView(model:model,files:state,state:state.proposal,dismiss:{ planning = false })
        }
        .sheet(isPresented:$personal) {
            if PersonalPresentationScope(model) != nil {
                PersonalPresentationView(model:model,state:state.presentation,close:{ personal = false })
            }
        }
        .confirmationDialog("Discard your private file draft?",isPresented:$discard,titleVisibility:.visible) {
            Button("Discard draft",role:.destructive) { model.run { try await state.discard(model) } }
        }
    }
    private var sidebar: some View {
        let visible = state.entries.filter {
            (!showChanged || $0.hasDraft) && (search.isEmpty || $0.name.localizedCaseInsensitiveContains(search))
        }
        return VStack(alignment:.leading,spacing:8) {
            TextField("Find a file",text:$search)
            Toggle("Drafts only",isOn:$showChanged).toggleStyle(.checkbox)
            if visible.isEmpty {
                Text(state.entries.isEmpty ? "Import an explicit text snapshot to begin." : "No files match this filter.")
                    .foregroundStyle(.secondary)
            } else {
                ScrollView {
                    OutlineGroup(SourceTreeNode.tree(visible),children:\.children) { node in
                        if let entry = node.entry {
                            Button { model.run { try await state.open(model,id:entry.id) } } label: {
                                Label(node.title,systemImage:entry.conflict ? "exclamationmark.triangle" : entry.hasDraft ? "doc.badge.pencil" : "doc.text")
                                    .lineLimit(1).truncationMode(.middle)
                                    .foregroundStyle(state.selected == entry.id ? Color.accentColor : Color.primary)
                            }.buttonStyle(.plain).help(entry.name)
                                .accessibilityAddTraits(state.selected == entry.id ? .isSelected : [])
                        } else { Label(node.title,systemImage:"folder").lineLimit(1) }
                    }
                }
            }
            Spacer(minLength:0)
        }.padding(.trailing,10)
    }
    @ViewBuilder private var editor: some View {
        if let file = state.file {
            VStack(alignment:.leading,spacing:8) {
                ScrollView(.horizontal) {
                    HStack(spacing:11) {
                        ForEach(state.tabs,id:\.self) { id in
                            if let entry = state.entries.first(where:{ $0.id == id }) {
                                HStack(spacing:5) {
                                    Button(entry.name.split(separator:"/").last.map(String.init) ?? entry.name) {
                                        model.run { try await state.open(model,id:id) }
                                    }.buttonStyle(.plain).fontWeight(id == state.selected ? .semibold : .regular)
                                        .help(entry.name).accessibilityAddTraits(id == state.selected ? .isSelected : [])
                                    Button("Close \(entry.name)",systemImage:"xmark") {
                                        model.run { try await state.close(model,id:id) }
                                    }.labelStyle(.iconOnly).buttonStyle(.plain)
                                }.padding(5)
                            }
                        }
                    }
                }.fixedSize(horizontal:false,vertical:true)
                HStack {
                    Text(file.entry.name).font(.caption.monospaced()).textSelection(.enabled)
                    Spacer()
                    if let basis = CodeDraftBasis(model: model, state: state) {
                        Button("Draft with AI", systemImage: "sparkles") { codeDraft = basis }
                            .disabled(model.runningAction)
                    }
                    Button("Replace snapshot",systemImage:"arrow.trianglehead.clockwise") { replacing = true }
                        .disabled(state.hasPendingChanges || state.newer != nil)
                }
                if let latest = state.newer {
                    comparison(file,latest)
                } else if let compared = state.comparison {
                    if let checks = compared.checks { SourceStaticChecksView(checks: checks) }
                    ScrollView([.horizontal,.vertical]) {
                        Text(verbatim:compared.patch.isEmpty ? "No saved changes." : compared.patch)
                            .font(.system(.body,design:.monospaced)).textSelection(.enabled)
                            .voiceControl(.sourceDiff,basis:state.screenBasis)
                            .frame(maxWidth:.infinity,alignment:.leading).padding(10)
                    }
                        .simultaneousGesture(TapGesture().onEnded { voiceScreen?.remember("sourceDiff",model:model) })
                } else {
                    PlainSourceEditor(text:Binding(get:{state.text},set:{ value in
                        if state.file?.entry.voiceBasis == file.entry.voiceBasis { state.text = value }
                    }),selection:Binding(get:{state.selection},set:{ value in
                        if state.file?.entry.voiceBasis == file.entry.voiceBasis { state.selection = value }
                    }),label:file.entry.name,screenBasis:state.screenBasis,
                                      onFocus:{ voiceScreen?.remember("sourceEditor",model:model) })
                        .id(file.entry.id).frame(minHeight:110)
                }
                if state.needsRecheck || file.entry.conflict {
                    Button(state.needsRecheck ? "Check saved version" : "Review changed base") {
                        model.run { try await state.review(model) }
                    }.foregroundStyle(.orange)
                }
                controls(file)
            }.padding(.leading,10)
        } else {
            ContentUnavailableView("Select a file snapshot",systemImage:"doc.text")
        }
    }
    private func comparison(_ file:SourceFileSnapshot,_ latest:SourceFileSnapshot) -> some View {
        ScrollView {
            VStack(alignment:.leading,spacing:10) {
                Text("Review current snapshot and private draft").font(.headline)
                DisclosureGroup("Original base") { comparedText(file.originalBase) }
                DisclosureGroup("Current base · revision \(latest.entry.revision)") { comparedText(latest.base) }
                if latest.entry.hasDraft {
                    DisclosureGroup("Current saved draft · revision \(latest.entry.draftRevision)") { comparedText(latest.text) }
                }
                if state.canPreviewMerge {
                    if let review = state.mergeReview {
                        Text(verbatim:review.reason).font(.callout)
                        if let patch = review.patch {
                            DisclosureGroup("Changes against current base") { comparedText(patch) }
                            Button("Use combined draft") { model.run { try await state.stageMerge(model) } }
                        }
                    } else {
                        Button("Preview combined changes") { model.run { try await state.previewMerge(model) } }
                    }
                }
                Text("Your wording").font(.caption.bold())
                PlainSourceEditor(text:$state.text,selection:$state.selection,label:"Your wording").frame(height:125)
                HStack {
                    Button("Use saved version"){ state.keepSaved() }
                    Button("Save reviewed draft") { model.run { try await state.saveReviewed(model) } }
                        .buttonStyle(.borderedProminent)
                }
            }.padding(8)
        }
    }
    private func comparedText(_ text:String) -> some View {
        Text(verbatim:text.isEmpty ? "(empty)" : text)
            .font(.system(.caption,design:.monospaced)).textSelection(.enabled)
            .frame(maxWidth:.infinity,alignment:.leading)
    }
    private func controls(_ file:SourceFileSnapshot) -> some View {
        ViewThatFits(in:.horizontal) {
            HStack { status(file); Spacer(); buttons(file) }
            VStack(alignment:.leading,spacing:6) { status(file); HStack { buttons(file) } }
        }
    }
    private func status(_ file:SourceFileSnapshot) -> some View {
        let stateLabel = state.dirty ? "Unsaved changes" : file.entry.hasDraft ? "Draft saved locally" : "Snapshot"
        let selection = state.selection
        let data = state.text as NSString
        let start = min(data.length,selection.location)
        let end = start + min(data.length - start,selection.length)
        let countLines = { (offset: Int) in
            data.substring(to:offset).unicodeScalars.reduce(1) { $1 == "\n" ? $0 + 1 : $0 }
        }
        let selectionStatus = start < end ? " · Lines \(countLines(start))–\(countLines(max(start,end-1))) selected" : ""
        return Text(stateLabel + " · " + file.entry.kind + selectionStatus).font(.caption).foregroundStyle(.secondary)
    }
    @ViewBuilder private func buttons(_ file:SourceFileSnapshot) -> some View {
        Button("Discard",role:.destructive) { discard = true }
            .disabled((!state.dirty && !file.entry.hasDraft) || state.needsRecheck)
        Button(state.diff == nil ? "Diff" : "Edit") {
            if state.diff != nil { state.edit() }
            else { model.run { try await state.showDiff(model) } }
        }.disabled(state.needsRecheck || state.newer != nil)
        Button("Save draft") { model.run { try await state.flush(model) } }
            .keyboardShortcut("s").buttonStyle(.borderedProminent)
            .disabled(!state.dirty || state.needsRecheck || file.entry.conflict || state.newer != nil)
    }
}

private struct ReplaceSourceFile: View {
    let model: RigState
    let state: SourceFileState
    @State var baseline: SourceFileSnapshot
    let dismiss: () -> Void
    @State private var text = ""
    @State private var selection = NSRange(location:0,length:0)
    @State private var checkRequired = false
    @State private var allowEmpty = false

    var body: some View {
        VStack(alignment:.leading,spacing:12) {
            Text("Replace snapshot").font(.title2.bold())
            Text(verbatim:"\(baseline.entry.name) · Revision \(baseline.entry.revision)")
                .font(.caption.monospaced()).textSelection(.enabled)
            Text("This updates the project’s imported base. Existing private drafts may need to be reconciled.")
                .foregroundStyle(.secondary)
            DisclosureGroup("Inspect current base") {
                ScrollView {
                    Text(verbatim:baseline.base.isEmpty ? "(empty)" : baseline.base)
                        .font(.system(.caption,design:.monospaced)).textSelection(.enabled)
                        .frame(maxWidth:.infinity,alignment:.leading)
                }.frame(maxHeight:160)
            }
            Text("Replacement text").font(.headline)
            PlainSourceEditor(text:$text,selection:$selection,label:"Paste replacement snapshot").frame(height:220)
            if text.isEmpty {
                Toggle("Use an empty snapshot",isOn:$allowEmpty).toggleStyle(.checkbox)
            }
            if !model.notice.isEmpty { Text(model.notice).foregroundStyle(.orange) }
            HStack {
                Button("Cancel",role:.cancel,action:dismiss)
                Spacer()
                if checkRequired {
                    Button("Check current snapshot") {
                        model.run {
                            baseline = try await state.currentSnapshot(model,id:baseline.entry.id)
                            checkRequired = false
                            if sameBytes(baseline.base,text) { dismiss() }
                        }
                    }.buttonStyle(.borderedProminent)
                } else {
                    Button("Replace snapshot") {
                        model.run {
                            do {
                                try await state.replace(model,base:baseline,contents:text)
                                dismiss()
                            } catch {
                                let code = (error as? RequestError)?.code
                                checkRequired = code != "INVALID_REQUEST" && code != "LIMIT_EXCEEDED"
                                throw error
                            }
                        }
                    }.buttonStyle(.borderedProminent)
                        .disabled((text.isEmpty && !allowEmpty) || sameBytes(text,baseline.base))
                }
            }
        }.padding(24).frame(width:595).disabled(model.runningAction).interactiveDismissDisabled(model.runningAction)
    }
}

private struct ImportSourceFile: View {
    let model: RigState
    let state: SourceFileState
    let dismiss: () -> Void
    @State private var name = ""
    @State private var kind = "source"
    @State private var text = ""
    @State private var selection = NSRange(location:0,length:0)
    private let kinds = ["source","test","contract","ticket","ci","release","metrics","logs","pager","directory","decision"]

    var body: some View {
        VStack(alignment:.leading,spacing:12) {
            Text("Import a text snapshot").font(.title2.bold())
            TextField("Relative name, for example Sources/Delivery.swift",text:$name)
            Picker("Kind",selection:$kind) { ForEach(kinds,id:\.self) { Text($0.capitalized).tag($0) } }
            PlainSourceEditor(text:$text,selection:$selection,label:"Paste snapshot text").frame(height:260)
            if !model.notice.isEmpty { Text(model.notice).foregroundStyle(.orange) }
            HStack {
                Button("Cancel",role:.cancel,action:dismiss)
                Spacer()
                Button("Import snapshot") {
                    model.run { try await state.add(model,name:name,kind:kind,contents:text); dismiss() }
                }.buttonStyle(.borderedProminent).disabled(name.isEmpty)
            }
        }.padding(24).frame(width:595).disabled(model.runningAction).interactiveDismissDisabled(model.runningAction)
    }
}

/// AppKit holds the editor's text and ranges directly. Swift String equality
/// can fold canonically equivalent Unicode, so draft comparisons use UTF-8.
private struct PlainSourceEditor: NSViewRepresentable {
    @Environment(\.voiceScreen) private var voiceScreen
    @Binding var text: String
    @Binding var selection: NSRange
    let label: String
    var screenBasis:[String]? = nil
    var onFocus: (() -> Void)? = nil

    final class Editor: NSTextView {
        var onFocus:(() -> Void)?
        override func becomeFirstResponder() -> Bool {
            let accepted = super.becomeFirstResponder()
            if accepted { onFocus?() }
            return accepted
        }
        override func paste(_ sender:Any?) {
            guard let value = NSPasteboard.general.string(forType:.string) else { return }
            insertText(value,replacementRange:selectedRange())
        }
    }
    @MainActor final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: PlainSourceEditor
        var updating = false
        init(_ parent:PlainSourceEditor) { self.parent = parent }
        func textDidChange(_ notification:Notification) {
            guard !updating, let editor = notification.object as? Editor else { return }
            parent.text = editor.string
        }
        func textViewDidChangeSelection(_ notification:Notification) {
            guard !updating, let editor = notification.object as? Editor else { return }
            parent.selection = editor.selectedRange()
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeNSView(context:Context) -> VoiceSourceViewport {
        let scroll = VoiceSourceViewport()
        scroll.borderType = .bezelBorder
        scroll.hasVerticalScroller = true
        let editor = Editor(frame:scroll.contentView.bounds)
        editor.isRichText = false
        editor.importsGraphics = false
        editor.allowsUndo = true
        editor.isAutomaticQuoteSubstitutionEnabled = false
        editor.isAutomaticDashSubstitutionEnabled = false
        editor.isAutomaticTextReplacementEnabled = false
        editor.isAutomaticSpellingCorrectionEnabled = false
        editor.isAutomaticLinkDetectionEnabled = false
        editor.font = .monospacedSystemFont(ofSize:13,weight:.regular)
        editor.textContainerInset = NSSize(width:8,height:8)
        editor.autoresizingMask = [.width]
        editor.isVerticallyResizable = true
        editor.textContainer?.widthTracksTextView = true
        scroll.documentView = editor
        editor.delegate = context.coordinator
        return scroll
    }
    func updateNSView(_ scroll:VoiceSourceViewport,context:Context) {
        guard let editor = scroll.documentView as? Editor else { return }
        context.coordinator.parent = self
        editor.onFocus = onFocus
        editor.identifier = onFocus == nil ? nil : NSUserInterfaceItemIdentifier("rig.localSourceEditor")
        editor.setAccessibilityLabel(label)
        defer { scroll.bind(screenBasis == nil ? nil : voiceScreen,basis:screenBasis ?? []) }
        guard !sameBytes(editor.string,text) || editor.selectedRange() != selection else { return }
        context.coordinator.updating = true
        defer { context.coordinator.updating = false }
        if !sameBytes(editor.string,text) { editor.string = text }
        let length = text.utf16.count
        let start = min(length,selection.location)
        editor.setSelectedRange(NSRange(location:start,length:min(selection.length,length-start)))
        if selection.length > 0 { editor.scrollRangeToVisible(editor.selectedRange()) }
    }
    static func dismantleNSView(_ scroll:VoiceSourceViewport,coordinator:Coordinator) {
        scroll.bind(nil,basis:[])
    }
}
