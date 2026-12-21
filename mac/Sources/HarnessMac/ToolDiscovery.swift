import SwiftUI

struct ToolDiscovery:View {
    @Bindable var client:KnowledgeSession
    private enum Page { case locations, saved, review, changes, forget }
    private static let sources = [
        ("rig","Rig","Saved MCP connections and direct sources"),
        ("claude","Claude Desktop","~/Library/Application Support/Claude/claude_desktop_config.json"),
        ("cursor","Cursor","~/.cursor/mcp.json"),
        ("vscode","VS Code","~/Library/Application Support/Code/User/mcp.json"),
        ("codex","Codex","~/.codex/config.toml · Direct MCP server tables only"),
        ("cli","Command line tools","Known executable names under /usr/bin, /usr/local/bin and /opt/homebrew/bin"),
        ("organization","Operator inventory","~/.config/rig/tools.json")
    ]
    private struct Choice {
        let stamp, decision:String
    }
    @State private var page:Page = .locations
    @State private var selected:Set<String> = []
    @State private var choices:[String:Choice] = [:]
    @State private var saved:Record = [:]
    @State private var review:Record = [:]
    @State private var removing:Record = [:]
    @State private var ranked = ""
    @State private var deadline:ContinuousClock.Instant?
    @State private var start = Date()

    private var capacity:Int {
        256 - saved.rows("entries").filter { !selected.contains($0.str("location")) }.count
    }
    private var valid:Bool {
        guard let deadline, ContinuousClock.now < deadline, Date() >= start,
              Int(Date().timeIntervalSince1970 * 1000) < review.int("expiresAt") else { return false }
        return !review.str("review").isEmpty && saved.str("basis") == review.str("basis")
    }
    private func reset() {
        deadline = nil
        review = [:]; choices = [:]; saved = [:]; removing = [:]
        page = .locations
    }
    private func expire() {
        reset()
        client.notice = "Review expired. Scan the selected locations again."
    }
    private func accept(_ result:Record,initial:Bool) throws {
        let rows = result.rows("entries"), locations = result.rows("locations")
        let now = Date(), remaining = result.int("expiresAt") - Int(now.timeIntervalSince1970 * 1000)
        guard result.int("version") == 1, !result.str("review").isEmpty, !saved.str("basis").isEmpty,
              result.str("basis") == saved.str("basis"), (1...600000).contains(remaining),
              locations.count == selected.count, Set(locations.map { $0.str("location") }) == selected,
              result["entries"] is [Record], rows.count <= 2304, Set(rows.map { $0.str("id") }).count == rows.count,
              rows.allSatisfy({ selected.contains($0.str("location")) && !$0.str("id").isEmpty && !$0.str("stamp").isEmpty })
        else { throw BridgeError.failed }
        if initial {
            start = now
            deadline = ContinuousClock.now + .milliseconds(remaining)
        } else {
            guard valid, review.int("expiresAt") == result.int("expiresAt") else { throw BridgeError.failed }
            let stamps = Dictionary(uniqueKeysWithValues:rows.map { ($0.str("id"),$0.str("stamp")) })
            choices = choices.filter { stamps[$0.key] == $0.value.stamp }
        }
        review = result
        page = .review
    }
    private func readList(_ term:String) async throws -> Record {
        let result = try await client.call("discovery.list",["query":term])
        guard !result.str("basis").isEmpty, result["entries"] is [Record], result.rows("entries").count <= 256 else { throw BridgeError.failed }
        return result
    }
    private func list() {
        let term = client.query
        client.run {
            saved = try await readList(term)
            ranked = term
            page = .saved
        }
    }

    var body:some View {
        VStack(alignment:.leading) {
            if deadline != nil {
                Text("Review expires \(Date(timeIntervalSince1970:Double(review.int("expiresAt"))/1000).formatted()) · \(choices.count) of \(capacity) choices")
            }
            ScrollView {
                LazyVStack(alignment:.leading,spacing:12) {
                    switch page {
                    case .locations: locations
                    case .saved: catalog
                    case .review: preview
                    case .changes: confirmation
                    case .forget: forget
                    }
                }.frame(maxWidth:.infinity,alignment:.leading).padding(4)
            }.id(page)
        }.task(id:deadline) {
            guard let until = deadline else { return }
            do { try await ContinuousClock().sleep(until:until,tolerance:.zero) } catch { return }
            if !Task.isCancelled && deadline == until { expire() }
        }
    }

    private var locations:some View {
        Group {
            HStack {
                Text("Choose where to look").font(.headline)
                Spacer()
                Button("Saved tools",action:list).accessibilityIdentifier("rig.discovery.list")
            }
            Text("Scan local metadata only. No tool runs, connections or requests. Rig skips secrets, command arguments and environment values.")
            ForEach(Self.sources.indices,id:\.self) { i in
                let (id,title,detail) = Self.sources[i]
                Toggle(isOn:Binding(get:{ selected.contains(id) },set:{ yes in
                    if yes { selected.insert(id) } else { selected.remove(id) }
                })) {
                    VStack(alignment:.leading) {
                        Text(verbatim:title).bold()
                        Text(verbatim:detail).font(.caption.monospaced()).foregroundStyle(.secondary)
                    }
                }.accessibilityIdentifier("rig.discovery.location")
            }
            Button("Scan selected locations") {
                let paths = selected.sorted()
                client.run {
                    saved = try await readList("")
                    let result = try await client.call("discovery.scan",["locations":paths])
                    try accept(result,initial:true)
                }
            }.disabled(selected.isEmpty).buttonStyle(.borderedProminent).accessibilityIdentifier("rig.discovery.scan")
            Text("Configure connections separately in Rig Settings. A saved choice never grants access.").font(.caption)
        }
    }

    private func title(_ row:Record) -> String {
        let group = row.str("kind") == "connector" ? "" : row.str("connectorName")
        let origin = Self.sources.first { $0.0 == row.str("location") }?.1 ?? ""
        return [origin,group,row.str("label")].filter { !$0.isEmpty }.joined(separator:" · ")
    }
    private func status(_ row:Record) -> String {
        row.str("status").capitalized+" · "+String(row.int("withheld"))+" withheld"
    }
    private func summary(_ row:Record) -> some View {
        let state = row["stale"] as? Bool == true ? "Availability unknown" :
            row.str("state") == "accessible" ? "Metadata accessible" :
            row.str("state") == "installed" ? "Executable present":"Configured"
        let risk = row.str("risk") == "change" ? "Possible change" : row.str("risk") == "read" ? "Read needs review":"Unknown effects"
        return VStack(alignment:.leading,spacing:6) {
            Text(verbatim:title(row)).font(.headline)
            Text(verbatim:[row.str("kind"),row.str("category"),state,risk].joined(separator:" · ")).font(.callout)
            Text(verbatim:row.str("description")).foregroundStyle(.secondary)
            if row.int("overlap") > 0 { Text("\(row.int("overlap")) similar entries") }
        }
    }

    private var catalog:some View {
        let rows = saved.rows("entries")
        return Group {
            HStack {
                Button("Locations",action:reset)
                TextField("Task for local ranking",text:$client.query).textFieldStyle(.roundedBorder)
                Button("Rank locally",action:list).disabled(client.query.utf16.count > 500)
                    .accessibilityIdentifier("rig.discovery.rank")
            }
            Text("Private feedback and observed read time help rank this catalog. They break ties between equally relevant, current choices in Research and Goals. Each read still needs approval.")
            if ranked != client.query { Text("Rank again for this task.") }
            else if rows.isEmpty { Text("No saved metadata. Scan a location to begin.") }
            else {
                ForEach(rows.indices,id:\.self) { i in
                    let row = rows[i]
                    Panel {
                        summary(row)
                        Text(verbatim:[row.str("decision").capitalized,
                            row["stale"] as? Bool == true ? "Stale · rescan" : row["proven"] as? Bool == true ? "Confirmed use":"Use unproven",
                            row.str("reason")].joined(separator:" · "))
                        HStack {
                            if row.str("decision") == "kept", row["stale"] as? Bool == false {
                                Button("Useful (\(row.int("useful")))") { update(row,useful:true) }
                                    .accessibilityIdentifier("rig.discovery.useful")
                                Button("Less useful (\(row.int("lessUseful")))") { update(row,useful:false) }
                                    .accessibilityIdentifier("rig.discovery.lessUseful")
                            }
                            Button("Forget…") { removing = row; page = .forget }
                        }
                    }
                }
            }
        }
    }
    private var forget:some View {
        Panel {
            summary(removing)
            Text("Forget this private entry and any MCP capabilities saved under it? The connection itself stays configured.")
            HStack {
                Button("Cancel") { removing = [:]; page = .saved }
                Button("Forget",role:.destructive) { update(removing,useful:nil) }.accessibilityIdentifier("rig.discovery.forget")
            }
        }
    }
    private func update(_ row:Record,useful:Bool?) {
        let fields:Record = ["basis":saved.str("basis"),"id":row.str("id"),"stamp":row.str("stamp")]
        client.run {
            reset()
            let receipt:Record
            if let useful { receipt = try await client.call("discovery.feedback",fields.plus(["useful":useful])) }
            else { receipt = try await client.call("discovery.forget",fields) }
            guard !receipt.str("revision").isEmpty else { throw BridgeError.failed }
            saved = try await readList(client.query)
            ranked = client.query
            page = .saved
            client.notice = useful == nil ? "Entry forgotten.":"Private feedback saved."
        }
    }

    private var preview:some View {
        let rows = review.rows("entries"), reports = review.rows("locations")
        return Group {
            ForEach(reports.indices,id:\.self) { i in
                let row = reports[i]
                Text(verbatim:row.str("location")+" · "+status(row)+" · \(row.int("count")) found")
            }
            Text("Keep or ignore entries individually. Review a connector separately to list its advertised metadata. Recheck after changes.")
            HStack {
                Button("Discard and change locations",action:reset)
                Button("Review changes") { if valid { page = .changes } else { expire() } }
                    .disabled(choices.count > capacity).buttonStyle(.borderedProminent)
            }
            ForEach(rows.indices,id:\.self) { i in
                let row = rows[i]
                Panel {
                    summary(row)
                    controls(row)
                }
            }
        }
    }
    private func connection(_ id:String) -> Record? {
        let rows = review.rows("connections").filter { $0.str("id") == id }
        guard rows.count == 1, let row = rows.first, !row.str("source").isEmpty, !row.str("endpoint").isEmpty,
              ["current","legacy"].contains(row.str("protocol")),
              row.str("pairing") == "unpaired" ||
                (row.str("pairing") == "paired" && row.int("expiresAt") >= review.int("expiresAt"))
        else { return nil }
        return row
    }
    @ViewBuilder private func controls(_ row:Record) -> some View {
        let id = row.str("id")
        Picker("Save as",selection:Binding(get:{ choices[id]?.decision ?? "" },set:{ value in
            guard valid else { expire(); return }
            choices[id] = value.isEmpty ? nil:Choice(stamp:row.str("stamp"),decision:value)
        })) {
            Text("Unselected").tag("")
            Text("Keep").tag("kept")
            Text("Ignore").tag("ignored")
        }.pickerStyle(.segmented).accessibilityIdentifier("rig.discovery.decision")
        if row.str("location") == "rig", row.str("kind") == "connector",
           let index = row["connectorIndex"] as? Int, (0...7).contains(index) {
            if let prior = review.rows("inspections").first(where:{ $0.str("id") == id }) {
                Text(verbatim:"Metadata inspection · "+status(prior))
            }
            if let target = connection(id) {
                DisclosureGroup("Review Rig MCP connection \(index+1)") {
                    VStack(alignment:.leading,spacing:8) {
                        Text(verbatim:target.str("source")+" · "+target.str("protocol")+" MCP").bold()
                        Text(verbatim:target.str("endpoint")).font(.body.monospaced())
                        if target.str("pairing") == "paired" {
                            Text("Uses the paired gateway until \(Date(timeIntervalSince1970:Double(target.int("expiresAt"))/1000).formatted()).")
                        } else { Text("No gateway pairing.") }
                        Text("Trust only a connection you recognize. Sends a handshake and metadata listing requests to this one loopback source. No task, resource reads or tool runs.")
                        Button("Inspect metadata") {
                            guard valid else { expire(); return }
                            let handle = review.str("review")
                            client.run {
                                do {
                                    let next = try await client.call("discovery.inspect",["review":handle,"id":id])
                                    try accept(next,initial:false)
                                } catch { reset(); throw error }
                            }
                        }.accessibilityIdentifier("rig.discovery.inspect")
                    }
                }
            } else { Text("Inspection unavailable. Check the connection and gateway pairing, then scan again.") }
        }
    }

    private var confirmation:some View {
        let rows = review.rows("entries")
        let chosen = rows.filter { choices[$0.str("id")] != nil }
        let removed = saved.rows("entries").filter { selected.contains($0.str("location")) && choices[$0.str("id")]?.stamp != $0.str("stamp") }
        return Group {
            Text(verbatim:"Replace metadata · "+selected.sorted().joined(separator:", ")).font(.headline)
            Text("All unselected entries in these locations will be forgotten, including uninspected capabilities and tools missing from incomplete scans. No access is granted.")
                .foregroundStyle(.orange)
            ForEach(chosen.indices,id:\.self) { i in
                let row = chosen[i]
                Text(verbatim:(choices[row.str("id")]?.decision.capitalized ?? "")+" · "+title(row))
            }
            ForEach(removed.indices,id:\.self) { i in Text(verbatim:"Forget previous · "+title(removed[i])) }
            HStack {
                Button("Back to choices") { page = .review }
                Button(chosen.isEmpty ? "Clear selected locations" : "Save choices") { save(chosen) }
                    .accessibilityIdentifier("rig.discovery.save")
            }
        }
    }

    private func save(_ rows:[Record]) {
        guard valid else { expire(); return }
        let decisions:[[String:String]] = rows.compactMap { row in
            let id = row.str("id")
            guard let choice = choices[id], choice.stamp == row.str("stamp") else { return nil }
            return ["id":id,"stamp":choice.stamp,"decision":choice.decision]
        }
        guard decisions.count == choices.count, decisions.count <= capacity else { return }
        let fields:Record = ["review":review.str("review"),"decisions":decisions]
        client.run {
            guard valid else { expire(); return }
            reset()
            let reply = try await client.call("discovery.save",fields)
            guard !reply.str("revision").isEmpty else { throw BridgeError.failed }
            client.notice = "Tool choices saved on this device."
        }
    }
}
