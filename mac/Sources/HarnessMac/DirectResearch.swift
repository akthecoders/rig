import SwiftUI

// Only display fixed pairing or bounded wait guidance. RequestError appends the
// operation name locally. Never show a relay header, response or unknown text.
func connectorPauseMessage(_ error: Error) -> String? {
    guard let failure = error as? RequestError else { return nil }
    if failure.code == "RELAY_SCOPE" {
        return "Check the paired project and ask for a current relay pairing before reviewing again."
    }
    guard failure.code == "CONNECTOR_RATE_LIMIT" else { return nil }
    let fallback = "A local connector is rate limited. Wait before starting a fresh review."
    var reason = failure.reason
    guard reason.utf8.count <= 180 else { return fallback }
    if let suffix = reason.range(of: " (",options: .backwards) {
        let reads = ["research.resources","research.resourceRead","research.directRead",
                     "incident.metricRead","incident.logRead","incident.pagerRead",
                     "delivery.pullRead","delivery.actionsRead","delivery.branchRead"]
        guard reads.contains(where: { reason.hasSuffix(" (\($0))") }) else { return fallback }
        reason.removeSubrange(suffix.lowerBound...)
    }
    let format = #"\AA local connector is rate limited\. (?:Review the source again when ready|Wait at least (?:1 hour|1 second|(?:[2-9]|[1-9][0-9]{1,2}|[12][0-9]{3}|3[0-5][0-9]{2}) seconds) before reviewing the source again)\.\z"#
    guard reason.range(of:format,options:.regularExpression) != nil else { return fallback }
    return reason
}

// This is a selector, never a free-form URL. The daemon enforces the
// provider-specific policy and does the single reviewed read.
struct DirectResearchTarget: Equatable {
    enum Provider:String, CaseIterable {
        case githubIssue = "github_issue", githubPull = "github_pull"
        case gitlabIssue = "gitlab_issue", jiraIssue = "jira_issue"
        case confluencePage = "confluence_page"

        var requiresTenant:Bool { self == .jiraIssue || self == .confluencePage }

        var label:String {
            switch self {
            case .githubIssue: "GitHub issue"
            case .githubPull: "GitHub pull request"
            case .gitlabIssue: "GitLab issue"
            case .jiraIssue: "Jira issue"
            case .confluencePage: "Confluence page"
            }
        }
        var projectLabel:String {
            switch self {
            case .githubIssue,.githubPull: "Owner/repository"
            case .gitlabIssue: "Numeric project ID"
            case .jiraIssue: "Uppercase project key"
            case .confluencePage: "Numeric space ID"
            }
        }
    }

    let provider:Provider
    let port, number:Int
    let project:String
    let tenant:String?

    static func identifier(_ input:String) -> Int? {
        guard input.utf8.count <= 16, let n = Int(input), (1...9_007_199_254_740_991).contains(n),
              String(n) == input else { return nil }
        return n
    }

    init?(provider:String,port:String,project:String,number:String,tenant:String = "") {
        guard let source = Provider(rawValue:provider), let local = Self.identifier(port),
              (1024...65535).contains(local), let n = Self.identifier(number),
              project.utf8.count <= 140, tenant.utf8.count <= 63, source.requiresTenant || tenant.isEmpty
        else { return nil }
        if source.requiresTenant {
            guard tenant.range(of:#"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\z"#,options:.regularExpression) != nil,
                  !tenant.hasPrefix("xn--") else { return nil }
        }
        switch source {
        case .githubIssue,.githubPull:
            let pattern = #"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}\z"#
            guard project.range(of:pattern,options:.regularExpression) != nil,
                  !project.contains(".."), !project.hasSuffix(".") else { return nil }
        case .gitlabIssue,.confluencePage:
            guard Self.identifier(project) != nil else { return nil }
        case .jiraIssue:
            guard project.range(of:#"^[A-Z][A-Z0-9]{1,31}\z"#,options:.regularExpression) != nil else { return nil }
        }
        self.provider = source
        self.port = local
        self.project = project
        self.number = n
        self.tenant = source.requiresTenant ? tenant : nil
    }

    var endpoint:String {
        let host = "http://127.0.0.1:\(port)"
        switch provider {
        case .githubIssue: return host + "/repos/\(project)/issues/\(number)"
        case .githubPull: return host + "/repos/\(project)/pulls/\(number)"
        case .gitlabIssue: return host + "/api/v4/projects/\(project)/issues/\(number)"
        case .jiraIssue: return host + "/rest/api/3/issue/\(project)-\(number)"
        case .confluencePage: return host + "/rig/v1/confluence/\(tenant ?? "")/spaces/\(project)/pages/\(number)"
        }
    }

    var fields:Record {
        var record:Record = ["provider":provider.rawValue,"port":port,"project":project,"number":number]
        if let tenant { record["tenant"] = tenant }
        return record
    }

    func matches(_ reply:Record) -> Bool {
        let target = reply.obj("target")
        return reply.str("endpoint").utf8.elementsEqual(endpoint.utf8) &&
            Set(target.keys) == Set(fields.keys) && target.str("provider") == provider.rawValue &&
            target.str("project").utf8.elementsEqual(project.utf8) &&
            target.str("tenant").utf8.elementsEqual((tenant ?? "").utf8) &&
            target["number"] as? Int == number && target["port"] as? Int == port &&
            (target["number"] as? NSNumber).map({ CFGetTypeID($0) != CFBooleanGetTypeID() }) == true
    }
}

// A suggested source is a form shortcut. A number is offered only for
// unambiguous references and must still be shown for explicit review.
struct DirectResearchSuggestion:Identifiable {
    let id, reason:String
    let provider:DirectResearchTarget.Provider
    let port, project, number, tenant:String

    init?(_ item:Record) {
        id = item.str("id")
        reason = item.str("reason")
        port = String(item.int("port"))
        project = item.str("project")
        tenant = item.str("tenant")
        number = item["number"] == nil ? "" : String(item.int("number"))
        guard id.range(of:#"^[a-z][a-z0-9-]{0,31}\z"#,options:.regularExpression) != nil,
              !reason.isEmpty, reason.utf8.count <= 160,
              number.isEmpty || (item.str("match") == "reference" && item["number"] as? Int != nil &&
                  (item["number"] as? NSNumber).map({ CFGetTypeID($0) != CFBooleanGetTypeID() }) == true),
              let checked = DirectResearchTarget(provider:item.str("provider"),port:port,project:project,
                  number:number.isEmpty ? "1" : number,tenant:tenant)
        else { return nil }
        provider = checked.provider
    }
    var label:String {
        let scope = tenant.isEmpty ? project : tenant+"/"+project
        return id+" · "+provider.label+" · "+scope+(number.isEmpty ? "" : " #"+number)
    }
}

struct DirectResearchReview {
    let target:DirectResearchTarget
    let turn, token:String
    let expiry:Date

    init(_ reply:Record, turn:String, target:DirectResearchTarget, now:Date = .now) throws {
        expiry = try ResearchResourceList.date(reply,"expiresAt")
        token = reply.str("directToken")
        let fields = ["title","description","record_state"] + (target.provider == .confluencePage ? ["page_version"] : [])
        guard reply.int("version") == 1, !turn.isEmpty, reply.str("turnId") == turn,
              target.matches(reply), UUID(uuidString:token) != nil, expiry > now,
              reply["fields"] as? [String] == fields, reply["recordState"] == nil, reply["pageVersion"] == nil,
              expiry.timeIntervalSince(now) <= 60, reply["passages"] == nil else { throw BridgeError.failed }
        self.turn = turn
        self.target = target
    }

    func readFields(now:Date = .now) -> Record? {
        guard expiry > now else { return nil }
        return ["turnId":turn,"directToken":token]
    }
}

struct DirectResearchExcerpt {
    let target:DirectResearchTarget
    let recordID, updatedAt, stamp, status, changeNote, recordState:String
    let observed, expiry:Date
    let limited, blocked:Bool
    let pageVersion:Int?
    let passages:[ResearchResourceExcerpt.Passage]

    private static func validUpdate(_ value:String, observed:Date) -> Bool {
        // The daemon normalizes provider time to UTC, retaining up to nine
        // fractional digits. Preserve those digits verbatim when displayed.
        guard value.range(of:#"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,9})?Z\z"#,
                          options:.regularExpression) != nil else { return false }
        let formatter = ISO8601DateFormatter(), whole = String(value.prefix(19))+"Z"
        guard let date = formatter.date(from:whole), formatter.string(from:date) == whole else { return false }
        let fraction = String(value.dropFirst(19).dropLast())
        guard let seconds = Double("0"+fraction) else { return false }
        return date.addingTimeInterval(seconds) <= observed
    }

    init(_ reply:Record, review:DirectResearchReview, now:Date = .now) throws {
        observed = try ResearchResourceList.date(reply,"observedAt")
        expiry = try ResearchResourceList.date(reply,"expiresAt")
        target = review.target
        stamp = reply.str("stamp")
        status = reply.str("status")
        recordID = reply.str("recordId")
        changeNote = reply.str("changeNote")
        let drift = reply.str("drift")
        blocked = ["older","conflict","replaced"].contains(drift)
        recordState = reply.str("recordState")
        let states = switch target.provider {
        case .githubIssue: ["open","closed"]
        case .githubPull: ["open","closed","merged"]
        case .gitlabIssue: ["opened","closed"]
        case .jiraIssue: ["to_do","in_progress","done"]
        case .confluencePage: ["current"]
        }
        if reply["recordState"] != nil {
            guard states.contains(recordState), ["first","updated","unchanged"].contains(drift) else { throw BridgeError.failed }
        }
        let page = target.provider == .confluencePage
        if page && recordID != String(target.number) { throw BridgeError.failed }
        if page && !blocked {
            guard recordState == "current", let version = reply["pageVersion"] as? Int,
                  let value = reply["pageVersion"] as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID(),
                  (1...9_007_199_254_740_991).contains(version) else { throw BridgeError.failed }
            pageVersion = version
        } else {
            guard reply["pageVersion"] == nil else { throw BridgeError.failed }
            pageVersion = nil
        }
        guard (!page && reply["drift"] == nil && reply["changeNote"] == nil) ||
                (["first","unchanged","updated","older","conflict","replaced"].contains(drift) &&
                 !changeNote.isEmpty && changeNote.utf8.count <= 160 &&
                 (!blocked || status == "limited"))
        else { throw BridgeError.failed }
        updatedAt = reply.str("updatedAt")
        guard reply.int("version") == 1, review.turn == reply.str("turnId"), target.matches(reply),
              reply["directToken"] == nil, expiry == review.expiry, expiry > now,
              observed <= now, expiry.timeIntervalSince(observed) <= 60,
              DirectResearchTarget.identifier(recordID) != nil,
              Self.validUpdate(updatedAt,observed:observed),
              stamp.range(of:#"^[a-f0-9]{64}\z"#,options:.regularExpression) != nil,
              let rows = reply["passages"] as? [Record], rows.count <= 5,
              let flag = reply["limited"] as? NSNumber, CFGetTypeID(flag) == CFBooleanGetTypeID(),
              status == (rows.isEmpty ? (flag.boolValue ? "limited" : "no_match") : "matched")
        else { throw BridgeError.failed }
        limited = flag.boolValue
        passages = try rows.map(ResearchResourceExcerpt.Passage.init)
        guard passages.allSatisfy({ $0.endLine <= 512 && $0.endLine - $0.line < 10 && $0.text.utf16.count <= 320 })
        else { throw BridgeError.failed }
    }
}

struct DirectResearch: View {
    let c:AdaptiveClient
    let turn:String
    let sources:[Record]
    let current:() -> Bool

    private struct Form {
        var provider = DirectResearchTarget.Provider.githubIssue
        var port = ""
        var project = ""
        var number = ""
        var tenant = ""

        var target:DirectResearchTarget? {
            DirectResearchTarget(provider:provider.rawValue,port:port,project:project,number:number,tenant:tenant)
        }
    }

    // The ordinary search may renew its own lease. This one never renews.
    private struct Lease:Equatable {
        let expiry:Date
        let deadline:ContinuousClock.Instant
        init(_ review:DirectResearchReview) {
            expiry = review.expiry
            deadline = ContinuousClock.now.advanced(by:.seconds(max(0,review.expiry.timeIntervalSinceNow)))
        }
        var current:Bool { Date.now < expiry && ContinuousClock.now < deadline }
    }

    @State private var expanded = false
    @State private var form = Form()
    @State private var confirmed = false
    @State private var review:DirectResearchReview?
    @State private var excerpt:DirectResearchExcerpt?
    @State private var lease:Lease?
    @State private var generation = UUID()
    @State private var request:Task<Void,Never>?
    @State private var message = ""

    private func clear(_ note:String = "") {
        generation = UUID()
        request?.cancel()
        request = nil
        lease = nil
        review = nil
        confirmed = false
        excerpt = nil
        form = Form()
        message = note
    }

    private func start(_ permission:DirectResearchReview? = nil) {
        guard expanded, current(), !c.busy, request == nil, excerpt == nil, let target = form.target else { return }
        let fields:Record
        if let permission {
            guard confirmed, permission.token == review?.token, permission.turn == turn,
                  permission.target == target, lease?.current == true,
                  let read = permission.readFields() else { return }
            fields = read
            message = "Reading the reviewed record once…"
        } else {
            guard review == nil, lease == nil else { return }
            fields = ["turnId":turn,"target":target.fields]
            message = "Checking the destination on this device…"
        }
        // A lost response or cancellation cannot return the approval to the form.
        review = nil
        confirmed = false
        let id = UUID()
        generation = id
        request = Task { @MainActor in
            @MainActor func active() -> Bool {
                !Task.isCancelled && generation == id && expanded && !c.busy && current() &&
                    form.target == target && lease?.current != false
            }
            defer {
                if generation == id {
                    request = nil
                    if !active() { clear("The search or permission changed. Review the record again.") }
                }
            }
            guard active() else { return }
            do {
                let reply:Record
                if permission == nil { reply = try await c.call("research.directReview",fields) }
                else { reply = try await c.call("research.directRead",fields) }
                guard active() else { return }
                if let permission {
                    excerpt = try DirectResearchExcerpt(reply,review:permission)
                } else {
                    let approval = try DirectResearchReview(reply,turn:turn,target:target)
                    review = approval
                    lease = Lease(approval)
                }
                message = ""
            } catch {
                guard active() else { return }
                clear(connectorPauseMessage(error) ?? (permission == nil ? "Could not verify this target. Check the record details and search scope." :
                    "Could not verify a matching record from the relay. Any new read requires a fresh review."))
                if let denial = error as? RequestError,
                   ["INVALID_CONTEXT","ACCESS_DENIED","DENIED","UNAUTHORIZED"].contains(denial.code) {
                    c.invalid = true
                }
            }
        }
    }

    var body:some View {
        DisclosureGroup("Check one issue, pull request or page",isExpanded:$expanded) {
            VStack(alignment:.leading,spacing:10) {
                Text("Use a local test relay you control. Rig matches your question on this device against the title and body. Excerpts stay in this view and are excluded from Chat and saved evidence.")
                    .font(.callout).foregroundStyle(.secondary)
                if !message.isEmpty { Text(verbatim:message).font(.callout).accessibilityAddTraits(.updatesFrequently) }
                if request != nil {
                    ProgressView().controlSize(.small)
                } else if let lease, lease.current {
                    Text("Expires \(lease.expiry.formatted(date:.abbreviated,time:.standard))")
                        .font(.caption).foregroundStyle(.secondary)
                    if let review { confirm(review) }
                    if let excerpt { passages(excerpt) }
                } else if lease == nil {
                    editor
                }
                if request != nil || lease != nil {
                    Button(request != nil ? "Cancel request" : excerpt == nil ? "Cancel review" : "Clear record") {
                        clear()
                    }.accessibilityIdentifier("rig.research.clearDirect")
                }
            }.padding(.top,8).frame(maxWidth:.infinity,alignment:.leading)
        }
        .privacySensitive()
        .onDisappear { clear() }
        .onChange(of:expanded) { _,open in if !open { clear() } }
        .task(id:lease) {
            guard let bound = lease else { return }
            do { try await ContinuousClock().sleep(until:bound.deadline,tolerance:.zero) } catch { return }
            if !Task.isCancelled, lease == bound { clear("The one-minute record review expired.") }
        }
    }

    private var editor:some View {
        VStack(alignment:.leading,spacing:8) {
            let choices = sources.prefix(8).compactMap(DirectResearchSuggestion.init)
            if !choices.isEmpty {
                Text("Saved sources for this question").font(.subheadline.bold())
                ForEach(choices) { item in
                    Button {
                        form = Form(provider:item.provider,port:item.port,project:item.project,number:item.number,tenant:item.tenant)
                        if item.provider == .confluencePage {
                            message = item.number.isEmpty ? "Enter the page ID to review." : "Verify the suggested page ID before review."
                        } else {
                            message = item.number.isEmpty ? "Enter the record number to review." : "Verify the suggested number before review."
                        }
                    } label: {
                        VStack(alignment:.leading) {
                            Text(verbatim:item.label)
                            Text(verbatim:item.reason).font(.caption).foregroundStyle(.secondary)
                        }
                    }.accessibilityIdentifier("rig.research.fillDirect")
                }
            }
            Picker("Record type",selection:Binding(get:{ form.provider },set:{ provider in
                if provider != form.provider { form = Form(provider:provider) }
            })) {
                ForEach(DirectResearchTarget.Provider.allCases,id:\.self) { provider in
                    Text(verbatim:provider.label).tag(provider)
                }
            }
            LabeledContent("Relay port") {
                TextField("1024–65535 on 127.0.0.1",text:$form.port).accessibilityLabel("Local relay port")
            }
            if form.provider.requiresTenant {
                LabeledContent(form.provider == .confluencePage ? "Confluence tenant" : "Jira tenant") {
                    TextField("Name without .atlassian.net",text:$form.tenant).accessibilityLabel("Tenant name")
                }
            }
            if form.provider == .confluencePage {
                LabeledContent("Space ID") { TextField(form.provider.projectLabel,text:$form.project) }
                LabeledContent("Page ID") { TextField("Numeric page ID",text:$form.number) }
            } else {
                LabeledContent("Project") { TextField(form.provider.projectLabel,text:$form.project) }
                LabeledContent(form.provider == .githubPull ? "Pull request" : "Issue") {
                    TextField("Record number",text:$form.number)
                }
            }
            Text("Use the exact identifiers without URLs, credentials, spaces or number signs.").font(.caption)
            Button("Review record request") { start() }
                .disabled(form.target == nil).accessibilityIdentifier("rig.research.reviewDirect")
        }.autocorrectionDisabled().accessibilityIdentifier("rig.research.directTarget")
    }

    @ViewBuilder private func destination(_ target:DirectResearchTarget) -> some View {
        if target.provider == .confluencePage {
            Text(verbatim:"Confluence page · Tenant \(target.tenant ?? "") · Space \(target.project) · Page \(target.number)").bold()
        } else {
            Text(verbatim:target.provider.label+" · "+target.project+" · #\(target.number)").bold()
            if let tenant = target.tenant {
                Text(verbatim:"Expected Jira tenant · "+tenant+".atlassian.net · checked locally")
            }
        }
        Text(verbatim:"GET "+target.endpoint).font(.callout.monospaced()).textSelection(.enabled)
            .fixedSize(horizontal:false,vertical:true)
    }

    @ViewBuilder private func confirm(_ approval:DirectResearchReview) -> some View {
        destination(approval.target)
        if approval.target.provider == .confluencePage {
            Text("Use a synthetic public page. The relay receives the tenant, space and page IDs and can check the linked assignment before and after fetching the page. Rig searches only the title and plain page text, and shows the reported version and state separately. Comments and attachments are excluded.")
        } else {
            Text("Rig searches the title and description and shows the reported status separately.")
        }
        Text("The relay receives the path shown here and may log it. A paired relay receives its session authorization. Your question and project files stay local. Only this GET is allowed. Rig follows no redirects and performs no automatic retries.")
        Toggle("I control this approved local test relay and authorize one read of this record.",isOn:$confirmed)
        Button("Read this record once") { start(approval) }
            .buttonStyle(.borderedProminent).disabled(!confirmed).accessibilityIdentifier("rig.research.readDirect")
    }

    @ViewBuilder private func passages(_ result:DirectResearchExcerpt) -> some View {
        Label(result.blocked ? "Record withheld" : "Untrusted record excerpts",systemImage:"exclamationmark.shield").font(.headline)
        destination(result.target)
        Text(verbatim:"Record ID "+result.recordID+" · Reported update "+result.updatedAt).textSelection(.enabled)
        Text("Observed \(result.observed.formatted(date:.abbreviated,time:.standard))").font(.caption)
        Text(verbatim:"Stamp · "+result.stamp).font(.caption.monospaced()).textSelection(.enabled)
        if !result.changeNote.isEmpty { Text(verbatim:result.changeNote).font(.callout) }
        if let version = result.pageVersion {
            Text(verbatim:"Relay reports page version \(version) · State “current”. Rig cannot verify freshness or access on Confluence.")
        } else if !result.recordState.isEmpty {
            Text(verbatim:"Reported state · "+result.recordState.replacingOccurrences(of:"_",with:" ")+". Verify the outcome separately.")
        }
        if result.limited && !result.blocked {
            Text("Coverage was limited. Some text could not be checked or displayed.").foregroundStyle(.orange)
        }
        if result.blocked {
            Text("Text and reported state are withheld. Verify the record independently.").foregroundStyle(.orange)
        } else if result.passages.isEmpty {
            Text("No matching passage is available. This does not establish absence.")
        } else {
            Text(result.target.provider == .confluencePage ?
                 "Up to five matches. Line 1 is the title. Page text starts at line 3. Comments and attachments are excluded." :
                 "Up to five matches. Line 1 is the title. The description starts at line 3. Comments and attachments are excluded.")
                .font(.callout).foregroundStyle(.secondary)
            ForEach(result.passages.indices,id:\.self) { index in
                let passage = result.passages[index]
                let citation = passage.line == passage.endLine ? "Line \(passage.line)" : "Lines \(passage.line)–\(passage.endLine)"
                VStack(alignment:.leading,spacing:6) {
                    Text(verbatim:citation).font(.caption.bold())
                    Text(verbatim:passage.text).textSelection(.enabled)
                }.padding(10).frame(maxWidth:.infinity,alignment:.leading)
                    .background(.quaternary,in:RoundedRectangle(cornerRadius:8))
            }
        }
    }
}
