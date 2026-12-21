import AppKit
import SwiftUI

struct TeamReply<Result: Decodable>: Decodable {
    let result: Result
}

struct TeamProject: Decodable, Identifiable, Equatable {
    let projectId, shareLabel: String
    var id: String { projectId }
}

private typealias TeamBoardLease = ManagedTeamLease<TeamBoardSnapshot>

struct ManagedTeamLease<Content: Decodable & Equatable>: Decodable {
    struct Authority: Decodable, Equatable {
        let contextId, scopeId, incarnation, policyVersion, visibilityVersion: String
        let generation:String?
        var stamp: String { [incarnation, policyVersion, visibilityVersion].joined(separator: ":") }
    }

    let authority: Authority
    let duration: Int
    let board: Content

    private enum CodingKeys: String, CodingKey { case managedView, validForMs }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let managed = try values.superDecoder(forKey: .managedView)
        authority = try Authority(from: managed)
        duration = try managed.container(keyedBy: CodingKeys.self).decode(Int.self, forKey: .validForMs)
        guard duration == (try values.decode(Int.self, forKey: .validForMs)), (1...5000).contains(duration) else {
            throw BridgeError.failed
        }
        board = try Content(from: decoder)
    }

    func matches(_ other: Self) -> Bool {
        authority == other.authority && board == other.board
    }
}

struct ManagedDirectory: Decodable, Equatable {
    let projects: [TeamProject]

    static func read(_ data: Data, context: String, sent: ContinuousClock.Instant,
                     now: ContinuousClock.Instant = .now) throws -> (projects: [TeamProject], expires: ContinuousClock.Instant) {
        let page = try JSONDecoder().decode(TeamReply<ManagedTeamLease<ManagedDirectory>>.self, from: data).result
        let auth = page.authority, projects = page.board.projects
        let expires = sent + .milliseconds(page.duration)
        guard auth.scopeId == "directory", auth.contextId == context, teamUUID(auth.incarnation),
              teamCounter(auth.policyVersion), teamCounter(auth.visibilityVersion),
              teamIDs(projects.map(\.id)), projects.allSatisfy({ !$0.shareLabel.isEmpty }),
              now < expires else { throw BridgeError.failed }
        return (projects, expires)
    }
}

struct TeamKnowledgeAudience: Decodable, Hashable {
    static let format = "Use a plain title and short paragraphs. Excluded lines, links, code blocks and sensitive values block onboarding. Put each statement on its own line, such as “Owner: Support”."
    let version:Int
    let level, purpose:String
    let teamId:String?
    var valid:Bool {
        version == 1 && ["practice","policy"].contains(purpose) &&
            (level == "organization" ? teamId == nil : level == "team" && teamId.map(teamUUID) == true)
    }
    var fields:Record {
        var row:Record = ["version":version,"level":level,"purpose":purpose]
        if let teamId { row["teamId"] = teamId }
        return row
    }
    var title:String {
        (teamId.map { "Team "+$0 } ?? "Organization")+" · "+purpose
    }
    var description:String { title+" · Project and source access required" }
}

// Display abbreviations exist only inside this lease. IDs and permissions
// used by review actions always come from the original, complete record.
struct TeamPublicationReference {
    let summary:String
    let details:String

    init(id:String,source:String,revision:String,audience:TeamKnowledgeAudience?,
         ids:[String],teams:[String],proposed:Bool = false,line:Int? = nil,boardRevision:String? = nil) {
        func compact(_ value:String,_ visible:[String]) -> String {
            let prefix = String(value.prefix(8))
            return visible.contains { $0 != value && $0.hasPrefix(prefix) } ? value : prefix
        }
        let kind = proposed ? "Proposal " : "Publication "
        let level = (audience?.teamId).map { "Team "+compact($0,teams) } ?? (audience == nil ? "Project" : "Organization")
        let fields:[String?] = [kind+compact(id,ids),level,audience?.purpose,"Revision "+revision,line.map { "Line \($0)" }]
        summary = fields.compactMap { $0 }.joined(separator:" · ")
        let full:[String?] = [kind+id,"Source "+source,audience?.description ?? "Project members with source access",
                              boardRevision.map { "Board "+$0 }]
        details = full.compactMap { $0 }.joined(separator:"\n")
    }
}

struct TeamPublicationNote: View {
    let reference:TeamPublicationReference
    var body:some View {
        DisclosureGroup {
            Text(verbatim:reference.details).fixedSize(horizontal:false,vertical:true)
                .frame(maxWidth:.infinity,alignment:.leading).foregroundStyle(.secondary)
        } label: {
            Text(verbatim:reference.summary).fixedSize(horizontal:false,vertical:true)
        }.font(.caption)
    }
}

private struct TeamBoardSnapshot: Decodable, Equatable {
    enum Role: String, Decodable { case view, admin, prepare, review }
    enum TaskKind: String, Decodable, CaseIterable {
        case task, oncall
        var label: String { self == .oncall ? "On call" : "Task" }
    }
    enum KnowledgeKind: String, Decodable, CaseIterable { case fact, runbook, procedure }

    struct Assignment: Decodable, Equatable, Identifiable {
        let taskId, title: String
        let kind: TaskKind
        let teamId, ownerId: String?
        let intakeRef: TeamIntakeReference?
        let updatedAt: Int64
        var id: String { taskId }
    }

    struct Knowledge: Decodable, Equatable, Identifiable {
        enum Status: String, Decodable { case proposed, published }
        let knowledgeId, taskId, title, text, sourceId, sourceRevision, authorId: String
        let reviewerId, replaces: String?
        let audience:TeamKnowledgeAudience?
        let onboardingLines:[Int]?
        let onboardingBlocked:Bool?
        var onboardingReview:String? {
            guard onboardingBlocked != true, let lines = onboardingLines, lines.count <= 96 else { return nil }
            if lines.isEmpty { return "Passage only. No labeled statements were found for the brief." }
            let rows = text.replacingOccurrences(of:"\r\n",with:"\n").replacingOccurrences(of:"\r",with:"\n").components(separatedBy:"\n")
            var result = "By publishing, you confirm these statements for the brief. Other prose remains available as a passage."
            var previous = 0
            for n in lines {
                guard n > previous, n <= rows.count, !rows[n-1].trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else { return nil }
                result += "\nLine \(n) · \(rows[n-1])"
                previous = n
            }
            return result
        }
        let kind: KnowledgeKind
        let status: Status
        var id: String { knowledgeId }
    }

    struct Source: Decodable, Equatable, Identifiable {
        let sourceId, sourceRevision: String
        var id: String { sourceId }
    }

    struct Audit: Decodable, Equatable {
        let action, actorId: String
        let at: Int64
        let taskId, knowledgeId, sourceId, sourceRevision, teamId, ownerId: String?
    }

    let revision, principalId, shareLabel: String
    let roles: Set<Role>
    let memberIds, teamIds: [String]
    let tasks: [Assignment]
    let knowledge: [Knowledge]
    func reference(_ entry:Knowledge,line:Int? = nil) -> TeamPublicationReference {
        TeamPublicationReference(id:entry.id,source:entry.sourceId,revision:entry.sourceRevision,audience:entry.audience,
                                 ids:knowledge.map(\.id),teams:knowledge.compactMap { $0.audience?.teamId },
                                 proposed:entry.status == .proposed,line:line)
    }
    func publications(matching query:String) -> [Knowledge] {
        knowledge.filter { entry in
            guard entry.status == .published else { return false }
            let ref = reference(entry)
            return [entry.title,entry.text,entry.sourceId,ref.summary,"Publication "+entry.id,entry.audience?.teamId ?? ""]
                .joined(separator:" ").localizedCaseInsensitiveContains(query)
        }
    }
    let publicationReviewUnavailable: Bool?
    struct Audiences:Decodable,Equatable {
        let version:Int
        let teams:[String]
        var choices:[TeamKnowledgeAudience] {
            (teams.map { Optional($0) } + [nil]).flatMap { team in
                ["practice","policy"].map {
                    TeamKnowledgeAudience(version:version,level:team == nil ? "organization":"team",purpose:$0,teamId:team)
                }
            }
        }
    }
    struct Brief:Decodable,Equatable {
        struct Item:Decodable,Equatable {
            struct Citation:Decodable,Equatable {
                let title, sourceId, revision, knowledgeId:String
                let line:Int
            }
            let text:String
            let citations:[Citation]
        }
        let version, sourceCount, omitted:Int
        let briefTaskId:String?
        let points,questions:[Item]
    }
    let knowledgeAudiences:Audiences?
    let onboarding:Brief?
    let sources: [Source]
    let audit: [Audit]
    struct CatalogEntry: Decodable, Equatable, Identifiable {
        let patternId: TeamPatternID
        let label: String
        let version: Int
        let steps: [String]
        var id: String { patternId.rawValue }
    }
    struct Investigation:Decodable,Equatable,Identifiable {
        let eventId,sourceId,status:String
        let reason:String?
        var id:String { eventId+"/"+sourceId }
        var reference: TeamIntakeReference { TeamIntakeReference(version: 1, sourceId: sourceId, eventId: eventId) }
        var evidence: String {
            ["Investigation", status, reason].compactMap { $0 }.joined(separator: " · ")
                .replacingOccurrences(of: "_", with: " ")
        }
    }
    let intakeInvestigations:[Investigation]?
    struct IntakeBrief:Decodable,Equatable,Identifiable {
        struct Citation:Decodable,Equatable,Identifiable {
            let id,kind,revision:String
        }
        let citations:[Citation]?
        let eventId,sourceId,status,metric,artifactId,releaseArtifactId:String
        let observedAt:Int64
        let releaseObservedAt:Int64?
        let releaseContext:String?
        let value,limit:Int
        let gap:Bool
        var id:String { eventId+"/"+sourceId }
        var reference: TeamIntakeReference { TeamIntakeReference(version: 1, sourceId: sourceId, eventId: eventId) }
        var outcome: String { "\(metric) · \(status)".replacingOccurrences(of: "_", with: " ") }
        var observation: String {
            let time = Date(timeIntervalSince1970: Double(observedAt) / 1000).formatted(date: .abbreviated, time: .standard)
            return "\(value) observed · \(limit) limit · \(time)"
        }
        var releaseTime: String {
            guard releaseContext == "historical", let at = releaseObservedAt, at > 0,
                  at <= observedAt, at <= 8_640_000_000_000_000 else { return "Release observation time unavailable" }
            let time = Date(timeIntervalSince1970: Double(at) / 1000).formatted(date: .abbreviated, time: .standard)
            return "Release observed \(time) · historical context only"
        }
    }
    let intakeBriefs:[IntakeBrief]?
    func intakeEvents(excludingLinked: Bool = false) -> [(reference: TeamIntakeReference, evidence: String)] {
        var seen = Set(excludingLinked ? tasks.compactMap(\.intakeRef) : [])
        var choices: [(TeamIntakeReference, String)] = []
        func add(_ reference: TeamIntakeReference, _ evidence: String) {
            if reference.valid && seen.insert(reference).inserted {
                choices.append((reference, evidence))
            }
        }
        for brief in intakeBriefs ?? [] { add(brief.reference, brief.outcome + " · " + brief.observation) }
        for job in intakeInvestigations ?? [] { add(job.reference, job.evidence) }
        return choices
    }
    let patternCatalog: [CatalogEntry]?
    let catalogPatterns: [TeamPatternRow]?
    let procedureSteps: [String:String]?
    var allPatterns: [TeamPatternRow] { (patterns ?? []) + (catalogPatterns ?? []) }
    let patterns: [TeamPatternRow]?
    let patternTeams: [TeamPatternMembership]?
    let patternOrganizationReview: Bool?

    var valid: Bool {
        roles.contains(.view) && teamUUID(principalId) &&
        (revision == "0" || revision.utf8.count == 64 && revision.utf8.allSatisfy {
            (48...57).contains($0) || (97...102).contains($0)
        }) &&
        tasks.count <= 128 && knowledge.count <= 160 && audit.count <= 1024 &&
        tasks.allSatisfy { task in task.intakeRef.map { task.kind == .oncall && $0.valid } ?? true } &&
        teamIDs(tasks.map(\.id)) && teamIDs(knowledge.map(\.id)) && teamIDs(sources.map(\.id)) &&
        teamIDs(memberIds) && teamIDs(teamIds) && patternProjectionIsValid && onboardingIsValid
    }

    private var onboardingIsValid:Bool {
        if let options = knowledgeAudiences, options.version != 1 || !teamIDs(options.teams) { return false }
        guard knowledge.allSatisfy({ $0.audience?.valid != false }) else { return false }
        guard let brief = onboarding else { return true }
        if let id=brief.briefTaskId, tasks.filter({ $0.id == id }).count != 1 { return false }
        let eligible = knowledge.filter { $0.status == .published && $0.audience != nil }
        guard brief.version == 1, (0...160).contains(brief.sourceCount),
              brief.omitted >= 0,
              brief.omitted == eligible.count - brief.sourceCount,
              brief.omitted == 0 || (brief.points.isEmpty && brief.questions.isEmpty),
              brief.points.count <= 6, brief.questions.count <= 6 else { return false }
        return (brief.points + brief.questions).allSatisfy { item in
            !item.text.isEmpty && (1...6).contains(item.citations.count) && item.citations.allSatisfy { c in
                c.line > 0 && eligible.contains { entry in
                    entry.id == c.knowledgeId && entry.sourceId == c.sourceId &&
                    entry.sourceRevision == c.revision && entry.title == c.title &&
                    entry.reviewerId != nil && entry.reviewerId != entry.authorId
                }
            }
        }
    }

    private var patternProjectionIsValid: Bool {
        if patterns == nil, patternTeams == nil, patternOrganizationReview == nil { return true }
        guard let patterns, let patternTeams, let patternOrganizationReview,
              teamIDs(patternTeams.map(\.teamId)), Set(patterns.map(\.id)).count == patterns.count else { return false }
        let catalog = patternCatalog ?? []
        guard catalog.count <= 48, Set(catalog.map(\.id)).count == catalog.count,
              catalog.allSatisfy({ $0.version == 1 && $0.id == "procedure.v1." + $0.steps.joined(separator:".") }),
              (catalogPatterns ?? []).allSatisfy({ row in catalog.contains { $0.patternId == row.patternId } }),
              Set(allPatterns.map(\.id)).count == allPatterns.count else { return false }
        return allPatterns.allSatisfy { row in
            switch row.level {
            case .personal:
                return row.status == .shared && patternTeams.contains { $0.teamId == row.teamId }
            case .team:
                return patternTeams.contains { $0.teamId == row.teamId && (row.status == .approved || row.status == .ready && $0.canReview) }
            case .organization:
                return row.teamId == nil && (row.status == .approved || row.status == .ready && patternOrganizationReview)
            }
        }
    }

    func availablePatterns(for team: String) -> [TeamPatternID] {
        guard patternTeams?.contains(where: { $0.teamId == team }) == true else { return [] }
        return (TeamPatternID.allCases + (patternCatalog ?? []).map(\.patternId)).filter { pattern in
            allPatterns.contains(where: { $0.id == .init(pattern: pattern, level: .personal, team: team) }) == false
        }
    }

    func allows(_ change: TeamPatternChange) -> Bool {
        if change.kind == .share, let team = change.key.team {
            return change.key.level == .personal && availablePatterns(for: team).contains(change.key.pattern)
        }
        guard let row = allPatterns.first(where: { $0.id == change.key }) else { return false }
        switch change.kind {
        case .share:
            return false
        case .withdraw:
            return row.level == .personal && row.status == .shared
        case .approve:
            guard row.status == .ready else { return false }
            switch row.level {
            case .personal: return false
            case .team: return patternTeams?.contains { $0.teamId == row.teamId && $0.canReview } == true
            case .organization: return patternOrganizationReview == true
            }
        }
    }

    func publicationDetails(for entry: Knowledge) -> [(String, String)]? {
        guard roles.contains(.review), entry.status == .proposed, entry.authorId != principalId else { return nil }
        let task = tasks.first { $0.id == entry.taskId }
        var details = [("Task", task?.title ?? entry.taskId),("Proposal",entry.id)]
        if entry.audience != nil {
            guard let review = entry.onboardingReview else { return nil }
            details.append(("Onboarding",review))
        }
        if let replaces = entry.replaces {
            let matches = knowledge.filter { $0.id == replaces }
            guard matches.count == 1, let prior = matches.first, prior.status == .published,
                  prior.taskId == entry.taskId, prior.kind == entry.kind, prior.audience == entry.audience, teamUUID(entry.taskId),
                  teamUUID(prior.sourceId), teamCounter(prior.sourceRevision),
                  !prior.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            details.append(("Effect", "Publishing this correction supersedes the published item and closes any other pending corrections to it."))
            details.append(("Published title", prior.title))
            details.append(("Publication",prior.id))
            details.append(("Published source", "\(prior.sourceId) · Revision \(prior.sourceRevision)"))
        }
        return details + [("Title", entry.title), ("Type", entry.kind.rawValue),
                          ("Text", entry.text), ("Source", "\(entry.sourceId) · Revision \(entry.sourceRevision)")]
    }

    var visibleSources: [Source] {
        var revisions = Dictionary(uniqueKeysWithValues: sources.map { ($0.id, $0) })
        for entry in knowledge {
            revisions[entry.sourceId] = Source(sourceId: entry.sourceId, sourceRevision: entry.sourceRevision)
        }
        return revisions.values.sorted { $0.id < $1.id }
    }
}

struct TeamPatternID: Decodable, Hashable {
    let rawValue: String
    static let builtins = [
        ("incident.compare-signals","Compare incident signals"),
        ("design.compare-contract","Compare the proposed change with the contract"),
        ("review.check-callers","Check affected callers"),
        ("guide.query-logs","Find the relevant logs")
    ]
    static var allCases: [Self] { builtins.compactMap { Self(rawValue:$0.0) } }
    init?(rawValue:String) {
        guard Self.builtins.contains(where:{ $0.0 == rawValue }) ||
                rawValue.utf8.count <= 120 && rawValue.range(of:"^procedure[.]v1([.][a-z-]+){2,4}$",options:.regularExpression) != nil else { return nil }
        self.rawValue = rawValue
    }
    init(from decoder:Decoder) throws {
        let container = try decoder.singleValueContainer()
        let value = try container.decode(String.self)
        guard let item = Self(rawValue:value) else { throw BridgeError.failed }
        self = item
    }
    var label:String {
        Self.builtins.first { $0.0 == rawValue }?.1 ??
        rawValue.split(separator:".").dropFirst(2).map { $0.replacingOccurrences(of:"-",with:" ").capitalized }.joined(separator:" → ")
    }
}

private struct TeamPatternMembership: Decodable, Equatable, Identifiable {
    let teamId: String
    let canReview: Bool
    var id: String { teamId }
}

private struct TeamPatternRow: Decodable, Equatable, Identifiable {
    enum Level: String, Decodable, Hashable { case personal, team, organization }
    enum Status: String, Decodable {
        case shared, ready, approved
        var label: String {
            switch self {
            case .shared: "Consented"
            case .ready: "Ready for review"
            case .approved: "Approved"
            }
        }
    }

    struct Key: Hashable {
        let pattern: TeamPatternID
        let level: Level
        let team: String?
    }

    let patternId: TeamPatternID
    let level: Level
    let status: Status
    let teamId: String?
    var id: Key { Key(pattern: patternId, level: level, team: teamId) }
}

private struct TeamPatternChange: Equatable {
    enum Kind: String { case share, withdraw, approve = "promote" }
    let key: TeamPatternRow.Key
    let kind: Kind

    var title: String {
        switch kind {
        case .share: "Review contribution"
        case .withdraw: "Review consent withdrawal"
        case .approve: key.level == .team ? "Review team promotion" : "Review organization promotion"
        }
    }

    var confirmation: String {
        switch kind {
        case .share: "Confirm contribution"
        case .withdraw: "Confirm withdrawal"
        case .approve: key.level == .team ? "Approve team pattern" : "Approve organization pattern"
        }
    }

    var audience: String {
        switch kind {
        case .share: "Reviewers see eligible patterns. Team approval makes the pattern visible to team members. Further approval can show it to all authorized viewers of this project."
        case .withdraw: "The selected team and organization patterns that depend on its eligibility"
        case .approve: key.level == .team ? "Authorized members of the selected team in this project" : "Authorized project viewers in this organization"
        }
    }

    var effect: String {
        switch kind {
        case .share: "Record your consent to count this fixed pattern toward team review. This contributes the pattern and your decision."
        case .withdraw: "Withdraw your consent. The board reevaluates team and organization eligibility."
        case .approve: key.level == .team ? "Approve this team pattern so it can count toward organization review." : "Approve this organization pattern using eligible team approvals."
        }
    }

    var receipt: String {
        switch kind {
        case .share: "shared"
        case .withdraw: "withdrawn"
        case .approve: "approved"
        }
    }
}

func teamUUID(_ text: String) -> Bool {
    UUID(uuidString: text)?.uuidString.lowercased() == text
}

private func teamIDs(_ ids: [String]) -> Bool {
    ids.allSatisfy(teamUUID) && Set(ids).count == ids.count
}

private func teamCounter(_ value: String) -> Bool {
    guard let number = Int64(value) else { return false }
    return number > 0 && String(number) == value
}

private struct TeamScope: Equatable {
    let context, profile, workspaceProject, session: String
    let research:Bool

    @MainActor init?(_ m: RigState) {
        guard m.capabilities.contains("macTeamBoard.v1"), teamUUID(m.context), !m.profileID.isEmpty,
              !m.busy, !m.legacy, !m.making, m.voice.idle, !m.voice.conversing,
              m.workVoice.idle, !m.workVoice.conversing, m.guide.voice.idle else { return nil }
        context = m.context
        profile = m.profileID
        workspaceProject = m.activeProject
        session = m.session
        research = m.capabilities.contains("centralBoard.v1") && m.capabilities.contains("research.v1")
    }
}

private enum TeamAction: Equatable {
    case assign, handoff(String), propose(String?), promote(String), withdraw(String)
    case pattern(TeamPatternChange), catalog(String, remove:Bool)

    var name: String {
        switch self {
        case .assign: "Assign work"
        case .handoff: "Transfer ownership"
        case .propose(nil): "Propose knowledge"
        case .propose: "Propose a correction"
        case .promote: "Publish knowledge"
        case .withdraw: "Withdraw source"
        case .catalog(_,let remove): remove ? "Remove reviewed procedure" : "Review procedure"
        case .pattern(let change): change.title
        }
    }

    var operation: String {
        switch self {
        case .assign: "team.assign"
        case .handoff: "team.handoff"
        case .propose: "team.propose"
        case .promote: "team.promote"
        case .withdraw: "team.withdraw"
        case .pattern, .catalog: "team.pattern"
        }
    }

    var audience: String {
        switch self {
        case .assign, .handoff: "Project members authorized to view assignments"
        case .propose: "Project members authorized to review proposals"
        case .promote: "Project members authorized to view published knowledge"
        case .withdraw: "All members of this shared project"
        case .catalog: "Authorized project viewers"
        case .pattern(let change): change.audience
        }
    }

    func accepts(_ receipt: String) -> Bool {
        switch self {
        case .assign: receipt == "assigned"
        case .handoff: receipt == "handed-off" || receipt == "rotated"
        case .propose: receipt == "proposed"
        case .promote: receipt == "published"
        case .withdraw: receipt == "withdrawn"
        case .catalog(_,let remove): receipt == (remove ? "withdrawn" : "approved")
        case .pattern(let change): receipt == change.receipt
        }
    }

    var confirmation: String {
        switch self {
        case .withdraw: "Withdraw source permanently"
        case .catalog(_,let remove): remove ? "Remove procedure" : "Approve catalog entry"
        case .pattern(let change): change.confirmation
        default: "Confirm change"
        }
    }

    var destructive: Bool {
        switch self {
        case .withdraw: true
        case .catalog(_,let remove): remove
        case .pattern(let change): change.kind == .withdraw
        default: false
        }
    }
}

private struct TeamEdit {
    let action: TeamAction
    var title = ""
    var text = ""
    var kind: TeamBoardSnapshot.TaskKind = .task
    var knowledgeKind: TeamBoardSnapshot.KnowledgeKind = .fact
    var team = ""
    var owner = ""
    var task = ""
    var source = ""
    var audience:TeamKnowledgeAudience?
    var intakeRef: TeamIntakeReference?
}

private struct TeamChange {
    let action: TeamAction
    let fields: [String:String]
    let details: [(String, String)]
    var intakeRef: TeamIntakeReference? = nil
    var audience:TeamKnowledgeAudience? = nil
}

@MainActor @Observable
private final class TeamBoardOverlay: PrivateOverlay {
    enum Stage: Equatable {
        case hidden, loading, directory, board, searching, study, rechecking, sending, unavailable, expired, changed, saved, uncertain, invalidOnboarding

        var message: String {
            switch self {
            case .hidden: "Choose Show shared projects to check your current access."
            case .loading: "Checking access…"
            case .searching: "Checking evidence and current access…"
            case .rechecking: "Checking the board before sending your change…"
            case .sending: "Sending your confirmed change…"
            case .unavailable: "Rig could not verify access. Check the shared projects to try again."
            case .expired: "This view expired. Check the shared projects to continue."
            case .changed: "The board or your access changed. Check the shared projects and review the current board."
            case .saved: "Change recorded. Check the shared projects to see the current board."
            case .invalidOnboarding: "Onboarding text rejected. Reopen the board for review. " + TeamKnowledgeAudience.format
            case .uncertain: "Rig could not confirm the outcome. Reopen the board and reconcile the current state before making another change."
            case .directory, .board, .study: ""
            }
        }

        var working: Bool { self == .loading || self == .searching || self == .rechecking || self == .sending }
    }

    private(set) var stage: Stage = .hidden
    private(set) var directory: [TeamProject] = []
    private(set) var project: TeamProject?
    private var lease: TeamBoardLease?
    var board: TeamBoardSnapshot? { lease?.board }
    var edit: TeamEdit?
    private(set) var preview: TeamChange?
    private(set) var study:ManagedResearchSession?
    var search = ""
    var steps: [String] = []
    private(set) var editError = false

    @ObservationIgnored weak var surface: TeamBoardSurface?
    @ObservationIgnored private var scope: TeamScope?
    @ObservationIgnored private var request = UUID()
    @ObservationIgnored private var deadline = ContinuousClock.Instant.now
    @ObservationIgnored private var requestTask: Task<Void, Never>?
    @ObservationIgnored private var expiryTask: Task<Void, Never>?
    @ObservationIgnored private var heartbeat: Task<Void, Never>?

    var foreground: Bool { surface?.foreground == true }

    func invalidate() {
        clear(to: stage == .sending || stage == .uncertain ? .uncertain : .hidden)
    }

    private func clear(to value: Stage) {
        request = UUID()
        requestTask?.cancel()
        expiryTask?.cancel()
        heartbeat?.cancel()
        requestTask = nil
        expiryTask = nil
        heartbeat = nil
        edit = nil
        editError = false
        preview = nil
        study?.clear()
        study = nil
        directory = []
        search = ""; steps = []
        project = nil
        lease = nil
        scope = nil
        stage = value
        surface?.clear()
    }

    func visible(_ m: RigState) -> Bool {
        (stage == .board || stage == .directory || stage == .study) && valid(m, request)
    }

    private func valid(_ m: RigState, _ id: UUID) -> Bool {
        id == request && scope != nil && scope == TeamScope(m) && foreground && ContinuousClock.now < deadline
    }

    private func setDeadline(_ expiry: ContinuousClock.Instant, id: UUID) {
        deadline = expiry
        expiryTask?.cancel()
        expiryTask = Task { [weak self] in
            do { try await ContinuousClock().sleep(until: expiry, tolerance: .zero) }
            catch { return }
            guard let self, request == id, deadline == expiry else { return }
            clear(to: stage == .sending ? .uncertain : .expired)
        }
    }

    private func transition(_ value: Stage, scope: TeamScope) -> UUID {
        clear(to: value)
        self.scope = scope
        setDeadline(.now + .seconds(5), id: request)
        return request
    }

    func loadDirectory(_ m: RigState) {
        guard let current = TeamScope(m), foreground, !stage.working else { return }
        let id = transition(.loading, scope: current)
        requestTask = Task { [weak self, weak m] in
            do {
                let start = ContinuousClock.now
                let data = try await Bridge.managedDirectory(context: current.context)
                let reply = try ManagedDirectory.read(data, context: current.context, sent: start)
                guard let self, let m, valid(m, id), ContinuousClock.now < reply.expires else { return }
                directory = reply.projects
                setDeadline(reply.expires, id: id)
                stage = .directory
            } catch {
                self?.failed(id)
            }
        }
    }

    func open(_ id: String, _ m: RigState) {
        guard stage == .directory, visible(m), let current = scope, let selected = directory.first(where: { $0.id == id }) else { return }
        loadBoard(selected,current,m,briefTaskId:nil)
    }

    func focusBrief(_ task: String?, _ m: RigState) {
        guard stage == .board, visible(m), let current=scope, let selected=project,
              let board, board.onboarding != nil, preview == nil, edit == nil, study == nil,
              task == nil || board.tasks.contains(where: { $0.id == task }) else { return }
        loadBoard(selected,current,m,briefTaskId:task)
    }

    private func loadBoard(_ selected: TeamProject, _ current: TeamScope, _ m: RigState, briefTaskId: String?) {
        let id=selected.id
        let requestId = transition(.loading, scope: current)
        requestTask = Task { [weak self, weak m] in
            do {
                let (response, expires) = try await Self.fetch(current, id, briefTaskId)
                guard let self, let m, valid(m, requestId), ContinuousClock.now < expires else { return }
                guard response.board.shareLabel == selected.shareLabel else { clear(to: .changed); return }
                project = selected
                lease = response
                setDeadline(expires, id: requestId)
                stage = .board
                monitor(m, scope: current, id: requestId, project: id)
            } catch {
                self?.failed(requestId)
            }
        }
    }

    private static func fetch(_ current: TeamScope, _ project: String, _ briefTaskId: String?) async throws -> (TeamBoardLease, ContinuousClock.Instant) {
        let start = ContinuousClock.now
        let data = try await Bridge.managedBoard(context: current.context, project: project, briefTaskId: briefTaskId)
        let result = try JSONDecoder().decode(TeamReply<TeamBoardLease>.self, from: data).result
        let auth = result.authority
        let expires = start + .milliseconds(result.duration)
        guard auth.contextId == current.context, auth.scopeId == project, teamUUID(auth.incarnation),
              teamCounter(auth.policyVersion), teamCounter(auth.visibilityVersion),
              result.board.onboarding?.briefTaskId == briefTaskId,
              result.board.valid, ContinuousClock.now < expires else { throw BridgeError.failed }
        return (result, expires)
    }

    private func monitor(_ m: RigState, scope: TeamScope, id: UUID, project: String) {
        heartbeat = Task { [weak self, weak m] in
            // No renewal can restore a hidden board or outlive an existing lease.
            while !Task.isCancelled {
                guard let self, let m, stage == .board || stage == .study, valid(m, id) else { return }
                let wait = min(.milliseconds(800), ContinuousClock.now.duration(to: deadline) / 3)
                do {
                    try await Task.sleep(for: wait)
                    guard valid(m, id) else { return }
                    if stage == .study, let study, let turn = study.turn {
                        let expires = try await study.pin.check(turn)
                        guard !Task.isCancelled, stage == .study, self.study === study, study.turn == turn,
                              valid(m,id) else { return }
                        guard ContinuousClock.now < expires else { clear(to:.expired); return }
                        setDeadline(expires,id:id)
                        continue
                    }
                    guard stage == .board else { return }
                    let (response, expires) = try await Self.fetch(scope, project, lease?.board.onboarding?.briefTaskId)
                    guard stage == .board, valid(m, id), !Task.isCancelled else { return }
                    guard lease?.matches(response) == true else { clear(to: .changed); return }
                    setDeadline(expires, id: id)
                } catch {
                    if !Task.isCancelled { failed(id) }
                    return
                }
            }
        }
    }

    private func failed(_ id: UUID) {
        guard id == request else { return }
        clear(to: stage == .sending ? .uncertain : .unavailable)
    }

    func beginResearch(_ m:RigState) {
        guard stage == .board, visible(m), let scope, scope.research, let project, let lease,
              study == nil, edit == nil, preview == nil else { return }
        search = ""
        steps = []
        // Retain the board heartbeat while composing the initial question.
        // No turn exists yet for a managed research check.
        study = ManagedResearchSession(pin:.init(context:scope.context,project:project.id,
                                                  stamp:lease.authority.stamp,revision:lease.board.revision))
    }

    func submit(_ action:ManagedResearchAction, study:ManagedResearchSession, model m:RigState) {
        guard self.study === study, visible(m), let current = scope, current.research,
              let project, study.pin.project == project.id, study.pin.context == current.context else { return }
        let previous = study.turn
        let target:ManagedResearchScope
        switch action {
        case .ask(let question):
            guard question.utf8.elementsEqual(study.question.utf8),
                  !question.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else { return }
            target = previous?.scope ?? .personal
        case .widen(let dataset):
            guard let next = previous?.scope.next, study.question.isEmpty,
                  dataset == (next == .connected ? study.dataset : nil) else { return }
            target = next
        case .check, .stop: return
        }
        // Supersede any in-flight renewal, retaining its *existing* hard
        // deadline until this replacement earns a fresh managed lease.
        heartbeat?.cancel()
        heartbeat = nil
        request = UUID()
        let id = request
        setDeadline(deadline,id:id)
        stage = .searching
        study.question = ""
        study.reply = nil
        lease = nil
        surface?.clear()
        let pin = study.pin
        requestTask = Task { [weak self, weak m, weak study] in
            var unclaimed:ManagedResearchTurn?
            defer { pin.forget(unclaimed) }
            do {
                guard let self, let m, let study, valid(m,id), !Task.isCancelled else { return }
                let sent = ContinuousClock.now
                let data = try await Bridge.managedResearch(context:pin.context,project:pin.project,turn:previous,action:action)
                let reply = try ManagedResearchReply.read(data,scope:target,replacing:previous?.id)
                let next = ManagedResearchTurn(id:reply.turnId,scope:target)
                unclaimed = next
                guard !Task.isCancelled, valid(m,id), self.study === study, study.turn == previous else { return }
                let expires:ContinuousClock.Instant
                if target == .personal {
                    expires = try await pin.check(next)
                } else {
                    expires = try pin.expiry(data,turn:next,checking:false,sent:sent)
                }
                guard !Task.isCancelled, valid(m,id), self.study === study, study.turn == previous else { return }
                guard ContinuousClock.now < expires else { clear(to:.expired); return }
                study.turn = next
                study.reply = reply
                unclaimed = nil
                setDeadline(expires,id:id)
                stage = .study
                monitor(m,scope:current,id:id,project:pin.project)
            } catch {
                self?.failed(id)
            }
        }
    }

    func start(_ action: TeamAction, _ m: RigState) {
        guard study == nil, visible(m), let board else { return }
        switch action {
        case .assign:
            guard board.roles.contains(.admin) else { return }
            edit = TeamEdit(action: action)
        case .handoff(let id):
            guard board.roles.contains(.admin), let task = board.tasks.first(where: { $0.id == id }) else { return }
            edit = TeamEdit(action: action, team: task.teamId ?? "", owner: task.ownerId ?? "")
        case .propose(let replaces):
            guard board.roles.contains(.prepare), let task = board.tasks.first, let source = board.sources.first else { return }
            if let replaces {
                guard let prior = board.knowledge.first(where: { $0.id == replaces && $0.status == .published }) else { return }
                let selected = board.sources.first { $0.id == prior.sourceId } ?? source
                edit = TeamEdit(action: action, knowledgeKind: prior.kind, task: prior.taskId,
                                source: selected.id, audience:prior.audience)
            } else {
                edit = TeamEdit(action: action, task: task.id, source: source.id)
            }
        case .promote(let id):
            guard let entry = board.knowledge.first(where: { $0.id == id }),
                  let details = board.publicationDetails(for: entry) else { return }
            preview = TeamChange(action: action, fields: ["knowledgeId": id, "expectedRevision": board.revision],
                                 details: details, audience:entry.audience)
        case .withdraw(let id):
            guard board.roles.contains(.admin), let source = board.visibleSources.first(where: { $0.id == id }) else { return }
            let affected = board.knowledge.filter { $0.sourceId == id }.map(\.title)
            preview = TeamChange(action: action, fields: ["sourceId": id, "expectedRevision": board.revision],
                                 details: [("Source", id), ("Revision", source.sourceRevision),
                                           ("Dependent knowledge", affected.isEmpty ? "None visible" : affected.joined(separator: ", ")),
                                           ("Effect", "Permanently remove the source and dependent text from the shared board")])
        case .catalog(let id,let remove):
            guard board.patternOrganizationReview == true, let available = board.procedureSteps,
                  let pattern = TeamPatternID(rawValue:id), id.hasPrefix("procedure.v1."),
                  (board.patternCatalog ?? []).contains(where: { $0.id == id }) == remove else { return }
            let keys = id.split(separator:".").dropFirst(2).map(String.init)
            guard Set(keys).count == keys.count, keys.allSatisfy({ available[$0] != nil }) else { return }
            let effect = remove ? "Remove the entry and its dependent contributions and promotions." : "Make this procedure available for voluntary contributions."
            preview = TeamChange(action:action,fields:["expectedRevision":board.revision,"patternId":id,"level":"catalog",
                                                       "decision":remove ? "withdraw" : "approve"],
                                 details:[("Procedure",pattern.label),("Version",id),("Effect",effect)])
        case .pattern(let change):
            guard board.allows(change) else { return }
            var fields = ["expectedRevision": board.revision, "patternId": change.key.pattern.rawValue,
                          "level": change.key.level.rawValue, "decision": change.kind.rawValue]
            let level = change.key.level == .personal ? "Personal consent for this team" : change.key.level.rawValue.capitalized
            var details = [("Pattern", change.key.pattern.label), ("Scope", level)]
            if let team = change.key.team {
                fields["teamId"] = team
                details.append(("Team", team))
            }
            details.append(("Effect", change.effect))
            preview = TeamChange(action: action, fields: fields, details: details)
        }
    }

    func cancelEdit() {
        edit = nil
        editError = false
        preview = nil
    }

    func review(_ m: RigState) {
        guard visible(m), let edit, let board else { return }
        guard let change = Self.prepare(edit, board) else { editError = true; return }
        cancelEdit()
        preview = change
    }

    private static func prepare(_ edit: TeamEdit, _ board: TeamBoardSnapshot) -> TeamChange? {
        var fields = ["expectedRevision": board.revision]
        let title = edit.title.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping
        let text = edit.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let details: [(String, String)]
        var newReference: TeamIntakeReference?
        switch edit.action {
        case .propose(let replaces):
            guard board.roles.contains(.prepare), let task = board.tasks.first(where: { $0.id == edit.task }),
                  let source = board.sources.first(where: { $0.id == edit.source }),
                  (1...120).contains(title.unicodeScalars.count), (1...3000).contains(text.unicodeScalars.count) else { return nil }
            fields["taskId"] = task.id
            fields["kind"] = edit.knowledgeKind.rawValue
            fields["sourceId"] = source.sourceId
            fields["sourceRevision"] = source.sourceRevision
            fields["title"] = title
            fields["text"] = text
            var rows = [("Task", task.title), ("Type", edit.knowledgeKind.rawValue), ("Title", title),
                        ("Text", text), ("Source", "\(source.sourceId) · Revision \(source.sourceRevision)")]
            if let audience = edit.audience {
                guard board.knowledgeAudiences?.choices.contains(audience) == true, title.utf16.count <= 120,
                      !title.contains("/"), !title.contains("\\"), text.utf16.count <= 3000 else { return nil }
                rows.append(("After publication",audience.description))
                rows.append(("Onboarding",TeamKnowledgeAudience.format))
            }
            if let replaces {
                guard let prior = board.knowledge.first(where: { $0.id == replaces && $0.status == .published }),
                      prior.audience == edit.audience, prior.kind == edit.knowledgeKind, prior.taskId == task.id else { return nil }
                fields["replaces"] = replaces
                rows.append(("Corrects", prior.title))
                rows.append(("Publication",prior.id))
            }
            details = rows
        case .assign, .handoff:
            guard !edit.owner.isEmpty || !edit.team.isEmpty,
                  edit.owner.isEmpty || board.memberIds.contains(edit.owner),
                  edit.team.isEmpty || board.teamIds.contains(edit.team) else { return nil }
            if !edit.owner.isEmpty { fields["ownerId"] = edit.owner }
            if !edit.team.isEmpty { fields["teamId"] = edit.team }
            var workTitle = title, kind = edit.kind
            var existingReference: TeamIntakeReference?
            if case .handoff(let id) = edit.action {
                guard let task = board.tasks.first(where: { $0.id == id }) else { return nil }
                workTitle = task.title
                kind = task.kind
                existingReference = task.intakeRef
                fields["taskId"] = task.id
            } else {
                guard (1...120).contains(title.unicodeScalars.count) else { return nil }
                fields["title"] = title
                fields["kind"] = edit.kind.rawValue
            }
            var rows = [("Task", workTitle), ("Work type", kind.label), ("Team", edit.team.isEmpty ? "No team" : edit.team),
                        ("Owner", edit.owner.isEmpty ? "Unassigned" : edit.owner)]
            if let reference = edit.intakeRef {
                guard kind == .oncall, existingReference == nil,
                      let event = board.intakeEvents(excludingLinked: true).first(where: { $0.reference == reference }) else { return nil }
                newReference = reference
                rows.append(("Link service event", reference.label))
                rows.append(("Evidence", event.evidence))
            } else if let reference = existingReference {
                rows.append(("Linked service event", reference.label))
                if let event = board.intakeEvents().first(where: { $0.reference == reference }) {
                    rows.append(("Evidence", event.evidence))
                }
            }
            details = rows
        case .withdraw, .promote, .pattern, .catalog:
            return nil
        }
        return TeamChange(action: edit.action, fields: fields, details: details, intakeRef: newReference, audience:edit.audience)
    }

    func confirm(_ m: RigState) {
        guard stage == .board, visible(m), preview != nil, let current = scope, let project = project?.id else { return }
        heartbeat?.cancel()
        heartbeat = nil
        let id = request
        stage = .rechecking
        let briefTaskId=lease?.board.onboarding?.briefTaskId
        surface?.clear()
        requestTask = Task { [weak self, weak m] in
            do {
                let (response, expires) = try await Self.fetch(current, project, briefTaskId)
                guard let self, let m, stage == .rechecking, valid(m, id) else { return }
                guard lease?.matches(response) == true, let change = preview,
                      ContinuousClock.now < expires else { clear(to: .changed); return }
                lease = nil
                preview = nil
                self.project = nil
                stage = .sending
                setDeadline(.now + .seconds(5), id: id)
                try await Self.send(change, scope: current, project: project, stamp: response.authority.stamp)
                guard request == id else { return }
                clear(to: .saved)
            } catch is TeamOnboardingFormatError {
                guard let self, let m, stage == .sending, valid(m,id) else { return }
                clear(to: .invalidOnboarding)
            } catch {
                self?.failed(id)
            }
        }
    }

    private static func send(_ change: TeamChange, scope: TeamScope, project: String, stamp: String) async throws {
        var fields = change.fields
        fields["expectedView"] = stamp
        let data = try await Bridge.managedTeamChange(change.action.operation, context: scope.context,
                                                      project: project, fields: fields, intakeRef: change.intakeRef, audience:change.audience)
        struct Receipt: Decodable { let status: String }
        let receipt = try JSONDecoder().decode(TeamReply<Receipt>.self, from: data).result
        guard change.action.accepts(receipt.status) else { throw BridgeError.failed }
    }
}

/// Protected content has its own removable native subtree. Notification-based
/// clearing removes rendered text and AX descendants before another SwiftUI pass.
@MainActor
private final class TeamBoardSurface: NSView {
    private var content: NSHostingView<AnyView>?

    var foreground: Bool {
        guard let window else { return false }
        return NSApp.isActive && window.isKeyWindow && window.isVisible && !window.isMiniaturized &&
            window.occlusionState.contains(.visible) && !isHiddenOrHasHiddenAncestor
    }

    func show(_ view: @autoclosure () -> AnyView) {
        guard content == nil else { return }
        let child = NSHostingView(rootView: view())
        child.translatesAutoresizingMaskIntoConstraints = false
        addSubview(child)
        NSLayoutConstraint.activate([
            child.leadingAnchor.constraint(equalTo: leadingAnchor),
            child.trailingAnchor.constraint(equalTo: trailingAnchor),
            child.topAnchor.constraint(equalTo: topAnchor),
            child.bottomAnchor.constraint(equalTo: bottomAnchor)
        ])
        content = child
    }

    func clear() {
        guard let child = content else { return }
        content = nil
        if let editor = window?.firstResponder as? NSTextView, editor.isDescendant(of: child) {
            window?.makeFirstResponder(nil)
            editor.undoManager?.removeAllActions()
            editor.string = ""
        }
        child.isHidden = true
        child.removeFromSuperview()
        child.rootView = AnyView(EmptyView())
    }
}

private struct TeamBoardHost: NSViewRepresentable {
    let m: RigState
    let overlay: TeamBoardOverlay
    let shown: Bool
    let turn: ManagedResearchTurn?
    @Environment(\.colorScheme) private var scheme

    func makeNSView(context: Context) -> TeamBoardSurface { TeamBoardSurface() }

    func updateNSView(_ surface: TeamBoardSurface, context: Context) {
        overlay.surface = surface
        if shown, overlay.visible(m), turn == overlay.study?.turn {
            surface.show(AnyView(TeamBoardContent(m: m, overlay: overlay)
                .environment(\.colorScheme, scheme)
                .privacySensitive().textSelection(.disabled)
                .transaction { $0.animation = nil; $0.disablesAnimations = true }))
        } else {
            surface.clear()
        }
    }

    static func dismantleNSView(_ surface: TeamBoardSurface, coordinator: ()) { surface.clear() }
}

extension RigState {
    func prepareForTeamBoard() {
        voice.cancel()
        workVoice.cancel()
        guide.revoke()
    }
}

struct ManagedTeamPanel: View {
    let m: RigState
    @State private var open = false

    var body: some View {
        Button("Shared projects", systemImage: "person.2.crop.square.stack") {
            m.prepareForTeamBoard()
            open = true
        }
            .sheet(isPresented: $open) { TeamBoardSheet(m: m) }
    }
}

private struct TeamBoardSheet: View {
    let m: RigState
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var overlay = TeamBoardOverlay()

    private var scope: TeamScope? { phase == .active ? TeamScope(m) : nil }

    var body: some View {
        let stage = overlay.stage
        let shown = stage == .board || stage == .directory || stage == .study
        VStack(alignment: .leading, spacing: 14) {
            Label("Team board", systemImage: "lock.shield").font(.title2.bold())
            Text("Shared work in the test organization").foregroundStyle(.secondary)
            Divider()
            if !shown {
                if stage.working { ProgressView(stage.message) }
                else { Text(stage.message).foregroundStyle(.secondary) }
            }
            TeamBoardHost(m: m, overlay: overlay, shown: shown, turn:overlay.study?.turn)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            HStack {
                if shown || stage.working {
                    Button("Hide shared work") { overlay.invalidate() }
                } else {
                    Button("Show shared projects") { overlay.loadDirectory(m) }
                        .disabled(scope == nil)
                }
                Spacer()
                Button("Close") { overlay.invalidate(); dismiss() }.keyboardShortcut(.cancelAction)
            }
        }
        .padding(24)
        .frame(minWidth: 700, idealWidth: 760, minHeight: 525, idealHeight: 575, alignment: .topLeading)
        .privacySensitive()
        .transaction { $0.animation = nil; $0.disablesAnimations = true }
        .background(MetricGuard(overlay: overlay).allowsHitTesting(false).accessibilityHidden(true))
        .onChange(of: scope) { overlay.invalidate() }
        .onDisappear { overlay.invalidate() }
    }
}

private struct TeamBoardContent: View {
    let m: RigState
    @Bindable var overlay: TeamBoardOverlay

    var body: some View {
        if overlay.visible(m) {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if overlay.stage == .directory { projects }
                    if let project = overlay.project, let study = overlay.study {
                        let shown = study.turn
                        Text(verbatim:project.shareLabel).font(.title3.bold()).accessibilityAddTraits(.isHeader)
                        ManagedResearchPanel(session:study,
                            current:{ overlay.visible(m) && overlay.study === study && study.turn == shown },
                            submit:{ if study.turn == shown { overlay.submit($0,study:study,model:m) } },
                            end:{ if overlay.study === study, study.turn == shown { overlay.invalidate() } })
                    } else if let project = overlay.project, let board = overlay.board {
                        Text(verbatim: project.shareLabel).font(.title3.bold()).accessibilityAddTraits(.isHeader)
                        if let preview = overlay.preview { confirmation(preview, project) }
                        else if let edit = overlay.edit { editor(edit, board) }
                        else { overview(board) }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(2)
            }
            .id(overlay.preview != nil)
        }
    }

    private var projects: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Choose one shared project").font(.headline).accessibilityAddTraits(.isHeader)
            if overlay.directory.isEmpty { Text("No visible shared projects.").foregroundStyle(.secondary) }
            ForEach(overlay.directory) { project in
                NavigationButton(action: { overlay.open(project.id, m) }) { Text(verbatim: project.shareLabel) }
            }
        }
    }

    private func briefItems(_ items:[TeamBoardSnapshot.Brief.Item],board:TeamBoardSnapshot) -> some View {
        ForEach(items.indices,id:\.self) { i in
            let row = items[i]
            Text(verbatim:row.text).fixedSize(horizontal:false,vertical:true)
            ForEach(row.citations.indices,id:\.self) { j in
                let c = row.citations[j]
                // onboardingIsValid has checked each full citation and title.
                if let entry=board.knowledge.first(where: { $0.id == c.knowledgeId }) {
                    Text(verbatim:c.title).font(.caption).foregroundStyle(.secondary)
                    TeamPublicationNote(reference:board.reference(entry,line:c.line))
                }
            }
        }
    }

    private func overview(_ board: TeamBoardSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                if TeamScope(m)?.research == true {
                    Button("Research across scopes") { overlay.beginResearch(m) }
                        .accessibilityIdentifier("rig.team.research.start")
                }
                if board.roles.contains(.admin) {
                    Button("Assign work") { overlay.start(.assign, m) }
                }
                if board.roles.contains(.prepare) && !board.tasks.isEmpty && !board.sources.isEmpty {
                    Button("Propose knowledge") { overlay.start(.propose(nil), m) }
                }
            }
            if let brief = board.onboarding {
                GroupBox("Onboarding brief") {
                    VStack(alignment:.leading,spacing:8) {
                        if let task=board.tasks.first(where: { $0.id == brief.briefTaskId }) {
                            Text(verbatim:task.title).font(.headline)
                            Button("All assignments") { overlay.focusBrief(nil,m) }
                                .accessibilityIdentifier("rig.team.focusBrief")
                            if brief.omitted == 0, brief.questions.isEmpty, brief.points.isEmpty {
                                Text("No matching guidance. Choose All assignments to see the project brief.")
                            }
                        }
                        if brief.omitted > 0 {
                            Text("Brief withheld. Publications that could not be fully indexed · \(brief.omitted). Review the flagged entries below. A correction or source withdrawal requires a separate decision.")
                                .foregroundStyle(.orange).accessibilityIdentifier("rig.team.onboardingWithheld")
                        } else {
                            Text("Published sources in this view · \(brief.sourceCount)")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        briefItems(brief.points,board:board)
                        if !brief.questions.isEmpty {
                            Text("Questions to resolve").font(.headline)
                            briefItems(brief.questions,board:board)
                        }
                    }.frame(maxWidth:.infinity,alignment:.leading)
                }
            }
            if let jobs=board.intakeInvestigations, jobs.contains(where: { $0.status != "complete" }) {
                GroupBox("Investigations") {
                    VStack(alignment:.leading) {
                        ForEach(jobs.filter { $0.status != "complete" }) { job in
                            Text(verbatim: job.evidence)
                            Text(verbatim: job.reference.label).font(.caption)
                        }
                    }.frame(maxWidth:.infinity,alignment:.leading)
                }
            }
            if let briefs=board.intakeBriefs, !briefs.isEmpty {
                GroupBox("Service observations") {
                    VStack(alignment:.leading,spacing:10) {
                        ForEach(briefs) { brief in
                            Text(verbatim: brief.outcome).bold()
                            Text(verbatim: brief.observation)
                            Text(verbatim: brief.reference.label).font(.caption)
                            Text(verbatim:"Observed artifact "+brief.artifactId+" · Release "+brief.releaseArtifactId).font(.caption)
                            Text(verbatim: brief.releaseTime).font(.caption)
                            ForEach(brief.citations ?? []) { citation in
                                Text(verbatim:citation.kind+" · "+citation.id+" · revision "+citation.revision).font(.caption)
                            }
                            if brief.gap { Text("A delivery sequence gap limits coverage.").foregroundStyle(.secondary) }
                        }
                    }.frame(maxWidth:.infinity,alignment:.leading)
                }
            }
            GroupBox("Assignments") {
                VStack(alignment: .leading, spacing: 10) {
                    if board.tasks.isEmpty { Text("No assignments in this project.").foregroundStyle(.secondary) }
                    ForEach(board.tasks) { assignment in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(verbatim: assignment.title).font(.headline)
                            Text(verbatim: "\(assignment.kind.label) · \(assignment.teamId ?? "No team") · \(assignment.ownerId ?? "Unassigned")")
                                .font(.callout).foregroundStyle(.secondary)
                            if let reference = assignment.intakeRef {
                                Text(verbatim: "Linked service event · " + reference.label).font(.caption)
                            }
                            if board.onboarding?.omitted == 0, board.onboarding?.briefTaskId != assignment.id {
                                Button("View brief") { overlay.focusBrief(assignment.id,m) }
                                    .accessibilityIdentifier("rig.team.focusBrief")
                            }
                            if board.roles.contains(.admin) {
                                Button(assignment.kind == .oncall ? "Rotate on call" : "Hand off") {
                                    overlay.start(.handoff(assignment.id), m)
                                }
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            GroupBox("Search published knowledge") {
                VStack(alignment:.leading) {
                    textInput("Search this board",value:Binding(get:{overlay.search},set:{ if overlay.visible(m) { overlay.search = $0 } }),limit:180)
                    if !overlay.search.isEmpty {
                        let query = overlay.search
                        ForEach(board.publications(matching:query)) { k in
                            DisclosureGroup {
                                Text(verbatim:k.text).fixedSize(horizontal:false,vertical:true)
                                Text(verbatim:board.reference(k).details).font(.caption).foregroundStyle(.secondary)
                            } label: {
                                VStack(alignment:.leading) {
                                    Text(verbatim:k.title)
                                    Text(verbatim:board.reference(k).summary).font(.caption)
                                }
                            }
                        }
                        ForEach(board.allPatterns.filter { $0.status == .approved && $0.patternId.label.localizedCaseInsensitiveContains(query) }) { r in
                            Text(verbatim:r.patternId.label+" · "+r.level.rawValue)
                        }
                    }
                }
            }
            GroupBox("Knowledge") {
                VStack(alignment: .leading, spacing: 12) {
                    if board.publicationReviewUnavailable == true {
                        Text("Independent publication review needs an updated team service. Other members’ proposals are hidden.")
                            .foregroundStyle(.secondary)
                    }
                    if board.knowledge.isEmpty { Text("No visible knowledge entries.").foregroundStyle(.secondary) }
                    ForEach(board.knowledge) { entry in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(verbatim: entry.title).font(.headline)
                            Text(verbatim: "\(entry.kind.rawValue.capitalized) · \(entry.status.rawValue.capitalized) · \(entry.authorId)")
                                .font(.callout).foregroundStyle(.secondary)
                            TeamPublicationNote(reference:board.reference(entry))
                            Text(verbatim: entry.text).fixedSize(horizontal: false, vertical: true)
                            if entry.onboardingBlocked == true {
                                Text(entry.status == .published ? "This publication blocks the brief. Propose a corrected version." :
                                    "Publication blocked. Submit a new proposal with fully readable text.")
                                    .foregroundStyle(.orange).accessibilityIdentifier("rig.team.onboardingBlocked")
                            } else if board.roles.contains(.review), entry.status == .proposed, entry.authorId != board.principalId {
                                if board.publicationDetails(for: entry) != nil {
                                    Button("Review for publication") { overlay.start(.promote(entry.id), m) }
                                } else {
                                    Text("Publication unavailable. Reload to verify the current knowledge entries.")
                                        .foregroundStyle(.secondary)
                                }
                            }
                            if board.roles.contains(.prepare), entry.status == .published, !board.sources.isEmpty {
                                Button("Propose a correction") { overlay.start(.propose(entry.id), m) }
                            }
                        }.frame(maxWidth: .infinity, alignment: .leading)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            if board.patterns != nil, let teams = board.patternTeams {
                patternSection(board.allPatterns, teams, board)
            }
            GroupBox("Sources") {
                VStack(alignment: .leading, spacing: 8) {
                    if board.visibleSources.isEmpty { Text("No active sources.").foregroundStyle(.secondary) }
                    ForEach(board.visibleSources) { source in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(verbatim: "\(source.id) · Revision \(source.sourceRevision)")
                            if board.roles.contains(.admin) {
                                Button("Review withdrawal") { overlay.start(.withdraw(source.id), m) }
                            }
                        }
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
            GroupBox("Audit") {
                VStack(alignment: .leading, spacing: 8) {
                    if board.audit.isEmpty { Text("No recorded changes.").foregroundStyle(.secondary) }
                    ForEach(Array(board.audit.enumerated().reversed()), id: \.offset) { _, event in
                        Text(verbatim: "\(event.action.capitalized) · \(event.actorId) · \(Date(timeIntervalSince1970: Double(event.at) / 1000).formatted())")
                    }
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
        }
    }

    private func patternSection(_ patterns: [TeamPatternRow], _ teams: [TeamPatternMembership], _ board: TeamBoardSnapshot) -> some View {
        let contributing = teams.filter { !board.availablePatterns(for: $0.teamId).isEmpty }
        return GroupBox("Shared patterns") {
            VStack(alignment: .leading, spacing: 12) {
                Text("Choose a pattern you use. Three people qualify a team for review. Two approved teams with six distinct contributors can qualify for project-wide review.")
                    .foregroundStyle(.secondary)
                if board.patternOrganizationReview == true, let permitted = board.procedureSteps {
                    DisclosureGroup("Review catalog procedures") {
                        Text(verbatim:overlay.steps.compactMap { permitted[$0] }.joined(separator:" → "))
                        Menu("Add guidance step") {
                            ForEach(permitted.keys.sorted().filter { !overlay.steps.contains($0) },id:\.self) { key in
                                Button(permitted[key] ?? key) { if overlay.visible(m) { overlay.steps.append(key) } }
                            }
                        }.disabled(overlay.steps.count >= 4)
                        HStack {
                            Button("Undo step") { if overlay.visible(m) && !overlay.steps.isEmpty { overlay.steps.removeLast() } }.disabled(overlay.steps.isEmpty)
                            Button("Review catalog entry") {
                                overlay.start(.catalog("procedure.v1."+overlay.steps.joined(separator:"."),remove:false),m)
                            }.disabled(overlay.steps.count < 2)
                        }
                        ForEach(board.patternCatalog ?? []) { entry in
                            Button("Review removal of "+entry.label) { overlay.start(.catalog(entry.id,remove:true),m) }
                        }
                    }
                }
                patternRows("Team", patterns.filter { $0.level == .team }, board)
                patternRows("Organization", patterns.filter { $0.level == .organization }, board)
                patternRows("Your contributions", patterns.filter { $0.level == .personal }, board)
                if !contributing.isEmpty {
                    DisclosureGroup("Contribute a pattern") {
                        VStack(alignment: .leading, spacing: 8) {
                            ForEach(contributing) { team in
                                DisclosureGroup {
                                    VStack(alignment: .leading, spacing: 6) {
                                        ForEach(board.availablePatterns(for: team.id), id: \.rawValue) { pattern in
                                            Button(pattern.label) {
                                                let key = TeamPatternRow.Key(pattern: pattern, level: .personal, team: team.id)
                                                overlay.start(.pattern(TeamPatternChange(key: key, kind: .share)), m)
                                            }.accessibilityHint("Review a contribution for this team")
                                        }
                                    }.padding(.vertical, 4)
                                } label: {
                                    Text(verbatim: "Team \(team.id)")
                                }
                            }
                        }.padding(.vertical, 4)
                    }
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func patternRows(_ title: String, _ rows: [TeamPatternRow], _ board: TeamBoardSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.headline).accessibilityAddTraits(.isHeader)
            if rows.isEmpty { Text("No visible patterns at this level.").foregroundStyle(.secondary) }
            ForEach(rows) { row in
                let change = TeamPatternChange(key: row.id, kind: row.level == .personal ? .withdraw : .approve)
                VStack(alignment: .leading, spacing: 4) {
                    Text(row.patternId.label).font(.subheadline.bold())
                    Text(row.status.label).font(.caption).foregroundStyle(.secondary)
                    if let team = row.teamId { Text(verbatim: "Team \(team)").font(.caption).foregroundStyle(.secondary) }
                    if board.allows(change) {
                        Button(row.level == .personal ? "Review withdrawal" : "Review promotion") {
                            overlay.start(.pattern(change), m)
                        }.accessibilityHint(row.patternId.label)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func editor(_ edit: TeamEdit, _ board: TeamBoardSnapshot) -> some View {
        Text(edit.action.name).font(.headline)
        switch edit.action {
        case .assign:
            textInput("Title", value: binding(\.title, ""), limit: 120)
            Picker("Work type", selection: binding(\.kind, .task)) {
                ForEach(TeamBoardSnapshot.TaskKind.allCases, id: \.self) { Text($0.label).tag($0) }
            }.pickerStyle(.radioGroup)
            .onChange(of: edit.kind) { if overlay.visible(m) { overlay.edit?.intakeRef = nil } }
            ownership(board)
            if edit.kind == .oncall { intakePicker(board) }
        case .handoff(let id):
            if let task = board.tasks.first(where: { $0.id == id }) {
                Text(verbatim: task.title)
                if let reference = task.intakeRef {
                    Text(verbatim: "Linked service event · " + reference.label).font(.caption)
                } else if task.kind == .oncall {
                    intakePicker(board)
                }
            }
            ownership(board)
        case .propose(let replaces):
            if let replaces, let prior = board.knowledge.first(where: { $0.id == replaces }) {
                Text(verbatim: "Correcting \(prior.title)")
                Text(verbatim: "Publication \(prior.id)").font(.caption)
                if let audience = prior.audience { Text(verbatim:"Same audience · "+audience.description) }
            } else {
                Picker("Task", selection: binding(\.task, "")) {
                    ForEach(board.tasks) { Text(verbatim: $0.title).tag($0.id) }
                }.pickerStyle(.radioGroup)
                Picker("Knowledge type", selection: binding(\.knowledgeKind, .fact)) {
                    ForEach(TeamBoardSnapshot.KnowledgeKind.allCases, id: \.self) {
                        Text($0.rawValue.capitalized).tag($0)
                    }
                }.pickerStyle(.radioGroup)
                if let options = board.knowledgeAudiences {
                    Picker("Onboarding audience",selection:binding(\.audience,nil)) {
                        Text("Project knowledge only").tag(TeamKnowledgeAudience?.none)
                        ForEach(options.choices,id:\.self) { item in
                            Text(verbatim:item.title).tag(Optional(item))
                        }
                    }.pickerStyle(.radioGroup).accessibilityIdentifier("rig.team.knowledgeAudience")
                    Text("A second engineer reviews the proposal. Published onboarding guidance requires both project and source access.")
                        .font(.callout).foregroundStyle(.secondary)
                }
            }
            if edit.audience != nil {
                Text(TeamKnowledgeAudience.format).font(.callout).accessibilityIdentifier("rig.team.onboardingFormat")
            }
            textInput("Title", value: binding(\.title, ""), limit: 120)
            textInput("Proposal text", value: binding(\.text, ""), limit: 3000, multiline: true)
            Picker("Source", selection: binding(\.source, "")) {
                ForEach(board.sources) { Text(verbatim: "\($0.id) · Revision \($0.sourceRevision)").tag($0.id) }
            }.pickerStyle(.radioGroup)
        case .promote, .withdraw, .pattern, .catalog:
            EmptyView()
        }
        if overlay.editError {
            Text(edit.audience == nil ? "Fill in the required fields and select a current owner, team or source." :
                "Choose a current source and audience. Enter a title of up to 120 characters without slashes and up to 3,000 characters of plain text.")
                .foregroundStyle(.orange)
        }
        HStack {
            Button("Review change") { overlay.review(m) }.buttonStyle(.borderedProminent)
            Button("Cancel") { overlay.cancelEdit() }
        }
    }

    private func ownership(_ board: TeamBoardSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Picker("Team", selection: binding(\.team, "")) {
                Text("No team").tag("")
                ForEach(board.teamIds, id: \.self) { Text(verbatim: $0).tag($0) }
            }.pickerStyle(.radioGroup)
            Picker("Owner", selection: binding(\.owner, "")) {
                Text("Unassigned").tag("")
                ForEach(board.memberIds, id: \.self) { Text(verbatim: $0).tag($0) }
            }.pickerStyle(.radioGroup)
        }
    }

    @ViewBuilder
    private func intakePicker(_ board: TeamBoardSnapshot) -> some View {
        let choices = board.intakeEvents(excludingLinked: true)
        if !choices.isEmpty {
            Picker("Service event", selection: binding(\.intakeRef, nil)) {
                Text("No link").tag(TeamIntakeReference?.none)
                ForEach(choices, id: \.reference) { choice in
                    Text(verbatim: choice.evidence + " · " + choice.reference.label).tag(Optional(choice.reference))
                }
            }.pickerStyle(.radioGroup)
        }
    }

    private func binding<T>(_ field: WritableKeyPath<TeamEdit, T>, _ fallback: T) -> Binding<T> {
        Binding(get: { overlay.edit?[keyPath: field] ?? fallback },
                set: { if overlay.visible(m) { overlay.edit?[keyPath: field] = $0 } })
    }

    private func textInput(_ label: String, value: Binding<String>, limit: Int, multiline: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.callout)
            TeamTextInput(label: label, value: value, limit: limit, multiline: multiline)
                .frame(height: multiline ? 125 : 28)
        }
    }

    private func confirmation(_ change: TeamChange, _ project: TeamProject) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(change.action.name).font(.headline)
            let audience = change.action.operation == "team.promote" ? change.audience?.description : nil
            let rows = [("Project", project.shareLabel), ("Project ID", project.id), ("Audience", audience ?? change.action.audience)] + change.details
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                VStack(alignment: .leading, spacing: 3) {
                    Text(row.0).font(.caption.bold()).foregroundStyle(.secondary)
                    Text(verbatim: row.1).fixedSize(horizontal: false, vertical: true)
                }.accessibilityElement(children: .combine)
            }
            HStack {
                if change.action.destructive {
                    Button(change.action.confirmation, role: .destructive) { overlay.confirm(m) }
                } else {
                    Button(change.action.confirmation) { overlay.confirm(m) }.buttonStyle(.borderedProminent)
                }
                Button("Cancel") { overlay.cancelEdit() }
            }
        }
    }
}

struct TeamTextInput: NSViewRepresentable {
    let label: String
    @Binding var value: String
    let limit: Int
    var multiline = false

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSTextView.scrollableTextView()
        guard let editor = scroll.documentView as? NSTextView else { return scroll }
        editor.delegate = context.coordinator
        editor.setAccessibilityLabel(label)
        editor.isRichText = false
        editor.importsGraphics = false
        editor.allowsUndo = false
        editor.isContinuousSpellCheckingEnabled = false
        editor.isAutomaticSpellingCorrectionEnabled = false
        editor.isAutomaticTextCompletionEnabled = false
        editor.isAutomaticLinkDetectionEnabled = false
        editor.isAutomaticDataDetectionEnabled = false
        editor.isAutomaticQuoteSubstitutionEnabled = false
        editor.isAutomaticDashSubstitutionEnabled = false
        editor.isAutomaticTextReplacementEnabled = false
        editor.textContainerInset = NSSize(width: 6, height: 4)
        editor.string = value
        scroll.borderType = .bezelBorder
        scroll.hasVerticalScroller = multiline
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.input = self
        if let editor = scroll.documentView as? NSTextView, editor.string != value {
            editor.string = value
        }
    }

    static func dismantleNSView(_ scroll: NSScrollView, coordinator: Coordinator) {
        guard let editor = scroll.documentView as? NSTextView else { return }
        editor.delegate = nil
        editor.string = ""
    }

    @MainActor final class Coordinator: NSObject, NSTextViewDelegate {
        var input: TeamTextInput
        init(_ input: TeamTextInput) { self.input = input }
        func textDidChange(_ notification: Notification) {
            guard let editor = notification.object as? NSTextView else { return }
            input.value = editor.string
        }
        func textView(_ textView: NSTextView, shouldChangeTextIn affectedCharRange: NSRange,
                      replacementString: String?) -> Bool {
            guard let replacementString else { return true }
            guard input.multiline || replacementString.rangeOfCharacter(from: .newlines) == nil,
                  let range = Range(affectedCharRange, in: textView.string) else { return false }
            return textView.string.replacingCharacters(in: range, with: replacementString).unicodeScalars.count <= input.limit
        }
    }
}
