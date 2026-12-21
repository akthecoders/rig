import SwiftUI

struct ImportedTableLookupView: View {
    private typealias Lookup = ImportedTableLookup
    private typealias Step = ImportedTableStep

    private struct Version: Decodable, Equatable {
        let revision, name: String
        let steps: [Step]
    }
    private struct Saved: Decodable, Equatable, Identifiable {
        let templateId, revision, name: String
        let steps: [Step]
        let history: [Version]
        var id: String { templateId }
        var version: Version { Version(revision:revision,name:name,steps:steps) }
    }
    private struct Draft {
        var name = "", first = "", second = "", key = "", value = ""
    }
    private struct Review: Equatable {
        let original: Saved?
        let name: String
        let lookup: Lookup
        let row: Int
        var key: String { lookup.keys[row] }
    }

    let model: RigState
    let taskRevision: String
    let pages: [WebGuideImportedPage]
    let origins: ImportedLessonPlan.Origins
    let current: @MainActor () -> Bool
    let verify: @MainActor () async throws -> Void
    let close: @MainActor () -> Void

    @State private var saved: [Saved] = []
    @State private var loaded = false
    @State private var selected = ""
    @State private var editing = false
    @State private var removing = false
    @State private var draft = Draft()
    @State private var row = -1
    @State private var review: Review?
    @State private var result: [String]?
    @State private var message = ""
    @State private var pending: Task<Void,Never>?

    private var sources: [Lookup.Source] { Lookup.sources(pages) }
    private var original: Saved? { saved.first { $0.id == selected } }
    private var first: Lookup.Source? { sources.first { $0.id == draft.first } }
    private var alternatives: [Lookup.Source] { sources.filter { $0.pageId != first?.pageId } }

    private var steps: [Step] {
        guard editing else { return original?.steps ?? [] }
        guard let first, !draft.key.isEmpty, !draft.value.isEmpty else { return [] }
        let single = first.step(key:draft.key,value:draft.value)
        if draft.second.isEmpty { return [single] }
        guard let second = alternatives.first(where:{ $0.id == draft.second }) else { return [] }
        return [single,second.step(key:draft.key,value:draft.value)]
    }

    private var candidate: Review? {
        guard loaded, !removing, let lookup = try? Lookup(steps:steps,pages:pages), lookup.keys.indices.contains(row) else { return nil }
        if editing {
            guard (1...80).contains(draft.name.utf16.count), ImportedTable.label(draft.name) == draft.name,
                  draft.name.range(of:#"^[\p{L}\p{N}][\p{L}\p{N}\p{M} _.-]*$"#,options:.regularExpression) != nil,
                  original?.steps != steps || original?.name != draft.name else { return nil }
            return Review(original:original,name:draft.name,lookup:lookup,row:row)
        }
        guard let original else { return nil }
        return Review(original:original,name:original.name,lookup:lookup,row:row)
    }

    var body: some View {
        VStack(alignment:.leading,spacing:10) {
            HStack {
                Label("Table lookups",systemImage:"tablecells").font(.headline)
                if pending != nil { ProgressView().controlSize(.small) }
                Spacer()
                if !editing && !removing {
                    Button("Reload lookups") { reload() }.disabled(pending != nil)
                }
                Button("Back to pages",action:close).accessibilityIdentifier("rig.imported.table.close")
            }
            Text("Read one row by an exact key or compare its value across two imported pages. These are offline copies. No site will be contacted.")
                .font(.callout).foregroundStyle(.secondary)
            ScrollView {
                VStack(alignment:.leading,spacing:12) {
                    if loaded {
                        if !editing && !removing { library }
                        if let original { savedDetails(original) }
                        if removing, let original { deletion(original) }
                        else {
                            if editing { editor }
                            if editing || original != nil { preview }
                        }
                    }
                }.padding(4).frame(maxWidth:.infinity,alignment:.leading)
            }.disabled(pending != nil)
            if !message.isEmpty {
                Text(verbatim:message).font(.callout).accessibilityAddTraits(.updatesFrequently)
            }
        }
        .onAppear { reload() }
        .onDisappear { pending?.cancel(); pending = nil; reset(); saved = []; loaded = false }
    }

    @ViewBuilder private var library: some View {
        if !saved.isEmpty {
            Picker("Saved lookup",selection:Binding(get:{ selected },set:{ id in
                guard pending == nil else { return }
                reset(id)
            })) {
                Text("Choose a procedure").tag("")
                ForEach(saved) { item in
                    Text(verbatim:"\(item.name) · v\(item.revision) · \(item.id.prefix(8))").tag(item.id)
                }
            }
        }
        HStack {
            Button("Teach a lookup…") { begin(nil) }
                .disabled(sources.isEmpty || saved.count >= 20).accessibilityIdentifier("rig.imported.table.teach")
            if let original {
                Button("Revise…") { begin(original) }
                    .disabled(sources.isEmpty || original.history.count >= 19).accessibilityIdentifier("rig.imported.table.revise")
                Button("Remove…") { invalidate(); removing = true }
            }
        }
        if sources.isEmpty {
            Text("No eligible tables. Import a page with a table ID or caption, distinct column headings and plain text cells. Use different page IDs to compare two copies.")
        }
        DisclosureGroup("Supported tables") {
            Text("Use up to eight named tables per page, 2–16 columns and 1–128 rows. Start with a single row of header cells. Hidden, merged, empty, nested or sensitive cells prevent lookup. Rig compares short labels after normalizing whitespace and preserves case.")
                .font(.callout).frame(maxWidth:.infinity,alignment:.leading)
        }
    }

    @ViewBuilder private func savedDetails(_ item:Saved) -> some View {
        Divider()
        Text(verbatim:"\(item.name) · version \(item.revision)").font(.headline)
        fingerprints(item.steps)
        if !item.history.isEmpty {
            DisclosureGroup("Prior revisions · \(item.history.count)") {
                ForEach(item.history,id:\.revision) { version in
                    Text(verbatim:"v\(version.revision) · \(version.name)").font(.callout.bold())
                    fingerprints(version.steps)
                }
            }
        }
    }

    private func fingerprints(_ steps:[Step]) -> some View {
        ForEach(steps.indices,id:\.self) { index in
            let step = steps[index]
            Text(verbatim:"\(index+1). Page \(step.pageId) · table \(step.tableDigest.prefix(10)) · key \(step.keyHeaderDigest.prefix(10)) → value \(step.valueHeaderDigest.prefix(10))")
                .font(.caption.monospaced()).foregroundStyle(.secondary)
        }
    }

    private func deletion(_ item:Saved) -> some View {
        VStack(alignment:.leading) {
            Text("Remove this lookup and all its prior revisions from the private task session?")
            HStack {
                Button("Remove private lookup",role:.destructive) { remove(item) }
                    .accessibilityIdentifier("rig.imported.table.remove")
                Button("Cancel") { reset(item.id) }
            }
        }
    }

    @ViewBuilder private var editor: some View {
        HStack {
            Text(original == nil ? "Teach a table lookup" : "Review a new revision").font(.headline)
            Spacer()
            Button("Cancel edit") { reset(selected) }
        }
        TextField("Neutral lookup name",text:field(\.name)).textFieldStyle(.roundedBorder).autocorrectionDisabled()
        Text("Use a nonsecret name of up to 80 letters, numbers, spaces, dots, underscores or hyphens. Never include a key or value.")
            .font(.caption).foregroundStyle(.secondary)
        Picker("First table",selection:field(\.first)) {
            Text("Choose a table").tag("")
            ForEach(sources) { Text(verbatim:$0.label).tag($0.id) }
        }
        if let first {
            Picker("Compare with",selection:field(\.second)) {
                if draft.second == "?" { Text("Choose again").tag("?") }
                Text("Single lookup").tag("")
                ForEach(alternatives) { Text(verbatim:$0.label).tag($0.id) }
            }
            Picker("Unique key column",selection:field(\.key)) {
                Text("Choose a key").tag("")
                ForEach(first.table.headers) { Text(verbatim:$0.label).tag($0.id) }
            }
            Picker("Value column",selection:field(\.value)) {
                Text("Choose a value").tag("")
                ForEach(first.table.headers) { Text(verbatim:$0.label).tag($0.id) }
            }
            if draft.second == "?" {
                Text("The previous comparison needs another table. Select it or explicitly change to a single lookup.")
            }
            if let original, original.steps == steps, original.name == draft.name {
                Text("Choose a change before reviewing a new revision.")
            }
        }
    }

    private func field(_ path:WritableKeyPath<Draft,String>) -> Binding<String> {
        Binding(get:{ draft[keyPath:path] },set:{ value in
            guard pending == nil, draft[keyPath:path] != value else { return }
            invalidate()
            draft[keyPath:path] = value
            if path == \Draft.first {
                draft.key = ""; draft.value = ""
                if !draft.second.isEmpty { draft.second = "?" }
            }
        })
    }

    private func begin(_ existing:Saved?) {
        guard current(), pending == nil, existing == nil || existing == original else { return }
        reset(existing?.id ?? "")
        editing = true
        guard let existing, let step = existing.steps.first else { return }
        draft.name = existing.name
        draft.second = existing.steps.count == 2 ? "?" : ""
        guard let source = sources.first(where:{ $0.id == step.pageId+"/"+step.tableDigest }) else { return }
        draft.first = source.id
        let columns = source.table.headers.map(\.id)
        if columns.contains(step.keyHeaderDigest) { draft.key = step.keyHeaderDigest }
        if columns.contains(step.valueHeaderDigest) { draft.value = step.valueHeaderDigest }
        if existing.steps.count == 2 {
            let other = existing.steps[1]
            if let match = alternatives.first(where:{ $0.id == other.pageId+"/"+other.tableDigest }) {
                draft.second = match.id
            }
        }
    }

    @ViewBuilder private var preview: some View {
        if !steps.isEmpty {
            Divider()
            switch Result(catching:{ try Lookup(steps:steps,pages:pages) }) {
            case .failure(let error):
                Text(verbatim:error.localizedDescription).font(.callout)
            case .success(let lookup):
                ForEach(lookup.ordered) { source in
                    VStack(alignment:.leading,spacing:4) {
                        Text(verbatim:"\(source.label) · \(source.table.rows.count) rows").font(.callout.bold())
                        Text(verbatim:source.pageTitle).font(.callout)
                        if let origin = origins[source.pageId] {
                            Text(verbatim:"Offline copy · "+origin.url.absoluteString).font(.caption.monospaced())
                        }
                    }
                }
                Text(verbatim:"Match \(lookup.keyLabel) exactly and read \(lookup.valueLabel).").font(.headline)
                Picker("Key for this run",selection:Binding(get:{ row },set:{ index in
                    guard pending == nil else { return }
                    invalidate()
                    row = index
                })) {
                    Text("Choose a row").tag(-1)
                    ForEach(lookup.keys.indices,id:\.self) { index in
                        Text(verbatim:lookup.keys[index]).tag(index)
                    }
                }
                if let review, review == candidate {
                    reviewed(review)
                } else {
                    Button("Review lookup") {
                        guard current(), pending == nil, let candidate else { return }
                        message = ""
                        review = candidate
                    }.accessibilityIdentifier("rig.imported.table.review").disabled(candidate == nil)
                }
            }
        }
    }

    @ViewBuilder private func reviewed(_ plan:Review) -> some View {
        Text(verbatim:"\(plan.name) · \(plan.lookup.keyLabel) = \(plan.key) → \(plan.lookup.valueLabel)").font(.callout.bold())
        if let result, result.count == plan.lookup.ordered.count {
            GroupBox("Observed in these copies") {
                VStack(alignment:.leading,spacing:6) {
                    ForEach(result.indices,id:\.self) { index in
                        Text(verbatim:"\(index+1). \(plan.lookup.ordered[index].pageId) · \(plan.lookup.valueLabel) = \(result[index])")
                    }
                    if result.count == 2 {
                        Text(result[0] == result[1] ? "Same displayed value" : "Different displayed values").bold()
                    }
                    Text("This reflects the selected copies only. It does not establish their order in time or the current site state.")
                        .font(.caption).foregroundStyle(.secondary)
                }.frame(maxWidth:.infinity,alignment:.leading)
            }
            if editing {
                fingerprints(plan.lookup.steps)
                Text("Save the name, page IDs and table and column fingerprints in this private session. The row key, values and addresses stay in this view. Choose the key anew on each replay.")
                    .font(.callout)
                Button(original == nil ? "Save private lookup" : "Save reviewed revision") { save(plan) }
                    .buttonStyle(.borderedProminent).accessibilityIdentifier("rig.imported.table.save")
            }
        } else {
            Button("Look up once") { run(plan) }
                .buttonStyle(.borderedProminent).accessibilityIdentifier("rig.imported.table.lookup")
        }
        Button("Clear row and review") { invalidate() }
    }

    private func invalidate() {
        row = -1
        review = nil
        result = nil
        message = ""
    }

    private func reset(_ id:String = "") {
        invalidate()
        draft = Draft()
        editing = false
        removing = false
        selected = id
    }

    // Never replay from a cached list. Also guard every response against
    // leaving this panel, losing focus or replacing a reviewed copy.
    private func requireCurrent() throws {
        guard current(), !Task.isCancelled else { throw CancellationError() }
    }

    private func list() async throws -> [Saved] {
        try requireCurrent()
        let value = try await model.rpc("guide.template.list",["kind":"importedTable"],scoped:true)
        try requireCurrent()
        guard let rows = value["templates"] as? [Record] else { throw BridgeError.failed }
        return try JSONDecoder().decode([Saved].self,from:JSONSerialization.data(withJSONObject:rows))
    }

    private func perform(_ failure:String, _ action:@escaping @MainActor () async throws -> Void) {
        guard pending == nil, current() else { return }
        message = ""
        pending = Task { @MainActor in
            defer { if !Task.isCancelled { pending = nil } }
            do {
                try await verify()
                try requireCurrent()
                try await action()
            } catch {
                guard !Task.isCancelled, current() else { return }
                reset()
                saved = []
                loaded = false
                message = failure
            }
        }
    }

    private func reload() {
        guard pending == nil else { return }
        loaded = false
        reset()
        saved = []
        perform("Could not verify the current session. Reopen the pages or reload lookups.") {
            let items = try await list()
            saved = items
            loaded = true
        }
    }

    private func verifyReview(_ plan:Review) async throws {
        if let item = plan.original {
            let items = try await list()
            guard items.contains(item) else { throw BridgeError.failed }
        }
        try requireCurrent()
        guard review == plan, candidate == plan else { throw BridgeError.failed }
    }

    private func run(_ plan:Review) {
        guard review == plan, plan == candidate, result == nil else { return }
        perform("The session or saved lookup could not be confirmed. Reload before continuing.") {
            try await verifyReview(plan)
            do {
                result = try plan.lookup.values(for:plan.key)
                message = plan.lookup.ordered.count == 1 ? "Read one row from the offline copy." : "Compared one row across both offline copies."
            } catch let issue as Lookup.Issue {
                invalidate()
                message = issue.localizedDescription
            }
        }
    }

    private func save(_ plan:Review) {
        guard editing, review == plan, plan == candidate, result != nil else { return }
        perform("Save not confirmed. Reload lookups to inspect the saved revisions before making another change.") {
            try await verifyReview(plan)
            guard editing, result == (try plan.lookup.values(for:plan.key)) else { throw BridgeError.failed }
            let encoded = try JSONEncoder().encode(plan.lookup.steps)
            var fields: Record = ["kind":"importedTable","expectedTaskRevision":taskRevision,
                                  "name":plan.name,"steps":try JSONSerialization.jsonObject(with:encoded)]
            if let item = plan.original {
                fields["templateId"] = item.id
                fields["expectedRevision"] = item.revision
            }
            let response = try await model.rpc("guide.template.save",fields,scoped:true)
            try requireCurrent()
            let item = try JSONDecoder().decode(Saved.self,from:JSONSerialization.data(withJSONObject:response))
            guard review == plan, candidate == plan, !item.id.isEmpty,
                  item.name == plan.name, item.steps == plan.lookup.steps else { throw BridgeError.failed }
            if let prior = plan.original {
                guard item.id == prior.id, let number = Int(prior.revision), (1..<20).contains(number),
                      item.revision == String(number + 1), item.history == [prior.version] + prior.history,
                      let index = saved.firstIndex(of:prior) else { throw BridgeError.failed }
                saved[index] = item
            } else {
                guard item.revision == "1", item.history.isEmpty, !saved.contains(where:{ $0.id == item.id }) else {
                    throw BridgeError.failed
                }
                saved.append(item)
            }
            reset(item.id)
            message = "Saved version \(item.revision). Choose a new key to replay."
        }
    }

    private func remove(_ item:Saved) {
        guard removing, item == original else { return }
        perform("Removal not confirmed. Reload lookups to inspect the current list.") {
            guard removing, item == original else { throw BridgeError.failed }
            let value = try await model.rpc("guide.template.remove",["kind":"importedTable","templateId":item.id,
                "expectedRevision":item.revision,"expectedTaskRevision":taskRevision],scoped:true)
            try requireCurrent()
            guard value.str("templateId") == item.id, value["removed"] as? Bool == true else { throw BridgeError.failed }
            saved.removeAll { $0.id == item.id }
            reset()
            message = "Removed the private lookup and its prior revisions."
        }
    }
}
