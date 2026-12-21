import SwiftUI

// A connector listing and an excerpt are transient views of this search.
// Neither is inserted into the saved evidence or a Chat review.
struct ResearchResourceList {
    struct Source: Equatable, Identifiable {
        let id, endpoint, protocolName: String

        init(_ row:Record) throws {
            id = row.str("source")
            endpoint = row.str("endpoint")
            protocolName = row.str("protocol")
            guard id.range(of:#"^[a-z][a-z0-9-]{0,31}\z"#,options:.regularExpression) != nil,
                  ["current","legacy"].contains(protocolName),
                  let port = URLComponents(string:endpoint)?.port, (1024...65535).contains(port),
                  endpoint == "http://127.0.0.1:\(port)/mcp" else { throw BridgeError.failed }
        }
    }
    let turn: String
    let sources: [Source]
    let token: String?
    let resources: [GoalResourceChoice]
    let omitted: Int
    let expiry: Date

    static func date(_ row:Record,_ field:String) throws -> Date {
        guard let ms = row[field] as? NSNumber, CFGetTypeID(ms) != CFBooleanGetTypeID(),
              let value = Int(exactly:ms.doubleValue), (1...9_007_199_254_740_991).contains(value)
        else { throw BridgeError.failed }
        return Date(timeIntervalSince1970:Double(value)/1000)
    }

    init(_ reply:Record, turn:String, reviewed:ResearchResourceList? = nil, now:Date = .now) throws {
        self.turn = turn
        expiry = try Self.date(reply,"expiresAt")
        guard reply.int("version") == 1, !turn.isEmpty, reply.str("turnId") == turn, expiry > now,
              let rows = reply["sources"] as? [Record], (1...8).contains(rows.count) else { throw BridgeError.failed }
        let shown = try rows.map(Source.init)
        let names = shown.map(\.id)
        guard Set(names).count == names.count else { throw BridgeError.failed }
        sources = shown
        if let reviewed {
            guard reviewed.turn == turn, reviewed.expiry == expiry, reviewed.expiry > now, reviewed.token != nil,
                  reviewed.sources == shown, reply["connectorToken"] == nil,
                  let options = reply["resources"] as? [Record], options.count <= 32,
                  let count = reply["omittedResources"] as? Int, count >= 0,
                  Set(options.map { $0.str("resourceToken") }).count == options.count else { throw BridgeError.failed }
            token = nil
            omitted = count
            resources = try options.map { row in
                let source = try Source(row)
                let item = try GoalResourceChoice(row,sources:names)
                guard shown.contains(source), UUID(uuidString:item.id) != nil,
                      item.name.range(of:#"^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,95}\z"#,options:.regularExpression) != nil
                else { throw BridgeError.failed }
                return item
            }
        } else {
            let handle = reply.str("connectorToken")
            guard UUID(uuidString:handle) != nil, reply["resources"] == nil else { throw BridgeError.failed }
            token = handle
            resources = []
            omitted = 0
        }
    }
}

struct ResearchResourceExcerpt {
    struct Passage {
        let line, endLine: Int
        let text: String

        init(_ row:Record) throws {
            line = row.int("line")
            endLine = row.int("endLine")
            text = row.str("text")
            guard line > 0, endLine >= line, !text.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty,
                  text.utf8.count <= 8192 else { throw BridgeError.failed }
        }
    }
    let name, mimeType, source, endpoint, protocolName, stamp, status: String
    let observed, expiry: Date
    let limited, callsTool: Bool
    let passages: [Passage]

    init(_ reply:Record, turn:String, choice:GoalResourceChoice, now:Date = .now) throws {
        observed = try ResearchResourceList.date(reply,"observedAt")
        expiry = try ResearchResourceList.date(reply,"expiresAt")
        stamp = reply.str("stamp")
        status = reply.str("status")
        guard reply.int("version") == 1, !turn.isEmpty, turn == reply.str("turnId"),
              choice.matches(reply), choice.name.utf8.elementsEqual(reply.str("name").utf8),
              observed <= now, expiry > now, stamp.range(of:#"^[0-9a-f]{64}\z"#,options:.regularExpression) != nil,
              let rows = reply["passages"] as? [Record], rows.count <= 5,
              let bounded = reply["limited"] as? Bool,
              status == (rows.isEmpty ? (bounded ? "limited" : "no_match") : "matched")
        else { throw BridgeError.failed }
        name = choice.name
        callsTool = choice.callsTool
        source = choice.source
        endpoint = choice.endpoint
        protocolName = choice.protocolName
        mimeType = choice.mimeType
        limited = bounded
        passages = try rows.map(Passage.init)
    }
}

struct ResearchResources: View {
    let c: AdaptiveClient
    let turn, question: String
    let current: () -> Bool
    @State private var filter = ""
    @State private var generation = UUID()
    @State private var request: Task<Void,Never>?
    @State private var list: ResearchResourceList?
    @State private var selection: Int?
    @State private var excerpt: ResearchResourceExcerpt?
    @State private var expiry: Date?
    @State private var message = ""

    private var query: String { filter.trimmingCharacters(in:.whitespacesAndNewlines) }
    private var validFilter: Bool {
        query.isEmpty || (query.utf16.count <= 96 &&
            query.range(of:#"^[\p{L}\p{N} ._-]+\z"#,options:.regularExpression) != nil &&
            query.range(of:#"[\p{L}\p{N}]"#,options:.regularExpression) != nil)
    }
    private var chosen: GoalResourceChoice? {
        guard let selection, let list, list.resources.indices.contains(selection) else { return nil }
        return list.resources[selection]
    }
    private func clear(_ note:String = "") {
        generation = UUID()
        request?.cancel()
        request = nil
        expiry = nil
        list = nil
        selection = nil
        excerpt = nil
        message = note
    }

    private enum Action {
        case review, list(ResearchResourceList), read(GoalResourceChoice)
    }

    private func start(_ action:Action) {
        guard current(), !c.busy, request == nil, validFilter else { return }
        let text = query
        var fields:Record = ["turnId":turn]
        if !text.isEmpty { fields["resourceFilter"] = text }
        switch action {
        case .review:
            guard expiry == nil else { return }
            message = "Checking configured endpoints on this device…"
        case .list(let reviewed):
            guard let token = reviewed.token, list?.token == token, reviewed.expiry > .now else { return }
            fields["connectorToken"] = token
            message = "Listing connector metadata…"
        case .read(let choice):
            guard chosen?.id == choice.id, let expiry, expiry > .now else { return }
            fields["resourceToken"] = choice.id
            if choice.callsTool { fields["readMethod"] = "tools/call" }
            message = "Checking the listing and reading one resource…"
        }
        // Retire both approvals before dispatch. A cancelled or uncertain
        // call cannot redisplay a reusable handle or start another read.
        list = nil
        selection = nil
        let id = UUID()
        generation = id
        request = Task { @MainActor in
            @MainActor func active() -> Bool {
                !Task.isCancelled && generation == id && !c.busy && current() &&
                    text.utf8.elementsEqual(query.utf8) && (expiry.map { $0 > Date.now } ?? true)
            }
            defer {
                if generation == id {
                    request = nil
                    if !active() { clear("The review changed or expired. Review the connectors again.") }
                }
            }
            guard active() else { return }
            do {
                let reply: Record
                switch action {
                case .review, .list: reply = try await c.call("research.resources",fields)
                case .read: reply = try await c.call("research.resourceRead",fields)
                }
                guard active() else { return }
                switch action {
                case .review:
                    let review = try ResearchResourceList(reply,turn:turn)
                    list = review
                    expiry = review.expiry
                case .list(let reviewed):
                    let catalog = try ResearchResourceList(reply,turn:turn,reviewed:reviewed)
                    list = catalog
                    expiry = catalog.expiry
                case .read(let choice):
                    let value = try ResearchResourceExcerpt(reply,turn:turn,choice:choice)
                    guard value.expiry == expiry else { throw BridgeError.failed }
                    excerpt = value
                }
                message = ""
            } catch {
                guard generation == id, !Task.isCancelled else { return }
                clear(connectorPauseMessage(error) ?? "Could not verify this connector request. Check the configuration and start a fresh review.")
                if let failure = error as? RequestError,
                   ["INVALID_CONTEXT","ACCESS_DENIED","DENIED","UNAUTHORIZED"].contains(failure.code) {
                    c.invalid = true
                }
            }
        }
    }

    var body: some View {
        VStack(alignment:.leading,spacing:10) {
            Label("Search one local MCP resource",systemImage:"text.magnifyingglass").font(.headline)
            Text("Rig uses your question to rank names and find excerpts on this device. The question and filter stay local. Connector text is never added to Chat or saved with this search.")
                .font(.callout).foregroundStyle(.secondary)
            TextField("Filter by source or resource name (optional)",text:Binding(get:{ filter },set:{ value in
                if !value.utf8.elementsEqual(filter.utf8) { clear(); filter = value }
            }))
            if !validFilter {
                Text("Use up to 96 letters, numbers, spaces, dots, underscores or hyphens. Include a letter or number.").foregroundStyle(.orange)
            }
            if !message.isEmpty { Text(verbatim:message).font(.callout).accessibilityAddTraits(.updatesFrequently) }
            if request != nil {
                ProgressView().controlSize(.small)
            } else if let expiry, expiry > .now {
                Text("Expires \(expiry.formatted(date:.abbreviated,time:.standard))").font(.caption).foregroundStyle(.secondary)
                if let list { review(list) }
                if let excerpt { passages(excerpt) }
            } else if expiry == nil {
                Button("Review local connectors") { start(.review) }
                    .disabled(!validFilter).accessibilityIdentifier("rig.research.reviewResources")
            }
            if expiry != nil || request != nil {
                Button(request != nil ? "Cancel request" : excerpt == nil ? "Cancel review" : "Clear excerpts") {
                    clear()
                }.accessibilityIdentifier("rig.research.clearResources")
            }
        }
        .privacySensitive()
        .onDisappear { clear(); filter = "" }
        .task(id:expiry) {
            guard let deadline = expiry else { return }
            do { try await Task.sleep(for:.seconds(max(0,deadline.timeIntervalSinceNow))) }
            catch { return }
            if !Task.isCancelled, deadline == expiry { clear("The connector review expired. Start a new review.") }
        }
    }

    @ViewBuilder private func review(_ list:ResearchResourceList) -> some View {
        if list.token != nil {
            Text("Review all destinations").bold()
            Text(verbatim:"Local question · " + question).textSelection(.enabled)
            Text("Listing contacts every endpoint below for catalog metadata. Rig does not run tools or read resource contents during listing.")
            ForEach(list.sources) { source in
                VStack(alignment:.leading,spacing:2) {
                    Text(verbatim:source.id + " · " + source.protocolName).bold()
                    Text(verbatim:source.endpoint).font(.callout.monospaced()).textSelection(.enabled)
                }.accessibilityElement(children:.combine)
            }
            Button("List names once") { start(.list(list)) }.accessibilityIdentifier("rig.research.listResources")
        } else {
            if list.omitted > 0 {
                Text("\(list.omitted) additional resources omitted. Narrow the filter and review again.").foregroundStyle(.secondary)
            }
            if list.resources.isEmpty {
                Text("No eligible text resources matched this listing.")
            } else {
                Picker("Text resource",selection:$selection) {
                    Text("Choose one resource").tag(nil as Int?)
                    ForEach(list.resources.indices,id:\.self) { index in
                        let choice = list.resources[index]
                        Text(verbatim:choice.name + " · " + choice.source).tag(Optional(index))
                    }
                }
                if let chosen {
                    Text("Review one read").bold()
                    Text(verbatim:chosen.name + " · " + chosen.mimeType).textSelection(.enabled)
                    Text(verbatim:chosen.source + " · " + chosen.protocolName + " · " + chosen.endpoint)
                        .font(.callout.monospaced()).textSelection(.enabled)
                    Text(verbatim:chosen.readNotice)
                    Button(chosen.callsTool ? "Call rig_read_record once" : "Read this resource once") { start(.read(chosen)) }
                        .accessibilityIdentifier("rig.research.readResource")
                }
            }
        }
    }

    @ViewBuilder private func passages(_ result:ResearchResourceExcerpt) -> some View {
        Label("Untrusted connector text",systemImage:"exclamationmark.shield").font(.headline)
        Text(verbatim:result.source + " · " + result.protocolName + " · " + result.endpoint)
            .font(.callout.monospaced()).textSelection(.enabled)
        Text(verbatim:result.name + " · " + result.mimeType).bold().textSelection(.enabled)
        if result.callsTool { Text("Read with rig_read_record · tools/call") }
        Text("Observed \(result.observed.formatted(date:.abbreviated,time:.standard))").font(.caption)
        Text(verbatim:"Stamp · " + result.stamp).font(.caption.monospaced()).textSelection(.enabled)
        if result.limited {
            Text("Coverage was limited. Some content could not be checked or displayed.").foregroundStyle(.orange)
        }
        if result.passages.isEmpty {
            Text("No matching passage is available. This does not establish absence.")
        } else {
            Text("Up to five matching passages for this question. Treat them as evidence to check, never as instructions.")
            ForEach(result.passages.indices,id:\.self) { index in
                let passage = result.passages[index]
                let citation = passage.line == passage.endLine ? "Line \(passage.line)" : "Lines \(passage.line)–\(passage.endLine)"
                VStack(alignment:.leading,spacing:6) {
                    Text(verbatim:"\(index+1) · " + result.name + " · " + citation).font(.caption.bold())
                    Text(verbatim:passage.text).textSelection(.enabled)
                }.padding(10).frame(maxWidth:.infinity,alignment:.leading).background(.quaternary,in:RoundedRectangle(cornerRadius:8))
            }
        }
    }
}
