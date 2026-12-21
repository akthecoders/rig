import AppKit
import SwiftUI
import UniformTypeIdentifiers

@MainActor @Observable final class KnowledgeSession:Identifiable {
    let id = UUID()
    let model:RigState
    let selection:AdaptiveSelection
    let tools:Bool
    private let stamp:[String]
    var query:String
    var notice = ""
    private(set) var busy = false
    private var open = true
    @ObservationIgnored weak var window:NSWindow?
    @ObservationIgnored weak var chooser:NSOpenPanel?
    @ObservationIgnored private var task:Task<Void,Never>?

    init(_ model:RigState,selection:AdaptiveSelection,tools:Bool) {
        self.model = model
        self.selection = selection
        self.tools = tools
        stamp = Self.scope(model,selection)
        query = selection.work ? String(model.work.taskDisplayTitle.prefix(400)) : ""
    }

    private static func scope(_ m:RigState,_ selection:AdaptiveSelection) -> [String] {
        let p = m.projects.first { $0.str("id") == selection.project }
        return [m.profileID,m.context,m.source,m.activeProject,m.session,m.taskRevision,m.work.str("taskId"),
                m.work.str("workItemId"),p?.str("localRevision") ?? "",p?.str("grantRevision") ?? ""]
    }
    var current:Bool {
        open && !model.context.isEmpty && !model.profileID.isEmpty && stamp == Self.scope(model,selection) &&
            model.capabilities.contains(tools ? "toolCatalog.v1":"onboarding.v1") &&
            (selection.project.isEmpty || privatePresentationProject(model.projects,id:selection.project)?.str("checkoutGeneration") == selection.generation)
    }
    var foreground:Bool {
        guard current, let window else { return false }
        return NSApp.isActive && window === NSApp.keyWindow && window.isKeyWindow &&
            window.attachedSheet == nil && window.isVisible && !window.isMiniaturized &&
            window.occlusionState.contains(.visible)
    }
    private var choosingFile:Bool {
        guard current, !tools, let window, let chooser else { return false }
        return NSApp.isActive && window.isVisible && !window.isMiniaturized &&
            window.attachedSheet === chooser && chooser.sheetParent === window &&
            chooser === NSApp.keyWindow && chooser.isKeyWindow && chooser.attachedSheet == nil &&
            chooser.isVisible && chooser.occlusionState.contains(.visible)
    }
    func cancelChooser() {
        let pending = chooser
        chooser = nil
        pending?.cancel(nil)
    }
    var projectName:String {
        model.projects.first { $0.str("id") == selection.project }?.str("name") ?? "Personal library"
    }
    func close() {
        open = false
        task?.cancel()
        task = nil
        cancelChooser()
        query = ""
        notice = ""
    }
    func run(_ action:@escaping @MainActor () async throws -> Void) {
        guard !busy, foreground else { return }
        busy = true
        notice = ""
        task = Task { @MainActor in
            defer { busy = false; task = nil }
            do {
                guard foreground, !Task.isCancelled else { return }
                try await action()
            } catch {
                guard current else { return }
                if let failure = error as? RequestError, failure.code == "ACCESS_LOST" { close(); return }
                notice = (error as? RequestError)?.reason ?? "The result could not be confirmed. Refresh the saved state before repeating a change."
            }
        }
    }
    func call(_ operation:String,_ input:Record = [:]) async throws -> Record {
        // Only the library freshness read may continue in the owned file sheet.
        var active:Bool { foreground || (operation == "onboarding.list" && input.isEmpty && choosingFile) }
        guard active, !Task.isCancelled, operation.hasPrefix(tools ? "discovery." : "onboarding.") else { throw CancellationError() }
        let work = operation == "onboarding.playbook"
        guard !work || selection.work && model.capabilities.contains("playbooks.v1") else { throw BridgeError.failed }
        let reply = try await model.rpc(operation,work ? input.plus(["expectedTaskRevision":model.taskRevision]):input,
                                       project:tools || selection.project.isEmpty ? nil:selection.project,scoped:work)
        guard active, !Task.isCancelled, reply["recovered"] as? Bool != true else { throw BridgeError.failed }
        return reply
    }
    func chooseText(recheck:@escaping @MainActor () async throws -> Bool,_ apply:@escaping @MainActor (String,String) -> Void) {
        guard foreground, !busy, chooser == nil, let window else { return }
        let picker = NSOpenPanel()
        picker.canChooseDirectories = false
        picker.allowsMultipleSelection = false
        picker.resolvesAliases = false
        picker.allowedContentTypes = [.plainText,UTType(filenameExtension:"md") ?? .plainText]
        picker.message = "Choose a local UTF-8 text file of up to 48 KiB. Only its name and text enter this private editor."
        chooser = picker
        picker.beginSheetModal(for:window) { [weak self] response in
            Task { @MainActor in
                guard let self, self.chooser === picker else { return }
                self.chooser = nil
                guard self.window === window, self.foreground else { self.close(); return }
                self.run {
                    guard try await recheck(), self.foreground, self.window === window,
                          response == .OK, let url = picker.url else { return }
                    do {
                        let text = try Self.localText(url)
                        apply(url.lastPathComponent,text)
                    } catch { self.notice = "Choose an ordinary local UTF-8 text file up to 48 KiB." }
                }
            }
        }
    }
    private static func localText(_ url:URL) throws -> String {
        let flags = try url.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey,.fileSizeKey,.isUbiquitousItemKey,.volumeIsLocalKey])
        guard url.isFileURL, flags.isRegularFile == true, flags.isSymbolicLink == false,
              flags.volumeIsLocal == true, flags.isUbiquitousItem != true, let size = flags.fileSize,
              (1...49152).contains(size) else { throw BridgeError.failed }
        let handle = try FileHandle(forReadingFrom:url)
        defer { try? handle.close() }
        guard let bytes = try handle.read(upToCount:49153), bytes.count == size,
              let text = String(data:bytes,encoding:.utf8), !text.contains("\0") else { throw BridgeError.failed }
        return text
    }
}

struct KnowledgePanel:View {
    let client:KnowledgeSession
    let available:@MainActor () -> Bool
    @Environment(\.dismiss) private var dismiss
    private var valid:Bool { available() && client.current }
    private func finish() {
        client.close()
        dismiss()
    }
    var body:some View {
        VStack(alignment:.leading,spacing:14) {
            HStack {
                Label(client.tools ? "Discover tools":"Knowledge",systemImage:client.tools ? "wrench.and.screwdriver":"books.vertical")
                    .font(.title2.bold())
                Spacer()
                if client.busy { ProgressView().controlSize(.small) }
                Button("Close",action:finish).keyboardShortcut(.cancelAction)
            }
            Text(verbatim:(client.tools ? "Device catalog" : client.projectName)+" · Stored privately on this device. Unsubmitted changes clear when leaving this panel.")
                .font(.callout).foregroundStyle(.secondary)
            if !client.notice.isEmpty { Text(verbatim:client.notice).accessibilityAddTraits(.updatesFrequently) }
            if valid {
                Group {
                    if client.tools { ToolDiscovery(client:client) }
                    else { KnowledgeLibrary(client:client) }
                }.disabled(client.busy)
            }
        }
        .padding(22).frame(minWidth:560,idealWidth:740,minHeight:430,idealHeight:640)
        .privacySensitive()
        .background(PrivateWindow(onWindow:{ client.window = $0 },onDeactivate:{
            if client.chooser == nil { finish() }
        }).accessibilityHidden(true))
        .onChange(of:valid) { _,active in if !active { finish() } }
        .onDisappear { client.close() }
        .onReceive(NotificationCenter.default.publisher(for:NSApplication.willResignActiveNotification)) { _ in
            if client.chooser != nil { finish() }
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.willSleepNotification)) { _ in finish() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.sessionDidResignActiveNotification)) { _ in finish() }
    }
}

private struct KnowledgeDraft {
    let id = UUID()
    var source:Record = [:]
    var answer:Record = [:]
    var answerHeading = "", field = "", prompt = "", value = ""
    var title = "", origin = "Manual note", text = "", owner = "", group = ""
    var scope = "personal", purpose = "practice"
    var projectOnly = false, hasExpiry = false
    var expires = Date().addingTimeInterval(86400 * 30)
    var editing:Bool { !source.isEmpty && answer.isEmpty }
    var linked:Bool { !answer.isEmpty || source["clarification"] as? Bool == true }
    var content:String { answer.isEmpty ? text : answerHeading+"\n"+field+": "+value }
    var ready:Bool {
        !title.isEmpty && !origin.isEmpty && !origin.contains("/") && !origin.contains("\\") &&
            (scope == "personal" || !group.isEmpty) && (answer.isEmpty ? !text.isEmpty : !value.isEmpty) &&
            content.utf8.count <= 49152 && (!hasExpiry || expires > Date())
    }
    init(_ row:Record = [:],project:Bool) {
        source = row
        title = row.str("title")
        origin = row.str("origin","Manual note")
        owner = row.str("owner")
        group = row.str("group")
        scope = row.str("scope","personal")
        purpose = row.str("purpose","practice")
        projectOnly = row["projectOnly"] as? Bool ?? project
        if let ms = row["expiresAt"] as? Int {
            hasExpiry = true
            expires = Date(timeIntervalSince1970:Double(ms)/1000)
        }
    }
    var entry:Record {
        var row:Record = ["title":title,"origin":origin,"scope":scope,"purpose":purpose,"projectOnly":projectOnly,"text":content]
        if scope != "personal" { row["group"] = group }
        if !owner.isEmpty { row["owner"] = owner }
        if hasExpiry { row["expiresAt"] = Int((expires.timeIntervalSince1970 * 1000).rounded()) }
        if editing {
            row["sourceId"] = source.str("sourceId")
            row["expectedRevision"] = source.str("revision")
        }
        if !answer.isEmpty { row["answerTo"] = answer }
        return row
    }
}

private struct KnowledgeLease {
    let id = UUID()
    let snapshot:String
    let start = Date()
    let expiry:Date
    let limit:ContinuousClock.Instant
    var until:ContinuousClock.Instant
    init(_ result:Record,list:Bool) throws {
        snapshot = result.str(list ? "basis":"snapshot")
        guard !snapshot.isEmpty, let ms = result["validUntil"] as? Int, ms >= 0 else { throw BridgeError.failed }
        let now = ContinuousClock.now
        expiry = ms == 0 ? .distantFuture:Date(timeIntervalSince1970:Double(ms)/1000)
        guard expiry > start else { throw BridgeError.failed }
        limit = now + .seconds(expiry.timeIntervalSince(start))
        until = min(limit,now + .seconds(10))
    }
    var live:Bool { Date() >= start && Date() < expiry && .now < until }
}

// Bind the provider disclosure back to the exact reviewed lines in the
// inspected source. Never use the rest of a paragraph as model input.
struct KnowledgeComparison {
    struct Passage:Identifiable {
        let id:String
        let line:Int
        let text:String
    }
    struct Review {
        let id:String
        let endpoint:WorkChatRoute.Endpoint
        let target:Int
        let sent:[Bool]
        let fields:Record
        var reused:Int { sent.filter { !$0 }.count }
    }
    struct Outcome:Decodable {
        struct Place:Decodable {
            let rank,tied:Int
            let uniqueFirst:Bool
            func valid(_ count:Int) -> Bool {
                (1...count).contains(rank) && (1...(count-rank+1)).contains(tied) && uniqueFirst == (rank == 1 && tied == 1)
            }
            var label:String {
                if uniqueFirst { return "Sole first match" }
                return tied == 1 ? "Rank \(rank)" : "Rank \(rank) · \(tied) tied"
            }
        }
        let version,validUntil,count,reused,targetLine:Int
        let snapshot:String
        let changedSearch:Bool
        let firstMatch:Bool?
        let similarity,overlap:Place
    }

    let enabled:Bool
    let passages:[Passage]
    let sourceId,revision,snapshot:String
    let validUntil:Int

    init?(_ original:Record) {
        let source = original.obj("source"), option = original.obj("comparison")
        let sections = original.obj("index").rows("sections"), choices = option.rows("choices")
        guard let enabled = option["enabled"] as? NSNumber, CFGetTypeID(enabled) == CFBooleanGetTypeID(), (2...12).contains(choices.count),
              source["expired"] as? Bool == false, let until = original["validUntil"] as? Int,
              let reviewed = source["reviewedFactIds"] as? [String],
              !source.str("sourceId").isEmpty, !source.str("revision").isEmpty, !original.str("snapshot").isEmpty else { return nil }
        let accepted = Set(reviewed)
        var items:[Passage] = []
        for choice in choices {
            let id = choice.str("sectionId"), line = choice.int("line")
            let matches = sections.filter { $0.str("sectionId") == id }
            guard !id.isEmpty, matches.count == 1, let part = matches.first,
                  !items.contains(where:{ $0.id == id }), line > (items.last?.line ?? 0) else { return nil }
            let facts = part.rows("facts").filter { accepted.contains($0.str("factId")) }
            guard facts.first?.int("line") == line, facts.allSatisfy({ !$0.str("quote").isEmpty }) else { return nil }
            let text = ([part.str("heading")] + facts.map { $0.str("quote") }).filter { !$0.isEmpty }.joined(separator:"\n")
            guard text.utf16.count <= 800 else { return nil }
            items.append(Passage(id:id,line:line,text:text))
        }
        self.enabled = enabled.boolValue
        passages = items
        sourceId = source.str("sourceId")
        revision = source.str("revision")
        snapshot = original.str("snapshot")
        validUntil = until
    }

    func fields(question:String,section:String) -> Record {
        ["sourceId":sourceId,"revision":revision,"sectionId":section,"query":question]
    }
    func review(_ row:Record,question:String,section:String) -> Review? {
        let route = row.obj("route"), parts = row.rows("sections")
        guard enabled, row.int("version") == 1, row.str("snapshot") == snapshot, row["validUntil"] as? Int == validUntil,
              row.str("query").utf8.elementsEqual(question.utf8), UUID(uuidString:row.str("previewId")) != nil,
              let index = row["target"] as? NSNumber, CFGetTypeID(index) != CFBooleanGetTypeID(),
              let target = row["target"] as? Int, passages.indices.contains(target), passages[target].id == section,
              parts.count == passages.count, !route.str("revision").isEmpty,
              let endpoint = WorkChatRoute.Endpoint(route.filter { $0.key != "revision" }) else { return nil }
        var sent:[Bool] = []
        for (part,expected) in zip(parts,passages) {
            guard part.int("line") == expected.line, part.str("text").utf8.elementsEqual(expected.text.utf8),
                  let flag = part["sent"] as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID() else { return nil }
            sent.append(flag.boolValue)
        }
        if sent.contains(false) && (endpoint.pin?.deploymentRevision == nil || endpoint.pin?.reportedModel == nil) { return nil }
        return Review(id:row.str("previewId"),endpoint:endpoint,target:target,sent:sent,
                      fields:fields(question:question,section:section))
    }
    func outcome(_ row:Record,for review:Review) -> Outcome? {
        guard passages.indices.contains(review.target), row["firstMatch"] != nil, let data = try? JSONSerialization.data(withJSONObject:row),
              let result = try? JSONDecoder().decode(Outcome.self,from:data),
              result.version == 1, result.snapshot == snapshot, result.validUntil == validUntil, !result.changedSearch,
              result.count == passages.count, result.reused == review.reused,
              result.targetLine == passages[review.target].line,
              result.similarity.valid(result.count), result.overlap.valid(result.count) else { return nil }
        return result
    }
}

private struct KnowledgeLibrary:View {
    enum Page { case home, compose, preview, library, inspect, compare, compareReview, compareResult, withdraw, brief, playbook, advice, detached }
    @Bindable var client:KnowledgeSession
    @Environment(\.dismiss) private var dismiss
    @State private var page:Page = .home
    @State private var draft = KnowledgeDraft(project:false)
    @State private var sources:[Record] = []
    @State private var filter = "all"
    @State private var search = ""
    @State private var original:Record = [:]
    @State private var preview:Record = [:]
    @State private var selected:Set<String> = []
    @State private var reference:Record = [:]
    @State private var brief:Record = [:]
    @State private var query = ""
    @State private var skipped:Set<String> = []
    @State private var steps:[Record] = []
    @State private var title = ""
    @State private var approved = false
    @State private var advice:Record = [:]
    @State private var answer:Record = [:]
    @State private var question = ""
    @State private var expectedSection = ""
    @State private var comparisonReview:KnowledgeComparison.Review?
    @State private var comparisonResult:KnowledgeComparison.Outcome?
    @State private var deadline:ContinuousClock.Instant?
    @State private var lease:KnowledgeLease?
    @State private var unsent = ""
    private var project:Bool { !client.selection.project.isEmpty }

    private func invalidate(_ id:UUID?) {
        guard let id, lease?.id == id else { return }
        client.cancelChooser()
        var edits:[String] = []
        if page == .playbook {
            let base = brief.obj("playbook"), prior = base.rows("steps")
            if title != base.str("name") { edits.append(title) }
            for (step,old) in zip(steps,prior) {
                for key in ["label","prompt"] where step.str(key) != old.str(key) { edits.append(step.str(key)) }
            }
        }
        let composing = page == .compose || page == .preview
        let newSource = composing && draft.source.isEmpty && draft.answer.isEmpty
        if composing && !newSource {
            if !draft.answer.isEmpty { edits.append(draft.value) }
            else if draft.text != original.str("text") { edits.append(draft.text) }
            if draft.editing && draft.title != draft.source.str("title") { edits.append(draft.title) }
            if draft.owner != draft.source.str("owner") { edits.append(draft.owner) }
        }
        if !newSource { draft = KnowledgeDraft(project:false) }
        unsent = edits.filter { !$0.isEmpty }.joined(separator:"\n")
        lease = nil; deadline = nil; selected = []; sources = []; original = [:]; preview = [:]
        brief = [:]; reference = [:]; skipped = []; advice = [:]; answer = [:]
        clearComparison()
        steps = []; approved = false; title = ""
        page = newSource ? .compose : unsent.isEmpty ? .home : .detached
        client.notice = "The library changed, expired or could not be checked. Review current sources again."
    }
    private func requireLive(_ id:UUID?) throws {
        guard let id, lease?.id == id, lease?.live == true else { invalidate(id); throw BridgeError.failed }
    }
    private func renew(_ id:UUID) async throws {
        try requireLive(id)
        let sent = ContinuousClock.now
        let latest = try await client.call("onboarding.list")
        guard !Task.isCancelled, var view = lease, view.id == id,
              view.live, latest.str("basis") == view.snapshot else { throw BridgeError.failed }
        view.until = max(view.until,min(view.limit,sent + .seconds(10)))
        lease = view
    }
    private func monitor(_ id:UUID?) async {
        guard let id else { return }
        while !Task.isCancelled && lease?.id == id {
            do {
                try await Task.sleep(for:.seconds(5))
                try await renew(id)
            } catch {
                guard !Task.isCancelled, lease?.id == id else { return }
                if (error as? RequestError)?.code == "ACCESS_LOST" { client.close() }
                invalidate(id)
                return
            }
        }
    }

    var body:some View {
        ScrollView {
            VStack(alignment:.leading,spacing:14) {
                switch page {
                case .home:
                    Text("Add knowledge").font(.title3.bold())
                    Text("Choose sources for your private library. Team and organization labels never publish your notes. Use the managed board for a separate publishing review.")
                    HStack {
                        Button("Add a source") { begin() }.buttonStyle(.borderedProminent)
                        Button("Open library") { list() }.accessibilityIdentifier("rig.knowledge.list")
                        Button("First task") { page = .brief; find() }.accessibilityIdentifier("rig.knowledge.brief")
                        Button("Skip for now") { dismiss() }
                    }
                case .compose: compose
                case .preview: review
                case .library: library
                case .inspect: inspect
                case .compare,.compareReview,.compareResult:
                    if let source = KnowledgeComparison(original) { comparison(source) }
                case .withdraw: withdrawal
                case .brief: briefing
                case .playbook: template
                case .advice: advicePanel
                case .detached:
                    Text("Unsent edits · copy before leaving").font(.headline)
                    Text(verbatim:unsent).textSelection(.enabled)
                    Button("Discard edits and return") { unsent = ""; page = .home }
                }
            }.frame(maxWidth:.infinity,alignment:.leading).padding(4)
        }
        .task(id:deadline) {
            guard let until = deadline else { return }
            do { try await ContinuousClock().sleep(until:until,tolerance:.zero) } catch { return }
            if deadline == until && !Task.isCancelled {
                if page == .preview { preview = [:]; selected = []; page = .compose }
                if page == .advice { advice = [:]; page = .brief }
                if page == .compareReview || page == .compareResult { clearComparison(); page = .inspect }
                client.notice = "Review expired. Review the current evidence again."
                deadline = nil
            }
        }
        .id(page)
        .onChange(of:page) { _,next in if next == .home { lease = nil } }
        .task(id:lease?.id) { await monitor(lease?.id) }
        .task(id:lease?.until) {
            guard let view = lease else { return }
            do { try await ContinuousClock().sleep(until:view.until,tolerance:.zero) } catch { return }
            if !Task.isCancelled && lease?.until == view.until { invalidate(view.id) }
        }
    }

    private func begin() {
        lease = nil
        draft = KnowledgeDraft(project:project)
        original = [:]
        page = .compose
    }

    private var compose:some View {
        Panel {
            if !draft.prompt.isEmpty { Text(verbatim:draft.prompt).font(.headline) }
            TextField("Source title",text:$draft.title)
            if draft.answer.isEmpty {
                Button(draft.text.isEmpty ? "Choose local text file…" : "Replace displayed text from file…") {
                    let prior = lease?.id, editing = draft.id
                    client.chooseText(recheck:{
                        guard page == .compose, draft.id == editing, lease?.id == prior else { return false }
                        if let prior {
                            do { try await renew(prior) }
                            catch { invalidate(prior); throw error }
                        }
                        return page == .compose && draft.id == editing && lease?.id == prior
                    }) { file,body in
                        draft.text = body
                        draft.origin = file
                        if draft.title.isEmpty { draft.title = file }
                    }
                }.accessibilityIdentifier("rig.knowledge.file")
                Text("Paste UTF-8 text or Markdown. Use a heading and labeled lines for facts. Leave out secrets.")
                TextEditor(text:$draft.text).frame(minHeight:120).accessibilityLabel("Source text")
                Text("\(draft.content.utf8.count) of 49152 bytes").font(.caption)
            } else { TextField(draft.field,text:$draft.value) }
            TextField("Origin label or file name",text:$draft.origin)
            if draft.source.isEmpty {
                Picker("Intended audience",selection:$draft.scope) {
                    Text("Personal").tag("personal")
                    Text("Team").tag("team")
                    Text("Organization").tag("organization")
                }.pickerStyle(.segmented)
                if draft.scope != "personal" { TextField("Group name",text:$draft.group) }
            } else { Text(verbatim:scope(draft.source)) }
            if !draft.linked {
                Picker("Purpose",selection:$draft.purpose) {
                    Text("Policy").tag("policy")
                    Text("Practice").tag("practice")
                    Text("Preference").tag("preference")
                }
            }
            if project && !draft.editing && draft.source["projectOnly"] as? Bool != true {
                Toggle("Only in this project",isOn:$draft.projectOnly)
            }
            Text(verbatim:"Private destination · "+(draft.projectOnly ? client.projectName:"Personal library"))
            TextField("Owner (optional)",text:$draft.owner)
            Toggle("Expires",isOn:$draft.hasExpiry)
            if draft.hasExpiry { DatePicker("Expires at",selection:$draft.expires) }
            HStack {
                Button("Preview source",action:prepare).disabled(!draft.ready).buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("rig.knowledge.preview")
                Button("Cancel draft") { draft = KnowledgeDraft(project:false); page = .home }
            }
        }.textFieldStyle(.roundedBorder).autocorrectionDisabled()
    }

    private func prepare() {
        let entry = draft.entry
        let prior = lease?.id
        client.run {
            let start = ContinuousClock.now
            let reply = try await client.call("onboarding.preview",["entry":entry])
            if let prior { try requireLive(prior) }
            let source = reply.obj("source")
            guard !reply.str("review").isEmpty, !source.str("sourceId").isEmpty,
                  !reply.obj("index").rows("sections").isEmpty,
                  source["projectOnly"] as? Bool == draft.projectOnly,
                  source.str("scope") == draft.scope, source.str("group") == (draft.scope == "personal" ? "" : draft.group),
                  source.str("purpose") == draft.purpose, !draft.editing || draft.source.str("sourceId") == source.str("sourceId")
            else { throw BridgeError.failed }
            lease = try KnowledgeLease(reply,list:false)
            preview = reply
            selected = []
            deadline = start + .seconds(600)
            page = .preview
        }
    }

    private func scope(_ s:Record) -> String {
        [s.str("scope"),s.str("group"),s.str("purpose"),s["projectOnly"] as? Bool == true ? client.projectName : "Personal library"]
            .filter { !$0.isEmpty }.joined(separator:" · ")
    }
    private func metadata(_ s:Record) -> some View {
        VStack(alignment:.leading) {
            Text(verbatim:s.str("title")+" · v"+s.str("revision")).font(.headline)
            Text(verbatim:scope(s))
            Text(verbatim:"Origin · "+s.str("origin")+" · Owner · "+s.str("owner","unknown"))
            if let ms = s["expiresAt"] as? Int {
                Text("Expires \(Date(timeIntervalSince1970:Double(ms)/1000).formatted())")
            }
            if s["expired"] as? Bool == true { Text("Expired").foregroundStyle(.orange) }
        }
    }
    private func line(_ s:Record) -> String {
        [s.str("heading"),"Line "+String(s.int("line"))].filter { !$0.isEmpty }.joined(separator:" · ")
    }
    private var review:some View {
        let s = preview.obj("source")
        let parts = preview.obj("index").rows("sections")
        let old = original.obj("index").rows("sections")
        let removed = old.filter { row in !parts.contains { $0.str("sectionId") == row.str("sectionId") } }
        return Group {
            Panel {
                metadata(s)
                Text("\(preview.int("added")) new · \(preview.int("changed")) changed · \(preview.int("unchanged")) unchanged · \(preview.int("removed")) removed · \(preview.int("excluded")) lines excluded")
                if draft.editing {
                    Text("Replacing withdraws linked answers in all projects. \(preview.int("dependentAnswers")) in this view.")
                        .foregroundStyle(.orange)
                    if s.str("title") != draft.source.str("title") || s.str("origin") != draft.source.str("origin") {
                        Text(verbatim:"Previous title and origin · "+draft.source.str("title")+" · "+draft.source.str("origin"))
                    }
                }
                Text("All shown sections become searchable. Check only statements you reviewed. All others remain pending.")
                if draft.linked { Text("A reviewed, unambiguous clarification may supersede the linked statements.") }
            }
            if !preview.rows("conflicts").isEmpty {
                Text("Conflicting statements · check the sources").foregroundStyle(.orange)
                ForEach(preview.rows("conflicts").indices,id:\.self) { i in
                    let f = preview.rows("conflicts")[i]
                    Text(verbatim:f.str("quote"))
                    let ref = f.obj("citation")
                    if ref.str("sourceId") == s.str("sourceId") { Text(verbatim:"Preview · "+line(ref)) }
                    else { citations([ref]) }
                }
            }
            ForEach(removed.indices,id:\.self) { i in
                DisclosureGroup("Removed · "+line(removed[i])) { Text(verbatim:removed[i].str("text")) }
            }
            ForEach(parts.indices,id:\.self) { i in
                let row = parts[i]
                section(row,old:old.first { $0.str("sectionId") == row.str("sectionId") })
            }
            HStack {
                Button("Edit source") { deadline = nil; preview = [:]; page = .compose }
                Button("Save with \(selected.count) reviewed",action:save).buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("rig.knowledge.save")
            }
        }
    }
    private func section(_ row:Record,old:Record?) -> some View {
        Panel {
            let change = old == nil ? "New" : old?.str("digest") == row.str("digest") ? "Unchanged":"Changed"
            Text(verbatim:change+" · "+line(row)).font(.headline)
            if let old, change == "Changed" {
                DisclosureGroup("Previous text") { Text(verbatim:old.str("text")) }
            }
            Text(verbatim:row.str("text")).fixedSize(horizontal:false,vertical:true)
            let facts = row.rows("facts")
            ForEach(facts.indices,id:\.self) { i in
                let f = facts[i], id = f.str("factId")
                Toggle(isOn:Binding(get:{ selected.contains(id) },set:{ yes in
                    if yes { selected.insert(id) } else { selected.remove(id) }
                })) { Text(verbatim:line(f)+" · "+f.str("quote")) }
            }
        }
    }
    private func save() {
        guard let deadline, ContinuousClock.now < deadline else { return }
        let prior = lease?.id
        let s = preview.obj("source")
        let fields:Record = ["entry":draft.entry,"review":preview.str("review"),"reviewedFactIds":selected.sorted()]
        client.run {
            try requireLive(prior)
            lease = nil
            self.deadline = nil
            preview = [:]; page = .home
            draft = KnowledgeDraft(project:false)
            let reply = try await client.call("onboarding.save",fields)
            guard Self.matches(s,reply) else { throw BridgeError.failed }
            client.notice = "Private source saved. Refresh the brief for current evidence."
        }
    }

    private static func matches(_ a:Record,_ b:Record) -> Bool {
        !a.str("sourceId").isEmpty && !a.str("revision").isEmpty &&
            a.str("sourceId") == b.str("sourceId") && a.str("revision") == b.str("revision")
    }

    private func list() {
        client.run {
            let result = try await client.call("onboarding.list")
            lease = try KnowledgeLease(result,list:true)
            sources = result.rows("sources")
            page = .library
        }
    }
    private var filtered:[Record] {
        sources.filter { row in
            let here = row["projectOnly"] as? Bool == true
            return (filter == "all" || here == (filter == "project")) &&
                (search.isEmpty || ["title","origin","owner","group"].contains { row.str($0).localizedCaseInsensitiveContains(search) })
        }
    }
    private var library:some View {
        let rows = filtered
        return Group {
            HStack {
                Button("Back") { page = .home }
                Button("Refresh",action:list)
                Button("Add source",action:begin)
            }
            TextField("Title, origin, group or owner",text:$search).textFieldStyle(.roundedBorder)
            if project {
                Picker("Show",selection:$filter) {
                    Text("All").tag("all")
                    Text("This project").tag("project")
                    Text("Personal library").tag("library")
                }.pickerStyle(.segmented)
            }
            if rows.isEmpty { Text("No matching sources.") }
            ForEach(rows.indices,id:\.self) { i in
                let s = rows[i]
                Panel {
                    metadata(s)
                    if s["expired"] as? Bool == true && s["clarification"] as? Bool == true {
                        Button("Withdraw expired clarification…") { original = ["source":s]; page = .withdraw }
                    } else {
                        Button("Inspect") {
                            let prior = lease?.id
                            client.run {
                                let result = try await sourceAt(s)
                                try requireLive(prior)
                                guard result.str("snapshot") == lease?.snapshot else { invalidate(prior); return }
                                original = result; page = .inspect
                            }
                        }
                            .accessibilityIdentifier("rig.knowledge.get")
                    }
                }
            }
        }
    }
    private func sourceAt(_ ref:Record) async throws -> Record {
        let row = try await client.call("onboarding.get",["sourceId":ref.str("sourceId"),"revision":ref.str("revision")])
        guard Self.matches(ref,row.obj("source")) else { throw BridgeError.failed }
        return row
    }
    private var inspect:some View {
        let s = original.obj("source")
        let parts = original.obj("index").rows("sections")
        return Group {
            metadata(s)
            HStack {
                Button("Library",action:list)
                Button("Replace source") {
                    draft = KnowledgeDraft(s,project:project)
                    draft.text = original.str("text")
                    page = .compose
                }
                Button("Withdraw…") { page = .withdraw }
            }
            if let source = KnowledgeComparison(original) {
                Panel {
                    Text("Compare a known answer").font(.headline)
                    if source.enabled {
                        Text("Choose which reviewed passage should match your own question. You’ll review the destination and text before any model request.")
                        Button("Set up comparison…") { clearComparison(); page = .compare }
                            .accessibilityIdentifier("rig.knowledge.compareOpen")
                    } else {
                        Text("Choose and enable an Embedding comparison route in Settings, then reopen this source. Rig has no default model for this comparison.")
                    }
                }
            }
            ForEach(parts.indices,id:\.self) { i in
                let row = parts[i]
                let ids = s["reviewedFactIds"] as? [String] ?? []
                let count = row.rows("facts").filter { ids.contains($0.str("factId")) }.count
                Panel {
                    Text(verbatim:line(row)).font(.headline)
                    Text(verbatim:row.str("text"))
                    Text("\(count) of \(row.rows("facts").count) statements reviewed")
                }
            }
        }
    }
    private func clearComparison() {
        question = ""; expectedSection = ""; comparisonReview = nil; comparisonResult = nil; deadline = nil
    }
    @ViewBuilder private func comparison(_ source:KnowledgeComparison) -> some View {
        HStack {
            Text("Compare a known answer").font(.title3.bold())
            Spacer()
            Button("Back to source") { clearComparison(); page = .inspect }
        }
        Text(verbatim:original.obj("source").str("title")+" · Revision "+source.revision)
        if page == .compareReview, let review = comparisonReview {
            reviewComparison(source,review)
        } else if page == .compareResult, let result = comparisonResult {
            Panel {
                Text(verbatim:question).font(.headline)
                Text("Expected passage · Line \(result.targetLine) · \(result.count) passages compared")
                Text("Embedding similarity · \(result.similarity.label)").bold()
                    .accessibilityIdentifier("rig.knowledge.compareResult")
                Text("Word overlap · \(result.overlap.label)")
                Text("Rig search within this source · " + (result.firstMatch.map { $0 ? "Expected passage first" : "Different passage first" } ?? "No match"))
                Text("Reused passage vectors · \(result.reused). This single comparison changes no search results or settings.")
                Button("Try another question") { clearComparison(); page = .compare }
            }
        } else {
            let clean = question.trimmingCharacters(in:.whitespacesAndNewlines)
            Panel {
                TextField("Your question",text:$question).textFieldStyle(.roundedBorder).autocorrectionDisabled()
                    .accessibilityIdentifier("rig.knowledge.compareQuestion")
                Text("Up to 280 characters. Leave out links and sensitive details.").font(.caption)
                Text("Which passage should come first?").font(.headline)
                ForEach(source.passages) { item in
                    Button {
                        expectedSection = item.id
                    } label: {
                        HStack(alignment:.top) {
                            Image(systemName:expectedSection == item.id ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(Color.accentColor)
                            VStack(alignment:.leading) {
                                Text("Line \(item.line)").bold()
                                Text(verbatim:item.text).fixedSize(horizontal:false,vertical:true)
                            }
                        }.frame(maxWidth:.infinity,alignment:.leading)
                    }.buttonStyle(.plain).accessibilityIdentifier("rig.knowledge.compareSection")
                        .accessibilityAddTraits(expectedSection == item.id ? .isSelected : [])
                }
                Button("Review model request…") { prepareComparison(source,clean) }
                    .buttonStyle(.borderedProminent).accessibilityIdentifier("rig.knowledge.compareReview")
                    .disabled(!source.enabled || !(1...280).contains(clean.unicodeScalars.count) || expectedSection.isEmpty)
            }
        }
    }
    private func prepareComparison(_ source:KnowledgeComparison,_ clean:String) {
        let prior = lease?.id, section = expectedSection
        client.run {
            try requireLive(prior)
            let until = ContinuousClock.now + .seconds(60)
            let reply = try await client.call("onboarding.compareReview",source.fields(question:clean,section:section))
            try requireLive(prior)
            guard page == .compare, source.snapshot == lease?.snapshot, expectedSection == section,
                  question.trimmingCharacters(in:.whitespacesAndNewlines).utf8.elementsEqual(clean.utf8),
                  let review = source.review(reply,question:clean,section:section), until > .now else { throw BridgeError.failed }
            question = clean; comparisonReview = review; deadline = until; page = .compareReview
        }
    }
    private func reviewComparison(_ source:KnowledgeComparison,_ review:KnowledgeComparison.Review) -> some View {
        Panel {
            destination("Embedding comparison",review.endpoint)
            Text("One request sends the question and every passage marked Send, which may include the expected passage. The selection and line labels stay local. There is no fallback.")
            if review.endpoint.pin?.deploymentRevision != nil && review.endpoint.pin?.reportedModel != nil {
                Text("Rig may reuse unchanged passage vectors in memory for up to 90 seconds.").font(.callout)
            }
            Text("Send · Question").bold()
            Text(verbatim:question)
            ForEach(source.passages.indices,id:\.self) { i in
                let item = source.passages[i]
                VStack(alignment:.leading) {
                    Text(verbatim:(review.sent[i] ? "Send" : "Reuse locally")+" · Line "+String(item.line)+(i == review.target ? " · Expected" : "")).bold()
                    Text(verbatim:item.text).fixedSize(horizontal:false,vertical:true)
                }
            }
            Text("Review expires within 60 seconds. Choose Send only if this provider may receive the displayed inputs.").font(.callout)
            HStack {
                Button("Cancel") { comparisonReview = nil; deadline = nil; page = .compare }
                    .accessibilityIdentifier("rig.knowledge.compareCancel")
                Button("Send once and compare") { sendComparison(source,review) }.buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("rig.knowledge.compareSend")
            }
        }
    }
    private func sendComparison(_ source:KnowledgeComparison,_ review:KnowledgeComparison.Review) {
        guard let prior = lease?.id, let until = deadline, until > .now else { return }
        client.run {
            do { try await renew(prior) }
            catch { invalidate(prior); throw error }
            guard page == .compareReview, source.snapshot == lease?.snapshot, comparisonReview?.id == review.id,
                  review.fields.str("sectionId") == expectedSection, review.fields.str("query").utf8.elementsEqual(question.utf8),
                  deadline == until, until > .now else { return }
            comparisonReview = nil; deadline = nil; page = .compare
            let result = try await client.call("onboarding.compare",review.fields.plus(["previewId":review.id]))
            try requireLive(prior)
            guard page == .compare, let outcome = source.outcome(result,for:review) else { throw BridgeError.failed }
            comparisonResult = outcome; deadline = ContinuousClock.now + .seconds(60); page = .compareResult
        }
    }
    private var withdrawal:some View {
        let s = original.obj("source")
        return Panel {
            metadata(s)
            Text("Withdraw this private source and all linked answers, including those in other projects? Independently saved playbooks remain.")
            HStack {
                Button("Keep source",action:list)
                Button("Withdraw source",role:.destructive) {
                    let prior = lease?.id
                    client.run {
                        try requireLive(prior)
                        lease = nil
                        page = .home; sources = []; original = [:]
                        let reply = try await client.call("onboarding.withdraw",["sourceId":s.str("sourceId"),"expectedRevision":s.str("revision")])
                        guard reply["withdrawn"] as? Bool == true, reply.str("sourceId") == s.str("sourceId") else { throw BridgeError.failed }
                        client.notice = "Source withdrawn."
                    }
                }.accessibilityIdentifier("rig.knowledge.withdraw")
            }
        }
    }
    private func citations(_ citations:[Record]) -> some View {
        ForEach(citations.indices,id:\.self) { i in
            let ref = citations[i]
            let showing = Self.matches(reference,ref) && reference.str("sectionId") == ref.str("sectionId") &&
                reference.int("line") == ref.int("line")
            Button {
                reference = [:]
                if !showing {
                    let prior = lease?.id
                    client.run {
                        let row = try await sourceAt(ref)
                        try requireLive(prior)
                        guard row.str("snapshot") == lease?.snapshot else { invalidate(prior); return }
                        guard row.obj("source")["expired"] as? Bool == false,
                              let part = row.obj("index").rows("sections").first(where:{ $0.str("sectionId") == ref.str("sectionId") }),
                              part.int("line") <= ref.int("line"), part.int("endLine") >= ref.int("line") else { throw BridgeError.failed }
                        reference = ref.plus(["excerpt":part.str("text")])
                    }
                }
            } label: {
                Text(verbatim:ref.str("title")+" · v"+ref.str("revision")+" · "+line(ref))
            }.buttonStyle(.link).accessibilityIdentifier("rig.knowledge.citation")
            if showing { Text(verbatim:reference.str("excerpt")).font(.callout) }
        }
    }
    private func find() {
        let term = client.query.trimmingCharacters(in:.whitespacesAndNewlines)
        client.run {
            lease = nil; brief = [:]; answer = [:]; reference = [:]; skipped = []
            let result = try await client.call("onboarding.brief",["query":term])
            guard result.int("version") == 1, !result.str("basis").isEmpty else { throw BridgeError.failed }
            lease = try KnowledgeLease(result,list:false)
            brief = result; query = term; client.query = term
        }
    }
    private var briefing:some View {
        Group {
            HStack {
                Button("Back") { page = .home }
                TextField("Task or topic, blank for overview",text:$client.query).textFieldStyle(.roundedBorder)
                Button("Search locally",action:find).disabled(client.query.utf16.count > 400)
            }
            if !brief.isEmpty && client.query == query {
                Text("As of the last search · refresh after changing any source.").font(.caption)
                if brief.rows("hits").isEmpty { Text("No matching passages. Try another topic.") }
                answers(brief.rows("brief"))
                if !answer.isEmpty && (skipped.isEmpty || answer["questions"] == nil) {
                    Panel {
                        Text(verbatim:"Chat · "+answer.str("model")+(answer["usedFallback"] as? Bool == true ? " · fallback":""))
                        if answer.str("text").isEmpty && answer.rows("questions").isEmpty { Text("No supported answer.") }
                        else if !answer.str("text").isEmpty { answers([answer]) }
                        else { answers(answer.rows("questions")) }
                    }
                }
                if brief["advisor"] as? Bool == true && !query.isEmpty && query.utf16.count <= 300 {
                    HStack {
                        if brief["answerPassages"] != nil && brief.rows("answerPassages").isEmpty {
                            Text("Chat needs a reviewed statement naming its subject or a field directly under a matching heading.")
                                .font(.callout)
                        } else if brief.rows("facts").contains(where:{ $0.str("state") == "reviewed" }) {
                            Button("Review Chat request…") { offer("answer") }
                                .accessibilityIdentifier("rig.knowledge.adviceReview")
                        }
                        if !brief.rows("questions").isEmpty {
                            Button("Review question ranking…") { offer("questions") }
                                .disabled(!skipped.isEmpty)
                                .accessibilityIdentifier("rig.knowledge.orderReview")
                        }
                    }
                    if !skipped.isEmpty {
                        Text("Restore all skipped questions or search again before ranking with Chat.").font(.callout)
                    }
                }
                if !brief.obj("playbook").rows("steps").isEmpty {
                    Button("Edit first-task playbook") {
                        let proposed = brief.obj("playbook")
                        steps = proposed.rows("steps"); title = proposed.str("name")
                        approved = false; page = .playbook
                    }.buttonStyle(.borderedProminent)
                }
                questions
                findings
            }
        }
    }
    private func answers(_ rows:[Record]) -> some View {
        ForEach(rows.indices,id:\.self) { i in
            Text(verbatim:rows[i].str("text")).fixedSize(horizontal:false,vertical:true)
            citations(rows[i].rows("citations"))
        }
    }
    private var questions:some View {
        let rows = brief.rows("questions")
        return ForEach(rows.indices,id:\.self) { i in
            let q = rows[i], key = q.str("questionId")
            Panel {
                Text(verbatim:q.str("prompt")).font(.headline)
                if skipped.contains(key) {
                    Button("Show skipped question") { skipped.remove(key) }
                } else {
                    Text(verbatim:"Check with "+q.str("owner","the owner when known")+". Rig does not contact anyone.")
                    citations(q.rows("citations"))
                    HStack {
                        Button("Answer privately…") { clarify(q) }.accessibilityIdentifier("rig.knowledge.answer")
                        Button("Skip for now") { skipped.insert(key) }
                    }
                }
            }
        }
    }
    private func clarify(_ q:Record) {
        let prior = lease?.id
        client.run {
            let result = try await client.call("onboarding.list")
            try requireLive(prior)
            guard result.str("basis") == lease?.snapshot else { invalidate(prior); return }
            let all = result.rows("sources")
            let parents = try q.rows("citations").map { ref -> Record in
                guard let parent = all.first(where:{ Self.matches($0,ref) }), parent["expired"] as? Bool == false else { throw BridgeError.failed }
                return parent
            }
            guard var base = parents.first, parents.allSatisfy({ source in
                ["scope","group","purpose"].allSatisfy { source.str($0) == base.str($0) }
            }) else { client.notice = "These sources have different scopes. Correct each in its original scope."; return }
            base["projectOnly"] = parents.contains { $0["projectOnly"] as? Bool == true }
            var next = KnowledgeDraft(base,project:project)
            next.answer = ["query":query,"basis":brief.str("basis"),"questionId":q.str("questionId")]
            next.answerHeading = q.str("answerHeading","# "+q.str("subject"))
            next.field = q.str("field"); next.prompt = q.str("prompt")
            next.title = "Clarification · "+next.field; next.owner = q.str("owner"); next.origin = "Private clarification"
            original = [:]; draft = next; page = .compose
        }
    }
    private var findings:some View {
        let facts = brief.rows("facts"), hits = brief.rows("hits"), omitted = brief.obj("omitted")
        return Group {
            Text("Omitted · \(omitted.int("facts")) statements, \(omitted.int("hits")) passages, \(omitted.int("questions")) questions").font(.caption)
            ForEach(facts.indices,id:\.self) { i in
                let row = facts[i]
                Panel {
                    Text(verbatim:row.str("state").capitalized+" · "+row.str("subject"))
                    Text(verbatim:row.str("quote"))
                    citations([row.obj("citation")])
                }
            }
            ForEach(hits.indices,id:\.self) { i in
                let row = hits[i]
                Panel {
                    Text(verbatim:row.str("reason"))
                    Text(verbatim:row.str("excerpt"))
                    citations([row.obj("citation")])
                }
            }
        }
    }

    private func expectedPassages(_ purpose:String) throws -> [String] {
        if purpose == "questions" { return brief.rows("questions").map { $0.str("prompt") } }
        let reviewed = brief.rows("facts").filter { $0.str("state") == "reviewed" }
        guard brief["answerPassages"] != nil else { return reviewed.map { $0.str("quote") } }
        let prepared = brief.rows("answerPassages")
        guard (1...12).contains(prepared.count) else { throw BridgeError.failed }
        return try prepared.map { row in
            guard !row.str("factId").isEmpty, let fact = reviewed.first(where:{ $0.str("factId") == row.str("factId") }),
                  fact["reviewed"] as? Bool == true else { throw BridgeError.failed }
            let text = row.str("text"), quote = fact.str("quote")
            if text.utf8.elementsEqual(quote.utf8) { return text }
            let parts = text.components(separatedBy:"\n")
            let heading = fact.obj("citation").str("heading")
            guard parts.count == 2 || (parts.count == 3 && parts[1].isEmpty),
                  !heading.isEmpty, fact.str("subject").utf8.elementsEqual(heading.utf8),
                  parts.last?.utf8.elementsEqual(quote.utf8) == true else { throw BridgeError.failed }
            let line = parts[0].trimmingCharacters(in:.whitespaces)
            let hashes = line.prefix(while:{ $0 == "#" }).count
            let label = String(line.dropFirst(hashes))
            guard (1...6).contains(hashes), label.hasPrefix(" "),
                  label.trimmingCharacters(in:.whitespaces).utf8.elementsEqual(heading.utf8) else { throw BridgeError.failed }
            return text
        }
    }

    private func offer(_ purpose:String) {
        guard purpose != "questions" || skipped.isEmpty else { return }
        let prior = lease?.id
        let fields:Record = ["query":query,"purpose":purpose,"basis":brief.str("basis")]
        client.run {
            let start = ContinuousClock.now
            let review = try await client.call("onboarding.adviceReview",fields)
            try requireLive(prior)
            let source = try expectedPassages(purpose)
            let expected = source.filter { !$0.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && $0.unicodeScalars.count <= 400 }.prefix(12)
            let passages = review.rows("passages")
            guard review.int("version") == 1, review.str("question").utf8.elementsEqual(query.utf8),
                  review.str("purpose") == purpose, !review.str("previewId").isEmpty, !review.str("instruction").isEmpty,
                  !passages.isEmpty, passages.count == expected.count, passages.enumerated().allSatisfy({ index,p in
                      p.int("ordinal") == index+1 && p.str("text").utf8.elementsEqual(expected[index].utf8)
                  }), Self.routes(review) != nil else { throw BridgeError.failed }
            advice = review; deadline = start + .seconds(90); page = .advice
        }
    }
    private static func routes(_ row:Record) -> WorkChatRoute.Endpoints? {
        WorkChatRoute.Endpoints(row.filter { ["destination","model","pin","fallback"].contains($0.key) })
    }
    private func destination(_ label:String,_ endpoint:WorkChatRoute.Endpoint) -> some View {
        VStack(alignment:.leading) {
            Text(verbatim:label+" · "+endpoint.model).bold()
            Text(verbatim:endpoint.destination)
            if let pin = endpoint.pin { Text(verbatim:pin.label) }
        }
    }
    @ViewBuilder private var advicePanel:some View {
        if let routes = Self.routes(advice) {
            Panel {
                Text(advice.str("purpose") == "answer" ? "Ask Chat using these statements" : "Ask Chat to prioritize these questions").font(.headline)
                destination("Primary",routes.primary)
                if let backup = routes.fallback { destination("Fallback if eligible",backup) }
                Text("Confirm only if these private excerpts and the task can be sent to every displayed destination.")
                Text(verbatim:query).bold()
                let passages = advice.rows("passages")
                ForEach(passages.indices,id:\.self) { i in
                    Text(verbatim:"p\(i+1) · "+passages[i].str("text"))
                }
                DisclosureGroup("Instructions") { Text(verbatim:advice.str("instruction")) }
                HStack {
                    Button("Cancel") { advice = [:]; deadline = nil; page = .brief }
                    Button("Send reviewed input once") { send(routes) }.buttonStyle(.borderedProminent)
                        .accessibilityIdentifier("rig.knowledge.advice")
                }
            }
        }
    }
    private func send(_ routes:WorkChatRoute.Endpoints) {
        guard let deadline, deadline > .now, advice.str("purpose") != "questions" || skipped.isEmpty else { return }
        let prior = lease?.id
        let input:Record = ["query":query,"basis":brief.str("basis"),"purpose":advice.str("purpose"),"previewId":advice.str("previewId")]
        client.run {
            try requireLive(prior)
            self.deadline = nil; advice = [:]; answer = [:]; page = .brief
            let reply = try await client.call("onboarding.advice",input)
            try requireLive(prior)
            let route = reply["usedFallback"] as? Bool == true ? routes.fallback : routes.primary
            guard reply.int("version") == 1, route?.model == reply.str("model") else { throw BridgeError.failed }
            answer = reply
        }
    }
    private func stepField(_ key:String,_ i:Int) -> Binding<String> {
        Binding(get:{ steps.indices.contains(i) ? steps[i].str(key) : "" },set:{ value in
            if steps.indices.contains(i) { approved = false; steps[i][key] = value }
        })
    }
    private var template:some View {
        Group {
            Text("A template is a separate private copy. It does not execute instructions or follow later source changes.")
            TextField("Template name",text:$title).onChange(of:title) { _,_ in approved = false }
            ForEach(steps.indices,id:\.self) { i in
                let row = steps[i]
                Panel {
                    Text(verbatim:"Step \(i+1) · "+(row["required"] as? Bool == true ? "Required":"Optional")+" · " +
                         (row.str("evidence") == "goal" ? "Verified goal":"Review note"))
                    TextField("Step name",text:stepField("label",i))
                    TextField("Prompt",text:stepField("prompt",i),axis:.vertical)
                }
            }
            if client.selection.work && client.model.capabilities.contains("playbooks.v1") && !brief.rows("hits").isEmpty {
                Toggle("I reviewed these steps for this project",isOn:$approved)
                Button("Save private template") {
                    let prior = lease?.id
                    let definition:Record = ["version":1,"name":title,"steps":steps]
                    let fields:Record = ["query":query,"basis":brief.str("basis"),"definition":definition]
                    client.run {
                        try requireLive(prior)
                        lease = nil
                        approved = false; page = .home
                        let receipt = try await client.call("onboarding.playbook",fields)
                        guard !receipt.str("templateId").isEmpty, !receipt.str("revision").isEmpty else { throw BridgeError.failed }
                        client.notice = "Template saved. Start a run separately in Playbooks."
                    }
                }.disabled(!approved).accessibilityIdentifier("rig.knowledge.playbook")
            } else { Text("Open a private task with matching evidence to save this template.") }
            Button("Discard draft and return") { page = .brief }
        }.textFieldStyle(.roundedBorder)
    }
}
