import SwiftUI

enum ManagedResearchScope:String, Decodable, CaseIterable, Sendable {
    case personal = "private", team, organization, connected

    var label:String {
        switch self {
        case .personal: "Private work"
        case .team: "Team and project publications"
        case .organization: "Organization publications and patterns"
        case .connected: "Fictional services"
        }
    }

    var next:Self? {
        switch self {
        case .personal: .team
        case .team: .organization
        case .organization: .connected
        case .connected: nil
        }
    }
}

enum ManagedResearchDataset:String, CaseIterable, Sendable { case relay, work, media }
enum ManagedResearchAction:Sendable {
    case ask(String), widen(ManagedResearchDataset?), check, stop
}

struct ManagedResearchTurn:Equatable, Sendable {
    let id:String
    let scope:ManagedResearchScope
}

// Bind the proof to the original board even on the first private search.
// A private RPC response never establishes its own display lifetime.
struct ManagedResearchPin: Sendable {
    let context, project, stamp, revision:String

    private struct Proof:Decodable, Equatable {
        let turnId:String
        let scope:ManagedResearchScope
        let checkedAt:Int64
    }
    private struct Renewal:Decodable { let checked:Bool }

    func expiry(_ data:Data, turn:ManagedResearchTurn, checking:Bool, sent:ContinuousClock.Instant,
                now:ContinuousClock.Instant = .now) throws -> ContinuousClock.Instant {
        let decoder = JSONDecoder()
        let lease = try decoder.decode(TeamReply<ManagedTeamLease<Proof>>.self,from:data).result
        let authority = lease.authority
        let expires = sent + .milliseconds(lease.duration)
        guard checking || turn.scope != .personal,
              authority.contextId == context, authority.scopeId == project,
              authority.stamp == stamp, authority.generation == revision,
              lease.board.turnId == turn.id, teamUUID(turn.id), lease.board.scope == turn.scope,
              lease.board.checkedAt > 0, sent <= now, now < expires else { throw BridgeError.failed }
        if checking {
            guard try decoder.decode(TeamReply<Renewal>.self,from:data).result.checked else { throw BridgeError.failed }
        }
        return expires
    }

    func check(_ turn:ManagedResearchTurn) async throws -> ContinuousClock.Instant {
        let sent = ContinuousClock.now
        let data = try await Bridge.managedResearch(context:context,project:project,turn:turn,action:.check)
        return try expiry(data,turn:turn,checking:true,sent:sent)
    }

    func forget(_ turn:ManagedResearchTurn?) {
        guard let turn else { return }
        Task { _ = try? await Bridge.managedResearch(context:context,project:project,turn:turn,action:.stop) }
    }
}

struct ManagedResearchReply:Decodable {
    typealias Scope = ManagedResearchScope
    struct Coverage:Decodable {
        let scope:Scope
        let matches:Int
        let conflict,truncated:Bool
    }
    struct Answer:Decodable {
        enum Kind:String,Decodable { case abstain, passage }
        let kind:Kind
        let text:String?
        let citations:[Int]
    }
    struct Revision:Decodable {
        let label:String
        init(from decoder:Decoder) throws {
            let value = try decoder.singleValueContainer()
            if let version = try? value.decode(String.self), !version.isEmpty { label = version }
            else { label = String(try value.decode(Int64.self)) }
        }
    }
    struct Excerpt:Decodable {
        let title,projectName,tier,excerpt:String
        let audience:TeamKnowledgeAudience?
        let revision:Revision
        let sourceId,knowledgeId,capability,boardRevision:String?
        let competingPassages,correction:Bool?
        let line:Int?
    }
    enum Status:String,Decodable { case unknown, match, partial }
    let turnId,reason:String
    let status:Status
    let checked:[String]
    let truncated,canWiden:Bool
    let results:[Excerpt]
    let answer:Answer
    let scope,nextScope:Scope?
    let coverage:[Coverage]?
    let synthetic,compareScopes:Bool?

    func publication(_ row:Excerpt) -> TeamPublicationReference? {
        guard scope == .team || scope == .organization, let id=row.knowledgeId, teamUUID(id),
              let source=row.sourceId, teamUUID(source),
              results.filter({ $0.knowledgeId == id }).count == 1 else { return nil }
        return TeamPublicationReference(id:id,source:source,revision:row.revision.label,audience:row.audience,
                                        ids:results.compactMap(\.knowledgeId),
                                        teams:results.compactMap { $0.audience?.teamId },line:row.line,boardRevision:row.boardRevision)
    }

    static func read(_ data:Data, scope:Scope, replacing previous:String? = nil) throws -> Self {
        let result = try JSONDecoder().decode(TeamReply<Self>.self,from:data).result
        guard teamUUID(result.turnId), result.turnId != previous, result.results.count <= 16,
              !result.reason.isEmpty, !result.checked.isEmpty,
              result.results.allSatisfy({ row in
                  guard let audience = row.audience else { return true }
                  return audience.valid && audience.level == scope.rawValue
              }) else { throw BridgeError.failed }
        if scope == .personal {
            guard result.scope == nil, result.coverage == nil, result.synthetic == nil,
                  result.results.allSatisfy({ ["private","context"].contains($0.tier) }) else { throw BridgeError.failed }
        } else {
            guard result.scope == scope, result.nextScope == scope.next, result.canWiden == (scope.next != nil),
                  let coverage = result.coverage, result.compareScopes != nil,
                  coverage.map(\.scope) == Array(Scope.allCases.prefix(while:{ $0 != scope })) + [scope],
                  coverage.allSatisfy({ (0...16).contains($0.matches) }),
                  coverage.last?.matches == result.results.count,
                  (result.synthetic == true) == (scope == .connected),
                  result.results.allSatisfy({ $0.tier == (scope == .connected ? "fictional" : scope.rawValue) })
            else { throw BridgeError.failed }
        }
        switch result.answer.kind {
        case .abstain:
            guard result.answer.text == nil, result.answer.citations.isEmpty else { throw BridgeError.failed }
        case .passage:
            guard let text = result.answer.text, !text.isEmpty, !result.answer.citations.isEmpty, scope != .connected,
                  result.answer.citations.allSatisfy({ $0 >= 1 && $0 <= result.results.count }) else { throw BridgeError.failed }
        }
        return result
    }
}

@MainActor @Observable
final class ManagedResearchSession {
    let pin:ManagedResearchPin
    var turn:ManagedResearchTurn?
    var reply:ManagedResearchReply?
    var question = ""
    var dataset = ManagedResearchDataset.relay

    init(pin:ManagedResearchPin) { self.pin = pin }

    func clear() {
        question = ""
        reply = nil
        pin.forget(turn)
        turn = nil
    }
}

struct ManagedResearchPanel: View {
    @Bindable var session:ManagedResearchSession
    let current:() -> Bool
    let submit:(ManagedResearchAction) -> Void
    let end:() -> Void

    var body:some View {
        let scope = session.turn?.scope ?? .personal
        HStack {
            Label(scope.label,systemImage:"text.magnifyingglass").font(.headline)
                .accessibilityAddTraits(.isHeader)
            Spacer()
            Button("End research and hide",action:end).accessibilityIdentifier("rig.team.research.end")
        }
        Text(session.turn == nil ?
             "Search all eligible private projects on this device first. Choose each additional scope separately. Questions stay on this device." :
             "Follow-ups recheck the scopes you opened. Each search replaces the previous excerpts. Rig clears this view when access or focus changes.")
            .font(.callout).foregroundStyle(.secondary)
        let label = session.turn == nil ? "What do you want to find?" : "Ask a follow-up"
        VStack(alignment:.leading,spacing:6) {
            Text(label).font(.callout.bold())
            HStack {
                TeamTextInput(label:label,value:Binding(get:{ session.question },set:{
                    if current() { session.question = $0 }
                }),limit:300,multiline:true)
                    .frame(height:58).accessibilityIdentifier("rig.team.research.question")
                Button("Search") { submit(.ask(session.question)) }
                    .buttonStyle(.borderedProminent)
                    .disabled(session.question.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                    .accessibilityIdentifier("rig.team.research.ask")
            }
        }
        if let result = session.reply {
            if let next = scope.next {
                VStack(alignment:.leading,spacing:6) {
                    if next == .connected {
                        Text("Compare the selected fictional dataset using fixture storage, MCP and direct reads. No private inputs go to those services.")
                            .font(.callout)
                        Picker("Fictional dataset",selection:Binding(get:{ session.dataset },set:{
                            if current() { session.dataset = $0 }
                        })) {
                            ForEach(ManagedResearchDataset.allCases,id:\.self) { dataset in
                                Text(verbatim:dataset.rawValue.capitalized).tag(dataset)
                            }
                        }.pickerStyle(.segmented).accessibilityIdentifier("rig.team.research.dataset")
                    }
                    Button("Search "+next.label.lowercased()+" for the same question") {
                        submit(.widen(next == .connected ? session.dataset : nil))
                    }.disabled(!session.question.isEmpty).accessibilityIdentifier("rig.team.research.widen")
                }
            }
            findings(result)
        }
    }

    @ViewBuilder private func findings(_ result:ManagedResearchReply) -> some View {
        VStack(alignment:.leading,spacing:6) {
            Text(verbatim:result.status.rawValue.capitalized+" · "+result.reason)
            Text(verbatim:"Checked · "+result.checked.joined(separator:" · ")).font(.caption).foregroundStyle(.secondary)
            if result.truncated { Text("Coverage was limited.").foregroundStyle(.orange) }
            if let coverage = result.coverage {
                ForEach(coverage,id:\.scope) { row in
                    HStack {
                        Text(verbatim:row.scope.label)
                        Spacer()
                        if row.conflict { Text("Differing accounts").foregroundStyle(.orange) }
                        if row.truncated { Text("Limited").foregroundStyle(.orange) }
                        Text(verbatim:String(row.matches)+(row.matches == 1 ? " match" : " matches")).monospacedDigit()
                    }.font(.callout).accessibilityElement(children:.combine)
                }
                if result.compareScopes == true {
                    Text("Multiple scopes matched. The excerpts below are from this scope only.").font(.callout.bold())
                }
            }
            if let passage = result.answer.text {
                GroupBox {
                    VStack(alignment:.leading,spacing:5) {
                        Text(verbatim:"From evidence "+result.answer.citations.map(String.init).joined(separator:", "))
                            .font(.caption.bold())
                        Text(verbatim:passage)
                    }.frame(maxWidth:.infinity,alignment:.leading)
                }
            }
        }
        ForEach(Array(result.results.enumerated()),id:\.offset) { index,row in
            Divider()
            VStack(alignment:.leading,spacing:6) {
                Text(verbatim:"\(index+1) · "+row.title).font(.headline)
                Text(verbatim:row.excerpt).fixedSize(horizontal:false,vertical:true)
                if let publication=result.publication(row) {
                    Text(verbatim:row.projectName).font(.caption).foregroundStyle(.secondary)
                    TeamPublicationNote(reference:publication)
                } else {
                    let source:[String?] = [row.projectName,row.audience?.title ?? row.tier,row.sourceId,row.capability,"Revision "+row.revision.label,
                                            row.line.map { "Line \($0)" },row.boardRevision.map { "Board "+$0 }]
                    Text(verbatim:source.compactMap { $0 }.joined(separator:" · ")).font(.caption).foregroundStyle(.secondary)
                }
                if row.competingPassages == true { Text("Competing or qualified observations").foregroundStyle(.orange) }
                if row.correction == true { Text("Published correction").font(.caption.bold()) }
            }
        }
    }
}
