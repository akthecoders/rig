import Foundation
import AppKit

extension RigState {
    var pendingDiscussion: Bool {
        !reply.isEmpty || (!replacement.isEmpty && replacement != suggestion.str("after"))
    }
    func checkDiscussion() throws {
        if pendingDiscussion {
            throw RequestError(code:"DRAFT_PENDING",reason:"Finish your reply or wording, or discard the unsent text before switching.")
        }
    }
    var documentID: Record { ["documentId":body.str("documentId")] }
    var discussionIDs: Record { documentID.plus(["threadId":discussion.str("threadId")]) }
    var subject: Record {
        discussionIDs.plus(["expectedRevision":body.str("revision"),"expectedThreadRevision":discussion.str("threadRevision")])
    }
    func closeDocument() {
        body = [:]; draftBody = [:]; discussion = [:]; comment = [:]; suggestion = [:]; threads = []
        reply = ""; replacement = ""; textMode = false; confirmRevision = false; commitCandidate = nil
        history = []; previous = [:]; showHistory = false
    }
    func loadDocuments() async throws {
        let listing = try await rpc("document.list",scoped:true)
        documents = try await documentPages(listing, scope:target, project:source)
    }
    func documentPages(_ first: Record, scope: Record, project: String) async throws -> [Record] {
        var page = first, rows = [Record](), cursors = Set<String>()
        while true {
            try Task.checkCancellation()
            guard let documents = page["documents"] as? [Record] else { throw BridgeError.failed }
            rows += documents
            guard let next = page["nextCursor"] else { return rows }
            guard let cursor = next as? String, !cursor.isEmpty, cursors.insert(cursor).inserted else { throw BridgeError.failed }
            page = try await rpc("document.list",scope.plus(["cursor":cursor]),project:project)
        }
    }
    func newDocument(_ data: Record) async throws {
        try await flush()
        let result = try await rpc("document.create",data.plus(["expectedRevision":"0"]),scoped:true)
        try await loadDocuments()
        try await readDocument(result.str("documentId"))
    }
    func readDocument(_ id: String) async throws {
        let result = try await rpc("document.get",["documentId":id],scoped:true)
        closeDocument()
        body = result.plus(["generation":UUID().uuidString])
        try await reloadThreads()
        let match = result.rows("drafts").filter { $0.str("sessionId") == session }
        if match.count == 1 { try await restoreDraft(match[0]) }
    }
    func restoreDraft(_ item: Record) async throws {
        if item.str("sessionId") == session && !body.isEmpty && editor.generation == body.str("generation") {
            try await leave()
        }
        if item.str("sessionId") != session {
            let id = body.str("documentId")
            try await open(work,resume:item.str("sessionId"))
            try await readDocument(id)
            if draftBody.str("draftId") == item.str("draftId") { return }
        }
        let saved = try await rpc("document.getDraft",documentID.plus(["draftId":item.str("draftId")]),scoped:true)
        draftBody = saved
        body["generation"] = UUID().uuidString
    }
    func discardDraft() async throws {
        let id = body.str("documentId")
        try await rpc("document.discardDraft",documentID.plus(["draftId":draftBody.str("draftId"),
                                                            "expectedRevision":draftBody.str("revision")]),scoped:true)
        try await readDocument(id)
    }
    var editorPayload: Record {
        var result = body.plus(["threads":threads])
        if !draftBody.isEmpty {
            for key in ["draftId","selection","title","blocks"] { result[key] = draftBody[key] }
        }
        return result
    }
    func reloadThreads() async throws {
        var list = [Record](), input = documentID
        repeat {
            let page = try await rpc("thread.list",input,scoped:true)
            list.append(contentsOf:page.rows("threads"))
            input["cursor"] = page["nextCursor"]
        } while input["cursor"] != nil && list.count < 100
        threads = list
    }
    func readThread(_ id: String) async throws {
        try checkDiscussion()
        discussion = try await rpc("thread.get",documentID.plus(["threadId":id]),scoped:true)
        reply = ""; suggestion = [:]; replacement = ""
    }
    func commitDocument() async throws {
        // A confirmation targets the exact acknowledged draft. Changes made
        // while waiting on the editor or another save require another review.
        try await leave()
        guard let candidate = commitCandidate, candidate.id == draftBody.str("draftId"),
              candidate.revision == draftBody.str("revision"), candidate.generation == body.str("generation") else {
            throw RequestError(code:"STALE_REVISION",reason:"The draft changed. Review it before saving.")
        }
        commitCandidate = nil
        try await rpc("document.save",documentID.plus(["expectedRevision":draftBody.str("baseRevision"),
            "draftId":draftBody.str("draftId"),"draftRevision":draftBody.str("revision")]),scoped:true)
        try await readDocument(body.str("documentId"))
    }
    func fetchHistory() async throws {
        try await leave()
        var rows = [Record](), input = documentID
        repeat {
            let page = try await rpc("document.history",input,scoped:true)
            rows.append(contentsOf:page.rows("history"))
            input["cursor"] = page["nextCursor"]
        } while input["cursor"] != nil && rows.count < 500
        history = rows
        previous = body
        showHistory = true
    }
    func restore() async throws {
        let id = body.str("documentId")
        let input = documentID.plus(["expectedRevision":"0","restoreRevision":previous.str("revision"),
                                     "baseRevision":body.str("revision"),"title":previous.str("title"),
                                     "blocks":previous.rows("blocks")])
        try await rpc("document.saveDraft",input,scoped:true)
        try await readDocument(id)
    }
    func reattach() async throws {
        let id = discussion.str("threadId")
        let fields = subject.plus(["anchor":comment.obj("anchor"),"confirmed":true])
        try await rpc("thread.reattach",fields,scoped:true)
        comment = [:]
        try await reloadThreads()
        body["generation"] = UUID().uuidString
        try await readThread(id)
    }
    func postComment() async throws {
        try checkDiscussion()
        let input = documentID.plus(["expectedRevision":body.str("revision"),"expectedThreadRevision":"0",
                                     "message":comment.str("message"), "anchor":comment.obj("anchor")])
        let result = try await rpc("thread.create",input,scoped:true)
        comment = [:]
        try await reloadThreads()
        body["generation"] = UUID().uuidString
        try await readThread(result.str("threadId"))
    }
    func changeThread(_ op: String) async throws {
        let id = discussion.str("threadId")
        if op != "thread.reply" { try checkDiscussion() }
        try await rpc(op,op == "thread.reply" ? subject.plus(["message":reply]) : subject,scoped:true)
        if op == "thread.reply" { reply = "" }
        try await reloadThreads()
        try await readThread(id)
    }
    func inspect(_ id: String? = nil) async throws {
        let basis = subject, prior = discussionIDs, originalSession = session
        let generation = body.str("generation"), wording = replacement
        let fallback = id == nil ? rewriteFallbackModel : nil
        func current() -> Bool {
            session == originalSession && body.str("generation") == generation && replacement == wording &&
            body.str("documentId") == prior.str("documentId") && discussion.str("threadId") == prior.str("threadId") &&
            body.str("revision") == basis.str("expectedRevision") && discussion.str("threadRevision") == basis.str("expectedThreadRevision")
        }
        let proposalID: String
        if let id { proposalID = id }
        else {
            var input = subject
            if !replacement.isEmpty { input["replacement"] = replacement }
            proposalID = try await rpc("suggestion.prepare",input,scoped:true).str("suggestionId")
        }
        // Preparing new wording replaces the pending ID without incrementing
        // the thread revision. Rebind both views before exposing a comparison.
        guard current() else { throw CancellationError() }
        let fresh = try await rpc("thread.get",prior,scoped:true)
        guard current(), fresh.str("threadRevision") == basis.str("expectedThreadRevision"),
              fresh.str("pendingSuggestionId") == proposalID else {
            throw RequestError(code:"STALE_REVISION",reason:"The discussion changed. Reopen the current suggestion.")
        }
        let inspected = try await rpc("suggestion.get",prior.plus(["suggestionId":proposalID]),scoped:true)
        guard current(), inspected.str("state") == "pending", !inspected.str("inspectionToken").isEmpty,
              inspected.str("threadRevision") == fresh.str("threadRevision"),
              inspected.str("revision") == body.str("revision") else {
            throw RequestError(code:"STALE_REVISION",reason:"The wording changed. Inspect the current suggestion again.")
        }
        discussion = fresh
        suggestion = inspected
        replacement = inspected.str("after")
        if let fallback, replacement.utf8.elementsEqual(wording.utf8) {
            discussion["rewriteFallback"] = ["model":fallback,"wording":wording]
        }
    }
    // Local presentation metadata only. A manual edit or new thread must
    // never inherit the provenance of different wording.
    var rewriteFallbackModel: String? {
        let provenance = discussion.obj("rewriteFallback")
        guard !replacement.isEmpty, provenance.str("wording").utf8.elementsEqual(replacement.utf8) else { return nil }
        return provenance["model"] as? String
    }
    func draftWithAI() async throws {
        try checkDiscussion()
        let savedSubject = subject
        let destination = voice.chatDestination
        let scope = [context, profileID, source, work.str("workItemId"), work.str("taskId"), session, body.str("generation")]
        let passage = discussion.obj("anchor").str("quote")
        let review = discussion.rows("messages").map { $0.str("message") }.joined(separator:"\n")
        guard voice.canRewrite, let modelRevision = voice.revision,
              discussion.str("status") == "open", discussion.str("attachment") == "attached",
              !passage.isEmpty else { return }
        guard discussion.str("pendingSuggestionId").isEmpty, suggestion.isEmpty else {
            throw RequestError(code:"DRAFT_PENDING",reason:"Inspect the pending suggestion before requesting another draft.")
        }
        guard discussion["nextCursor"] == nil else {
            throw RequestError(code:"VOICE_INPUT",reason:"Only part of the discussion is visible. Enter your wording manually.")
        }
        guard passage.utf16.count <= 3000, !review.isEmpty, review.utf16.count <= 1000 else {
            throw RequestError(code:"VOICE_INPUT",reason:"This passage or discussion is too long for AI drafting. Enter your wording manually.")
        }
        if !destination.isEmpty {
            let prompt = NSAlert()
            prompt.messageText = "Send this passage and discussion to Chat?"
            prompt.informativeText = "Review the destination and full text. A listed fallback may receive the same request if the primary is unavailable."
            let scroll = NSTextView.scrollableTextView()
            guard let content = scroll.documentView as? NSTextView else { throw BridgeError.failed }
            scroll.frame = NSRect(x:0,y:0,width:430,height:225)
            scroll.hasVerticalScroller = true
            scroll.hasHorizontalScroller = false
            scroll.borderType = .bezelBorder
            content.isRichText = false
            content.importsGraphics = false
            content.isEditable = false
            content.isSelectable = true
            content.isHorizontallyResizable = false
            content.textContainer?.widthTracksTextView = true
            content.isAutomaticLinkDetectionEnabled = false
            content.isAutomaticDataDetectionEnabled = false
            content.textContainerInset = NSSize(width:8,height:8)
            content.font = .systemFont(ofSize:NSFont.systemFontSize)
            content.setAccessibilityLabel("Chat destination, selected passage and discussion")
            content.string = "Chat\n\(destination)\n\nPassage\n\(passage)\n\nDiscussion\n\(review)"
            content.scrollRangeToVisible(NSRange(location:0,length:0))
            prompt.accessoryView = scroll
            prompt.addButton(withTitle: "Cancel")
            prompt.addButton(withTitle: "Request draft")
            guard prompt.runModal() == .alertSecondButtonReturn else { return }
        }
        let generation = voice.generation
        let stale = RequestError(code:"STALE_REVISION",reason:"The passage, discussion or destination changed. Review the current inputs.")
        func matches(_ thread: Record) -> Bool {
            thread.str("threadId") == savedSubject.str("threadId") &&
            thread.str("threadRevision") == savedSubject.str("expectedThreadRevision") &&
            thread.str("status") == "open" && thread.str("attachment") == "attached" &&
            thread.str("pendingSuggestionId").isEmpty && thread["nextCursor"] == nil &&
            thread.obj("anchor").str("quote").utf8.elementsEqual(passage.utf8) &&
            thread.rows("messages").map { $0.str("message") }.joined(separator:"\n").utf8.elementsEqual(review.utf8)
        }
        func current() throws {
            try Task.checkCancellation()
            guard generation == voice.generation, guide.foreground,
                  scope == [context, profileID, source, work.str("workItemId"), work.str("taskId"), session, body.str("generation")],
                  voice.revision == modelRevision, voice.canRewrite, voice.chatDestination == destination,
                  body.str("documentId") == savedSubject.str("documentId"), body.str("revision") == savedSubject.str("expectedRevision"),
                  !pendingDiscussion, suggestion.isEmpty, matches(discussion) else { throw stale }
        }
        func validate() async throws {
            try current()
            let doc = try await rpc("document.get",documentID,scoped:true)
            try current()
            let thread = try await rpc("thread.get",discussionIDs,scoped:true)
            try current()
            guard doc.str("documentId") == savedSubject.str("documentId"), doc.str("revision") == savedSubject.str("expectedRevision"),
                  doc["sourcesCurrent"] as? Bool != false, matches(thread) else { throw stale }
        }
        try await validate()
        let payload: Record = ["passage":passage,"review":review]
        let data = try await reviewedSourcePayload(route:"rewrite", revision:modelRevision,
                                                   selection:savedSubject.plus(["kind":"thread"]), request:payload)
        try current()
        let result: (text: String, fallbackModel: String?)
        do {
            result = try await NativeVoice.textReply("rewrite", data, revision:modelRevision)
        } catch {
            await voice.check()
            throw error
        }
        try await validate()
        let draft = result.text
        let trimmed = draft.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != passage.trimmingCharacters(in:.whitespacesAndNewlines),
              draft.utf16.count <= 1500, !draft.contains(where:\.isNewline) else {
            throw RequestError(code:"VOICE_OUTPUT",reason:"The model returned no usable single-line replacement. Enter your wording manually.")
        }
        replacement = draft
        discussion["rewriteFallback"] = result.fallbackModel.map { ["model":$0,"wording":draft] }
    }
    func decide(_ accept: Bool) async throws {
        try await leave()
        let id = discussion.str("threadId")
        let input = subject.plus(["suggestionId":suggestion.str("suggestionId"),
                                  "expectedSuggestionRevision":suggestion.str("suggestionRevision"),
                                  "inspectionToken":suggestion.str("inspectionToken"),
                                  "proposalDigest":suggestion.str("proposalDigest"),
                                  "decision":accept ? "accept" : "reject"])
        suggestion = [:]; replacement = ""
        try await rpc("suggestion.decide",input,scoped:true)
        try await readDocument(body.str("documentId"))
        try await readThread(id)
    }
    func editorIntent(_ op: String, _ fields: Record, _ acknowledge: @escaping ([String]?)->Void) {
        guard !busy, !body.isEmpty, fields.str("generation") == body.str("generation"),
              fields.str("documentId") == body.str("documentId") else { acknowledge(nil); return }
        if op == "editor.comment" { notice = ""; comment = fields; acknowledge([]); return }
        if op == "editor.thread" { run { try await self.readThread(fields.str("threadId")) }; return }
        guard op == "editor.draft" || op == "editor.commit" else { acknowledge(nil); return }
        commitCandidate = nil
        confirmRevision = false
        let base = draftBody.str("baseRevision",body.str("revision"))
        var request = documentID.plus(["title":fields.str("title"),"blocks":fields.rows("blocks"),
                                       "baseRevision":base,"expectedRevision":draftBody.str("revision","0")])
        request["draftId"] = draftBody["draftId"]
        request["selection"] = fields["selection"]
        run {
            do {
                let draft = try await self.rpc("document.saveDraft",request,scoped:true)
                guard self.body.str("generation") == fields.str("generation") else { acknowledge(nil); return }
                var admitted = draft
                if admitted["blocks"] == nil {
                    // A recovered receipt deliberately has no content or ID map.
                    admitted = try await self.rpc("document.getDraft", self.documentID.plus(["draftId":draft.str("draftId")]), scoped:true)
                    guard admitted.str("revision") == draft.str("revision") else {
                        throw RequestError(code:"STALE_REVISION",reason:"A newer draft exists. Compare it before saving.")
                    }
                }
                let ids = admitted.rows("blocks").map { $0.str("id") }
                guard ids.count == fields.rows("blocks").count, !ids.contains("") else { throw BridgeError.failed }
                self.draftBody = request.plus(admitted)
                if let selection = request["selection"] as? Record, let index = selection["blockIndex"] as? Int, ids.indices.contains(index) {
                    self.draftBody["selection"] = ["blockId":ids[index],"from":selection.int("from"),"to":selection.int("to")]
                }
                acknowledge(ids)
                if op == "editor.commit" {
                    self.commitCandidate = (admitted.str("draftId"),admitted.str("revision"),fields.str("generation"))
                    self.confirmRevision = true
                }
            } catch { acknowledge(nil); throw error }
        }
    }
}
