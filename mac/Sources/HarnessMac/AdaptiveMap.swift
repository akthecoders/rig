import AppKit
import SwiftUI

struct AdaptiveResearchView: View {
    private enum Purpose: String, Decodable { case answer, select }
    private struct EvidencePreview {
        private struct Fields: Decodable {
            let purpose: Purpose?
            let version: Int
            let previewId, previewDigest, question: String
            let passages: [Passage]
        }
        struct Passage: Decodable {
            let ordinal: Int
            let text: String
        }
        let purpose: Purpose?
        let route: WorkChatRoute.Endpoints
        let previewId, previewDigest, question: String
        let passages: [Passage]

        init(_ reply: Record) throws {
            let fields = try JSONDecoder().decode(Fields.self, from: JSONSerialization.data(withJSONObject: reply))
            let endpoints = reply.filter { ["model","destination","pin","fallback"].contains($0.key) }
            guard fields.version == 1, let route = WorkChatRoute.Endpoints(endpoints) else { throw BridgeError.failed }
            self.route = route
            purpose = fields.purpose
            previewId = fields.previewId
            previewDigest = fields.previewDigest
            question = fields.question
            passages = fields.passages
        }

        private func displayableRoute(_ endpoint: WorkChatRoute.Endpoint) -> Bool {
            guard let url = URLComponents(string: endpoint.destination), let host = url.host?.lowercased() else { return false }
            let local = ["127.0.0.1", "[::1]", "::1"].contains(host)
            return (local || purpose == .answer) && (url.scheme == "https" || local && url.scheme == "http")
        }

        func matches(_ requested: Purpose, _ expected: String, _ hits: [Record]) -> Bool {
            guard (purpose ?? .select) == requested, displayableRoute(route.primary),
                  [previewId, previewDigest, question].allSatisfy({ !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }),
                  question.utf8.elementsEqual(expected.utf8), !hits.isEmpty, passages.count == hits.count else { return false }
            if let fallback = route.fallback {
                guard requested == .answer, displayableRoute(fallback) else { return false }
            }
            return passages.enumerated().allSatisfy { index, passage in
                passage.ordinal == index + 1 && !passage.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                    passage.text.utf8.elementsEqual(hits[index].str("excerpt").utf8)
            }
        }
    }
    private struct EvidenceSelection: Decodable {
        let version: Int
        let ordinals: [Int]
    }
    private struct ChatAnswer: Decodable {
        let version: Int
        let text, model: String
        let quotes: [String]
        let ordinals: [Int]
        let usedFallback: Bool?
    }
    private enum Review {
        case idle, preview(EvidencePreview, ContinuousClock.Instant), sending(Purpose), suggested([Int])
        case answered(ChatAnswer), failed(Purpose)
    }

    let c: AdaptiveClient
    @State private var question = ""
    @State private var mode = "auto"
    @State private var result: Record = [:]
    @State private var lastQuestion = ""
    @State private var fixtureQuestion = ""
    @State private var dataset = "relay"
    @State private var comparison:Record = [:]
    @State private var evidenceExpiry: ContinuousClock.Instant?
    @State private var panelEvidenceKey = UUID()
    @State private var highlighted:Int?
    @State private var review = Review.idle

    private func purgeResearch(_ message: String = "") {
        highlighted = nil
        c.orientation.hasResults = false
        c.orientation.resetNotice()
        panelEvidenceKey = UUID()
        evidenceExpiry = nil
        review = .idle
        result = [:]
        lastQuestion = ""
        if !message.isEmpty { c.message = message }
    }

    private var canAnswer: Bool {
        result["canAnswer"] as? Bool == true && !result.str("modelQuestion").isEmpty
    }
    private var canSelect: Bool { result["canReview"] as? Bool == true }

    private var panelEvidence:PanelEvidence {
        let hits = result.rows("results")
        let state:PanelEvidence.State
        switch review {
        case .preview,.sending: state = .pending
        default:
            if hits.contains(where:{ $0["compare"] as? Bool == true || $0["competingPassages"] as? Bool == true }) {
                state = .conflict
            } else if result["truncated"] as? Bool == true || result["incompleteSnapshot"] as? Bool == true ||
                result.str("status") == "partial" { state = .partial }
            else if hits.isEmpty { state = .empty }
            else { state = result.str("status") == "match" ? .results : .partial }
        }
        return PanelEvidence(state:state,count:hits.count,attention:hits.count)
    }

    private func panelStatus(_ fact:PanelEvidence) -> String {
        let label:String = switch fact.state {
        case .pending: "Chat review pending"
        case .partial: "Partial evidence"
        case .empty: "No saved match"
        case .conflict: "Compare reported accounts"
        default: "Saved match"
        }
        return "\(label) · \(fact.count) " + (fact.count == 1 ? "excerpt" : "excerpts") + " to inspect"
    }

    // The project can stay open while a contributing source is withdrawn.
    // Bind the existing local basis check to this header and turn, including
    // a no-match result. It neither renews the lease nor repeats the search.
    private var checkPanel:@MainActor (AdaptiveClient) async throws -> Bool {
        let turn = result.str("turnId"), entity = panelEvidenceKey
        return { client in
            @MainActor func current() -> Bool {
                !Task.isCancelled && client === c && client.current && !client.busy &&
                    client.page == .research && !client.orientation.blocked &&
                    panelEvidenceKey == entity && result.str("turnId") == turn &&
                    (evidenceExpiry.map { ContinuousClock.now < $0 } ?? result.rows("results").isEmpty)
            }
            guard UUID(uuidString:turn) != nil, current() else { return false }
            let reply:Record
            do { reply = try await client.call("research.check",["turnId":turn]) }
            catch {
                if current() { purgeResearch("Private evidence could not be verified. Search again.") }
                throw error
            }
            guard current() else { return false }
            guard reply.count == 1, let valid = reply["current"] as? NSNumber,
                  CFGetTypeID(valid) == CFBooleanGetTypeID(), valid.boolValue else {
                purgeResearch("Private evidence changed or expired. Search again.")
                return false
            }
            return true
        }
    }

    private func mayHighlight(_ number:Int,entity:UUID,clearing:Bool) -> Bool {
        guard c.current, c.page == .research, !c.busy, !c.orientation.blocked, c.message.isEmpty,
              panelEvidenceKey == entity, !result.str("turnId").isEmpty, question.isEmpty,
              let expiry = evidenceExpiry, ContinuousClock.now < expiry,
              number > 0, number <= result.rows("results").count,
              (highlighted == number) == clearing else { return false }
        switch review {
        case .preview,.sending: return false
        default: return true
        }
    }

    private func excerpt(_ row:Record,number:Int,fact:PanelEvidence,entity:UUID) -> some View {
        let active = highlighted == number
        let available = { @MainActor in self.mayHighlight(number,entity:entity,clearing:active) }
        let clear = { @MainActor in
            guard self.c.panelVoice?.presented != true, self.panelEvidenceKey == entity,
                  self.highlighted == number else { return }
            self.highlighted = nil
            self.c.orientation.resetNotice()
        }
        let select = { @MainActor in
            guard self.c.panelVoice?.presented != true, available() else { return }
            if active { clear(); return }
            self.c.orientation.resetNotice()
            self.highlighted = number
        }
        return VStack(alignment:.leading,spacing:7) {
            HStack(alignment:.firstTextBaseline) {
                Text(verbatim:"\(number) · " + row.str("title")).font(.headline)
                Spacer()
                if active {
                    Button("Clear highlight",action:clear)
                        .fixedSize()
                        .accessibilityIdentifier("rig.research.clearHighlight")
                        .help("Remove this local highlight. Saved excerpts and Chat suggestions stay unchanged.")
                        .panelVoiceResult(fact,entity:entity,position:number,expiry:evidenceExpiry,clearing:true,
                                          available:available,select:select)
                } else {
                    Button("Highlight \(number) of \(fact.count)",action:select)
                        .fixedSize()
                        .accessibilityLabel("Highlight result \(number) of \(fact.count)")
                        .accessibilityIdentifier("rig.research.highlight")
                        .help("Highlight this saved excerpt locally. Clear the highlight at any time. Nothing is sent to Chat.")
                        .panelVoiceResult(fact,entity:entity,position:number,expiry:evidenceExpiry,
                                          available:available,select:select)
                        .disabled(!available())
                }
            }
            if active {
                Label("Result \(number) of \(fact.count) · Local highlight",systemImage:"highlighter")
                    .font(.callout.bold()).foregroundStyle(.tint)
            }
            if case .suggested(let ids) = review, ids.contains(number) {
                Label("Suggested by Chat", systemImage:"bookmark").font(.caption).foregroundStyle(.tint)
            } else if case .answered(let synthesis) = review, synthesis.ordinals.contains(number) {
                Label("Cited by Chat", systemImage:"quote.bubble").font(.caption).foregroundStyle(.tint)
            }
            if row.str("tier") == "context", !row.str("sourceRef").isEmpty {
                let line = row.int("line") > 0 ? " · line " + String(row.int("line")) : ""
                Text(verbatim:row.str("sourceLabel")+" · #"+row.str("sourceRef")+line)
                    .font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
            }
            Text(verbatim:[row.str("projectName"),row.str("tier"),row.str("revision")].filter { !$0.isEmpty }.joined(separator:" · "))
                .font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
            if row.str("tier") == "knowledge" {
                let labels = ["heading","scope","group","purpose","state"].map { row.str($0) }.filter { !$0.isEmpty }
                let line = row.int("line") > 0 ? ["line " + String(row.int("line"))] : []
                Text(verbatim:(labels + line).joined(separator:" · "))
                    .font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
            }
            Text(verbatim:row.str("excerpt")).textSelection(.enabled)
        }
        .padding(10)
        .background(Color.accentColor.opacity(active ? 0.09 : 0),in:RoundedRectangle(cornerRadius:8))
        .overlay {
            RoundedRectangle(cornerRadius:8).stroke(Color.accentColor.opacity(active ? 0.7 : 0))
                .allowsHitTesting(false)
        }
    }

    private func directEnabled(_ result:Record) -> Bool {
        guard let flag = result["canReadDirect"] as? NSNumber else { return false }
        return CFGetTypeID(flag) == CFBooleanGetTypeID() && flag.boolValue
    }

    private func canBrowse(_ turn:String, direct:Bool = false) -> Bool {
        guard c.current, !c.busy, !turn.isEmpty, turn == result.str("turnId"),
              (direct ? directEnabled(result) : result["canBrowseResources"] as? Bool == true),
              !lastQuestion.isEmpty, question.isEmpty,
              let expiry = evidenceExpiry, ContinuousClock.now < expiry else { return false }
        switch review {
        case .preview, .sending: return false
        default: return true
        }
    }

    private func currentReview(_ turn: String, _ purpose: Purpose) -> Bool {
        guard !Task.isCancelled, c.current, !turn.isEmpty, result.str("turnId") == turn,
              (purpose == .answer ? canAnswer : canSelect), let expiry = evidenceExpiry else { return false }
        return ContinuousClock.now < expiry
    }

    private func reviewFailure(_ error: Error, _ purpose: Purpose) {
        if let failure = error as? RequestError,
           ["ACCESS_DENIED","DENIED","INVALID_CONTEXT","UNAUTHORIZED","NOT_AVAILABLE","STALE_REVISION"].contains(failure.code) {
            purgeResearch()
        } else {
            review = .failed(purpose)
        }
    }

    private func expirePreview() {
        review = .idle
        c.message = "The Chat preview expired. Review the request again."
    }

    // The evidence lease may renew while Chat is working. Check the same turn
    // and its current lease again before sending or presenting any response.
    private func revalidate(_ turn: String, _ purpose: Purpose) async throws -> Bool {
        guard currentReview(turn, purpose) else { return false }
        do {
            let checked = try await c.call("research.check", ["turnId":turn])
            guard currentReview(turn, purpose) else { return false }
            if checked["current"] as? Bool == true { return true }
        } catch {
            if currentReview(turn, purpose) { purgeResearch("Private evidence could not be verified. Search again.") }
            throw error
        }
        purgeResearch("Private evidence changed or expired. Search again.")
        return false
    }

    private func reviewEvidence(_ purpose: Purpose) {
        let turn = result.str("turnId")
        let expected = purpose == .answer ? result.str("modelQuestion") : lastQuestion
        var input = ["turnId":turn]
        if purpose == .answer { input["purpose"] = "answer" }
        c.perform {
            guard currentReview(turn, purpose), case .idle = review else { return }
            // Count the one-minute preview handle from before requesting it.
            let deadline = ContinuousClock.now.advanced(by: .seconds(60))
            do {
                let reply = try await c.call("research.review", input)
                guard try await revalidate(turn, purpose) else { return }
                guard ContinuousClock.now < deadline else { expirePreview(); return }
                let preview = try EvidencePreview(reply)
                guard preview.matches(purpose, expected, result.rows("results")) else { throw BridgeError.failed }
                review = .preview(preview, deadline)
            } catch {
                guard currentReview(turn, purpose) else { return }
                reviewFailure(error, purpose)
                throw error
            }
        }
    }

    private func sendReviewed(_ preview: EvidencePreview) {
        let turn = result.str("turnId")
        let purpose = preview.purpose ?? .select
        let input = ["turnId":turn, "previewId":preview.previewId, "previewDigest":preview.previewDigest]
        let allowed = Set(preview.passages.map(\.ordinal))
        c.perform {
            guard currentReview(turn, purpose), case .preview(let active, let deadline) = review,
                  active.purpose == preview.purpose, active.previewId == preview.previewId,
                  active.previewDigest == preview.previewDigest, active.route == preview.route else { return }
            review = .sending(purpose)
            guard try await revalidate(turn, purpose) else { return }
            guard ContinuousClock.now < deadline else { expirePreview(); return }
            do {
                let reply: Record
                switch purpose {
                case .answer: reply = try await c.call("research.answer", input)
                case .select: reply = try await c.call("research.select", input)
                }
                guard try await revalidate(turn, purpose) else { return }
                let data = try JSONSerialization.data(withJSONObject: reply)
                let selection = try JSONDecoder().decode(EvidenceSelection.self, from: data)
                let ordinals = Set(selection.ordinals)
                guard selection.version == 1, ordinals.count == selection.ordinals.count,
                      ordinals.count <= 3, ordinals.isSubset(of: allowed) else { throw BridgeError.failed }
                if purpose == .answer {
                    let answer = try JSONDecoder().decode(ChatAnswer.self, from: data)
                    let model = answer.usedFallback == true ? preview.route.fallback?.model : preview.route.primary.model
                    let quoted = zip(answer.ordinals, answer.quotes).allSatisfy { ordinal, quote in
                        !quote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty &&
                            preview.passages[ordinal - 1].text.range(of:quote, options:.literal) != nil
                    }
                    guard answer.quotes.count == answer.ordinals.count, quoted,
                          let model, answer.model.utf8.elementsEqual(model.utf8),
                          ordinals.isEmpty ? answer.text.isEmpty : !answer.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    else { throw BridgeError.failed }
                    review = .answered(answer)
                } else {
                    review = .suggested(selection.ordinals)
                }
            } catch {
                guard currentReview(turn, purpose) else { return }
                reviewFailure(error, purpose)
                throw error
            }
        }
    }

    @ViewBuilder private func previewControls(_ preview: EvidencePreview, _ deadline: ContinuousClock.Instant) -> some View {
        let answering = preview.purpose == .answer
        Text(answering ? "Review what Chat will receive to answer your question." : "Review what local Chat will receive to select evidence.")
            .font(.headline)
        Text(verbatim: "Destination · " + preview.route.primary.destination).textSelection(.enabled)
        Text(verbatim: "Model · " + preview.route.primary.model).textSelection(.enabled)
        if let pin = preview.route.primary.pin {
            Text(verbatim: pin.label).font(.callout.monospaced()).textSelection(.enabled)
        }
        if let fallback = preview.route.fallback {
            Text("If the first model is unavailable, the same request may go to this fallback.").foregroundStyle(.orange)
            Text(verbatim: "Fallback destination · " + fallback.destination).textSelection(.enabled)
            Text(verbatim: "Fallback model · " + fallback.model).textSelection(.enabled)
            if let pin = fallback.pin {
                Text(verbatim: pin.label).font(.callout.monospaced()).textSelection(.enabled)
            }
        }
        Text(verbatim: preview.question).bold().textSelection(.enabled)
        ForEach(preview.passages, id: \.ordinal) { passage in
            Text(verbatim: "\(passage.ordinal) · " + passage.text).textSelection(.enabled)
        }
        HStack {
            Button(answering ? "Send once to Chat" : "Send once to local Chat") { sendReviewed(preview) }
                .buttonStyle(.borderedProminent)
                .accessibilityIdentifier(answering ? "rig.research.sendAnswer" : "rig.research.sendSelection")
            Button("Cancel") {
                let turn = result.str("turnId")
                review = .idle
                c.perform {
                    _ = try await c.call("research.cancel", ["turnId": turn, "previewId": preview.previewId])
                }
            }.accessibilityIdentifier("rig.research.cancel")
        }.task(id: deadline) {
            do { try await ContinuousClock().sleep(until: deadline, tolerance: .zero) }
            catch { return }
            if !Task.isCancelled, case .preview(_, let active) = review, active == deadline { expirePreview() }
        }
    }

    @ViewBuilder private var reviewControls: some View {
        Divider()
        switch review {
        case .idle:
            if canAnswer {
                Button("Answer with Chat") { reviewEvidence(.answer) }.buttonStyle(.borderedProminent)
                    .accessibilityIdentifier("rig.research.answer")
                Text("Review the destination, question and excerpts before sending.").font(.caption)
            }
            if canSelect {
                Text("Local Chat · Experimental evidence shortlist").font(.headline)
                Button("Review question and passages") { reviewEvidence(.select) }
                    .accessibilityIdentifier("rig.research.shortlist")
            }
        case .preview(let preview, let deadline):
            previewControls(preview, deadline)
        case .sending(let purpose):
            Text(purpose == .answer ? "Waiting for Chat…" : "Requesting a shortlist…")
        case .suggested(let ids):
            if ids.isEmpty {
                Text("Chat declined to select evidence.")
            } else {
                Text(verbatim: "Chat suggests checking evidence " + ids.map { String($0) }.joined(separator: ", ") + ".")
                Text("Review the cited revisions yourself. The shortlist does not verify an answer.").font(.callout)
            }
            if canAnswer { Button("Review another request") { review = .idle } }
        case .answered(let answer):
            Text(verbatim: (answer.usedFallback == true ? "Fallback assignment · " : "Chat assignment · ") + answer.model).font(.caption)
            if answer.ordinals.isEmpty {
                Text("Chat could not answer from the reviewed excerpts.").accessibilityIdentifier("rig.research.abstention")
            } else {
                Text("Model synthesis · No actions taken").font(.headline)
                Text(verbatim: answer.text).textSelection(.enabled).accessibilityIdentifier("rig.research.synthesis")
                ForEach(answer.quotes.indices, id:\.self) { index in
                    Text(verbatim: "Evidence \(answer.ordinals[index]) · “\(answer.quotes[index])”").font(.callout).textSelection(.enabled)
                }
                Text(verbatim: "Verify against saved excerpts " + answer.ordinals.map { String($0) }.joined(separator: ", ") + ".")
                    .font(.callout)
            }
            Button("Review another request") { review = .idle }
        case .failed(let purpose):
            Text(purpose == .answer ? "Chat failed to provide a valid answer." : "Chat shortlist failed. No selection was applied.")
                .foregroundStyle(.orange)
            Button("Review another request") { review = .idle }
        }
    }

    private func libraryDeadline(_ data:Record, _ limit:ContinuousClock.Instant) -> ContinuousClock.Instant {
        guard data["knowledgeValidUntil"] != nil else { return limit }
        guard let date = data["knowledgeValidUntil"] as? Int, date >= 0 else { return .now }
        if date == 0 { return limit }
        let remaining = max(0, min(5000, date - Int(Date().timeIntervalSince1970 * 1000)))
        return min(limit, .now.advanced(by:.milliseconds(remaining)))
    }

    private func expireResearch(_ expiry: ContinuousClock.Instant) async {
        do { try await ContinuousClock().sleep(until: expiry, tolerance: .zero) }
        catch { return }
        if evidenceExpiry == expiry { purgeResearch("Private evidence expired. Search again.") }
    }

    private func renewResearch(_ expiry: ContinuousClock.Instant) async {
        let clock = ContinuousClock()
        do { try await clock.sleep(until: expiry.advanced(by: .seconds(-2)), tolerance: .zero) }
        catch { return }
        guard evidenceExpiry == expiry, !Task.isCancelled else { return }
        let sourceExpiry = result.int("knowledgeValidUntil")
        if sourceExpiry > 0, sourceExpiry <= Int(Date().timeIntervalSince1970 * 1000) + 2000 { return }
        let turn = result.str("turnId"), started = clock.now
        guard c.current, !turn.isEmpty, started < expiry else {
            purgeResearch("Private evidence expired. Search again.")
            return
        }
        do {
            let checked = try await c.call("research.check", ["turnId":turn])
            guard evidenceExpiry == expiry, !Task.isCancelled else { return }
            if checked["current"] as? Bool == true, clock.now < expiry {
                evidenceExpiry = libraryDeadline(result, started.advanced(by: .seconds(5)))
            } else {
                purgeResearch("Private evidence changed or expired. Search again.")
            }
        } catch {
            if evidenceExpiry == expiry, !Task.isCancelled { purgeResearch("Private evidence changed or expired. Search again.") }
        }
    }

    private func ask(_ widen: Bool = false) {
        let turn = result.str("turnId")
        let prompt = widen ? lastQuestion : question
        var input: Record = widen ? [:] : ["question":prompt,"mode":mode]
        if !turn.isEmpty { input["turnId"] = turn }
        c.perform {
            purgeResearch()
            let clock = ContinuousClock(), limit = clock.now.advanced(by: .seconds(5))
            let reply = try await c.call(widen ? "research.widen" : turn.isEmpty ? "research.open" : "research.ask",input)
            let expiry = libraryDeadline(reply,limit)
            if !reply.rows("results").isEmpty || reply["knowledgeSnapshot"] != nil || reply["canBrowseResources"] as? Bool == true || directEnabled(reply) {
                guard clock.now < expiry else {
                    purgeResearch("Private evidence expired. Search again.")
                    return
                }
                evidenceExpiry = expiry
            }
            result = reply
            c.orientation.hasResults = !reply.rows("results").isEmpty
            lastQuestion = prompt
            if !widen, question == prompt { question = "" }
        }
    }
    private func clearComparison() async throws {
        let turn = comparison.str("turnId")
        comparison = [:]
        guard !turn.isEmpty else { return }
        do { _ = try await c.call("research.stop",["turnId":turn]) }
        catch let e as RequestError where e.code == "STALE_REVISION" {
            // Fictional comparisons expire after sixty seconds.
        }
    }

    var body: some View {
        Panel {
            TextField(result.isEmpty ? "Ask about saved work" : "Ask a follow-up",text:$question,axis:.vertical).lineLimit(2...5)
                .panelVoiceQuestion($question,available:self.result.isEmpty && self.lastQuestion.isEmpty &&
                                    self.comparison.isEmpty && self.fixtureQuestion.isEmpty && self.evidenceExpiry == nil)
            Picker("Sources",selection:$mode) {
                Text("Automatic").tag("auto"); Text("Private saved work").tag("private"); Text("Include project snapshots").tag("context")
            }.panelVoiceControl(.sources)
            HStack {
                Button("Search") { ask() }.disabled(question.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty).buttonStyle(.borderedProminent)
                    .panelVoiceControl(.search)
                if !result.isEmpty {
                    if result["canWiden"] as? Bool == true { Button("Include context") { ask(true) } }
                    Button("End thread") { c.perform {
                        let turn = result.str("turnId")
                        purgeResearch()
                        question = ""
                        _ = try await c.call("research.stop",["turnId":turn])
                    } }
                }
            }
        }.onDisappear { purgeResearch() }
        if c.project.isEmpty && !c.model.capabilities.contains("centralBoard.v1") {
            DisclosureGroup("Compare fictional services") {
                VStack(alignment:.leading) {
                    TextField("Question for the fictional dataset",text:$fixtureQuestion)
                    Picker("Dataset",selection:$dataset) { ForEach(["relay","media","work"],id:\.self) { Text($0.capitalized).tag($0) } }
                    Button("Compare fixture records") { c.perform {
                        try await clearComparison()
                        comparison = try await c.call("research.compare",["question":fixtureQuestion,"dataset":dataset])
                    } }.disabled(fixtureQuestion.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                    if !comparison.isEmpty {
                        Text(verbatim:comparison.str("reason"))
                        AdaptiveRows(rows:comparison.rows("results")) { r in
                            Text(verbatim:r.str("title")+" · "+r.str("revision")).bold()
                            Text(verbatim:r.str("excerpt"))
                        }
                        Button("Clear comparison") { c.perform {
                            try await clearComparison()
                        } }
                    }
                }
            }
        }
        if !result.isEmpty {
            Panel {
                let fact = panelEvidence
                Text(verbatim:panelStatus(fact)).font(.callout.bold())
                    .panelVoiceEvidence(fact,entity:panelEvidenceKey,expiry:evidenceExpiry,recheck:checkPanel)
                Text(verbatim:lastQuestion).font(.headline)
                Text(verbatim:result.str("status").capitalized+" · "+result.str("reason"))
                Text(verbatim:(result["checked"] as? [String] ?? []).joined(separator:" · ")).font(.caption)
                if result["truncated"] as? Bool == true { Text("Coverage was bounded.").foregroundStyle(.orange) }
                let answer = result.obj("answer")
                let hits = result.rows("results")
                let turn = result.str("turnId")
                if canBrowse(turn) {
                    Divider()
                    ResearchResources(c:c,turn:turn,question:lastQuestion,current:{ canBrowse(turn) })
                        .id([turn,mode])
                }
                if canBrowse(turn,direct:true) {
                    Divider()
                    let selectedMode = mode
                    DirectResearch(c:c,turn:turn,sources:result.rows("directSources"),current:{ mode == selectedMode && canBrowse(turn,direct:true) })
                        .id([turn,selectedMode,"direct"])
                }
                if canAnswer || canSelect, !hits.isEmpty, evidenceExpiry != nil { reviewControls }
                if !hits.isEmpty { Text("Saved excerpts").font(.headline) }
                if answer.str("kind") == "passage", !hits.isEmpty {
                    let citations = (answer["citations"] as? [Int] ?? []).map { String($0) }.joined(separator: ", ")
                    Text(verbatim:"Match from excerpt " + citations).font(.caption)
                    Text(verbatim:answer.str("text")).textSelection(.enabled)
                }
                ForEach(hits.indices, id: \.self) { index in
                    Divider()
                    excerpt(hits[index],number:index+1,fact:fact,entity:panelEvidenceKey)
                }
            }
            .task(id:evidenceExpiry) {
                if let expiry = evidenceExpiry { await expireResearch(expiry) }
            }
            .task(id:evidenceExpiry) {
                if let expiry = evidenceExpiry { await renewResearch(expiry) }
            }
        }
    }
}

private func revisionDate(_ ms: Int) -> String {
    Date(timeIntervalSince1970:Double(ms)/1000).formatted(date:.abbreviated,time:.standard)
}

private func bridgeURL(_ port: Int) -> String {
    "http://127.0.0.1:\(port)/rig/v1/revisions"
}

struct RevisionBridgeReview {
    let id: String
    let target, remote, deployment, watch: Record
    let expiry: Date

    init(_ result: Record, request: Record, repository: String) throws {
        id = result.str("previewId")
        target = result.obj("target")
        remote = result.obj("remote")
        deployment = result.obj("deployment")
        watch = result.obj("watch")
        expiry = Date(timeIntervalSince1970:Double(result.int("expiresAt"))/1000)
        var expected = request
        for key in ["generation","version","watch"] { expected.removeValue(forKey:key) }
        expected["repository"] = repository
        let repo = request.str("repositorySourceId")
        guard !id.isEmpty, expiry > .now, result.str("verification") == "supplied_observation",
              result.int("generation") == request.int("generation"),
              NSDictionary(dictionary:expected).isEqual(to:target),
              NSDictionary(dictionary:request.obj("watch")).isEqual(to:watch),
              !repo.isEmpty, remote.str("repositorySourceId") == repo, remote.str("ref") == request.str("ref"),
              !remote.str("commit").isEmpty, remote.int("observedAt") > 0 else { throw BridgeError.failed }
        if request["service"] != nil {
            guard deployment.str("repositorySourceId") == repo, deployment.str("service") == request.str("service"),
                  deployment.str("environment") == request.str("environment"), !deployment.str("deploymentId").isEmpty,
                  !deployment.str("artifact").isEmpty, !deployment.str("commit").isEmpty,
                  deployment.int("observedAt") > 0 else { throw BridgeError.failed }
        } else if result["deployment"] != nil { throw BridgeError.failed }
    }
}

private struct RevisionObservationView: View {
    let item: Record
    var body: some View {
        VStack(alignment:.leading,spacing:4) {
            if item.str("service").isEmpty {
                Text(verbatim:"Reported ref · "+item.str("ref","unknown")).bold()
            } else {
                Text(verbatim:item.str("service")+" · "+item.str("environment")+" · "+item.str("deploymentId")).bold()
                Text(verbatim:item.str("artifact")).font(.caption.monospaced())
            }
            Text(verbatim:"Commit · "+item.str("commit","unknown")).font(.caption.monospaced())
            Text(verbatim:"Observed · "+revisionDate(item.int("observedAt"))).font(.caption)
        }.textSelection(.enabled)
    }
}

private struct RevisionWatchView: View {
    let c: AdaptiveClient
    @Binding var status: Record

    var body: some View {
        VStack(alignment:.leading,spacing:6) {
            HStack {
                Text(verbatim:"Last watch status · "+status.str("state","unknown")).bold()
                Spacer()
                Button("Check status") { c.perform { status = try await c.call("context.revisionStatus") } }
                    .accessibilityIdentifier("rig.context.revisionStatus")
                if status["running"] as? Bool == true, !status.str("watchId").isEmpty {
                    Button("Stop watch") {
                        let id = status.str("watchId")
                        c.perform { status = try await c.call("context.revisionStop",["watchId":id]) }
                    }.accessibilityIdentifier("rig.context.revisionStop")
                }
            }
            if !status.str("watchId").isEmpty {
                let target = status.obj("target")
                if !target.isEmpty {
                    Text(verbatim:[target.str("repository"),target.str("ref"),target.str("service"),target.str("environment")]
                        .filter { !$0.isEmpty }.joined(separator:" · "))
                    Text(verbatim:bridgeURL(target.int("port"))).font(.caption.monospaced()).textSelection(.enabled)
                }
                Text("Every \(status.int("interval")) s · Deadline \(revisionDate(status.int("deadline")))").font(.caption)
                Text("\(status.int("polls")) polls · \(status.int("changes")) changes · Last checked \(revisionDate(status.int("lastCheckedAt")))")
                    .font(.caption)
                if status.str("state") == "failed" {
                    Text(status.str("error") == "scope_changed" ? "The source or project changed. Review the current map." : "The bridge refresh failed. Review a new reading before starting again.")
                        .foregroundStyle(.orange)
                }
                Text("Reload the map to see the latest saved observations.").font(.caption).foregroundStyle(.secondary)
            }
        }
    }
}

private struct RevisionSourceView: View {
    let c: AdaptiveClient
    let source: Record
    let generation: Int
    let repositories, comparisons: [Record]
    @Binding var status: Record
    let reload: @MainActor () async throws -> Void
    @State private var repositoryID = ""
    @State private var port = ""
    @State private var ref = ""
    @State private var withDeployment = false
    @State private var service = ""
    @State private var environment = ""
    @State private var watching = false
    @State private var interval = 30
    @State private var minutes = 5
    @State private var review: RevisionBridgeReview?

    private var repository: Record? { repositories.first { $0.str("id") == repositoryID } }
    private var request: Record? {
        guard repository != nil, let n = Int(port), (1...65535).contains(n), String(n) == port,
              !ref.isEmpty, !withDeployment || !service.isEmpty && !environment.isEmpty,
              !watching || minutes*60 > interval && status["running"] as? Bool == false else { return nil }
        var fields: Record = ["sourceId":source.str("id"),"version":source.int("version"),"generation":generation,
                              "repositorySourceId":repositoryID,"port":n,"ref":ref]
        if withDeployment { fields["service"] = service; fields["environment"] = environment }
        if watching { fields["watch"] = ["interval":interval,"seconds":minutes*60] }
        return fields
    }
    private func preview() {
        guard let request, let repository, review == nil else { return }
        c.perform {
            let result = try await c.call("context.revisionPreview",request)
            review = try RevisionBridgeReview(result,request:request,repository:repository.str("name"))
        }
    }
    private func apply(_ item: RevisionBridgeReview) {
        guard c.current, !c.busy, item.id == review?.id, item.expiry > .now else { review = nil; return }
        review = nil
        c.perform {
            guard item.expiry > .now else { return }
            let updated = try await c.call("context.revisionApply",["previewId":item.id])
            if !item.watch.isEmpty { status = updated.obj("watch") }
            try await reload()
            c.message = item.watch.isEmpty ? "Observation saved to the project map." : "Revision watch started. Stop it in Project map."
        }
    }
    @ViewBuilder private var form: some View {
        Picker("Repository",selection:$repositoryID) {
            Text("Choose a mapped repository").tag("")
            AdaptiveRows(rows:repositories) { item in Text(verbatim:item.str("name")).tag(item.str("id")) }
        }.disabled(!source.obj("remote").isEmpty || !source.obj("deployment").isEmpty)
        if let repository, repository.obj("checkout").isEmpty {
            Text("No checkout commit is available for comparison.").font(.caption)
        }
        HStack {
            TextField("Local port",text:$port).frame(width:105)
            TextField("Exact branch or ref",text:$ref).disabled(!source.obj("remote").isEmpty)
        }
        Toggle("Include a deployment observation",isOn:$withDeployment)
        if withDeployment {
            HStack {
                TextField("Service",text:$service)
                TextField("Environment",text:$environment)
            }.disabled(!source.obj("deployment").isEmpty)
        } else if !source.obj("deployment").isEmpty {
            Text("The previous deployment observation will stay in the map.").font(.caption)
        }
        Toggle("Request a timed watch after review",isOn:$watching)
            .disabled(status["running"] as? Bool != false && !watching)
        if watching {
            HStack {
                Stepper("Poll every \(interval) s",value:$interval,in:5...300,step:5)
                Stepper("For \(minutes) min",value:$minutes,in:1...15)
            }
            if minutes*60 <= interval { Text("Choose a duration longer than the polling interval.").foregroundStyle(.orange) }
        }
        Text(verbatim:"GET "+(request.map { bridgeURL($0.int("port")) } ?? "http://127.0.0.1:<port>/rig/v1/revisions"))
            .font(.caption.monospaced()).textSelection(.enabled)
        Text("Read once from a local bridge you trust. Rig sends no project data or credentials. Nothing is saved until you review the result.")
            .font(.callout)
        Button("Read once for review",action:preview).disabled(request == nil)
            .accessibilityIdentifier("rig.context.revisionPreview")
    }
    @ViewBuilder private func confirmation(_ item: RevisionBridgeReview) -> some View {
        Text(verbatim:"Review "+item.target.str("repository")+" for "+source.str("name")).bold()
        Text(verbatim:bridgeURL(item.target.int("port"))).font(.caption.monospaced()).textSelection(.enabled)
        RevisionObservationView(item:item.remote)
        if !item.deployment.isEmpty { RevisionObservationView(item:item.deployment) }
        if !item.watch.isEmpty {
            Text("Rig will check this endpoint every \(item.watch.int("interval")) seconds for up to \(item.watch.int("seconds")) seconds and save changes to the map. This continues after you close this view. Stop it in Project map.")
        } else if status["running"] as? Bool == true {
            Text("Changing this map while the current watch runs can stop that watch.").foregroundStyle(.orange)
        }
        Text("Review expires \(item.expiry.formatted(date:.omitted,time:.standard))").font(.caption)
        HStack {
            Button(item.watch.isEmpty ? "Save observation" : "Save and start watch") { apply(item) }
                .accessibilityIdentifier("rig.context.revisionApply")
            Button("Discard") { review = nil }
        }
    }
    var body: some View {
        Panel {
            Text("Branch and deployment revisions").font(.headline)
            Text("Rig compares supplied commit IDs and branch names separately. This read leaves your checkout unchanged and cannot verify a deployment.")
                .font(.callout).foregroundStyle(.secondary)
            if let review {
                confirmation(review)
            } else {
                AdaptiveRows(rows:comparisons) { comparison in
                    RevisionObservationView(item:comparison.obj("reported"))
                    let local = comparison.obj("local")
                    Text(verbatim:"Checkout commit · "+comparison.str("status","unknown")).bold()
                    if comparison.str("kind") == "remote_ref" {
                        Text(verbatim:"Branch name · "+comparison.str("branchStatus","unknown")).bold()
                    }
                    if !local.str("commit").isEmpty {
                        let branch = local["branch"] is NSNull ? "Detached HEAD" : local.str("branch","Branch unknown")
                        Text(verbatim:branch+" · "+local.str("commit")).font(.caption.monospaced()).textSelection(.enabled)
                    }
                    Divider()
                }
                if repositories.isEmpty {
                    Text("Add a repository source to pair it with this service.")
                } else { form }
            }
        }
        .onAppear {
            let remote = source.obj("remote"), deployment = source.obj("deployment")
            repositoryID = remote.str("repositorySourceId",deployment.str("repositorySourceId"))
            ref = remote.str("ref")
            service = deployment.str("service")
            environment = deployment.str("environment")
        }
        .task(id:review?.id) {
            guard let item = review else { return }
            do { try await Task.sleep(for:.seconds(max(0,item.expiry.timeIntervalSinceNow))) } catch { return }
            if review?.id == item.id {
                review = nil
                c.message = "The revision preview expired. Review a new reading."
            }
        }
        .onChange(of:c.busy) { _,busy in if busy { review = nil } }
        .onDisappear { review = nil }
    }
}

struct AdaptiveMapView: View {
    let c: AdaptiveClient
    @State private var map: Record = [:]
    @State private var sourceID = ""
    @State private var preview: Record = [:]
    @State private var scan: Record = [:]
    @State private var trackChanges = false
    @State private var selectedFiles = Set<String>()
    @State private var files = [Record]()
    @State private var selectedSaved = Set<String>()
    @State private var sourceName = ""
    @State private var sourceKind = "folder"
    @State private var reference = ""
    @State private var node = ""
    @State private var graph: Record = [:]
    @State private var detail: Record = [:]
    @State private var edgeDetail: Record = [:]
    @State private var impact: Record = [:]
    @State private var change = ""
    @State private var environment = ""
    @State private var direction = "both"
    @State private var depth = 1
    @State private var removing = false
    @State private var revisionStatus: Record = [:]

    private var generation: Int { map.int("generation") }
    private func environmentLabel(_ row: Record) -> String {
        let value = row.str("environment").trimmingCharacters(in:.whitespacesAndNewlines)
        guard !value.isEmpty, value.lowercased() != "unknown" else { return "" }
        return " · Environment " + value
    }
    private var source: Record { map.rows("sources").first { $0.str("id") == sourceID } ?? [:] }
    private func sourceTitle(_ row: Record) -> String {
        let ref = map.obj("sourceRefs").str(row.str("id"))
        return row.str("name")+" · "+row.str("kind")+(ref.isEmpty ? "" : " · #"+ref)
    }
    private var localRevisions: Bool {
        !c.model.capabilities.contains("centralBoard.v1") && !c.model.capabilities.contains("teamBoard.v1") &&
            map.rows("sources").contains { $0.str("kind") == "service" && $0.str("mode") == "reference" }
    }
    private var canReviewMap: Bool {
        !c.model.capabilities.contains("centralBoard.v1") && !c.model.capabilities.contains("teamBoard.v1") &&
            scan.isEmpty && preview.isEmpty && selectedSaved.isEmpty && impact.isEmpty && !removing
    }
    private var canCompareCommits: Bool {
        guard canReviewMap else { return false }
        let now = Int(Date().timeIntervalSince1970 * 1000)
        return map.rows("sources").contains { row in
            row.str("kind") == "repo" && (row["expiresAt"] as? Int ?? Int.max) > now
        }
    }

    private func load() async throws {
        map = try await c.call("context.list")
        if localRevisions { revisionStatus = try await c.call("context.revisionStatus") }
        if !map.rows("sources").contains(where: { $0.str("id") == sourceID }) { sourceID = "" }
        graph = try await c.call("graph.neighbors",["generation":generation])
        if c.work { files = try await c.call("file.list",task:true).rows("files") }
        node = ""; detail = [:]; edgeDetail = [:]; impact = [:]; preview = [:]; scan = [:]; selectedFiles = []; selectedSaved = []
    }

    private func inspect(_ id: String) {
        c.perform {
            detail = try await c.call("graph.detail",["nodeId":id,"generation":generation])
            graph = try await c.call("graph.neighbors",["nodeId":id,"generation":generation,"direction":"both"])
            node = id; impact = [:]; edgeDetail = [:]
        }
    }
    private func folder() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true; panel.canChooseFiles = false; panel.allowsMultipleSelection = false
        panel.prompt = "Preview file names"
        guard c.current, let owner = NSApp.keyWindow else { return }
        c.folderPanel = panel
        panel.beginSheetModal(for:owner) { response in
            c.folderPanel = nil
            guard response == .OK, let url = panel.url else { return }
            Task { @MainActor in
                c.perform {
                    scan = try await c.call("context.scanPreview",["sourceId":sourceID,"version":source.int("version"),"generation":generation,"root":url.path])
                    selectedFiles = []; trackChanges = false
                }
            }
        }
    }
    var body: some View {
        HStack {
            Text("Generation \(generation)").font(.caption.monospacedDigit()).foregroundStyle(.secondary)
            Spacer()
            Button("Reload map",systemImage:"arrow.clockwise") { c.perform { try await load() } }
                .panelVoiceControl(.reloadMap)
        }
        if !c.model.capabilities.contains("centralBoard.v1") { AdaptiveEventImport(c:c) }
        if canReviewMap, c.model.capabilities.contains("connectionReference.v1"), map["generation"] != nil {
            ProjectPairingView(c:c,map:map)
                .id(["pairing",c.project,String(generation),sourceID])
        }
        if canCompareCommits {
            ForgeMapView(c:c,map:map,reload:load)
                .id([c.project,String(generation),sourceID])
        }
        if localRevisions { RevisionWatchView(c:c,status:$revisionStatus) }
        Panel {
            Text("Context sources").font(.headline)
            Picker("Active source",selection:$sourceID) {
                Text("Choose a source").tag("")
                AdaptiveRows(rows:map.rows("sources")) { s in Text(verbatim:sourceTitle(s)).tag(s.str("id")) }
            }.onChange(of:sourceID) { _,_ in scan = [:]; selectedSaved = [] }
            if !source.isEmpty {
                Text(verbatim:[source.str("mode"),source.str("revision","Awaiting snapshot"),source.str("reference")].filter { !$0.isEmpty }.joined(separator:" · "))
                    .font(.caption).textSelection(.enabled)
                ForEach(source["gaps"] as? [String] ?? [],id:\.self) { Text(verbatim:$0).foregroundStyle(.secondary) }
                HStack {
                    if ["repo","folder"].contains(source.str("kind")) { Button("Choose folder…",action:folder) }
                    Button("Remove source",role:.destructive) { removing = true }
                }
                if let status = source["tracking"] as? Record {
                    HStack {
                        Text("Auto-refresh · \(status.str("status")) · \(status.int("fileCount")) files").font(.caption)
                        Button("Stop tracking") {
                            let args: Record = ["sourceId":sourceID,"version":source.int("version"),"generation":generation,"trackingId":status.str("id")]
                            c.perform { _ = try await c.call("context.trackStop",args); try await load() }
                        }
                    }
                }
                if c.work && !files.isEmpty {
                    DisclosureGroup("Import saved base snapshots") {
                        selection(files.map { ($0.str("fileId"),$0.str("name")) },selection:$selectedSaved)
                        Button("Replace source with selected snapshots") { c.perform {
                            _ = try await c.call("context.import",["sourceId":sourceID,"version":source.int("version"),"generation":generation,"fileIds":selectedSaved.sorted()],task:true)
                            try await load()
                        } }.disabled(selectedSaved.isEmpty)
                    }
                }
                if !scan.isEmpty {
                    Text(verbatim:scan.str("root")).font(.headline).textSelection(.enabled)
                    Text(verbatim:scan.str("limits")).font(.caption)
                    selection((scan["files"] as? [String] ?? []).map { ($0,$0) },selection:$selectedFiles)
                    if source.str("kind") == "repo" {
                        Toggle("Remember this local directory and auto-refresh only selected files while Rig runs, including after restart",isOn:$trackChanges)
                        if !source.obj("tracking").isEmpty && !trackChanges { Text("A one-time import stops previous tracking.").font(.caption) }
                    }
                    Button(trackChanges ? "Import and track selection" : "Import selected files") {
                        let args: Record = ["previewId":scan.str("previewId"),"files":selectedFiles.sorted(),"track":trackChanges]
                        c.perform {
                        _ = try await c.call("context.scanApply",args)
                        try await load()
                    } }.disabled(selectedFiles.isEmpty)
                }
            }
            DisclosureGroup("Add a source") {
                Picker("Kind",selection:$sourceKind) { ForEach(["folder","repo","link","service"],id:\.self) { Text($0.capitalized).tag($0) } }
                TextField("Source name",text:$sourceName)
                TextField("Optional reference",text:$reference)
                Button("Preview source") { c.perform {
                    var fields:Record = ["name":sourceName,"kind":sourceKind,"generation":generation]
                    if !reference.isEmpty { fields["reference"] = reference }
                    preview = try await c.call("context.preview",fields)
                } }.disabled(sourceName.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                if !preview.isEmpty {
                    let proposed = preview.obj("source")
                    Text(verbatim:[proposed.str("name"),proposed.str("kind"),proposed.str("reference")].filter { !$0.isEmpty }.joined(separator:" · "))
                    Button("Add reviewed source") { c.perform {
                        let r = try await c.call("context.apply",["previewId":preview.str("previewId"),"generation":preview.int("generation")])
                        sourceID = r.obj("source").str("id"); sourceName = ""; reference = ""; try await load()
                    } }
                }
            }
        }
        if localRevisions, source.str("kind") == "service", source.str("mode") == "reference" {
            RevisionSourceView(c:c,source:source,generation:generation,
                repositories:map.rows("sources").filter { $0.str("kind") == "repo" },
                comparisons:map.rows("revisionComparisons").filter { $0.str("observationSourceId") == sourceID },
                status:$revisionStatus,reload:load)
                .id([sourceID,String(generation)])
        }
        Panel {
            HStack {
                Text(node.isEmpty ? "Mapped entities" : detail.obj("node").str("name")).font(.headline)
                Spacer()
                if !node.isEmpty { Button("All entities") { c.perform { try await load() } } }
            }
            if !node.isEmpty && !graph.rows("edges").isEmpty {
                AdaptiveNeighborhood(center:detail.obj("node"),nodes:graph.rows("nodes"),edges:graph.rows("edges"),choose:inspect)
            }
            if graph.rows("nodes").isEmpty { Text("No mapped neighbors in this view.").foregroundStyle(.secondary) }
            AdaptiveRows(rows:graph.rows("nodes")) { n in
                Button { inspect(n.str("id")) } label: { Label(n.str("name")+" · "+n.str("kind"),systemImage:"point.topleft.down.to.point.bottomright.curvepath") }
            }
            if !graph.str("cursor").isEmpty {
                Button("More entities") { c.perform {
                    var args:Record = ["generation":generation,"cursor":graph.str("cursor")]
                    if !node.isEmpty { args["nodeId"] = node; args["direction"] = "both" }
                    graph = try await c.call("graph.neighbors",args)
                } }
            }
            if !node.isEmpty {
                let names = Dictionary(graph.rows("nodes").map { ($0.str("id"),$0.str("name")) },uniquingKeysWith:{ a,_ in a })
                AdaptiveRows(rows:graph.rows("edges")) { edge in
                    let source = names[edge.str("from")] ?? detail.obj("node").str("name")
                    let target = names[edge.str("to")] ?? detail.obj("node").str("name")
                    Button(source+" → "+edge.str("kind")+" → "+target) { c.perform {
                        edgeDetail = try await c.call("graph.detail",["edgeId":edge.str("id"),"generation":generation])
                    } }
                }
                if !edgeDetail.isEmpty {
                    Text(verbatim:edgeDetail.obj("edge").str("kind")+" · "+edgeDetail.obj("edge").str("certainty")).bold()
                    AdaptiveRows(rows:edgeDetail.rows("evidence")) { e in
                        Text(verbatim:e.str("path")+" · "+e.str("freshness")).font(.caption)
                        Text(verbatim:e.str("excerpt")).textSelection(.enabled)
                    }
                }
                AdaptiveRows(rows:detail.rows("evidence")) { citation in
                    Text(verbatim:[citation.str("path"),citation.str("revision"),citation.str("freshness")].filter { !$0.isEmpty }.joined(separator:" · ")).font(.caption)
                    Text(verbatim:citation.str("excerpt")).textSelection(.enabled)
                }
                Divider()
                Text("Inspect impact").font(.headline)
                TextField("Proposed change",text:$change); TextField("Environment (optional)",text:$environment)
                Picker("Direction",selection:$direction) { ForEach(["incoming","outgoing","both"],id:\.self) { Text($0.capitalized).tag($0) } }
                Stepper("Service hops   \(depth)",value:$depth,in:1...3)
                Button("Inspect affected services") { c.perform {
                    var fields:Record = ["nodeId":node,"generation":generation,"direction":direction,"depth":depth]
                    if !change.isEmpty { fields["change"] = change }; if !environment.isEmpty { fields["environment"] = environment }
                    impact = try await c.call("impact.start",fields)
                } }
                if !impact.isEmpty {
                    Text(verbatim:impact.obj("coverage").str("reason")).font(.callout)
                    AdaptiveRows(rows:impact.rows("paths")) { path in
                        let title = path.obj("service").str("name")+" · "+path.str("classification")
                        Text(verbatim:title + environmentLabel(path)).bold()
                        AdaptiveRows(rows:path.rows("transitions")) { step in
                            let edge = step.obj("edge")
                            let endpoints = [step.obj("from"),step.obj("to")]
                            let start = endpoints.first { $0.str("id") == edge.str("from") }?.str("name") ?? edge.str("from")
                            let end = endpoints.first { $0.str("id") == edge.str("to") }?.str("name") ?? edge.str("to")
                            let transition = start+" → "+end+" · "+step.str("freshness")
                            Text(verbatim:transition + environmentLabel(step)).font(.caption)
                        }
                    }
                    HStack {
                        if !impact.str("cursor").isEmpty { Button("More paths") { c.perform {
                            impact = try await c.call("impact.get",["runId":impact.str("runId"),"generation":generation,"cursor":impact.str("cursor")])
                        } } }
                        Button("End inspection") { c.perform {
                            _ = try await c.call("impact.cancel",["runId":impact.str("runId"),"generation":generation]); impact = [:]
                        } }
                    }
                }
            }
        }.onAppear { c.perform { try await load() } }
        .confirmationDialog("Remove this context source and its mapped evidence?",isPresented:$removing) {
            Button("Remove source",role:.destructive) { c.perform {
                _ = try await c.call("context.remove",["sourceId":sourceID,"version":source.int("version"),"generation":generation]); try await load()
            } }
        } message: { Text(verbatim:PanelConfirmation.removeSource.message) }
        .panelConfirmation(.removeSource,open:removing,client:c)
    }
    private func selection(_ options: [(String,String)], selection: Binding<Set<String>>) -> some View {
        VStack(alignment:.leading) {
            ForEach(Array(options.enumerated()),id:\.offset) { _,row in
                Toggle(row.1,isOn:Binding(get:{ selection.wrappedValue.contains(row.0) },set:{ enabled in
                    if enabled { selection.wrappedValue.insert(row.0) } else { selection.wrappedValue.remove(row.0) }
                }))
            }
        }
    }
}

private struct AdaptiveEventImport: View {
    let c:AdaptiveClient
    @State private var payload = ""
    @State private var preview:Record = [:]
    @State private var received = ""

    var body:some View {
        DisclosureGroup("Import a local event") {
            VStack(alignment:.leading,spacing:8) {
                if preview.isEmpty {
                    TextField("Paste the event JSON",text:$payload,axis:.vertical).lineLimit(3...10)
                    Button("Review event") {
                        do {
                            guard payload.utf8.count <= 240000, let event = try JSONSerialization.jsonObject(with:Data(payload.utf8)) as? Record else { throw BridgeError.failed }
                            preview = event; received = ""
                        } catch { c.message = "Enter an event object under 240 KB." }
                    }.disabled(payload.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                } else {
                    let event = preview.str("specversion") == "1.0" ? preview.obj("data") : preview
                    Text(verbatim:event.str("title")).font(.headline)
                    Text(verbatim:[preview.str("type"),preview.str("source"),preview.str("id"),event.str("reference")].filter { !$0.isEmpty }.joined(separator:" · "))
                    AdaptiveRows(rows:event.rows("inputs")) { input in
                        DisclosureGroup(input.str("kind")) { Text(verbatim:input.str("text")).textSelection(.enabled) }
                    }
                    Text(verbatim:"Create private work in "+c.title+" and investigate only the supplied inputs.").foregroundStyle(.secondary)
                    HStack {
                        Button("Import into this project") { c.perform {
                            let result = try await c.call("trigger.import",["event":preview])
                            received = result["duplicate"] as? Bool == true ? "This event is already in the inbox." : "Imported into the private inbox."
                            preview = [:]; payload = ""
                            try await c.model.inbox()
                        } }.buttonStyle(.borderedProminent)
                        Button("Back to event") { preview = [:] }
                    }
                }
                if !received.isEmpty { Text(verbatim:received).accessibilityAddTraits(.updatesFrequently) }
            }
        }
    }
}

private struct AdaptiveNeighborhood: View {
    let center:Record
    let nodes:[Record]
    let edges:[Record]
    let choose:(String)->Void
    private var neighbors:[Record] {
        Array(nodes.filter { n in n.str("id") != center.str("id") && edges.contains { e in
            e.str("from") == n.str("id") && e.str("to") == center.str("id") || e.str("to") == n.str("id") && e.str("from") == center.str("id")
        } }.prefix(6))
    }
    var body:some View {
        let points = neighbors
        GeometryReader { geometry in
            let size = geometry.size
            let mid = CGPoint(x:size.width/2,y:size.height/2)
            let outer = points.indices.map { index in
                let angle = (Double(index) / Double(max(1,points.count))) * Double.pi * 2
                return CGPoint(x:mid.x+CGFloat(cos(angle))*max(30,mid.x-72), y:mid.y+CGFloat(sin(angle))*max(32,mid.y-25))
            }
            ZStack {
                Canvas { context,_ in
                    for point in outer {
                        var path = Path(); path.move(to:mid); path.addLine(to:point)
                        context.stroke(path,with:.color(Color.accentColor.opacity(0.5)),lineWidth:1.5)
                    }
                }.accessibilityHidden(true)
                Text(verbatim:center.str("name")).font(.callout.bold()).lineLimit(2)
                    .frame(width:118).padding(6).background(.regularMaterial,in:RoundedRectangle(cornerRadius:8)).position(mid)
                ForEach(Array(points.enumerated()),id:\.offset) { index,n in
                    Button { choose(n.str("id")) } label:{
                        VStack(spacing:2) {
                            Text(verbatim:n.str("name")).font(.caption.bold()).lineLimit(2)
                            Text(verbatim:n.str("kind")).font(.caption2).foregroundStyle(.secondary)
                        }.frame(width:108)
                    }.position(outer[index]).accessibilityHint("Inspect mapped neighbors")
                }
            }
        }.frame(height:220).background(Color.accentColor.opacity(0.05),in:RoundedRectangle(cornerRadius:10))
    }
}
