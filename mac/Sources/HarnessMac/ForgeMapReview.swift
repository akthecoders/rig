import AppKit
import SwiftUI

// Only the locally selected project and optional active task can be shown.
// Never pass through response strings as labels or render an arbitrary payload.
struct ProjectPairingReference {
    struct Source {
        let id, kind, name:String
        let instance:String?
    }
    let sources:[Source]
    let deadline:ContinuousClock.Instant
    let began, expires:Date
    var live:Bool { .now < deadline && Date() >= began && Date() < expires }

    private static func identifier(_ value:String) -> Bool {
        guard let uuid = UUID(uuidString:value), uuid.uuidString.lowercased() == value else { return false }
        return uuid.uuid.6 >> 4 == 4 && uuid.uuid.8 >> 6 == 2
    }
    private static func integer(_ value:Any?) -> Int? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              let n = value as? Int, n >= 0 else { return nil }
        return n
    }
    init(_ reply:Record,map:Record,profileID:String,projectID:String,checkoutGeneration:String,
         target:[String:String]?,started:ContinuousClock.Instant = .now,began:Date = .now) throws {
        let fields:Set<String> = ["version","profileId","projectId","generation","checkoutGeneration","validForMs","sources"]
        guard Set(reply.keys) == (target == nil ? fields : fields.union(["journey"])),
              Self.integer(reply["version"]) == 1,
              Self.identifier(profileID), Self.identifier(projectID),
              reply.str("profileId") == profileID, reply.str("projectId") == projectID,
              let generation = Self.integer(map["generation"]), Self.integer(reply["generation"]) == generation,
              let checkout = Int64(checkoutGeneration), checkout >= 0, String(checkout) == checkoutGeneration,
              reply.str("checkoutGeneration") == checkoutGeneration,
              let duration = Self.integer(reply["validForMs"]), (1...60000).contains(duration),
              let rows = reply["sources"] as? [Record], let local = map["sources"] as? [Record],
              rows.count <= min(24,local.count), Set(rows.map { $0.str("sourceId") }).count == rows.count else { throw BridgeError.failed }
        if var journey = target {
            guard Set(journey.keys) == ["workItemId","taskId","sessionId"], journey.values.allSatisfy(Self.identifier)
            else { throw BridgeError.failed }
            journey["projectId"] = projectID
            guard reply["journey"] as? [String:String] == journey else { throw BridgeError.failed }
        }
        self.began = began
        var expiry = began.addingTimeInterval(Double(duration)/1000)
        var result:[Source] = []
        for row in rows {
            let id = row.str("sourceId"), kind = row.str("kind")
            let matches = local.filter { $0.str("id") == id }
            guard Self.identifier(id), ["repo","service"].contains(kind),
                  matches.count == 1, let source = matches.first, source.str("kind") == kind,
                  !source.str("name").isEmpty else { throw BridgeError.failed }
            let instance = source.obj("checkout")["instance"] as? String
            if kind == "repo" {
                guard source.str("mode") == "snapshot", source.obj("tracking").str("status") != "waiting",
                      let instance, instance.utf8.count == 64,
                      instance.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
                      Set(row.keys) == ["kind","sourceId","checkoutInstance"], row.str("checkoutInstance") == instance
                else { throw BridgeError.failed }
            } else {
                guard source.str("mode") == "reference", instance == nil,
                      Set(row.keys) == ["kind","sourceId"] else { throw BridgeError.failed }
            }
            if let ms = Self.integer(source["expiresAt"]) {
                expiry = min(expiry,Date(timeIntervalSince1970:Double(ms)/1000))
            }
            let ref = map.obj("sourceRefs").str(id)
            let title = source.str("name") + (ref.isEmpty ? "" : " · #"+ref)
            result.append(Source(id:id,kind:kind,name:title,instance:instance))
        }
        deadline = min(started + .milliseconds(duration),started + .seconds(max(0,expiry.timeIntervalSince(began))))
        expires = expiry
        sources = result
        guard live else { throw BridgeError.failed }
    }
}

struct ProjectPairingView:View {
    let c:AdaptiveClient
    let map:Record
    private struct Scope:Equatable {
        let window:ObjectIdentifier
        let profile, checkout, localRevision:String
        let target:[String:String]?
    }
    @State private var request:UUID?
    @State private var reference:ProjectPairingReference?
    @State private var held:Scope?

    private var scope:Scope? {
        let m = c.model
        guard c.current, c.page == .context, !c.orientation.blocked, c.folderPanel == nil,
              c.panelVoice?.presented != true, !m.busy, m.pendingVoiceSessions.isEmpty,
              [m.voice,m.workVoice,m.guide.voice].allSatisfy({ $0.idle && !$0.conversing && !$0.microphoneOn }),
              let sheet = NSApp.keyWindow, sheet.isKeyWindow, sheet.isVisible, sheet.occlusionState.contains(.visible),
              sheet.attachedSheet == nil, let host = sheet.sheetParent, host.attachedSheet === sheet, c.owns(host),
              let project = privatePresentationProject(m.projects,id:c.project),
              let selection = AdaptiveSelection(projects:m.projects,filter:m.activeProject,taskProject:c.work ? m.source : nil),
              selection.project == c.project, selection.work == c.work, !m.profileID.isEmpty, !m.context.isEmpty,
              !c.work || m.selected && c.project == m.source && m.taskRevision == c.revision else { return nil }
        let task = c.work ? ["workItemId":m.work.str("workItemId"),"taskId":m.work.str("taskId"),"sessionId":m.session] : nil
        return Scope(window:ObjectIdentifier(sheet),profile:m.profileID,checkout:selection.generation,
                     localRevision:project.str("localRevision"),target:task)
    }
    private func hide() {
        request = nil
        reference = nil
        held = nil
    }
    private func show() {
        guard !c.busy, held == nil, let selected = scope else { return }
        let token = UUID()
        held = selected
        request = token
        c.perform {
            defer {
                if request == token {
                    request = nil
                    if reference == nil { held = nil }
                }
            }
            guard request == token, scope == selected else { return }
            let started = ContinuousClock.now, began = Date()
            let reply = try await c.call("context.pairing",["generation":map.int("generation")],task:c.work)
            guard request == token, scope == selected else { return }
            reference = try ProjectPairingReference(reply,map:map,profileID:selected.profile,projectID:c.project,
                                                     checkoutGeneration:selected.checkout,target:selected.target,started:started,began:began)
        }
    }
    private func value(_ key:String,_ identifier:String) -> some View {
        LabeledContent(key) {
            Text(verbatim:identifier).font(.callout.monospaced()).textSelection(.enabled)
                .fixedSize(horizontal:false,vertical:true)
        }
    }
    var body:some View {
        Panel {
            HStack {
                Label("Private pairing IDs",systemImage:"lock").font(.headline)
                Spacer()
                if held != nil {
                    Button("Hide IDs",action:hide).accessibilityIdentifier("rig.pairing.hide")
                } else {
                    Button("Show IDs",action:show).disabled(scope == nil || c.busy)
                        .accessibilityIdentifier("rig.pairing.show")
                }
            }
            if let held, held == scope, let reference, reference.live {
                Text("For private operator setup only. Keep these IDs on this device. Hidden at \(reference.expires,style:.time).")
                    .font(.callout).foregroundStyle(.secondary)
                value("profileId",held.profile)
                value("projectId",c.project)
                value("checkoutGeneration",held.checkout)
                value("generation",String(map.int("generation")))
                if let task = held.target {
                    Divider()
                    Text("Site journey · Current task").bold()
                    ForEach(["workItemId","taskId","sessionId"],id:\.self) { key in value(key,task[key] ?? "") }
                } else { Text("Open this map from a task to see its site journey IDs.").font(.callout) }
                ForEach(reference.sources,id:\.id) { source in
                    Divider()
                    Text(verbatim:source.name+" · "+source.kind).bold()
                    value("sourceId",source.id)
                    if let instance = source.instance { value("checkoutInstance",instance) }
                }
                if reference.sources.isEmpty { Text("No repository or service IDs available.").font(.callout) }
            } else {
                Text("Show this project’s identifiers for operator setup. No connection is made or authorized.")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .privacySensitive()
        .task(id:reference?.deadline) {
            guard let end = reference?.deadline else { return }
            do { try await ContinuousClock().sleep(until:end,tolerance:.zero) } catch { return }
            if !Task.isCancelled, reference?.deadline == end { hide() }
        }
        .onChange(of:scope) { _,current in if current != held { hide() } }
        .onChange(of:c.busy) { _,busy in if busy && request == nil { hide() } }
        .onReceive(NotificationCenter.default.publisher(for:NSWindow.didResignKeyNotification)) { event in
            if let window = event.object as? NSWindow, held?.window == ObjectIdentifier(window) { hide() }
        }
        .onReceive(NotificationCenter.default.publisher(for:NSApplication.willResignActiveNotification)) { _ in hide() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.willSleepNotification)) { _ in hide() }
        .onDisappear { hide() }
    }
}

// A selection is supplied only by the daemon. The client can return its
// one-use handle, never an edited destination, service or Git selector.
struct ForgeMapReview {
    struct Observation {
        let rows, changes:[Record]
        let previewID:String
        let retry:Int
        var affected:Set<String> { Set(changes.map { $0.str("repositorySourceId") }) }
    }
    let id, origin, organization, subject:String
    let generation:Int
    let sources:[Record]
    let expiresAt:Int
    let start:Date
    let deadline:ContinuousClock.Instant
    private let bindings:[String:Record]
    private static func commit(_ value:String) -> Bool {
        [40,64].contains(value.utf8.count) && value.contains(where:{ $0 != "0" }) &&
            value.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
    private static func destination(_ origin:String) -> Bool {
        if origin == "https://api.github.com" { return true }
        guard let port = Int(origin.split(separator:":").last ?? ""), (1024...65535).contains(port) else { return false }
        return origin == "http://127.0.0.1:\(port)"
    }
    private static func path(_ value:String) -> Bool {
        value.split(separator:"/",omittingEmptySubsequences:false).allSatisfy { part in
            !part.isEmpty && part != "." && part != ".." && part.utf8.allSatisfy {
                (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || [45,46,95].contains($0)
            }
        }
    }
    init(_ reply:Record,map:Record,now:Date = Date()) throws {
        start = now
        id = reply.str("reviewId"); origin = reply.str("origin")
        organization = reply.str("organization"); subject = reply.str("subject")
        generation = reply.int("generation"); sources = reply.rows("sources")
        expiresAt = reply.int("expiresAt")
        let ms = Int(now.timeIntervalSince1970 * 1000)
        guard reply["available"] as? Bool == true, reply.int("version") == 1,
              UUID(uuidString:id) != nil, Self.destination(origin), !organization.isEmpty, !subject.isEmpty,
              reply["generation"] as? Int == map.int("generation"), map["generation"] != nil,
              (1...8).contains(sources.count), expiresAt > ms, expiresAt <= ms + 60000 else { throw BridgeError.failed }
        deadline = .now + .milliseconds(expiresAt-ms)
        var pinned:[String:Record] = [:]
        func resolve(_ key:String,_ kind:String) throws -> Record {
            let matches = map.rows("sources").filter { $0.str("id") == key }
            guard UUID(uuidString:key) != nil, pinned[key] == nil, matches.count == 1,
                  let row = matches.first, !row.str("name").isEmpty, row.str("kind") == kind,
                  row.str("mode") == (kind == "repo" ? "snapshot":"reference") else { throw BridgeError.failed }
            pinned[key] = row
            return row
        }
        for item in sources {
            let key = item.str("sourceId"), repo = try resolve(key,"repo")
            let local = item.obj("local"), saved = repo.obj("checkout")
            let root = "/repos/"+item.str("repository")
            let refs = ["base","head"].map { root+"/git/ref/heads/"+item.str($0) }
            guard !item.str("repoId").isEmpty, !item.str("accountId").isEmpty,
                  Self.path(item.str("repository")), item.str("repository").split(separator:"/").count == 2, refs[0] != refs[1],
                  item["paths"] as? [String] == [root]+refs,
                  local.int("checkedAt") > 0, local.int("checkedAt") <= ms,
                  local.str("branch") == saved.str("branch"), local.str("commit") == saved.str("commit"),
                  Self.commit(local.str("commit")), repo.obj("tracking").str("status") != "waiting",
                  item["baseServiceId"] != nil || item["headServiceId"] != nil else { throw BridgeError.failed }
            for side in ["base","head"] {
                let expected = item.str(side+"Commit")
                guard Self.path(item.str(side)), Self.commit(expected), expected.count == local.str("commit").count else { throw BridgeError.failed }
                if item[side+"ServiceId"] != nil { _ = try resolve(item.str(side+"ServiceId"),"service") }
            }
        }
        bindings = pinned
    }
    var live:Bool { Date() >= start && Int(Date().timeIntervalSince1970*1000) < expiresAt && .now < deadline }
    func name(_ id:String) -> String { bindings[id]?.str("name") ?? "" }
    func matches(_ map:Record) -> Bool {
        guard map["generation"] as? Int == generation else { return false }
        return bindings.allSatisfy { key,prior in
            let rows = map.rows("sources").filter { $0.str("id") == key }
            guard rows.count == 1, let row = rows.first else { return false }
            // A successful tracking poll may renew checkedAt without changing the snapshot.
            let keys = ["name","kind","mode","version","checkout","remote","deployment","expiresAt"]
            return NSDictionary(dictionary:prior.filter { keys.contains($0.key) }).isEqual(to:row.filter { keys.contains($0.key) }) &&
                ["id","status"].allSatisfy { prior.obj("tracking").str($0) == row.obj("tracking").str($0) }
        }
    }
    func observation(_ result:Record) throws -> Observation {
        let rows = result.rows("rows"), changes = result.rows("proposals")
        let token = result.str("previewId"), retry = result.int("retryAfterSeconds")
        guard result.int("version") == 1, result["generation"] as? Int == generation,
              result.int("expiresAt") == expiresAt, rows.count == sources.count,
              result["proposals"] is [Record], Set(changes.map { $0.str("sourceId") }).count == changes.count,
              changes.isEmpty ? result["previewId"] == nil : (result["retryAfterSeconds"] == nil && UUID(uuidString:token) != nil && token != id)
        else { throw BridgeError.failed }
        var matched = 0
        for (item,row) in zip(sources,rows) {
            let key = item.str("sourceId"), status = row.str("status"), observed = row.obj("revision")
            guard row.str("sourceId") == key else { throw BridgeError.failed }
            if ["unavailable","rate_limited"].contains(status) {
                guard row["revision"] == nil else { throw BridgeError.failed }
                continue
            }
            var moved = false
            guard row.int("observedAt") > 0, row.int("observedAt") < expiresAt else { throw BridgeError.failed }
            for side in ["base","head"] {
                let commit = observed.str(side+"Commit"), expected = item.str(side+"Commit")
                guard Self.commit(commit), commit.count == expected.count,
                      row[side+"Moved"] as? Bool == (commit != expected) else { throw BridgeError.failed }
                moved = moved || commit != expected
                let service = item.str(side+"ServiceId")
                guard !service.isEmpty, let change = changes.first(where:{ $0.str("sourceId") == service }) else { continue }
                let branch = item.str(side), old = bindings[service]?.obj("remote") ?? [:]
                guard change.str("repositorySourceId") == key, change.str("commit") == commit,
                      change.int("observedAt") == row.int("observedAt"),
                      [branch,"refs/heads/"+branch].contains(change.str("ref")),
                      old.isEmpty || (old.str("ref") == change.str("ref") && old.str("repositorySourceId") == key),
                      change["previousCommit"] as? String == old["commit"] as? String else { throw BridgeError.failed }
                matched += 1
            }
            guard status == (moved ? "moved":"matched") else { throw BridgeError.failed }
        }
        guard matched == changes.count else { throw BridgeError.failed }
        return Observation(rows:rows,changes:changes,previewID:token,retry:retry)
    }
}

struct ForgeMapView:View {
    let c:AdaptiveClient
    let map:Record
    let reload:@MainActor () async throws -> Void
    @State private var review:ForgeMapReview?
    @State private var observation:ForgeMapReview.Observation?
    @State private var operation:UUID?

    private var ready:Bool {
        c.current && c.page == .context && !c.orientation.blocked && c.panelVoice?.presented != true &&
            c.folderPanel == nil && NSApp.keyWindow?.sheetParent != nil && NSApp.keyWindow?.attachedSheet == nil
    }
    private func reset() { operation = nil; review = nil; observation = nil }
    private func begin() {
        guard ready, !c.busy, operation == nil, review == nil else { return }
        let token = UUID()
        operation = token
        c.perform {
            defer { if operation == token { operation = nil } }
            guard ready, operation == token else { return }
            let reply = try await c.call("context.forgeReview",["generation":map.int("generation")])
            guard ready, operation == token else { return }
            if reply["available"] as? Bool == false {
                c.message = "No eligible repository session. An operator can pair selected references at startup. Check the mapped repositories and service references."
                return
            }
            review = try ForgeMapReview(reply,map:map)
        }
    }
    private func confirm(_ item:ForgeMapReview) {
        guard ready, !c.busy, operation == nil, review?.id == item.id, item.live else { reset(); return }
        let token = UUID(), result = observation
        operation = token
        c.perform {
            var submitted = false
            defer { if operation == token { operation = nil } }
            do {
                guard ready, operation == token, item.live else { throw CancellationError() }
                let latest = try await c.call("context.list",["generation":item.generation])
                guard ready, operation == token, item.live, item.matches(latest) else { throw BridgeError.failed }
                if let result {
                    guard !result.previewID.isEmpty, observation?.previewID == result.previewID else { throw BridgeError.failed }
                    // Consume before dispatch. Loss of an acknowledgement never
                    // re-enables this operation, even if the sheet stays open.
                    review = nil; observation = nil
                    submitted = true
                    let receipt = try await c.call("context.forgeApply",["previewId":result.previewID])
                    guard ready, operation == token else { return }
                    let recovered = receipt["recovered"] as? Bool == true
                    if !recovered {
                        guard receipt.int("version") == 1, receipt.int("generation") > item.generation,
                              receipt["updated"] as? [String] == result.changes.map({ $0.str("sourceId") }) else { throw BridgeError.failed }
                    }
                    try await reload()
                    if c.current { c.message = recovered ? "A previous map update was recorded. Review the latest references." :
                        "Saved \(result.changes.count) service references in this map. The checkout is unchanged." }
                } else {
                    let reply = try await c.call("context.forgeRead",["reviewId":item.id])
                    guard ready, operation == token, item.live, review?.id == item.id else { return }
                    observation = try item.observation(reply)
                }
            } catch {
                guard operation == token else { return }
                reset()
                if let denial = error as? RequestError,
                   ["ACCESS_DENIED","INVALID_CONTEXT","NOT_AVAILABLE","UNAUTHORIZED","ACCESS_LOST"].contains(denial.code) {
                    c.invalid = true
                    return
                }
                if submitted {
                    c.message = "Could not confirm the current map after submission. Reload it before starting another review. Nothing was retried."
                } else if error is BridgeError {
                    c.message = "The source selection or response could not be confirmed. Reload the map and review again."
                } else { throw error }
            }
        }
    }

    private func time(_ ms:Int) -> String {
        Date(timeIntervalSince1970:Double(ms)/1000).formatted(date:.abbreviated,time:.standard)
    }
    private func code(_ value:String) -> some View {
        Text(verbatim:value).font(.callout.monospaced()).textSelection(.enabled)
            .fixedSize(horizontal:false,vertical:true)
    }
    private func repository(_ item:ForgeMapReview,_ source:Record) -> some View {
        let key = source.str("sourceId"), local = source.obj("local")
        let reading = observation?.rows.first { $0.str("sourceId") == key }
        let checked = Date(timeIntervalSince1970:Double(local.int("checkedAt"))/1000)
        return VStack(alignment:.leading,spacing:6) {
            Divider()
            Text(verbatim:item.name(key)+" · "+source.str("repository")).bold()
            code("Map source "+key)
            code("GitHub account "+source.str("accountId")+" · Repository "+source.str("repoId"))
            Text("Last saved checkout · \(local.str("branch","Detached HEAD")) · \(checked,style:.relative) ago")
            code(local.str("commit")+" · "+time(local.int("checkedAt")))
            if let row = reading {
                if row["revision"] == nil {
                    Text(row.str("status") == "rate_limited" ? "Rate limited · no confirmed reading" : "Unavailable · no confirmed reading")
                        .foregroundStyle(.orange)
                } else { Text(verbatim:"Observed "+time(row.int("observedAt"))).font(.caption) }
            }
            ForEach(["base","head"],id:\.self) { side in
                let service = source.str(side+"ServiceId")
                Text(verbatim:side.capitalized+" · "+source.str(side)+(service.isEmpty ? "":" → "+item.name(service))).bold()
                if !service.isEmpty { code("Service "+service) }
                code("Expected "+source.str(side+"Commit"))
                if let reading, reading["revision"] != nil {
                    let moved = reading[side+"Moved"] as? Bool == true
                    code((moved ? "Moved    ":"Matched  ")+reading.obj("revision").str(side+"Commit"))
                }
            }
            if observation == nil || observation?.affected.contains(key) == true {
                ForEach(source["paths"] as? [String] ?? [],id:\.self) { path in code("GET "+item.origin+path) }
            }
        }
    }
    private func details(_ item:ForgeMapReview) -> some View {
        let count = observation?.affected.count ?? item.sources.count
        return VStack(alignment:.leading,spacing:9) {
            Text(observation == nil ? "Review repository reads":"Compare tracked commits").font(.headline)
            Text(verbatim:item.organization+" · "+item.subject+" · "+item.origin)
            if count > 0 {
                Text("Up to \(count*6) GETs · each listed path twice. Only repository metadata and branch references are requested.")
                Text(item.origin.hasPrefix("https:") ? "Uses the paired GitHub account." : "Uses an operator-paired local relay.").font(.callout)
            }
            ForEach(item.sources.indices,id:\.self) { i in repository(item,item.sources[i]) }
            if let result = observation {
                Divider()
                if result.retry > 0 { Text("Rate limited. Wait \(result.retry) seconds before starting a new review.").foregroundStyle(.orange) }
                if result.changes.isEmpty { Text("No confirmed changes eligible to save.") }
                else {
                    Text("Proposed map changes").font(.headline)
                    ForEach(result.changes.indices,id:\.self) { i in
                        let change = result.changes[i]
                        Text(verbatim:item.name(change.str("sourceId"))+" · "+change.str("ref")).bold()
                        code("Service "+change.str("sourceId"))
                        code("Before  "+change.str("previousCommit","Unrecorded"))
                        code("After   "+change.str("commit"))
                        Text(verbatim:"Observed "+time(change.int("observedAt"))).font(.caption)
                    }
                    Text("Saving repeats the listed GETs for affected repositories and saves the reviewed observations only if they still match. An unchanged commit can refresh a week-old record.")
                }
            }
            Text("No checkout edits, GitHub writes or deployment checks. Review expires \(time(item.expiresAt)).")
                .font(.callout).foregroundStyle(.secondary)
            HStack {
                Button("Close comparison",action:reset)
                if count > 0 {
                    Button(observation == nil ? "Read approved references":"Recheck and save changes") { confirm(item) }
                        .buttonStyle(.borderedProminent).disabled(!ready || operation != nil)
                        .accessibilityIdentifier(observation == nil ? "rig.forge.read":"rig.forge.apply")
                }
            }
        }
    }
    var body:some View {
        Panel {
            if let review { details(review) }
            else {
                HStack {
                    Label("Source control",systemImage:"arrow.triangle.branch").font(.headline)
                    Spacer()
                    Button("Compare tracked commits",action:begin).disabled(!ready || operation != nil)
                        .accessibilityIdentifier("rig.forge.review")
                }
                Text("Review paired GitHub references before any requests. The saved checkout is used for comparison.").font(.caption)
            }
        }
        .task(id:review?.id) {
            guard let item = review else { return }
            do { try await ContinuousClock().sleep(until:item.deadline,tolerance:.zero) } catch { return }
            if !Task.isCancelled && review?.id == item.id { reset(); c.message = "Reference review expired. Start a new comparison." }
        }
        .onChange(of:ready) { _,ok in if !ok { reset() } }
        .onChange(of:c.busy) { _,busy in if busy && operation == nil { reset() } }
        .onDisappear { reset() }
    }
}
