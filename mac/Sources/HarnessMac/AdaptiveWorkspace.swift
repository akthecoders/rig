import AppKit
import SwiftUI

enum AdaptivePage: String, Identifiable, CaseIterable {
    case goals = "Goals", playbooks = "Playbooks", context = "Project map", research = "Research", skills = "Private skills", delivery = "Delivery review"
    var id: Self { self }
    var icon: String {
        switch self {
        case .goals: "scope"
        case .playbooks: "list.bullet.indent"
        case .context: "point.3.connected.trianglepath.dotted"
        case .research: "text.magnifyingglass"
        case .skills: "person.crop.square"
        case .delivery: "checklist"
        }
    }
    var capability: String {
        switch self {
        case .goals: "adaptiveGoals.v1"
        case .playbooks: "playbooks.v1"
        case .context: "projectContext.v1"
        case .research: "research.v1"
        case .skills: "skills.v1"
        case .delivery: "delivery.v1"
        }
    }
}

struct AdaptiveSelection: Equatable {
    let project: String
    let work: Bool
    let generation: String

    init?(projects:[Record], filter:String, taskProject:String?) {
        let taskScope = taskProject.flatMap { filter.isEmpty || $0 == filter ? $0 : nil }
        work = taskScope != nil
        project = taskScope ?? filter
        if project.isEmpty {
            // Only an explicit all-projects view may ask for profile-wide research.
            guard taskProject == nil else { return nil }
            generation = ""
        } else {
            guard let info = privatePresentationProject(projects,id:project) else { return nil }
            generation = info.str("checkoutGeneration")
        }
    }
}

@MainActor
final class AdaptiveWindowReference {
    weak var window: NSWindow?
}

@MainActor @Observable
final class AdaptiveClient: Identifiable {
    let model: RigState
    let project: String
    let work: Bool
    let revision: String
    let title: String
    private let stamp: [String]
    let initial: AdaptivePage
    var page: AdaptivePage
    var availablePages:[AdaptivePage] {
        AdaptivePage.allCases.filter { p in
            model.capabilities.contains(p.capability) && (p == .research || (p == .context ? !project.isEmpty : work))
        }
    }
    private(set) var panelVoice: AdaptivePanelVoice?
    let orientation = PanelOrientation()
    @ObservationIgnored private weak var host: NSWindow?
    @ObservationIgnored private var pending: Task<Void,Never>?
    @ObservationIgnored weak var folderPanel: NSOpenPanel?
    private var keyID: ObjectIdentifier?
    private var active = true
    var busy = false
    var message = ""
    var invalid = false

    init(_ model: RigState, project: String, work: Bool, initial: AdaptivePage, host: NSWindow,
         guidance: AdaptivePanelVoice? = nil) {
        self.initial = initial
        page = initial
        panelVoice = guidance
        self.host = host
        keyID = NSApp.keyWindow.map(ObjectIdentifier.init)
        self.model = model
        self.project = project
        self.work = work
        revision = model.taskRevision
        title = model.projects.first { $0.str("id") == project }?.str("name") ?? "All private projects"
        stamp = Self.scope(model)
    }

    private static func scope(_ m: RigState) -> [String] {
        [m.context,m.activeProject,m.source,m.work.str("workItemId"),m.work.str("taskId"),m.session,m.taskRevision]
    }

    // Key focus can move from the workspace to its adaptive sheet and then
    // to an attached chooser or confirmation without changing the workspace.
    func owns(_ window: NSWindow?) -> Bool {
        var candidate = window
        while let next = candidate {
            if next === host { return true }
            candidate = next.sheetParent ?? next.parent
        }
        return false
    }

    func keyChanged(_ window:NSWindow?) {
        keyID = window.map(ObjectIdentifier.init)
        guard let window, let panel = host?.attachedSheet else { return }
        if window === panel {
            orientation.cover(panel.attachedSheet != nil,panelVoice)
        } else if window.sheetParent === panel || window.parent === panel {
            orientation.cover(true,panelVoice)
        }
    }

    func nestedSheet(_ parent:NSWindow?,open:Bool) {
        guard let parent, parent === host?.attachedSheet else { return }
        orientation.cover(open,panelVoice)
    }

    // Choosers and nested dialogs can belong to this workspace without
    // being the exact sheet that received the one-time microphone handoff.
    func directSheet(_ window:NSWindow,request:CommandPanelRequest?,page expected:AdaptivePage,selection:AdaptiveSelection) -> Bool {
        guard current, let host, host.attachedSheet === window,
              window.sheetParent === host, window.attachedSheet == nil, window === NSApp.keyWindow,
              window.isKeyWindow, window.isVisible, !window.isMiniaturized, window.occlusionState.contains(.visible),
              folderPanel == nil, !orientation.blocked, page == expected, availablePages.contains(page),
              selection.project == project, selection.work == work else { return false }
        if let request {
            return request.window == ObjectIdentifier(host) && initial == request.page.adaptive && page == initial &&
                request.selection == selection
        }
        return PanelEvidence.pages.contains(page.panelID)
    }

    func askAboutPanel(_ route:PanelAudioRoute,selecting:AdaptivePage? = nil,preview:PanelRegion.Choice? = nil) {
        guard let session = AdaptivePanelVoice.oneQuestion(self,route:route,selecting:selecting,preview:preview) else { return }
        orientation.resetNotice()
        panelVoice = session
    }

    var current: Bool {
        active && keyID != nil && !invalid && stamp == Self.scope(model) && NSApp.isActive &&
            host?.isVisible == true && host?.isMiniaturized == false && owns(NSApp.keyWindow)
    }
    func close() {
        panelVoice?.stop()
        active = false
        pending?.cancel()
        pending = nil
        folderPanel?.cancel(nil)
        folderPanel = nil
        message = ""
    }

    func call(_ op: String, _ fields: Record = [:], task: Bool = false) async throws -> Record {
        guard current, !task || work && project == model.source && model.selected else { throw CancellationError() }
        let result = try await model.rpc(op, fields, project: project.isEmpty ? nil : project, scoped: task)
        guard current, !Task.isCancelled else { throw CancellationError() }
        return result
    }

    func perform(_ action: @escaping @MainActor () async throws -> Void) {
        guard current, !busy else { return }
        busy = true
        message = ""
        pending = Task {
            defer { busy = false; pending = nil }
            guard current, !Task.isCancelled else { return }
            do { try await action() }
            catch is CancellationError {}
            catch {
                guard current else { return }
                message = error.localizedDescription
                if let denial = error as? RequestError,
                   ["ACCESS_DENIED","INVALID_CONTEXT","NOT_AVAILABLE","UNAUTHORIZED"].contains(denial.code) {
                    invalid = true
                }
            }
        }
    }
}

struct AdaptiveWorkspace: View {
    let client: AdaptiveClient
    @State private var preview = false
    @Environment(\.isEnabled) private var enabled
    @Environment(\.dismiss) private var dismiss
    private var guiding: Bool { client.panelVoice?.presented == true }
    private var page:AdaptivePage { client.page }
    init(client:AdaptiveClient) { self.client = client }
    private func close() { client.close(); dismiss() }

    var body: some View {
        @Bindable var bound = client
        VStack(alignment:.leading,spacing:13) {
            HStack {
                VStack(alignment:.leading) {
                    Label(page.rawValue,systemImage:page.icon).font(.title2.bold())
                    Text(verbatim:client.current ? (client.work ? client.title+" · "+client.model.work.taskDisplayTitle : client.title) : "")
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if client.busy { ProgressView().controlSize(.small) }
                if !guiding, client.current, !client.orientation.blocked {
                    if preview {
                        Button("Close preview") { preview = false }
                            .accessibilityIdentifier("rig.panelPreview.close")
                    } else if PanelRegion.supported(client) {
                        Button("Preview status",systemImage:"rectangle.dashed") { preview = true }
                            .accessibilityIdentifier("rig.panelPreview.open")
                            .help("Choose a visible region for a local preview. Private text stays hidden.")
                            .disabled(client.busy)
                    } else {
                        Image(systemName:"rectangle.slash").foregroundStyle(.secondary)
                            .accessibilityLabel("Status preview unavailable. No screenshot is taken.")
                            .help("Status preview is limited to private Research, Delivery and Playbooks. Rig takes no screenshots.")
                    }
                }
                Button("Close",action:close)
                    .keyboardShortcut(guiding ? nil : KeyboardShortcut.cancelAction).panelVoiceClose(close)
            }
            if guiding, client.panelVoice?.interaction == true {
                // A marker on a native picker cannot establish which segments
                // fit. Present and measure each available destination instead.
                HStack(spacing:4) {
                    ForEach(client.availablePages) { p in
                        Text(verbatim:p.rawValue).font(.callout).multilineTextAlignment(.center)
                            .fixedSize(horizontal:false,vertical:true).frame(maxWidth:.infinity)
                            .padding(.vertical,5)
                            .background(p == page ? Color.accentColor.opacity(0.28) : Color.secondary.opacity(0.08),
                                        in:RoundedRectangle(cornerRadius:6))
                            .accessibilityAddTraits(p == page ? .isSelected : [])
                            .panelVoiceTab(p)
                    }
                }.accessibilityIdentifier("rig.panelVoice.destinations")
            } else {
                Picker("Workspace view", selection:$bound.page) {
                    ForEach(client.availablePages) { p in Text(p.rawValue).tag(p) }
                }.pickerStyle(.segmented).labelsHidden().disabled(client.busy || guiding).panelVoiceControl(.panels)
            }
            if client.current, let message = client.orientation.message {
                Text(verbatim:message).font(.callout).foregroundStyle(.secondary)
                    .accessibilityIdentifier("rig.panelVoice.orientation")
            }
            if let session = client.panelVoice, session.presented {
                PanelVoiceBar(session:session,client:client).id(ObjectIdentifier(session))
            } else if preview, client.current, !client.orientation.blocked, PanelRegion.supported(client) {
                PanelRegionPreview(client:client)
            } else if PanelEvidence.pages.contains(page.panelID), client.current, !client.orientation.blocked,
                      client.model.capabilities.contains("panelVoice.v1"),
                      client.model.capabilities.contains("panelEvidence.v1") {
                PanelEvidenceInvitation(client:client)
            }
            if client.current && !client.message.isEmpty { Text(verbatim:client.message).foregroundStyle(.orange).accessibilityAddTraits(.updatesFrequently) }
            Divider()
            if client.current && !client.invalid {
                ScrollView {
                    VStack(alignment:.leading,spacing:15) {
                        switch page {
                        case .goals: AdaptiveGoalsView(c:client)
                        case .playbooks: PrivatePlaybooks(client:client)
                        case .context: AdaptiveMapView(c:client)
                        case .research: AdaptiveResearchView(c:client)
                        case .skills: AdaptiveSkillsView(c:client)
                        case .delivery: AdaptiveDeliveryView(c:client)
                        }
                    }.frame(maxWidth:.infinity,alignment:.leading).padding(2)
                }.disabled(client.busy || guiding)
            } else {
                ContentUnavailableView("Reopen this view from the current workspace",systemImage:"lock")
            }
        }.padding(22).frame(minWidth:610,idealWidth:770,minHeight:465,idealHeight:630)
        .environment(client.panelVoice)
        .environment(client.orientation)
        .onChange(of:page) { _,_ in
            preview = false
            client.orientation.resetNotice()
            client.orientation.interrupt(.selection,client.panelVoice)
        }
        .onChange(of:guiding || client.orientation.blocked || !client.current || !PanelRegion.supported(client)) {
            _,blocked in if blocked { preview = false }
        }
        .onReceive(NotificationCenter.default.publisher(for:NSWindow.willBeginSheetNotification)) {
            client.nestedSheet($0.object as? NSWindow,open:true)
        }
        .onReceive(NotificationCenter.default.publisher(for:NSWindow.didEndSheetNotification)) {
            client.nestedSheet($0.object as? NSWindow,open:false)
        }
        .onChange(of:enabled) { _,active in
            if !active { client.orientation.interrupt(.focus,client.panelVoice) }
        }
        .privacySensitive()
        .onDisappear { client.close() }
    }
}

struct AdaptiveRows<Content: View>: View {
    let rows: [Record]
    @ViewBuilder let content: (Record) -> Content
    var body: some View {
        ForEach(Array(rows.enumerated()),id:\.offset) { _,row in content(row) }
    }
}

struct GoalResourceChoice: Identifiable {
    let id, source, name, endpoint, protocolName, mimeType: String
    let callsTool:Bool
    var readNotice:String {
        callsTool ? "Rig rechecks the catalog and calls the read-only rig_read_record tool once for this record (tools/call)." :
            "Rig rechecks the catalog and reads this record once (resources/read)."
    }

    init(_ descriptor: Record, sources: [String]) throws {
        id = descriptor.str("resourceToken")
        source = descriptor.str("source")
        name = descriptor.str("name")
        endpoint = descriptor.str("endpoint")
        protocolName = descriptor.str("protocol")
        mimeType = descriptor.str("mimeType")
        callsTool = descriptor["readMethod"] as? String == "tools/call"
        guard !id.isEmpty, !name.isEmpty, sources.contains(source),
              descriptor["readMethod"] == nil || callsTool && mimeType == "text/plain",
              callsTool == name.hasPrefix("Tool read - "),
              ["current","legacy"].contains(protocolName),
              ["text/plain","text/markdown","application/json"].contains(mimeType),
              let port = URLComponents(string:endpoint)?.port, (1024...65535).contains(port),
              endpoint == "http://127.0.0.1:\(port)/mcp" else { throw BridgeError.failed }
    }
    func matches(_ row: Record) -> Bool {
        (callsTool ? row["readMethod"] as? String == "tools/call" : row["readMethod"] == nil) &&
            source == row.str("source") && name.utf8.elementsEqual(row.str("name").utf8) && endpoint == row.str("endpoint") &&
            protocolName == row.str("protocol") && mimeType == row.str("mimeType")
    }
}

// This is an ephemeral display for one goal revision, separate from the
// reviewed read plan, its authorization and its evidence.
struct GoalOptionReview: Identifiable {
    let id = UUID()
    let goalId, revision, reviewToken, status: String
    let checks: [Record]
    let sources: [String]
    let token: String
    let expiry: Date
    let resources: [GoalResourceChoice]
    let omittedResources: Int
    let matchedResources: Int?

    static func available(_ goal:Record) -> Bool {
        ["open","partial","blocked","preview"].contains(goal.str("status")) &&
            !goal.str("goalId").isEmpty && !goal.str("revision").isEmpty && !goal.str("reviewToken").isEmpty
    }
    func current(_ goal:Record, now:Date = .now) -> Bool {
        Self.available(goal) && goal.str("goalId") == goalId && goal.str("revision") == revision &&
            goal.str("reviewToken") == reviewToken && expiry > now
    }
    init(_ result:Record, goal:Record, compared:Bool, filtered:Bool = false, now:Date = .now) throws {
        let catalog = result.obj("catalog")
        guard result.int("version") == 1, let ms = result["expiresAt"] as? Double, ms > 0,
              ms <= 9_007_199_254_740_991, ms.rounded() == ms,
              let checks = result["checks"] as? [Record], let sources = catalog["sources"] as? [String],
              !catalog.str("status").isEmpty, checks.allSatisfy({ row in
                  let number = row.int("number")
                  return number > 0 && number <= goal.rows("criteria").count && !row.str("advice").isEmpty &&
                      row["skills"] is [Record] && row["connectors"] is [Record] && (compared || row.rows("connectors").isEmpty)
              }) else { throw BridgeError.failed }
        self.checks = checks
        self.sources = sources
        let choices = catalog.rows("resources")
        guard catalog["resources"] == nil || compared && catalog["resources"] is [Record] && choices.count <= 32,
              Set(choices.map { $0.str("resourceToken") }).count == choices.count else { throw BridgeError.failed }
        resources = try choices.map { try GoalResourceChoice($0,sources:sources) }
        if let value = catalog["omittedResources"] {
            guard compared, let count = value as? Int, count >= 0 else { throw BridgeError.failed }
            omittedResources = count
        } else { omittedResources = 0 }
        if compared && filtered {
            guard let count = catalog["matchedResources"] as? Int, count >= choices.count,
                  count - choices.count == omittedResources else { throw BridgeError.failed }
            matchedResources = count
        } else {
            guard catalog["matchedResources"] == nil else { throw BridgeError.failed }
            matchedResources = nil
        }
        status = catalog.str("status")
        token = compared ? "" : catalog.str("token")
        goalId = result.str("goalId")
        revision = result.str("revision")
        reviewToken = result.str("reviewToken")
        expiry = Date(timeIntervalSince1970:ms/1000)
        guard current(goal,now:now), token.isEmpty || (!sources.isEmpty && sources.allSatisfy({ !$0.isEmpty })) else {
            throw RequestError(code:"STALE_REVISION",reason:"Refresh this goal before finding options again.")
        }
    }
}

struct GoalResourceReview {
    let choice: GoalResourceChoice
    let id, digest, text: String
    let observed, expiry: Date

    init(_ row: Record, choice: GoalResourceChoice, options: GoalOptionReview, goal: Record) throws {
        self.choice = choice
        id = row.str("previewId")
        digest = row.str("previewDigest")
        text = row.str("text")
        observed = Date(timeIntervalSince1970:Double(row.int("observedAt"))/1000)
        expiry = Date(timeIntervalSince1970:Double(row.int("expiresAt"))/1000)
        guard row.int("version") == 1, row.str("verification") == "supplied_text_only",
              row.str("goalId") == options.goalId, row.str("revision") == options.revision,
              options.current(goal,now:observed), choice.matches(row), observed.timeIntervalSince1970 > 0,
              expiry > .now, expiry > observed, !id.isEmpty, !text.isEmpty, text.utf8.count <= 8192,
              digest.count == 64, digest.allSatisfy(\.isHexDigit) else { throw BridgeError.failed }
    }
}

private struct GoalOptionsView: View {
    let c: AdaptiveClient
    @Binding var goal: Record
    let save: (Record) -> Void
    @State private var review: GoalOptionReview?
    @State private var resource = ""
    @State private var pending: GoalResourceReview?
    @State private var resourceFilter = ""
    @State private var filterRevision = UUID()

    private var query: String { resourceFilter.trimmingCharacters(in:.whitespacesAndNewlines) }

    private var validFilter: Bool {
        let text = query
        if text.isEmpty { return true }
        guard text.utf16.count <= 96 else { return false }
        var hasWord = false
        for scalar in text.unicodeScalars {
            switch scalar.properties.generalCategory {
            case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
                 .decimalNumber, .letterNumber, .otherNumber:
                hasWord = true
            default:
                if !" ._-".unicodeScalars.contains(scalar) { return false }
            }
        }
        return hasWord
    }

    private func editFilter(_ text: String) {
        guard !resourceFilter.utf8.elementsEqual(text.utf8) else { return }
        filterRevision = UUID()
        clearReview()
        resourceFilter = text
    }

    private func clearReview() {
        review = nil
        resource = ""
        pending = nil
    }

    private func find(comparing previous:GoalOptionReview? = nil) {
        guard c.current, !c.busy, validFilter, GoalOptionReview.available(goal) else { return }
        let filter = query, revision = filterRevision
        var fields: Record = ["goalId":goal.str("goalId"),"expectedRevision":goal.str("revision"),"reviewToken":goal.str("reviewToken")]
        if !filter.isEmpty { fields["resourceFilter"] = filter }
        if let previous {
            guard review?.id == previous.id, previous.current(goal), !previous.token.isEmpty else { review = nil; return }
            fields["connectorToken"] = previous.token
        }
        clearReview()
        c.perform {
            guard filterRevision == revision, goal.str("goalId") == fields.str("goalId"), goal.str("revision") == fields.str("expectedRevision"),
                  goal.str("reviewToken") == fields.str("reviewToken"), previous?.current(goal) != false else { return }
            let response = try await c.call("goal.options",fields,task:true)
            guard filterRevision == revision else { return }
            let result = try GoalOptionReview(response,goal:goal,compared:previous != nil,filtered:!filter.isEmpty)
            if let previous {
                guard previous.current(goal), previous.sources == result.sources else {
                    throw RequestError(code:"STALE_REVISION",reason:"Refresh this goal before comparing sources again.")
                }
            }
            review = result
        }
    }
    private func read(_ choice: GoalResourceChoice, from options: GoalOptionReview) {
        guard c.current, !c.busy, validFilter, options.current(goal), review?.id == options.id, resource == choice.id else { return }
        let filter = query, revision = filterRevision
        clearReview()
        c.perform {
            guard filterRevision == revision, options.current(goal) else { return }
            var fields: Record = ["goalId":options.goalId,"expectedRevision":options.revision,
                                  "reviewToken":options.reviewToken,"resourceToken":choice.id]
            if choice.callsTool { fields["readMethod"] = "tools/call" }
            if !filter.isEmpty { fields["resourceFilter"] = filter }
            let row = try await c.call("goal.resourcePreview",fields,task:true)
            guard filterRevision == revision, options.current(goal) else { return }
            pending = try GoalResourceReview(row,choice:choice,options:options,goal:goal)
        }
    }
    private func describe(_ choice: GoalResourceChoice) -> some View {
        VStack(alignment:.leading,spacing:4) {
            Text(verbatim:choice.source+" · "+choice.name).bold()
            Text(verbatim:choice.endpoint+" · "+choice.protocolName+" · "+choice.mimeType)
                .font(.callout.monospaced()).textSelection(.enabled)
        }
    }
    @ViewBuilder private func resourcePicker(_ options: GoalOptionReview) -> some View {
        if let count = options.matchedResources {
            if count == 0 {
                Text("No matching text resources. Try fewer terms or clear the filter and find options again.")
            } else {
                Text("Showing \(options.resources.count) of \(count) matches, with exact titles first.")
                if options.omittedResources > 0 { Text("Add another term to narrow the list.") }
            }
        } else if options.omittedResources > 0 {
            Text("Showing \(options.resources.count) text resources, with closer matches first. Filter by source or title to find \(options.omittedResources) more.")
                .font(.callout).foregroundStyle(.secondary)
        }
        if !options.resources.isEmpty {
            Divider()
            Picker("Local text resource",selection:$resource) {
                Text("Choose a listed resource").tag("")
                ForEach(options.resources) { item in Text(verbatim:item.source+" · "+item.name).tag(item.id) }
            }
            if let choice = options.resources.first(where: { $0.id == resource }) {
                describe(choice)
                Text(verbatim:choice.readNotice + " Your goal stays private.")
                    .font(.callout)
                HStack {
                    Button(choice.callsTool ? "Call rig_read_record once" : "Read once for review") { read(choice,from:options) }
                        .accessibilityIdentifier("rig.goal.resourcePreview")
                    Button("Cancel",action:clearReview)
                }
            }
        }
    }
    private func preview(_ copy: GoalResourceReview) -> some View {
        VStack(alignment:.leading,spacing:8) {
            Text("Review untrusted text").font(.headline)
            describe(copy.choice)
            if copy.choice.callsTool { Text("Read with rig_read_record · tools/call") }
            Text("Read \(copy.observed.formatted()) · Expires \(copy.expiry.formatted(date:.omitted,time:.standard))")
            Text(verbatim:"Digest · "+copy.digest).font(.caption.monospaced()).textSelection(.enabled)
            Text(verbatim:copy.text).font(.body.monospaced()).textSelection(.enabled)
                .fixedSize(horizontal:false,vertical:true).padding(10)
                .frame(maxWidth:.infinity,alignment:.leading).background(.quaternary,in:RoundedRectangle(cornerRadius:8))
            Text("Keep a private copy for reads in this goal only. Saving replaces any earlier copy of this resource and can reopen checks. Saving sends nothing to models and runs no tools.")
                .font(.callout)
            HStack {
                Button("Save to this goal") {
                    guard c.current, !c.busy, pending?.id == copy.id, copy.expiry > .now else { clearReview(); return }
                    clearReview()
                    save(["previewId":copy.id,"previewDigest":copy.digest])
                }.accessibilityIdentifier("rig.goal.resourceSave")
                Button("Discard",action:clearReview)
            }
        }
    }
    private func check(_ item: Record) -> some View {
        let checks = goal.rows("criteria"), index = item.int("number") - 1
        return VStack(alignment:.leading,spacing:6) {
            if checks.indices.contains(index) {
                Text(verbatim:"Check "+String(index+1)+" · "+checks[index].str("query")).bold()
            }
            Text(verbatim:item.str("advice"))
            AdaptiveRows(rows:item.rows("skills")) { skill in
                Text(verbatim:skill.str("title")+" · Approved revision "+skill.str("revision"))
                if let required = skill["requires"] as? [String], !required.isEmpty { Text(verbatim:"Requires · "+required.joined(separator:", ")) }
                if let excluded = skill["excludes"] as? [String], !excluded.isEmpty { Text(verbatim:"Excludes · "+excluded.joined(separator:", ")) }
            }
            AdaptiveRows(rows:item.rows("connectors")) { option in
                Text(verbatim:option.str("source")+" · "+option.str("name")+" · "+option.str("kind"))
            }
        }
    }
    var body: some View {
        Panel {
            HStack {
                Text("Options for open checks").font(.headline)
                Spacer()
                if pending == nil {
                    Button("Find options") { find() }.disabled(!validFilter).accessibilityIdentifier("rig.goal.findOptions")
                }
            }
            TextField("Filter MCP text resources by source or title (optional)",
                      text:Binding(get:{resourceFilter},set:editFilter))
                .textFieldStyle(.roundedBorder)
                .accessibilityIdentifier("rig.goal.resourceFilter")
                .onSubmit { find() }
            if validFilter {
                Text("Each term must match. Rig filters names on this device. Editing clears the current options and preview.")
                    .font(.callout).foregroundStyle(.secondary)
            } else {
                Text("Use up to 96 characters with at least one letter or number. Spaces, dots, hyphens and underscores are allowed.")
                    .font(.callout)
            }
            if let pending, pending.expiry > .now {
                preview(pending)
            } else {
                Text("Suggestions run no tools, grant no access and add no evidence. Recheck conditions and current controls in Private skills before using a procedure.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            if let review, review.current(goal) {
                Text(verbatim:"MCP catalog · "+review.status.replacingOccurrences(of:"_",with:" "))
                if !review.sources.isEmpty { Text(verbatim:"MCP servers · "+review.sources.joined(separator:", ")) }
                if !review.token.isEmpty {
                    Text("Request metadata from these servers and compare names locally. Your goal text stays in Rig.")
                    Button("Compare MCP names") { find(comparing:review) }.accessibilityIdentifier("rig.goal.compareMCPNames")
                }
                resourcePicker(review)
                if review.checks.isEmpty { Text("There are no open checks to compare.") }
                AdaptiveRows(rows:review.checks) { row in check(row) }
            }
        }
        .task(id:review?.id) {
            guard let shown = review else { return }
            do { try await Task.sleep(for:.seconds(max(0,shown.expiry.timeIntervalSinceNow))) } catch { return }
            if review?.id == shown.id { clearReview() }
        }
        .task(id:pending?.id) {
            guard let copy = pending else { return }
            do { try await Task.sleep(for:.seconds(max(0,copy.expiry.timeIntervalSinceNow))) } catch { return }
            if pending?.id == copy.id {
                clearReview()
                c.message = "The resource preview expired. Find options again for a fresh read."
            }
        }
        .onChange(of:c.busy) { _,busy in if busy { clearReview() } }
        .onDisappear {
            filterRevision = UUID()
            resourceFilter = ""
            clearReview()
        }
    }
}

private struct SavedGoalResources: View {
    let resources: [Record]
    let forget: (Record) -> Void
    @State private var removing = ""

    var body: some View {
        Panel {
            Text("Private copies in this goal").font(.headline)
            Text("These are saved observations. Use Find options to read a fresh copy.")
                .font(.callout).foregroundStyle(.secondary)
            AdaptiveRows(rows:resources) { item in
                let id = item.str("resourceId"), revision = item.str("revision")
                let observed = Date(timeIntervalSince1970:Double(item.int("observedAt"))/1000)
                Divider()
                Text(verbatim:item.str("source")+" · "+item.str("name")).bold()
                Text("\(item.str("mimeType")) · \(item.int("bytes")) bytes · \(observed.formatted())")
                    .font(.callout)
                Text(verbatim:"Revision · "+revision).font(.caption.monospaced()).textSelection(.enabled)
                if !id.isEmpty && !revision.isEmpty {
                    if removing == id {
                        Text("Removing this copy discards its observations and can reopen checks. The server keeps its original.")
                        HStack {
                            Button("Remove from this goal",role:.destructive) {
                                removing = ""
                                forget(["resourceId":id,"resourceRevision":revision])
                            }.accessibilityIdentifier("rig.goal.resourceForget")
                            Button("Cancel") { removing = "" }
                        }
                    } else {
                        Button("Remove copy…") { removing = id }
                    }
                }
            }
        }
    }
}

private struct IncidentGoalReview: View {
    let plan: Record
    let checks: [Record]
    let status: String
    let open: ((String) -> Void)?

    private func utc(_ milliseconds: Int) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from:Date(timeIntervalSince1970:Double(milliseconds)/1000))
    }
    private var expired: Bool {
        plan["validUntil"] != nil && Date.now.timeIntervalSince1970 * 1000 >= Double(plan.int("validUntil"))
    }
    private var title: String {
        if open != nil { return "Review incident follow-up" }
        if status == "cancelled" { return "Stopped incident follow-up" }
        if status == "stale" || expired { return "Previous incident review" }
        return "Reviewed incident evidence"
    }
    var body: some View {
        Panel {
            Text(verbatim:title).font(.headline)
            if open != nil { Text(verbatim:plan.str("outcome")) }
            Text("Provider snapshots · All times in UTC. Recent means reported within 15 minutes of review.")
                .foregroundStyle(.secondary)
            AdaptiveRows(rows:plan.rows("inputs")) { input in
                Text(verbatim:input.str("transition")+" · "+input.str("freshness").capitalized+" at review").bold()
                Text(verbatim:"Reported "+input.str("reportedAt")+" · Received "+utc(input.int("receivedAt"))).font(.caption)
            }
            if plan.int("omitted") > 0 {
                Text("Other receipts outside this review · \(plan.int("omitted"))").font(.caption)
            }
            Text("Checks by snapshot type").font(.headline)
            AdaptiveRows(rows:checks) { check in
                Text(verbatim:check.str("sourceKind").capitalized+" · "+check.str("query"))
            }
            ForEach(Array((plan["gaps"] as? [String] ?? []).enumerated()),id:\.offset) { _, gap in
                Text(verbatim:gap).font(.callout)
            }
            if plan["validUntil"] != nil {
                Text(verbatim:"Review expires "+utc(plan.int("validUntil"))).font(.caption)
            }
            if let open {
                if expired {
                    Text("Review expired. Refresh the evidence.")
                } else {
                    Text("This creates a separate private goal. Review and confirm reads separately. Nothing goes to a model.")
                    Button("Open reviewed follow-up") { open(plan.str("basis")) }
                        .buttonStyle(.borderedProminent).accessibilityIdentifier("rig.goal.intakeOpen")
                }
            }
        }
    }
}

struct AdaptiveGoalsView: View {
    private struct RequirementReview {
        let name, outcome: String
        let brief: Record
        let criteria: [Record]
        let omitted: Int
        let replacing: GoalReviewBasis?
    }

    let c: AdaptiveClient
    @State private var saved = [Record]()
    @State private var goal: Record = [:]
    @State private var intakePlan: Record = [:]
    @State private var files = [Record]()
    @State private var editor = GoalCriteriaDraft()
    private var editing: Bool { editor.basis != nil }
    @State private var confirmStop = false
    @State private var report: Record = [:]
    @State private var requirementFile = ""
    @State private var requirementReview: RequirementReview?

    private var requirements: [Record] {
        files.filter { ["ticket", "contract", "decision"].contains($0.str("kind")) && $0["conflict"] as? Bool == false }
    }

    private func load() async throws {
        report = [:]
        intakePlan = [:]
        let list = try await c.call("goal.list",task:true)
        saved = list.rows("goals")
        files = try await c.call("file.list",task:true).rows("files")
        if !goal.isEmpty { goal = try await c.call("goal.get",["goalId":goal.str("goalId")],task:true) }
        intakePlan = list.obj("intakePlan")
    }
    private func openIncident(_ basis: String) {
        c.perform {
            guard !editing, requirementReview == nil, !basis.isEmpty, basis == intakePlan.str("basis"),
                  intakePlan["validUntil"] == nil || Date.now.timeIntervalSince1970 * 1000 < Double(intakePlan.int("validUntil")) else {
                throw RequestError(code:"STALE_REVISION",reason:"Refresh the evidence and review the current follow-up.")
            }
            goal = try await c.call("goal.open",["expectedTaskRevision":c.revision,"intakeBasis":basis],task:true)
            intakePlan = [:]
            editor = GoalCriteriaDraft()
            confirmStop = false
            try await load()
        }
    }
    private func mutate(_ verb:String, _ extra:Record = [:]) {
        let fields = ["goalId":goal.str("goalId"),"expectedRevision":goal.str("revision")].plus(extra)
        c.perform {
            goal = try await c.call("goal."+verb,fields,task:true)
            try await load()
        }
    }
    private func changeResource(_ operation:String, fields:Record) {
        let id = goal.str("goalId"), revision = goal.str("revision"), token = goal.str("reviewToken")
        guard !id.isEmpty, !revision.isEmpty, !token.isEmpty else { return }
        let request = fields.plus(["goalId":id,"expectedRevision":revision,"reviewToken":token,"expectedTaskRevision":c.revision])
        c.perform {
            guard goal.str("goalId") == id, goal.str("revision") == revision, goal.str("reviewToken") == token else { return }
            report = [:]
            let receipt = try await c.call(operation,request,task:true)
            guard receipt.str("goalId") == id, !receipt.str("revision").isEmpty else { throw BridgeError.failed }
            try await load()
            c.message = operation == "goal.resourceSave" ? "Private copy saved. Review the updated reads." : "Private copy removed."
        }
    }

    private func newGoal(from fileId: String = "") {
        goal = [:]; editor = GoalCriteriaDraft()
        report = [:]; requirementReview = nil
        requirementFile = requirements.contains(where: { $0.str("fileId") == fileId }) ? fileId : ""
    }

    private func previewRequirement(_ fileId: String, replacing: Bool = false) {
        guard requirements.contains(where: { $0.str("fileId") == fileId }) else { return }
        let selected = replacing ? GoalReviewBasis(goal) : nil
        guard !replacing || selected != nil && goal.str("status") == "stale" && goal.obj("brief").str("fileId") == fileId else { return }
        c.perform {
            requirementReview = nil
            let result = try await c.call("goal.brief", ["fileId": fileId], task: true)
            let brief = result.obj("brief"), criteria = result.rows("criteria")
            guard result.int("version") == 1, brief.str("fileId") == fileId, !brief.str("revision").isEmpty, !brief.str("draftRevision").isEmpty,
                  !brief.str("baseDigest").isEmpty, !result.str("name").isEmpty, !result.str("outcome").isEmpty,
                  !criteria.isEmpty, criteria.allSatisfy({ criterion in
                      criterion.str("type") == "research" && criterion["crossCheck"] as? Bool == true && !criterion.str("query").isEmpty
                  }) else { throw BridgeError.failed }
            requirementReview = RequirementReview(name: result.str("name"), outcome: result.str("outcome"),
                brief: brief, criteria: criteria, omitted: result.int("omitted"), replacing: selected)
        }
    }

    private func confirmRequirement(_ review: RequirementReview) {
        c.perform {
            var fields: Record = ["brief": review.brief, "outcome": review.outcome, "criteria": review.criteria]
            if let replacing = review.replacing {
                guard GoalReviewBasis(goal) == replacing, goal.str("status") == "stale" else { throw BridgeError.failed }
                fields = fields.plus(replacing.fields)
                goal = try await c.call("goal.revise", fields, task: true)
            } else {
                guard goal.isEmpty, requirementFile == review.brief.str("fileId") else { throw BridgeError.failed }
                goal = try await c.call("goal.open", fields.plus(["expectedTaskRevision": c.revision]), task: true)
            }
            requirementReview = nil
            try await load()
        }
    }

    private func requirementPanel(_ review: RequirementReview) -> some View {
        Panel {
            Text(review.replacing == nil ? "Review requirement and proposed checks" : "Review updated requirement and checks").font(.headline)
            Text(verbatim: "\(review.name) · Snapshot \(review.brief.str("revision")) · Draft \(review.brief.str("draftRevision"))")
                .font(.caption).foregroundStyle(.secondary)
            Text(verbatim: review.outcome).textSelection(.enabled)
            if review.replacing != nil {
                let current = goal.rows("criteria")
                DisclosureGroup("Current checks · \(current.count)") {
                    AdaptiveRows(rows: current) { criterion in Text(verbatim: criterion.str("query")) }
                }
                Text("Saving replaces these \(current.count) current checks with the \(review.criteria.count) proposed checks below.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            ForEach(Array(review.criteria.enumerated()),id:\.offset) { index,criterion in
                Text(verbatim:"Check \(index+1) · "+criterion.str("query")).textSelection(.enabled)
                if criterion.int("after") > 0 {
                    Text("Only after check \(criterion.int("after")) is satisfied.").font(.callout).foregroundStyle(.secondary)
                }
            }
            Text("Each check looks for supporting passages outside the requirement snapshot.").font(.callout).foregroundStyle(.secondary)
            if review.omitted > 0 {
                Text("Additional requirement points to review · \(review.omitted)").font(.callout).foregroundStyle(.secondary)
            }
            HStack {
                Button(review.replacing == nil ? "Open reviewed goal" : "Revise with reviewed checks") { confirmRequirement(review) }
                    .buttonStyle(.borderedProminent)
                Button("Cancel") { requirementReview = nil }
            }
        }
    }
    private func saveEditor(_ draft: GoalCriteriaDraft) {
        guard let fields = draft.fields(taskRevision:c.revision) else { return }
        c.perform {
            guard draft.basis == editor.basis, requirementReview == nil else { throw BridgeError.failed }
            if let basis = draft.basis {
                guard basis == GoalReviewBasis(goal), goal.obj("intake").isEmpty else { throw BridgeError.failed }
                goal = try await c.call("goal.revise",fields,task:true)
            } else {
                guard goal.isEmpty else { throw BridgeError.failed }
                goal = try await c.call("goal.open",fields,task:true)
            }
            editor = GoalCriteriaDraft()
            try await load()
        }
    }

    private func decision(criterion:String, basis:GoalReviewBasis, verdict:String, reason:String) {
        guard GoalReviewBasis(goal) == basis else { return }
        mutate("decide",basis.fields.plus(["criterionId":criterion,"verdict":verdict,"reason":reason]))
    }

    var body: some View {
        HStack {
            Menu("Saved goals") {
                AdaptiveRows(rows:saved) { g in
                    Button(g.str("outcome")+" · "+g.str("status")) {
                        c.perform {
                            requirementReview = nil
                            goal = try await c.call("goal.get",["goalId":g.str("goalId")],task:true)
                            editor = GoalCriteriaDraft(); report = [:]
                        }
                    }
                }
            }.disabled(saved.isEmpty || editing)
            Button("New goal",systemImage:"plus") { newGoal() }.disabled(editing).panelVoiceControl(.newGoal)
            Spacer()
            Button("Refresh",systemImage:"arrow.clockwise") { c.perform { requirementReview = nil; try await load() } }
                .disabled(editing)
                .help(editing ? "Cancel the current edit to refresh its evidence." : "Reload goals and evidence")
                .panelVoiceControl(.refresh)
        }
        if !editing, requirementReview == nil, intakePlan.int("version") == 1, !intakePlan.rows("inputs").isEmpty,
           goal.isEmpty || ["stale","cancelled"].contains(goal.str("status")) {
            IncidentGoalReview(plan:intakePlan,checks:intakePlan.rows("criteria"),status:"",open:openIncident)
        }
        if let requirementReview {
            requirementPanel(requirementReview)
        } else if goal.isEmpty || editing {
            if !editing, !requirements.isEmpty {
                Panel {
                    Text("Start from a requirement snapshot").font(.headline)
                    Picker("Requirement", selection: $requirementFile) {
                        Text("Choose a saved requirement").tag("")
                        AdaptiveRows(rows: requirements) { source in Text(verbatim: source.str("name")).tag(source.str("fileId")) }
                    }
                    Button("Review suggested checks") { previewRequirement(requirementFile) }.disabled(requirementFile.isEmpty)
                }
            }
            GoalCriteriaEditor(draft:$editor, files:files.filter { $0.str("fileId") != goal.obj("brief").str("fileId") },
                               save:saveEditor,cancel:{ editor = GoalCriteriaDraft() })
        } else {
            Panel {
                Text(verbatim:goal.str("outcome")).font(.title3.bold())
                Text(verbatim:goal.str("status").capitalized+" · Revision "+goal.str("revision")).foregroundStyle(.tint)
                Text(verbatim:goal.str("reason"))
                let budget = goal.obj("budget")
                Text("\(budget.int("spentCalls")) of \(budget.int("calls")) reads · \(budget.int("spentBytes")) of \(budget.int("bytes")) bytes").font(.caption)
                let status = goal.str("status")
                if status != "cancelled" {
                    HStack {
                        if status == "stale" {
                            let previous = goal.obj("brief").str("fileId")
                            if requirements.contains(where: { $0.str("fileId") == previous }) {
                                Button("Review updated requirement") { previewRequirement(previous, replacing: true) }
                            }
                            if goal.obj("intake").isEmpty {
                                Button("Start a new goal") { newGoal(from: previous) }
                            }
                        } else if status == "paused" { Button("Resume") { mutate("resume") } }
                        else {
                            if !goal.str("previewId").isEmpty {
                                Button("Run reviewed reads") { mutate("start",["previewId":goal.str("previewId")]) }.buttonStyle(.borderedProminent)
                            } else if !goal.rows("nodes").isEmpty {
                                Button("Preview reads") { mutate("preview") }.buttonStyle(.borderedProminent)
                            }
                            if goal.obj("intake").isEmpty {
                                Button("Revise") {
                                    guard let draft = GoalCriteriaDraft(revising:goal) else {
                                        c.message = "The current criteria could not be opened safely. Refresh and try again."
                                        return
                                    }
                                    editor = draft
                                    report = [:]
                                }.accessibilityIdentifier("rig.goal.editChecks")
                            }
                            Button("Pause") { mutate("pause") }
                        }
                        Button("Stop",role:.destructive) { confirmStop = true }
                    }
                }
            }
            if !goal.obj("intake").isEmpty {
                IncidentGoalReview(plan:goal.obj("intake"),checks:goal.rows("criteria"),status:goal.str("status"),open:nil)
            }
            let reviewKey = [goal.str("goalId"),goal.str("revision"),goal.str("reviewToken")]
            if GoalOptionReview.available(goal) {
                GoalOptionsView(c:c,goal:$goal) { fields in
                    changeResource("goal.resourceSave",fields:fields)
                }.id(reviewKey)
            }
            if !goal.rows("resources").isEmpty {
                SavedGoalResources(resources:goal.rows("resources")) { fields in
                    changeResource("goal.resourceForget",fields:fields)
                }.id(reviewKey)
            }
            if !goal.obj("brief").isEmpty, !goal.rows("criteria").isEmpty {
                Panel {
                    Text("Reviewed requirement checks").font(.headline)
                    AdaptiveRows(rows: goal.rows("criteria")) { criterion in Text(verbatim: criterion.str("query")) }
                }
            }
            if goal.str("status") != "stale", !goal.rows("nodes").isEmpty {
                Panel {
                    Text("Proposed reads").font(.headline)
                    AdaptiveRows(rows:goal.rows("nodes")) { n in
                        Label(n.str("name")+" · "+String(n.int("bytes"))+" bytes · "+n.str("destination"),systemImage:"doc.text.magnifyingglass")
                    }
                }
            }
            ForEach(Array(goal.rows("results").enumerated()), id: \.offset) { index, row in
                let criteria = goal.rows("criteria")
                if goal.str("status") != "stale", criteria.indices.contains(index) {
                    let criterion = criteria[index]
                    Panel {
                        Text(verbatim:"Check \(index+1) · "+criterion.str("query")).font(.headline)
                        if criterion.int("after") > 0 { Text("Requires check \(criterion.int("after"))").font(.caption) }
                        Text(verbatim:row.str("status").capitalized+" · "+row.str("reason"))
                        AdaptiveRows(rows:row.rows("evidence")) { e in
                            Text(verbatim:e.str("name")+" · "+e.str("revision")+(e.int("line")>0 ? " · Line \(e.int("line"))" : "")).font(.caption.bold())
                            if !e.str("excerpt").isEmpty { Text(verbatim:e.str("excerpt")).font(.body.monospaced()).textSelection(.enabled) }
                        }
                        if row["waiting"] as? Bool != true, ["human","research"].contains(criterion.str("type")),
                           !["paused","cancelled"].contains(goal.str("status")), let basis = GoalReviewBasis(goal) {
                            let key = row.str("criterionId")
                            GoalDecisionEditor { verdict, reason in
                                decision(criterion:key,basis:basis,verdict:verdict,reason:reason)
                            }.id(reviewKey + [key])
                        }
                    }
                }
            }
            Panel {
                Text("Goal report").font(.headline)
                Button("Preview report") { c.perform {
                    report = try await c.call("goal.report",["goalId":goal.str("goalId"),"expectedRevision":goal.str("revision")],task:true)
                } }
                Button("Preview design document") { c.perform {
                    report = try await c.call("goal.report",["goalId":goal.str("goalId"),"expectedRevision":goal.str("revision"),"format":"design"],task:true)
                } }
                if !report.isEmpty {
                    Text(verbatim:report.str("title")).bold()
                    AdaptiveRows(rows:report.rows("blocks")) { b in Text(verbatim:b.str("text")).textSelection(.enabled) }
                    Button("Create private document") { c.perform {
                        let created = try await c.call("document.create",["expectedRevision":"0","previewId":report.str("previewId"),
                                                                         "previewDigest":report.str("previewDigest")],task:true)
                        report = [:]
                        try await c.model.loadDocuments()
                        c.message = "Saved private document "+String(created.str("documentId").prefix(8))+" in this task."
                    } }.buttonStyle(.borderedProminent)
                }
            }.disabled(["stale","cancelled"].contains(goal.str("status")))
            DisclosureGroup("Plan history") {
                AdaptiveRows(rows:goal.rows("history")) { event in
                    Text("Revision "+event.str("revision")+" · "+event.str("operation")+" · "+String((event["added"] as? [String])?.count ?? 0)+" added")
                }
            }
        }
        Color.clear.frame(height:0).onAppear { c.perform { try await load() } }
            .confirmationDialog("Stop this goal?",isPresented:$confirmStop) {
                Button("Stop goal",role:.destructive) { mutate("stop") }
            } message: { Text(verbatim:PanelConfirmation.stopGoal.message) }
            .panelConfirmation(.stopGoal,open:confirmStop,client:c)
    }
}
