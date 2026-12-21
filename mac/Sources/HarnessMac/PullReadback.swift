import SwiftUI

// The policy and CI inventory identify the PR, run or base branch. The port is the only
// destination input. No URL, patch, policy or CI contents go in the RPC.
struct PullReadbackInput {
    let patch:SelectedCheckoutPatch
    let policy,pipeline:DeliveryCorrelationSource
    let session:String
    var branchEvidence:BranchReadbackEvidence? = nil

    func withBranchEvidence(_ report:Record?,draft:Record,now:Date = .now) -> Self {
        var copy = self
        copy.branchEvidence = report.flatMap { BranchReadbackEvidence($0,draft:draft,input:self,now:now) }
        return copy
    }

    var fields:Record {
        ["deliveryId":patch.id,"expectedRevision":patch.revision,"proofId":patch.proof,
         "expectedTaskRevision":patch.taskRevision,"branchPolicyFileId":policy.id,"pipelineFileId":pipeline.id]
    }
    var identity:[String] {
        let grant = patch.files.first?.obj("source") ?? [:]
        return [session,patch.id,patch.revision,patch.taskRevision,patch.generation,patch.digest,patch.proof,
                patch.repository,patch.base,patch.head,grant.str("grantId"),grant.str("grantRevision")] +
            [policy,pipeline].flatMap { [$0.id,$0.kind,$0.revision,$0.draftRevision,$0.baseDigest] }
    }
    static func port(_ text:String) -> Int? {
        guard text.utf8.count <= 5, let value = Int(text), String(value) == text,
              (1024...65535).contains(value) else { return nil }
        return value
    }
    func validate(_ reply:Record,field:String) throws {
        let citations = reply.obj("citations")
        guard Set(reply.keys) == ["version","deliveryId","revision","proofId","branchPolicyFileId","pipelineFileId",
                                  "citations","target","endpoint","expiresAt",field],
              Set(citations.keys) == ["policy","pipeline"],
              ["policy","pipeline"].allSatisfy({ key in
                  let citation = citations.obj(key)
                  return Set(citation.keys) == ["fileId","source"] &&
                      Set(citation.obj("source").keys) == ["routeId","evidenceId","revision","grantId","grantRevision"]
              }), let version = reply["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(),
              version == 1, reply.str("deliveryId") == patch.id, reply.str("revision") == patch.revision,
              reply.str("proofId") == patch.proof, !session.isEmpty, policy.kind == "decision", pipeline.kind == "ci",
              policy.id != pipeline.id, reply.str("branchPolicyFileId") == policy.id, reply.str("pipelineFileId") == pipeline.id,
              let grant = patch.files.first?.obj("source"),
              policy.matches(citations.obj("policy"),session:session,grant:grant),
              pipeline.matches(citations.obj("pipeline"),session:session,grant:grant) else { throw BridgeError.failed }
    }
    func destination(_ reply:Record,port:Int) throws -> DirectResearchTarget {
        try validate(reply,field:reply["observation"] == nil ? "pullToken" : "observation")
        guard let number = reply.obj("target")["number"] as? Int,
              let target = DirectResearchTarget(provider:"github_pull",port:String(port),project:patch.repository,number:String(number)),
              target.matches(reply) else { throw BridgeError.failed }
        return target
    }
}

struct PullReadbackReview {
    let target:DirectResearchTarget
    let token:String
    let expiry:Date
    private let identity:[String]

    init(_ reply:Record,input:PullReadbackInput,port:Int,now:Date = .now) throws {
        target = try input.destination(reply,port:port)
        token = reply.str("pullToken")
        expiry = try ResearchResourceList.date(reply,"expiresAt")
        identity = input.identity
        guard UUID(uuidString:token)?.uuidString.lowercased() == token, reply["observation"] == nil,
              expiry > now, expiry.timeIntervalSince(now) <= 60,
              input.patch.reviewExpiry.map({ $0 > now }) ?? true else { throw BridgeError.failed }
    }

    func readFields(_ input:PullReadbackInput,now:Date = .now) -> Record? {
        guard identity == input.identity, now < expiry,
              input.patch.reviewExpiry.map({ $0 > now }) ?? true else { return nil }
        return input.fields.plus(["pullToken":token])
    }
}

// Keep just the comparison. The response object, title, body, raw branch
// data and one-use permission are never retained with a displayed result.
struct PullReadbackResult {
    struct Comparison:Identifiable {
        let id:String
        let matches:Bool
    }
    let target:DirectResearchTarget
    let status,ciStatus:String
    let observed,updated:Date?
    let comparisons:[Comparison]

    init(_ reply:Record,input:PullReadbackInput,review:PullReadbackReview,now:Date = .now) throws {
        target = try input.destination(reply,port:review.target.port)
        let expiry = try ResearchResourceList.date(reply,"expiresAt")
        let observation = reply.obj("observation")
        func flag(_ key:String) -> Bool? {
            guard let field = observation[key] as? NSNumber, CFGetTypeID(field) == CFBooleanGetTypeID() else { return nil }
            return field.boolValue
        }
        status = observation.str("status")
        ciStatus = observation.str("ciStatus")
        guard review.readFields(input,now:now) != nil, target == review.target, expiry == review.expiry,
              reply["pullToken"] == nil, observation["version"] as? Int == 1, flag("version") == nil,
              observation.str("origin") == "supplied_relay", observation.str("rollback") == "not_observed",
              ["submissionAllowed","retryAllowed","applicationAllowed","executionAllowed"].allSatisfy({ flag($0) == false }),
              (observation["effects"] as? [Any])?.isEmpty == true,
              ["reported_pass","reported_fail","needs_review"].contains(ciStatus),
              ["unknown","merged","closed","retargeted","moved","protection_changed","draft","edited",
               "needs_review","reported_match"].contains(status) else { throw BridgeError.failed }
        if status == "unknown" {
            observed = nil
            updated = nil
            comparisons = []
            return
        }
        let observationTime = try ResearchResourceList.date(observation,"observedAt")
        let updateTime = try ResearchResourceList.date(observation,"updatedAt")
        guard updateTime <= observationTime, observationTime <= now else { throw BridgeError.failed }
        observed = observationTime
        updated = updateTime
        let fields = [("Branches","refsMatch",true),("Base commit","baseMoved",false),("Head commit","headMoved",false),
                      ("Protection and checks","protectionMatches",true),("Title","titleMatches",true),("Body","bodyMatches",true)]
        comparisons = try fields.map { label,key,expected in
            guard let value = flag(key) else { throw BridgeError.failed }
            return Comparison(id:label,matches:value == expected)
        }
        if status == "reported_match", ciStatus != "reported_pass" || comparisons.contains(where:{ !$0.matches }) {
            throw BridgeError.failed
        }
    }
}

private enum ReadbackKind:String,CaseIterable {
    case pull = "Pull request", actions = "Actions run", branch = "Base branch"
    var capability:String {
        switch self {
        case .pull: "deliveryReadback.v1"
        case .actions: "deliveryActionsReadback.v1"
        case .branch: "deliveryBranchReadback.v1"
        }
    }
}

// The destinations share one review, expiry and cancellation lifecycle.
// Switching the read discards even a completed comparison and its input.
private enum ReadbackPermission {
    case pull(PullReadbackReview)
    case actions(ActionsReadbackReview)
    case branch(BranchReadbackReview)

    var token:String {
        switch self {
        case .pull(let review): review.token
        case .actions(let review): review.token
        case .branch(let review): review.token
        }
    }
    var expiry:Date {
        switch self {
        case .pull(let review): review.expiry
        case .actions(let review): review.expiry
        case .branch(let review): review.expiry
        }
    }
    var endpoint:String {
        switch self {
        case .pull(let review): review.target.endpoint
        case .actions(let review): review.target.endpoint
        case .branch(let review): review.target.endpoint
        }
    }
    func fields(_ input:PullReadbackInput,kind:ReadbackKind,port:Int) -> Record? {
        switch self {
        case .pull(let review) where kind == .pull && review.target.port == port: review.readFields(input)
        case .actions(let review) where kind == .actions && review.target.port == port: review.readFields(input)
        case .branch(let review) where kind == .branch && review.target.port == port: review.readFields(input)
        default: nil
        }
    }
}

private enum ReadbackComparison {
    case pull(PullReadbackResult)
    case actions(ActionsReadbackResult)
    case branch(BranchReadbackResult)
}

struct PullReadbackView:View {
    let c:AdaptiveClient
    let input:PullReadbackInput
    let current:()->Bool
    @Environment(\.scenePhase) private var phase
    @State private var expanded = false
    @State private var port = ""
    @State private var choice = ReadbackKind.pull
    @State private var review:ReadbackPermission?
    @State private var result:ReadbackComparison?
    @State private var request:Task<Void,Never>?
    @State private var generation = UUID()
    @State private var deadline:ContinuousClock.Instant?
    @State private var expiry:Date?
    @State private var message = ""

    private var kinds:[ReadbackKind] { ReadbackKind.allCases.filter { c.model.capabilities.contains($0.capability) } }
    private var kind:ReadbackKind { kinds.contains(choice) ? choice : kinds.first ?? .pull }
    private var branchReady:Bool { input.branchEvidence?.current(input) == true }
    private var active:Bool {
        phase == .active && expanded && !c.busy && current() && kinds.contains(kind) &&
            (kind != .branch || branchReady) &&
            (input.patch.reviewExpiry.map { $0 > Date.now } ?? true)
    }
    private var withinLease:Bool {
        guard let expiry, let deadline else { return false }
        return Date.now < expiry && ContinuousClock.now < deadline
    }

    private func clear(_ notice:String = "") {
        generation = UUID()
        request?.cancel()
        request = nil
        review = nil
        result = nil
        deadline = nil
        expiry = nil
        port = ""
        message = notice
    }

    private func start(_ permission:ReadbackPermission? = nil) {
        guard active, request == nil, result == nil, let local = PullReadbackInput.port(port) else { return }
        let run = kind
        let fields:Record
        if let permission {
            guard withinLease, permission.token == review?.token,
                  let read = permission.fields(input,kind:run,port:local) else { clear("Review the destination again."); return }
            fields = read
            switch run {
            case .pull: message = "Comparing the reviewed pull request…"
            case .actions: message = "Comparing the reviewed workflow run…"
            case .branch: message = "Comparing the reviewed branch protection…"
            }
        } else {
            guard review == nil, expiry == nil else { return }
            fields = input.fields.plus(["port":local])
            message = "Checking the policy and CI evidence on this device…"
        }
        // Consume before dispatch. Cancellation or a lost reply must never
        // make a previous permission available for another GET.
        review = nil
        let pin = UUID()
        generation = pin
        request = Task { @MainActor in
            @MainActor func valid() -> Bool {
                !Task.isCancelled && pin == generation && active && run == kind && String(local) == port &&
                    (permission == nil || withinLease)
            }
            defer {
                if generation == pin {
                    request = nil
                    if !valid() { clear("The review changed or expired. Start a new review.") }
                }
            }
            guard valid() else { return }
            do {
                switch permission {
                case .some(.pull(let selected)):
                    let reply = try await c.call("delivery.pullRead",fields,task:true)
                    guard valid() else { return }
                    result = .pull(try PullReadbackResult(reply,input:input,review:selected))
                case .some(.actions(let selected)):
                    let reply = try await c.call("delivery.actionsRead",fields,task:true)
                    guard valid() else { return }
                    result = .actions(try ActionsReadbackResult(reply,input:input,review:selected))
                case .some(.branch(let selected)):
                    let reply = try await c.call("delivery.branchRead",fields,task:true)
                    guard valid() else { return }
                    result = .branch(try BranchReadbackResult(reply,input:input,review:selected))
                case nil:
                    let selected:ReadbackPermission
                    switch run {
                    case .actions:
                        let reply = try await c.call("delivery.actionsReview",fields,task:true)
                        guard valid() else { return }
                        selected = .actions(try ActionsReadbackReview(reply,input:input,port:local))
                    case .pull:
                        let reply = try await c.call("delivery.pullReview",fields,task:true)
                        guard valid() else { return }
                        selected = .pull(try PullReadbackReview(reply,input:input,port:local))
                    case .branch:
                        let reply = try await c.call("delivery.branchReview",fields,task:true)
                        guard valid() else { return }
                        selected = .branch(try BranchReadbackReview(reply,input:input,port:local))
                    }
                    var until = min(input.patch.reviewExpiry ?? selected.expiry,selected.expiry)
                    if case .branch(let branch) = selected { until = min(until,branch.evidence.expiresAt) }
                    expiry = until
                    deadline = ContinuousClock.now.advanced(by:.seconds(max(0,until.timeIntervalSinceNow)))
                    review = selected
                }
                message = ""
            } catch {
                guard valid() else { return }
                let hint = run == .actions ? "Check the saved policy, branch tips and complete version 2 Actions history. Refresh the delivery before reviewing again." :
                    "Check the saved policy, branch tips and CI inventory. Refresh the delivery before reviewing again."
                clear(connectorPauseMessage(error) ?? (permission == nil ? hint :
                    "The read could not be confirmed. A new read requires a fresh review."))
                if let denial = error as? RequestError,
                   ["INVALID_CONTEXT","ACCESS_DENIED","NOT_AVAILABLE","DENIED","UNAUTHORIZED"].contains(denial.code) {
                    c.invalid = true
                }
            }
        }
    }

    var body:some View {
        DisclosureGroup("Check GitHub status via local relay",isExpanded:$expanded) {
            VStack(alignment:.leading,spacing:9) {
                if kinds.count > 1 {
                    Picker("Read",selection:Binding(get:{ kind },set:{ next in
                        if kinds.contains(next), next != kind { clear(); choice = next }
                    })) {
                        ForEach(kinds,id:\.self) { item in Text(verbatim:item.rawValue).tag(item) }
                    }.pickerStyle(.segmented)
                        .accessibilityIdentifier("rig.delivery.readbackKind")
                }
                switch kind {
                case .actions:
                    Text("Compare a GitHub Actions run with its complete version 2 history. Use a version 3 policy with independent branch tips. The relay must supply a version 1 run observation.")
                        .foregroundStyle(.secondary)
                case .pull:
                    Text("Use a version 3 policy with independent branch tips and a complete CI inventory. The relay must supply the pull request, branch tips and protection together.")
                        .foregroundStyle(.secondary)
                case .branch:
                    if branchReady {
                        Text("Compare the saved required names with up to 128 reported checks. The relay must supply a version 1 observation with repository identity, base commit and protection.")
                            .foregroundStyle(.secondary)
                    } else {
                        Text("Choose a version 3 GitHub policy and complete CI inventory, then select Compare evidence above. Check that both branch tips match and were observed after the inventory. Refresh stale snapshots before comparing again.")
                            .foregroundStyle(.orange)
                    }
                }
                if !message.isEmpty { Text(verbatim:message).accessibilityAddTraits(.updatesFrequently) }
                if request != nil { ProgressView().controlSize(.small) }
                else if active, withinLease, let expiry {
                    Text("Expires \(expiry.formatted(date:.abbreviated,time:.standard))").foregroundStyle(.secondary)
                    if let review {
                        confirmation(review)
                    } else if let result {
                        switch result {
                        case .pull(let report): if kind == .pull { details(report) }
                        case .actions(let report): if kind == .actions { ActionsReadbackDetails(report:report) }
                        case .branch(let report): if kind == .branch { BranchReadbackDetails(report:report) }
                        }
                    }
                } else if expiry == nil, kind != .branch || branchReady {
                    LabeledContent("Relay port") {
                        TextField("1024–65535",text:$port).frame(maxWidth:140)
                            .accessibilityLabel("Local relay port")
                            .accessibilityIdentifier(kind == .branch ? "rig.delivery.branchPort" :
                                kind == .actions ? "rig.delivery.actionsPort" : "rig.delivery.pullPort")
                    }
                    Button("Review local GET") { start() }
                        .disabled(!active || PullReadbackInput.port(port) == nil)
                        .accessibilityIdentifier(kind == .branch ? "rig.delivery.branchReview" :
                            kind == .actions ? "rig.delivery.actionsReview" : "rig.delivery.pullReview")
                }
                if request != nil || expiry != nil {
                    Button(request != nil ? "Cancel request" : review == nil ? "Dismiss comparison" : "Cancel review") { clear() }
                        .accessibilityIdentifier(kind == .branch ? "rig.delivery.branchDismiss" :
                            kind == .actions ? "rig.delivery.actionsDismiss" : "rig.delivery.pullDismiss")
                }
            }.font(.callout).frame(maxWidth:.infinity,alignment:.leading).padding(.top,6)
        }
        .privacySensitive()
        .onDisappear { clear() }
        .onChange(of:active) { _,valid in if !valid { clear() } }
        .onChange(of:input.identity) { _,_ in clear() }
        .onChange(of:input.branchEvidence) { _,_ in if kind == .branch { clear() } }
        .onChange(of:kinds) { _,_ in clear(); choice = .pull }
        .task(id:deadline) {
            guard let until = deadline else { return }
            do { try await ContinuousClock().sleep(until:until,tolerance:.zero) } catch { return }
            if !Task.isCancelled, deadline == until { clear("The readback expired. Review the destination again.") }
        }
    }

    @ViewBuilder private func confirmation(_ permission:ReadbackPermission) -> some View {
        if permission.fields(input,kind:kind,port:PullReadbackInput.port(port) ?? -1) != nil {
            Text(verbatim:"GET "+permission.endpoint).font(.callout.monospaced()).bold()
                .fixedSize(horizontal:false,vertical:true).textSelection(.enabled)
            Text("Rig sends one local GET. A paired relay receives its session authorization. Check any other relay’s policy separately.")
            switch permission {
            case .pull:
                Text(verbatim:input.policy.label+" · "+input.pipeline.label)
                Text("The relay receives the repository and pull request number. The Rig relay may make up to 10 GitHub GETs for repository access, both branch tips, the pull request and base protection. No private text, submission or automatic retry.")
                Button("Compare this pull request") { start(permission) }
                    .accessibilityIdentifier("rig.delivery.pullRead")
            case .actions(let selected):
                Text(verbatim:selected.target.summary)
                Text("The relay receives the repository and run ID. The Rig relay may make up to 4 GitHub GETs for repository access and the workflow run. The reported status is unverified. No job labels, file contents, submission or automatic retry.")
                Button("Compare this workflow run") { start(permission) }
                    .accessibilityIdentifier("rig.delivery.actionsRead")
            case .branch(let selected):
                Text(verbatim:"Base branch · " + selected.target.branch)
                Text(verbatim:input.policy.label + " · " + input.pipeline.label)
                LabeledContent("Required names in saved policy",value:String(selected.evidence.reviewedCount))
                LabeledContent("Supplied CI",value:selected.evidence.ciStatus.replacingOccurrences(of:"_",with:" "))
                Text("The relay receives the repository and base branch. The Rig relay may make up to 6 GitHub GETs for repository access, the base tip and branch protection. Compare check names and reported app restrictions only. Effective rules remain unverified. No file contents, submission or automatic retry.")
                Button("Compare branch protection") { start(permission) }
                    .accessibilityIdentifier("rig.delivery.branchRead")
            }
        }
    }

    private func details(_ report:PullReadbackResult) -> some View {
        VStack(alignment:.leading,spacing:6) {
            Text(verbatim:report.target.project+" #"+String(report.target.number)).font(.headline)
            Text(verbatim:"Relay · "+report.status.replacingOccurrences(of:"_",with:" ")).bold()
            Text(verbatim:"Supplied CI · "+report.ciStatus.replacingOccurrences(of:"_",with:" "))
            if let observed = report.observed, let updated = report.updated {
                Text("Observed \(observed.formatted()) · PR updated \(updated.formatted())").foregroundStyle(.secondary)
                ForEach(report.comparisons) { item in
                    LabeledContent(item.id) { Text(item.matches ? "Matches" : "Differs") }
                }
            } else {
                Text("Refresh the pull request, both branch tips and protection together after collecting CI evidence.")
            }
            Text("Relay observation only. Rig cannot infer submission, rollback or recovery from this comparison. No jobs ran.")
                .foregroundStyle(.secondary)
        }
    }
}
