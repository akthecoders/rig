import Foundation
import Observation

struct GuideJourneyTemplate:Decodable, Equatable, Identifiable {
    struct Version:Decodable, Equatable {
        let revision,name:String
        let steps:[GuideJourneyStep]

        var valid:Bool {
            (1...4).contains(steps.count) &&
            zip(steps,steps.dropFirst()).allSatisfy { $0.toDigest == $1.fromDigest } &&
            steps.allSatisfy { step in
                [step.fromDigest,step.linkDigest,step.toDigest,step.outcomeDigest].allSatisfy { digest in
                    digest.utf8.count == 64 && digest.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
                }
            }
        }
    }
    let templateId,revision,name:String
    let steps:[GuideJourneyStep]
    let history:[Version]
    var id:String { templateId }
    var version:Version { Version(revision:revision,name:name,steps:steps) }
    var title:String { name + " · v" + revision + " · " + String(templateId.prefix(8)) }
    var valid:Bool {
        UUID(uuidString:id)?.uuidString.lowercased() == id && version.valid &&
        history.count < 20 && revision == String(history.count+1) &&
        history.enumerated().allSatisfy { index,item in
            item.revision == String(history.count-index) && item.valid
        }
    }
}

@MainActor @Observable final class GuideJourneySession:Identifiable {
    enum Mode:String { case teach, replay, revise }
    enum Phase { case setup, walking, finished, drift, promote, remove, ended }
    struct Pending:Identifiable {
        let id = UUID()
        let address:GuideJourneyAddress
        let input:String
        let link:GuideJourneyPage.Link?
        let page:UUID?
        let plan:[GuideJourneyVisit]?
        let mode:Mode
        let baseline:GuideJourneyTemplate?
        let replay:GuideJourneyTemplate.Version?
        let deadline = ContinuousClock.now + .seconds(60)
    }
    // One prior, successfully inspected walk in this disposable session.
    // No page, permission, pending request or grant renewal is restored.
    struct Completed:Identifiable {
        let id = UUID()
        let visits:[GuideJourneyVisit]
        let input:String
        let mode:Mode
        let saved:Bool
        let baseline:GuideJourneyTemplate?
    }
    struct Access {
        let model:RigState
        let revision:String
        let foreground:@MainActor () -> Bool
        let verify:@MainActor (@MainActor () -> Bool) async throws -> Void
    }

    let id = UUID()
    let tab, project:String
    let deadline = ContinuousClock.now + .seconds(300)
    var url = ""
    var input = ""
    var selected = ""
    var selectedRevision = ""
    var name = ""
    var replacement = ""
    var mode:Mode = .teach
    var confirmed = false
    private(set) var pending:Pending?
    private(set) var phase:Phase = .setup
    private(set) var page:GuideJourneyPage?
    private(set) var visits:[GuideJourneyVisit] = []
    private(set) var target:GuideJourneyPage.Link?
    private(set) var approvedVisit:GuideJourneyVisit?
    private(set) var prior:Completed?
    private(set) var templates:[GuideJourneyTemplate] = []
    private(set) var busy = false
    private(set) var notice = ""
    private(set) var remaining = 10
    private(set) var saved = false
    private(set) var automatic = false
    private(set) var startingAddress:GuideJourneyAddress?
    private(set) var policy:GuideJourneyPolicy?
    private var grantDeadline:ContinuousClock.Instant?
    private(set) var verifiedUntil:ContinuousClock.Instant?
    @ObservationIgnored private var operation:Task<Void,Never>?
    @ObservationIgnored private var transfer:GuidePageRead?
    @ObservationIgnored private var receipt:CheckedContinuation<Data?,Never>?
    private var previous:(address:GuideJourneyAddress,headings:[String])?

    init(tab:String, project:String) { self.tab = tab; self.project = project }

    var procedure:GuideJourneyTemplate? { templates.first { $0.id == selected } }
    var baseline:GuideJourneyTemplate? { mode == .teach ? nil : procedure }
    var reviewingHistory:Bool { mode == .replay && !selectedRevision.isEmpty }
    var replayVersion:GuideJourneyTemplate.Version? {
        guard mode == .replay, let procedure else { return nil }
        if !reviewingHistory { return procedure.version }
        return procedure.history.first { $0.revision == selectedRevision }
    }
    var expected:GuideJourneyStep? {
        guard let steps = replayVersion?.steps, steps.indices.contains(visits.count) else { return nil }
        return steps[visits.count]
    }
    var startCost:Int { mode == .replay ? (replayVersion?.steps.count ?? 4) + 1 : 2 }
    var canReadNext:Bool {
        remaining >= (mode == .replay ? max(1,(replayVersion?.steps.count ?? 4) - visits.count) : 1)
    }
    private func affordable(_ review:Pending) -> Bool {
        if let plan = review.plan { return remaining >= plan.count+1 }
        return review.link == nil ? remaining >= startCost : canReadNext
    }
    var steps:[GuideJourneyStep] { visits.map { $0.step(input) } }
    var unusedInput:Bool { !input.isEmpty && !GuideJourneyVisit.usesInput(input,in:visits) }
    var newName:String? {
        let title = name.trimmingCharacters(in:.whitespacesAndNewlines).precomposedStringWithCanonicalMapping
        guard (1...80).contains(title.utf16.count),
              title.range(of:#"^[\p{L}\p{N}][\p{L}\p{N}\p{M} _.-]*\z"#,options:.regularExpression) != nil,
              GuideJourneyPage.safe(title) else { return nil }
        return title
    }
    var repeatPlan:[GuideJourneyVisit]? {
        guard phase == .finished, visits.count + 1 <= remaining else { return nil }
        return GuideJourneyVisit.reviewed(visits,value:input,replacement:replacement)
    }
    var start:GuideJourneyAddress? {
        let candidate:GuideJourneyAddress?
        if let policy { candidate = GuideJourneyAddress(policy:policy,path:url) }
        else { candidate = GuidePageAddress(url).map(GuideJourneyAddress.init) }
        guard phase == .setup, validGrant, remaining >= startCost, let address = candidate, GuideJourneyPage.safe(address.journeyPath),
              GuideJourneyPage.validInput(input), mode == .teach || baseline != nil else { return nil }
        if mode == .replay, GuideJourneyVisit.path(address,input) != expected?.fromDigest { return nil }
        return address
    }

    func end(_ reason:String = "") {
        phase = .ended
        operation?.cancel()
        operation = nil
        transfer?.cancel()
        transfer = nil
        let callback = receipt
        receipt = nil
        callback?.resume(returning:nil)
        busy = false
        automatic = false
        confirmed = false
        pending = nil
        target = nil
        approvedVisit = nil
        prior = nil
        previous = nil
        startingAddress = nil
        policy = nil
        grantDeadline = nil
        verifiedUntil = nil
        page = nil
        visits = []
        templates = []
        url = ""
        input = ""
        name = ""
        selected = ""
        selectedRevision = ""
        replacement = ""
        notice = reason
    }

    var validGrant:Bool {
        guard let policy else { return true }
        guard let verifiedUntil, let grantDeadline else { return false }
        return Date.now < policy.expiry && ContinuousClock.now < min(verifiedUntil,grantDeadline)
    }

    private func current(_ access:Access) -> Bool {
        phase != .ended && !Task.isCancelled && ContinuousClock.now < deadline && validGrant && access.foreground()
    }

    func discover(_ access:Access) {
        guard phase == .setup, policy == nil, url.isEmpty, pending == nil, startingAddress == nil else { return }
        run(access) {
            try await self.verify(access,against:self.baseline)
            let began = ContinuousClock.now
            let reply = try await access.model.rpc("guide.journeyPolicy",scoped:true)
            guard self.current(access), self.phase == .setup else { throw CancellationError() }
            let now = Date.now
            guard let policy = GuideJourneyPolicy(reply,now:now), let allowance = GuideJourneyPolicy.allowance(reply),
                  ContinuousClock.now < began + .seconds(5) else {
                self.notice = "No current HTTPS approval for this task. No site request was made."
                return
            }
            let expiry = min(self.deadline,ContinuousClock.now + .seconds(policy.expiry.timeIntervalSince(now)))
            self.grantDeadline = expiry
            self.verifiedUntil = min(expiry,began + .seconds(5))
            self.confirmed = false
            self.remaining = min(self.remaining,allowance)
            self.policy = policy
        }
    }

    // The original absolute expiry is never extended. A stale or delayed
    // policy response cannot re-open a revoked or expired presentation.
    private func checkGrant(_ access:Access) async throws {
        guard let pinned = policy else { return }
        guard current(access), let grantDeadline, let verifiedUntil else { throw CancellationError() }
        let began = ContinuousClock.now
        let reply = try await access.model.rpc("guide.journeyPolicy",scoped:true)
        guard current(access), policy == pinned, GuideJourneyPolicy(reply) == pinned,
              let allowance = GuideJourneyPolicy.allowance(reply),
              ContinuousClock.now < began + .seconds(5) else { throw BridgeError.failed }
        // Monitor and request checks can complete in either order. A delayed
        // reply must never replenish a charge taken before a GET.
        remaining = min(remaining,allowance)
        if let pending, !affordable(pending) {
            cancel(pending)
            notice = "The remaining allowance no longer covers this review. No request was sent."
        }
        self.verifiedUntil = min(grantDeadline,max(self.verifiedUntil ?? verifiedUntil,began + .seconds(5)))
    }

    func monitor(_ access:Access) async {
        guard let pinned = policy else { return }
        while !Task.isCancelled, policy == pinned, phase != .ended {
            do {
                try await Task.sleep(for:.seconds(2))
                try await checkGrant(access)
            } catch {
                if !Task.isCancelled, policy == pinned { end("The approved site is no longer available. Session cleared.") }
                return
            }
        }
    }

    private func list(_ access:Access) async throws -> [GuideJourneyTemplate] {
        guard current(access) else { throw CancellationError() }
        let response = try await access.model.rpc("guide.template.list",["kind":"localJourney"],scoped:true)
        guard current(access), let rows = response["templates"] as? [Record], rows.count <= 20 else { throw BridgeError.failed }
        let decoded = try JSONDecoder().decode([GuideJourneyTemplate].self,from:JSONSerialization.data(withJSONObject:rows))
        guard Set(decoded.map(\.id)).count == decoded.count, decoded.allSatisfy(\.valid) else { throw BridgeError.failed }
        return decoded
    }

    private func verify(_ access:Access, against pinned:GuideJourneyTemplate?) async throws {
        try await access.verify { self.current(access) }
        guard current(access) else { throw CancellationError() }
        if let pinned {
            let rows = try await list(access)
            guard rows.contains(pinned), procedure == pinned else { throw BridgeError.failed }
        }
        try await checkGrant(access)
    }

    private func run(_ access:Access, _ action:@escaping @MainActor () async throws -> Void) {
        guard !busy, current(access) else { return }
        busy = true
        notice = ""
        operation = Task { @MainActor in
            defer { busy = false; operation = nil }
            do {
                guard current(access) else { throw CancellationError() }
                try await action()
            } catch {
                if phase != .ended {
                    end("Stopped. Access, the session or the saved version could not be verified. Reopen the local session to check your procedures.")
                }
            }
        }
    }

    func load(_ access:Access) {
        guard phase == .setup, pending == nil else { return }
        run(access) {
            try await self.verify(access,against:nil)
            self.templates = try await self.list(access)
            if self.procedure == nil { self.selected = ""; self.selectedRevision = ""; self.mode = .teach }
        }
    }

    func stageStart() {
        guard !busy, pending == nil, let start else { return }
        confirmed = false
        pending = Pending(address:start,input:input,link:nil,page:nil,plan:nil,mode:mode,baseline:baseline,replay:replayVersion)
    }

    func stageLink(_ link:GuideJourneyPage.Link, on presentation:UUID) {
        guard phase == .walking, validGrant, !busy, pending == nil, target == nil, let page,
              link.address.policy == policy, canReadNext,
              page.presentation == presentation, page.unique(link), visits.count < 4,
              mode != .replay || expected.map({ page.next($0,value:input) == link }) == true else { return }
        confirmed = false
        pending = Pending(address:link.address,input:input,link:link,page:presentation,plan:nil,mode:mode,baseline:baseline,replay:replayVersion)
    }

    func stageRepeat() {
        guard !busy, validGrant, pending == nil, let plan = repeatPlan, let first = plan.first,
              first.from.policy == policy else { return }
        confirmed = false
        pending = Pending(address:first.from,input:replacement,link:nil,page:page?.presentation,plan:plan,mode:mode,baseline:baseline,replay:replayVersion)
    }

    func cancel(_ review:Pending) {
        if pending?.id == review.id { confirmed = false; pending = nil }
    }

    func approve(_ review:Pending, access:Access) {
        guard pending?.id == review.id, !busy, current(access), confirmed, review.address.policy == policy,
              review.page == page?.presentation else { return }
        cancel(review)
        let pinned = review.baseline
        run(access) {
            defer { self.automatic = false }
            try await self.verify(access,against:pinned)
            // A second window may have consumed part of this grant. Keep
            // the last observation until the entire review still fits.
            guard self.current(access), self.mode == review.mode, self.baseline == pinned,
                  self.replayVersion == review.replay, review.page == self.page?.presentation,
                  review.address.policy == self.policy, ContinuousClock.now < review.deadline,
                  self.affordable(review) else {
                self.notice = "The review changed, expired or exceeds the remaining reads. No request was sent."
                return
            }
            if let plan = review.plan {
                guard self.repeatPlan == plan, review.input == self.replacement,
                      self.startingAddress?.journeyOrigin == review.address.journeyOrigin else { return }
                self.prior = Completed(visits:self.visits,input:self.input,mode:self.mode,saved:self.saved,baseline:pinned)
                self.input = review.input
                self.visits = []
                self.page = nil
                self.automatic = true
            } else if let link = review.link {
                guard self.phase == .walking, self.target == nil, self.page?.unique(link) == true, review.input == self.input,
                      self.mode != .replay || self.expected.map({ self.page?.next($0,value:self.input) == link }) == true else { return }
            } else {
                guard self.start == review.address, review.input == self.input else { return }
                self.startingAddress = review.address
            }
            self.phase = .walking
            try await self.move(to:review.address,via:review.link,access:access,pinned:pinned,until:review.deadline)
            if self.phase != .walking { return }
            if let plan = review.plan {
                for (index,visit) in plan.enumerated() {
                    self.approvedVisit = visit
                    guard self.phase == .walking, let current = self.page, visit.matchesStart(current,value:review.input) else {
                        self.drift("The starting headings, reviewed link or destination changed. No further requests were sent.")
                        return
                    }
                    try await self.verify(access,against:pinned)
                    guard self.remaining >= plan.count-index else {
                        self.drift("The grant no longer covers the rest of the route. No further requests were sent.")
                        return
                    }
                    try await self.move(to:visit.link.address,via:visit.link,access:access,pinned:pinned,until:review.deadline)
                    guard self.phase == .walking else { return }
                    guard let page = self.page, visit.matchesResult(page,value:review.input) else {
                        self.drift("The result headings changed, moved or became ambiguous. No further requests were sent.")
                        return
                    }
                    self.record(visit.heading,on:page)
                }
                self.approvedVisit = nil
                self.prior = nil
                self.finish()
            } else { self.checkReplay() }
        }
    }

    // No browser-originated traffic. On repeat the destination is taken from
    // the approved immutable plan, never from a new page or a fallback URL.
    private func move(to address:GuideJourneyAddress, via link:GuideJourneyPage.Link?, access:Access,
                      pinned:GuideJourneyTemplate?, until:ContinuousClock.Instant) async throws {
        guard current(access), ContinuousClock.now < until, remaining > 0,
              address.journeyOrigin == startingAddress?.journeyOrigin, address.policy == policy,
              link.map({ page?.unique($0) == true && $0.address == address }) ?? (page == nil),
              transfer == nil, receipt == nil else { throw CancellationError() }
        remaining -= 1
        let data:Data?
        if let policy {
            let reply = try await access.model.rpc("guide.journeyRead",
                ["grantId":policy.grantId,"origin":policy.origin,"path":address.journeyPath],scoped:true)
            guard current(access), self.policy == policy, ContinuousClock.now < until else { throw CancellationError() }
            data = policy.html(reply,at:address)
        } else if let local = address.local {
            data = await withCheckedContinuation { continuation in
                receipt = continuation
                transfer = GuidePageRead(local,journey:true) { [weak self] data in
                    guard let self else { return }
                    let callback = self.receipt
                    self.receipt = nil
                    self.transfer = nil
                    callback?.resume(returning:data)
                }
            }
        } else { throw BridgeError.failed }
        guard current(access), address.policy == policy, ContinuousClock.now < until else { throw CancellationError() }
        guard let data, let received = GuideJourneyPage.parse(data,at:address) else {
            end("No further requests. This session closed on an unsupported page, sign-in, redirect, transfer error or blocked response.")
            return
        }
        try await verify(access,against:pinned)
        guard current(access), address.policy == policy, ContinuousClock.now < until else { throw CancellationError() }
        previous = page.map { (address:$0.address,headings:$0.headings) }
        target = link
        page = received
    }

    private func drift(_ reason:String) {
        phase = .drift
        notice = reason
    }

    var canReteach:Bool {
        guard phase == .drift, pending == nil, validGrant, !reviewingHistory, let page,
              page.address.policy == policy, page.address.journeyOrigin == startingAddress?.journeyOrigin,
              approvedVisit != nil || expected != nil else { return false }
        return Self.canReviseWalk(page,target:target,hasPrevious:previous != nil,completed:visits.count,remaining:remaining)
    }

    // Reads pay for new pages. A final observed heading and a completed
    // prefix can still be reviewed after the last GET under a live grant.
    nonisolated static func canReviseWalk(_ page:GuideJourneyPage,target:GuideJourneyPage.Link?,
                                          hasPrevious:Bool,completed:Int,remaining:Int) -> Bool {
        guard (0..<4).contains(completed), remaining >= 0 else { return false }
        if let target {
            return target.address == page.address && hasPrevious && page.hasUniqueHeading
        }
        // A shorter route also requires explicit review before it can replace a procedure.
        return completed > 0 || (remaining > 0 && page.links.contains(where:page.unique))
    }

    // A fetched destination is not a completed step. Only the preceding
    // confirmed walk can be kept if the destination has no usable heading.
    nonisolated static func canKeepPrefix(_ visits:[GuideJourneyVisit],on page:GuideJourneyPage,
                                          target:GuideJourneyPage.Link?,previous:GuideJourneyAddress?,
                                          replay:[GuideJourneyStep]?,input:String) -> Bool {
        guard (1...3).contains(visits.count), let last = visits.last,
              last.link.address.journeyOrigin == page.address.journeyOrigin,
              last.link.address.policy == page.address.policy else { return false }
        if let replay {
            guard visits.count < replay.count,
                  replay.starts(with:visits.map { $0.step(input) }) else { return false }
        }
        if let target { return target.address == page.address && previous == last.link.address }
        return previous == nil && last.matchesResult(page,value:input)
    }

    var canReviewPrefix:Bool {
        guard pending == nil, validGrant, !reviewingHistory, let page,
              page.address.policy == policy, page.address.journeyOrigin == startingAddress?.journeyOrigin,
              mode == .teach || baseline != nil else { return false }
        switch phase {
        case .drift:
            guard approvedVisit != nil || expected != nil else { return false }
        case .walking:
            // A second window can spend the shared allowance mid-replay.
            guard mode == .replay ? (target == nil && !canReadNext) : target != nil else { return false }
        default: return false
        }
        return Self.canKeepPrefix(visits,on:page,target:target,previous:previous?.address,
                                  replay:replayVersion?.steps,input:input)
    }

    func confirmPrefix(on presentation:UUID,access:Access) {
        guard canReviewPrefix, page?.presentation == presentation else { return }
        let pinned = baseline, original = mode, state = phase, snapshot = visits, value = input
        run(access) {
            try await self.verify(access,against:pinned)
            guard self.current(access), self.canReviewPrefix, self.page?.presentation == presentation,
                  self.baseline == pinned, self.phase == state, self.mode == original,
                  self.visits == snapshot, self.input == value else { throw CancellationError() }
            self.previous = nil
            self.target = nil
            self.page = nil
            self.approvedVisit = nil
            self.mode = pinned == nil ? .teach : .revise
            self.confirmed = false
            self.saved = false
            self.replacement = value
            self.phase = .finished
            self.notice = "Only the confirmed steps remain for review. No site request or save was made."
        }
    }

    func reteach(on presentation:UUID,access:Access) {
        guard canReteach, page?.presentation == presentation else { return }
        let pinned = baseline
        run(access) {
            try await self.verify(access,against:pinned)
            guard self.current(access), self.canReteach, self.page?.presentation == presentation,
                  self.baseline == pinned else { throw CancellationError() }
            self.mode = pinned == nil ? .teach : .revise
            self.saved = false
            self.confirmed = false
            self.approvedVisit = nil
            self.replacement = ""
            self.phase = .walking
            self.notice = "Teaching from step \(self.visits.count + 1). Review each remaining step and the complete route before saving."
        }
    }

    func restore(_ id:UUID,access:Access) {
        guard let old = prior, old.id == id, pending == nil,
              phase == .drift || phase == .walking || phase == .finished,
              old.baseline == baseline else { return }
        run(access) {
            try await self.verify(access,against:old.baseline)
            guard self.current(access), self.prior?.id == id, self.baseline == old.baseline,
                  old.visits.first?.from.journeyOrigin == self.startingAddress?.journeyOrigin,
                  old.visits.first?.from.policy == self.policy else { throw CancellationError() }
            self.confirmed = false
            self.previous = nil
            self.page = nil
            self.target = nil
            self.approvedVisit = nil
            self.prior = nil
            self.visits = old.visits
            self.input = old.input
            self.replacement = old.input
            self.mode = old.mode
            self.saved = old.saved
            self.phase = .finished
            self.notice = "Earlier route restored for review. These results are from the earlier responses. The changed site was not read again."
        }
    }

    private func checkReplay() {
        guard mode == .replay, let page else { return }
        guard let expected else { drift("The recorded step is unavailable."); return }
        if target == nil {
            if page.next(expected,value:input) == nil {
                drift("The recorded link or path is missing, changed or ambiguous. No link was followed.")
            }
        } else if page.result(expected,value:input) == nil {
            drift("The recorded heading is missing, changed or ambiguous. No further requests were sent.")
        }
    }

    private func record(_ heading:String,on page:GuideJourneyPage) {
        guard let previous, let target, target.address == page.address else { return }
        visits.append(GuideJourneyVisit(from:previous.address,link:target,heading:heading,
                                        startHeadings:previous.headings,resultHeadings:page.headings))
        self.previous = nil
        self.target = nil
    }

    func chooseHeading(_ heading:String,on presentation:UUID,access:Access) {
        guard !busy, phase == .walking, let page, page.presentation == presentation, target != nil,
              page.headings.filter({ $0 == heading }).count == 1, visits.count < 4,
              mode != .replay || expected.map({ page.result($0,value:input) == heading }) == true else { return }
        let pinned = baseline
        run(access) {
            try await self.verify(access,against:pinned)
            guard self.current(access), self.page?.presentation == presentation else { throw CancellationError() }
            self.record(heading,on:page)
            if self.visits.count == 4 || self.mode == .replay && self.expected == nil { self.finish() }
            else { self.checkReplay() }
        }
    }

    func finish() {
        guard phase == .walking, target == nil, !visits.isEmpty,
              mode != .replay || replayVersion?.steps == steps else { return }
        phase = .finished
        replacement = input
    }

    // Fingerprints do not reveal whether a saved route has a parameter.
    // Only the complete observed walk can establish that the input was
    // unused. Dropping it must preserve every step and any selected version.
    func reviewFixedRoute(_ access:Access) {
        guard phase == .finished, !busy, !saved, pending == nil, unusedInput,
              !visits.isEmpty, GuideJourneyPage.validInput(input) else { return }
        let pinned = baseline, replay = replayVersion, original = input, snapshot = steps
        run(access) {
            try await self.verify(access,against:pinned)
            guard self.current(access), self.phase == .finished, self.pending == nil,
                  self.baseline == pinned, self.replayVersion == replay, self.input == original,
                  self.steps == snapshot, self.visits.map({ $0.step("") }) == snapshot,
                  self.mode != .replay || replay?.steps == snapshot else { throw CancellationError() }
            self.input = ""
            self.replacement = ""
            self.confirmed = false
            self.notice = "Reviewing the same fixed route. No new site request or save was made."
        }
    }

    func confirmRemoval() {
        guard phase == .setup, !busy, pending == nil, !reviewingHistory, baseline != nil else { return }
        phase = .remove
    }

    var canPromote:Bool {
        guard phase == .finished || phase == .promote, reviewingHistory, !saved, !unusedInput, pending == nil, validGrant,
              let baseline, baseline.valid, baseline.history.count < 19,
              let replayVersion, replayVersion.steps == steps, baseline.steps != steps,
              let page, let last = visits.last, last.matchesResult(page,value:input) else { return false }
        return true
    }

    func confirmPromotion() {
        guard phase == .finished, !busy, canPromote else { return }
        phase = .promote
    }

    func keep() {
        guard !busy else { return }
        if phase == .remove { phase = .setup }
        else if phase == .promote { phase = .finished }
    }

    func remove(_ procedure:GuideJourneyTemplate,access:Access) {
        guard phase == .remove, baseline == procedure else { return }
        run(access) {
            try await self.verify(access,against:procedure)
            guard self.current(access) else { throw CancellationError() }
            do {
                let reply = try await access.model.rpc("guide.template.remove",
                    ["kind":"localJourney","templateId":procedure.id,"expectedRevision":procedure.revision,
                     "expectedTaskRevision":access.revision],scoped:true)
                guard self.current(access), reply.str("templateId") == procedure.id, reply["removed"] as? Bool == true
                else { throw BridgeError.failed }
                self.end("Procedure and its history removed.")
            } catch {
                if self.phase != .ended { self.end("Removal unconfirmed. Reopen saved procedures to check the result.") }
            }
        }
    }

    func save(_ access:Access,promoting:Bool = false) {
        guard !saved, pending == nil, !steps.isEmpty, !unusedInput else { return }
        if promoting {
            guard phase == .promote, canPromote else { return }
        } else {
            guard phase == .finished, mode != .replay else { return }
        }
        let pinned = baseline, snapshot = steps, replay = replayVersion
        guard let title = pinned?.name ?? newName, pinned?.steps != snapshot,
              pinned.map({ $0.history.count < 19 }) ?? (templates.count < 20),
              mode == .teach || pinned != nil else { return }
        run(access) {
            try await self.verify(access,against:pinned)
            guard self.current(access), self.steps == snapshot, self.baseline == pinned,
                  !promoting || (self.phase == .promote && self.canPromote && self.replayVersion == replay)
            else { throw CancellationError() }
            var fields:Record = ["kind":"localJourney","name":title,"expectedTaskRevision":access.revision,
                                 "steps":try JSONSerialization.jsonObject(with:JSONEncoder().encode(snapshot))]
            if let pinned {
                fields["templateId"] = pinned.id
                fields["expectedRevision"] = pinned.revision
            }
            do {
                let result = try await access.model.rpc("guide.template.save",fields,scoped:true)
                let receipt = try JSONDecoder().decode(GuideJourneyTemplate.self,from:JSONSerialization.data(withJSONObject:result))
                let history = pinned.map { [$0.version] + $0.history } ?? []
                guard self.current(access), receipt.valid, pinned == nil || pinned?.id == receipt.id,
                      receipt.revision == String(history.count+1), receipt.name == title, receipt.steps == snapshot,
                      receipt.history == history else { throw BridgeError.failed }
                self.templates = [receipt]
                self.selected = receipt.id
                self.selectedRevision = ""
                self.mode = .replay
                self.phase = .finished
                self.saved = true
                self.prior = nil
                self.notice = "Saved in this private task session. No requests were authorized for future sessions."
            } catch {
                if self.phase != .ended { self.end("Save unconfirmed. Reopen saved procedures before making another change.") }
            }
        }
    }
}
