import SwiftUI

// The selected policy identifies the PR. The port is the only destination
// input. Neither a URL nor any patch, policy or CI contents go in the RPC.
struct PullReadbackInput {
    let patch:SelectedCheckoutPatch
    let policy,pipeline:DeliveryCorrelationSource
    let session:String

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
    func destination(_ reply:Record,port:Int) throws -> DirectResearchTarget {
        let citations = reply.obj("citations")
        guard let version = reply["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(),
              version == 1, reply.str("deliveryId") == patch.id, reply.str("revision") == patch.revision,
              reply.str("proofId") == patch.proof, !session.isEmpty, policy.kind == "decision", pipeline.kind == "ci",
              policy.id != pipeline.id, reply.str("branchPolicyFileId") == policy.id, reply.str("pipelineFileId") == pipeline.id,
              let grant = patch.files.first?.obj("source"),
              policy.matches(citations.obj("policy"),session:session,grant:grant),
              pipeline.matches(citations.obj("pipeline"),session:session,grant:grant),
              let number = reply.obj("target")["number"] as? Int,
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

struct PullReadbackView:View {
    let c:AdaptiveClient
    let input:PullReadbackInput
    let current:()->Bool
    @Environment(\.scenePhase) private var phase
    @State private var expanded = false
    @State private var port = ""
    @State private var review:PullReadbackReview?
    @State private var result:PullReadbackResult?
    @State private var request:Task<Void,Never>?
    @State private var generation = UUID()
    @State private var deadline:ContinuousClock.Instant?
    @State private var expiry:Date?
    @State private var message = ""

    private var active:Bool {
        phase == .active && expanded && !c.busy && current() &&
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

    private func start(_ permission:PullReadbackReview? = nil) {
        guard active, request == nil, result == nil, let local = PullReadbackInput.port(port) else { return }
        let fields:Record
        if let permission {
            guard withinLease, permission.token == review?.token, permission.target.port == local,
                  let read = permission.readFields(input) else { clear("Review the destination again."); return }
            fields = read
            message = "Reading the reviewed pull request once…"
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
                !Task.isCancelled && pin == generation && active && String(local) == port &&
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
                if let permission {
                    let reply = try await c.call("delivery.pullRead",fields,task:true)
                    guard valid() else { return }
                    result = try PullReadbackResult(reply,input:input,review:permission)
                } else {
                    let reply = try await c.call("delivery.pullReview",fields,task:true)
                    guard valid() else { return }
                    let selected = try PullReadbackReview(reply,input:input,port:local)
                    let until = min(input.patch.reviewExpiry ?? selected.expiry,selected.expiry)
                    expiry = until
                    deadline = ContinuousClock.now.advanced(by:.seconds(max(0,until.timeIntervalSinceNow)))
                    review = selected
                }
                message = ""
            } catch {
                guard valid() else { return }
                clear(permission == nil ? "Check the saved policy, branch tips and CI inventory. Refresh the delivery before reviewing again." :
                    "The read could not be confirmed. A new read requires a fresh review.")
                if let denial = error as? RequestError,
                   ["INVALID_CONTEXT","ACCESS_DENIED","NOT_AVAILABLE","DENIED","UNAUTHORIZED"].contains(denial.code) {
                    c.invalid = true
                }
            }
        }
    }

    var body:some View {
        DisclosureGroup("Check a GitHub pull request via local relay",isExpanded:$expanded) {
            VStack(alignment:.leading,spacing:9) {
                Text("Use a version 3 policy with independent branch tips and a complete CI inventory. The controlled relay must supply version 1 observations for the pull request, branch tips and protection.")
                    .foregroundStyle(.secondary)
                if !message.isEmpty { Text(verbatim:message).accessibilityAddTraits(.updatesFrequently) }
                if request != nil { ProgressView().controlSize(.small) }
                else if active, withinLease, let expiry {
                    Text("Expires \(expiry.formatted(date:.abbreviated,time:.standard))").foregroundStyle(.secondary)
                    if let review {
                        Text(verbatim:"GET "+review.target.endpoint).font(.callout.monospaced()).bold()
                        Text(verbatim:input.policy.label+" · "+input.pipeline.label)
                        Text("One GET sends the repository and pull request number to this relay. No credentials, private text, submission or automatic retry.")
                        Button("Read this pull request once") { start(review) }
                            .accessibilityIdentifier("rig.delivery.pullRead")
                    } else if let result { details(result) }
                } else if expiry == nil {
                    LabeledContent("Relay port") {
                        TextField("1024–65535",text:$port).frame(maxWidth:140)
                            .accessibilityLabel("Local relay port").accessibilityIdentifier("rig.delivery.pullPort")
                    }
                    Button("Review local GET") { start() }
                        .disabled(!active || PullReadbackInput.port(port) == nil)
                        .accessibilityIdentifier("rig.delivery.pullReview")
                }
                if request != nil || expiry != nil {
                    Button(request != nil ? "Cancel request" : review == nil ? "Dismiss comparison" : "Cancel review") { clear() }
                        .accessibilityIdentifier("rig.delivery.pullDismiss")
                }
            }.font(.callout).frame(maxWidth:.infinity,alignment:.leading).padding(.top,6)
        }
        .privacySensitive()
        .onDisappear { clear() }
        .onChange(of:active) { _,valid in if !valid { clear() } }
        .onChange(of:input.identity) { _,_ in clear() }
        .task(id:deadline) {
            guard let until = deadline else { return }
            do { try await ContinuousClock().sleep(until:until,tolerance:.zero) } catch { return }
            if !Task.isCancelled, deadline == until { clear("The readback expired. Review the destination again.") }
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
