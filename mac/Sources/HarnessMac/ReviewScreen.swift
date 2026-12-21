import SwiftUI

struct ReviewScreen: View {
    @Bindable var m: RigState
    @State private var discard = false
    @State private var zoom = 100
    @State private var focusComments = 0
    var body: some View {
        VStack(spacing:0) {
            HStack {
                Button("Workspace",systemImage:"chevron.left") {
                    m.run { try await m.leave(); m.closeDocument();try await m.loadDocuments() }
                }.keyboardShortcut("[")
                Text(m.body.str("title")).lineLimit(1).fontWeight(.semibold).accessibilityAddTraits(.isHeader)
                Spacer()
                if !m.draftBody.isEmpty {
                    Text("Draft · base \(m.draftBody.str("baseRevision"))").foregroundStyle(.secondary)
                    Button("Discard draft"){discard = true}
                } else if !m.body.rows("drafts").isEmpty {
                    Menu("Recover draft") {
                        ForEach(Array(m.body.rows("drafts").enumerated()),id:\.offset) { _, item in
                            Button("Draft \(item.str("draftId").prefix(6)) · base \(item.str("baseRevision"))"){
                                m.run {try await m.restoreDraft(item)}
                            }
                        }
                    }
                }
                Button("History") { m.run { try await m.fetchHistory() } }
                if !m.textMode {
                    Button("Focus editor",systemImage:"pencil.and.outline"){m.editor.focusBody()}
                        .labelStyle(.iconOnly).keyboardShortcut("1",modifiers:[.command,.option])
                        .help("Focus editor")
                    Menu {
                        Button("Zoom in") { zoom += 25 }.keyboardShortcut("+").disabled(zoom >= 200)
                        Button("Zoom out") { zoom -= 25 }.keyboardShortcut("-").disabled(zoom <= 75)
                        Button("Actual size") { zoom = 100 }.keyboardShortcut("0")
                    } label: {
                        Label("\(zoom)%", systemImage:"plus.magnifyingglass")
                    }.fixedSize().accessibilityLabel("Document zoom").accessibilityValue("\(zoom) percent")
                        .help("Zoom the document and simulator. Threads keep their current text size.")
                }
                Button(m.textMode ? "Editor" : "Text view"){
                    m.run {try await m.leave();m.textMode.toggle()}
                }
                Button("Threads \(m.threads.count)",systemImage:"text.bubble"){
                    if m.editor.leaveFocus() { focusComments += 1 }
                }.keyboardShortcut("2",modifiers:[.command,.option]).buttonStyle(.borderedProminent)
                    .help("Focus a discussion (⌥⌘2), then press Space to open it.")
            }.padding(12)
            Divider()
            HSplitView {
                if m.textMode {
                    ScrollView {
                        VStack(alignment:.leading,spacing:14) {
                            Text(m.body.str("title")).font(.largeTitle.bold())
                            Text("Saved revision \(m.body.str("revision"))").foregroundStyle(.secondary)
                            let summaries = m.body["summaries"] as? [String] ?? []
                            ForEach(summaries.indices,id:\.self){ Text(summaries[$0]) }
                        }.padding(24).textSelection(.enabled)
                    }.frame(minWidth:330).voiceControl(.savedDocument,basis:[m.body.str("documentId"),m.body.str("generation")])
                } else {
                    DocumentEditor(payload:m.editorPayload,link:m.editor,pageZoom:CGFloat(zoom)/100,acceptsRender:{ id,generation in
                        !m.textMode && m.body.str("documentId") == id && m.body.str("generation") == generation
                    },onMessage:m.editorIntent)
                        .frame(minWidth:330).voiceControl(.documentEditor,basis:[m.body.str("documentId"),m.body.str("generation")])
                        .overlay {
                            if m.editor.failedGeneration == m.body.str("generation") {
                                VStack(spacing:10) {
                                    Text("The document editor could not display this revision.")
                                    Button("Reload editor") { m.editor.retryRender() }
                                }
                            }
                        }
                }
                DiscussionPanel(m:m,focusRequest:focusComments).frame(minWidth:270,idealWidth:320,maxWidth:420)
            }
        }
        .confirmationDialog("Save this private revision?",isPresented:$m.confirmRevision) {
            Button("Save revision") { m.run { try await m.commitDocument() } }
            Button("Keep as draft",role:.cancel){}
        }
        .sheet(isPresented:$m.showHistory,onDismiss:{ if !m.textMode { m.editor.focusBody() } }){ HistoryScreen(m:m) }
        .confirmationDialog("Discard this private draft?",isPresented:$discard) {
            Button("Discard",role:.destructive){m.run {try await m.discardDraft()}}
            Button("Keep editing",role:.cancel){}
        }
        .sheet(isPresented:Binding(get:{!m.comment.isEmpty},set:{if !$0 {m.comment = [:]}})){
            VStack(alignment:.leading,spacing:15) {
                Text("Add a private comment?").font(.title2.bold()).accessibilityAddTraits(.isHeader)
                if !m.notice.isEmpty { Text(m.notice).foregroundStyle(.orange) }
                ScrollView {
                    Text(m.comment.obj("anchor").str("quote","Whole document")).foregroundStyle(.secondary)
                    Text(m.comment.str("message")).padding()
                }
                HStack {
                    Button("Cancel",role:.cancel){m.comment = [:]}
                    if m.discussion.str("attachment") == "detached",m.comment.obj("anchor")["quote"] != nil {
                        Button("Reattach selected thread"){m.run {try await m.reattach()}}
                    }
                    Button("Post comment"){m.run {try await m.postComment()}}.buttonStyle(.borderedProminent)
                }
            }.padding(24).frame(width:440,height:320).disabled(m.busy).interactiveDismissDisabled(m.busy)
        }
    }
}

private enum DiscussionFocus: Hashable {
    case filter, thread(String), reply, inspect, wording, comparison
}

private extension View {
    // The default Mac tab loop can omit buttons. Make the two read-only
    // review actions keyboard destinations, even with Keyboard Navigation off.
    func reviewAction(_ target: DiscussionFocus, focus: FocusState<DiscussionFocus?>.Binding,
                      activate: @escaping () -> Void) -> some View {
        focusable(true,interactions:.edit)
            .focused(focus,equals:target)
            .keyboardActivation(focused:focus.wrappedValue == target,action:activate)
    }
}

private struct DiscussionPanel: View {
    @Bindable var m: RigState
    var focusRequest: Int
    @FocusState private var focus: DiscussionFocus?
    @AccessibilityFocusState private var reading: DiscussionFocus?
    @Environment(\.voiceScreen) private var voiceScreen
    @State private var resolved = false
    var body: some View {
        let discussion = m.threads.filter { $0.str("status") == (resolved ? "resolved" : "open") }
        ScrollViewReader { proxy in
            ScrollView {
                content(discussion)
            }
            .onChange(of: focus) { _, next in
                let role: String?
                switch next {
                case .filter: role = "threadList"
                case .thread, .inspect: role = "thread"
                case .reply: role = "reply"
                case .wording: role = "wording"
                case .comparison: role = "comparison"
                case nil: role = nil
                }
                voiceScreen?.remember(role, model: m)
            }
            .onChange(of:focusRequest) { _,_ in
                let target: DiscussionFocus
                if m.pendingDiscussion {
                    target = m.reply.isEmpty ? .wording : .reply
                } else if let row = discussion.first(where:{ $0.str("threadId") == m.discussion.str("threadId") }) ?? discussion.first {
                    target = .thread(row.str("threadId"))
                } else { target = .filter }
                focus = target
                reading = target
                proxy.scrollTo(target)
            }
            .task(id:[m.body.str("generation"),m.discussion.str("threadId"),m.discussion.str("status"),m.suggestion.str("suggestionId")]) {
                let id = m.discussion.str("threadId")
                guard !id.isEmpty else { return }
                resolved = m.discussion.str("status") == "resolved"
                // A spoken destination can arrive before this panel mounts. Let
                // SwiftUI insert its filtered rows before scrolling to the result.
                await Task.yield()
                guard !Task.isCancelled, m.discussion.str("threadId") == id else { return }
                let destination:DiscussionFocus = m.suggestion.isEmpty ? .thread(id) : .comparison
                proxy.scrollTo(destination,anchor:.top)
            }
        }
    }

    private func content(_ discussion:[Record]) -> some View {
        VStack(alignment:.leading,spacing:14) {
            HStack {
                Text("Comments").font(.title3.bold()).accessibilityAddTraits(.isHeader).voiceControl(.threads)
                Spacer()
                Button("Refresh",systemImage:"arrow.clockwise") {
                    m.run { try await m.leave();try await m.readDocument(m.body.str("documentId")) }
                }.labelStyle(.iconOnly)
            }
            Picker("Show",selection:$resolved){
                Text("Open").tag(false);Text("Resolved").tag(true)
            }.labelsHidden().pickerStyle(.segmented).accessibilityLabel("Filter comments")
                .focusable(true,interactions:.edit)
                .focused($focus,equals:.filter).accessibilityFocused($reading,equals:.filter)
                .navigationFocusRing(focus == .filter)
                .onKeyPress(keys:[.leftArrow,.rightArrow]) { key in
                    guard key.modifiers.intersection([.command,.option,.control,.shift]).isEmpty,
                          !m.pendingDiscussion else { return .ignored }
                    resolved = key.key == .rightArrow
                    return .handled
                }
                .id(DiscussionFocus.filter).disabled(m.pendingDiscussion)
            if discussion.isEmpty { Text("No comments in this view.").foregroundStyle(.secondary) }
            ForEach(discussion.map { ($0.str("threadId"),$0) },id:\.0) { id, thread in
                let selected = m.discussion.str("threadId") == id
                let open = {
                    guard !m.pendingDiscussion else { return }
                    m.run { try await m.readThread(id) }
                }
                VStack(alignment:.leading,spacing:10){
                    Button(action:open) {
                        Text(thread.obj("anchor").str("quote","Document comment"))
                            .lineLimit(selected ? nil : 2).frame(maxWidth:.infinity,alignment:.leading)
                            .padding(.vertical,5).padding(.horizontal,8)
                            .overlay(alignment:.leading){Rectangle().fill(.orange).frame(width:3)}
                    }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
                        .reviewAction(.thread(id),focus:$focus,activate:open)
                        .accessibilityFocused($reading,equals:.thread(id))
                        .id(DiscussionFocus.thread(id)).disabled(m.pendingDiscussion)
                    if selected {
                        let basis = [m.body.str("documentId"),m.body.str("generation"),id,m.discussion.str("threadRevision")]
                        VStack(alignment:.leading,spacing:10) { DiscussionDetail(m:m,focus:$focus,threadBasis:basis) }
                            .voiceControl(.threadDetail,basis:basis)
                    }
                }.padding(12).background(.background,in:RoundedRectangle(cornerRadius:12))
                    .overlay(RoundedRectangle(cornerRadius:12).stroke(selected ? Color.rig : Color.secondary.opacity(0.15)))
            }
        }.padding(14)
    }
}

private struct DiscussionDetail: View {
    @Bindable var m: RigState
    var focus: FocusState<DiscussionFocus?>.Binding
    let threadBasis:[String]
    @AccessibilityFocusState private var readingSuggestion: Bool

    private var pendingID: String? {
        guard m.discussion.str("attachment") == "attached", !m.discussion.obj("anchor").str("quote").isEmpty,
              m.suggestion.isEmpty, let id = m.discussion["pendingSuggestionId"] as? String, !id.isEmpty else { return nil }
        return id
    }

    // Handle navigation at these two fields only. AppKit normally inserts
    // a literal tab for Option-Tab in a multiline text field.
    private func tab(_ key:KeyPress, from field:DiscussionFocus) -> KeyPress.Result {
        guard key.modifiers.intersection([.command,.control]).isEmpty else { return .ignored }
        let backwards = key.modifiers.contains(.shift) || key.key.character == "\u{19}"
        let window = m.editor.view?.window ?? NSApp.keyWindow
        if let editor = window?.firstResponder as? NSTextView, editor.hasMarkedText() { return .ignored }
        if pendingID != nil && !m.pendingDiscussion && (backwards ? field == .wording : field == .reply) {
            focus.wrappedValue = .inspect
            return .handled
        }
        guard key.modifiers.contains(.option), let window else { return .ignored }
        if backwards { window.selectPreviousKeyView(nil) } else { window.selectNextKeyView(nil) }
        return .handled
    }

    var body: some View {
        let thread = m.discussion
        let open = thread.str("status") == "open"
        let messages = thread.rows("messages")
        Text("Private · version \(thread.str("threadRevision"))").font(.caption).foregroundStyle(.secondary)
        ForEach(messages.indices,id:\.self) { i in
            Text(messages[i].str("message")).textSelection(.enabled)
            Divider()
        }
        if open {
            TextField("Reply to thread",text:$m.reply,axis:.vertical)
                .focused(focus,equals:.reply).id(DiscussionFocus.reply)
                .onKeyPress(keys:[.tab, KeyEquivalent("\u{19}")]) { tab($0,from:.reply) }
            Button("Post reply"){m.run { try await m.changeThread("thread.reply") }}
                .disabled(m.reply.isEmpty || (!m.replacement.isEmpty && m.replacement != m.suggestion.str("after")))
            if m.pendingDiscussion {
                Button("Discard unsent text",role:.destructive) {
                    m.reply = ""; m.replacement = m.suggestion.str("after"); focus.wrappedValue = .reply
                }
            }
            if thread.str("attachment") == "detached" {
                Text("Select the new passage and open a comment to reattach this thread.").foregroundStyle(.orange)
            } else if !thread.obj("anchor").str("quote").isEmpty {
                if let id = pendingID {
                    let inspect = {
                        guard !m.pendingDiscussion, id == pendingID else { return }
                        m.run { try await m.inspect(id) }
                    }
                    Button("Inspect suggestion",action:inspect)
                        .keyboardShortcut("3",modifiers:[.command,.option])
                        .reviewAction(.inspect,focus:focus,activate:inspect)
                        .help("Inspect the pending suggestion (⌥⌘3)")
                        .disabled(m.pendingDiscussion)
                }
                TextField("Your proposed wording",text:$m.replacement,axis:.vertical)
                    .lineLimit(2...10).focused(focus,equals:.wording).id(DiscussionFocus.wording)
                    .onKeyPress(keys:[.tab, KeyEquivalent("\u{19}")]) { tab($0,from:.wording) }
                    .onChange(of:m.replacement) { _,_ in
                        if m.discussion["rewriteFallback"] != nil && m.rewriteFallbackModel == nil {
                            m.discussion["rewriteFallback"] = nil
                        }
                    }
                if let fallback = m.rewriteFallbackModel {
                    Text(verbatim:"Chat fallback · " + fallback).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                }
                let labExample = m.relayTask && m.isFeature && m.body.rows("blocks").contains { $0.str("type") == "retry" }
                if m.body["sourcesCurrent"] as? Bool == false {
                    Text("Reopen the original session and check the document sources before sending.").font(.caption)
                } else if m.voice.canRewrite {
                    Button("Draft with AI",systemImage:"sparkles") {
                        m.run { try await m.draftWithAI(); focus.wrappedValue = .wording }
                    }.help(!m.voice.chatDestination.isEmpty ? "Send the saved passage and discussion to \(m.voice.chatDestination) for a draft" :
                             "Draft wording on this device from the saved passage and discussion")
                        .disabled(m.pendingDiscussion || !m.suggestion.isEmpty || pendingID != nil || thread["nextCursor"] != nil)
                    if thread["nextCursor"] != nil {
                        Text("Only part of the discussion is visible. Enter your wording manually.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
                Button(labExample && m.replacement.isEmpty ? "Lab retry suggestion" : "Preview wording",systemImage:"text.quote") {
                    m.run { try await m.inspect() }
                }.disabled(!m.reply.isEmpty || (!labExample && m.replacement.isEmpty))
                if !m.suggestion.isEmpty {
                    Text(m.suggestion.str("rationale")).font(.caption).accessibilityAddTraits(.isHeader)
                        .accessibilityFocused($readingSuggestion).id(DiscussionFocus.comparison)
                        .onAppear {
                            // Scroll and announce the result without queuing a
                            // keyboard focus change over a return to WebKit.
                            if !m.editor.hasFocus { readingSuggestion = true }
                        }
                    VStack(alignment:.leading,spacing:10) {
                        Text(m.suggestion.str("before")).strikethrough().foregroundStyle(.red)
                            .accessibilityLabel("Original wording, " + m.suggestion.str("before"))
                        Text(m.suggestion.str("after")).foregroundStyle(.green)
                            .accessibilityLabel("Suggested wording, " + m.suggestion.str("after"))
                    }.voiceControl(.suggestionDiff,basis:threadBasis + [m.suggestion.str("suggestionId"),m.suggestion.str("suggestionRevision")])
                    HStack {
                        Button("Reject"){m.run { try await m.decide(false) }}
                        Button("Accept edit"){m.run { try await m.decide(true) }}.buttonStyle(.borderedProminent)
                            .disabled(!m.draftBody.isEmpty)
                    }.disabled(m.suggestion["inspectionToken"] == nil || m.suggestion.str("after") != m.replacement || !m.reply.isEmpty)
                }
            }
        }
        Button(open ? "Resolve":"Reopen") {
            m.run { try await m.changeThread(open ? "thread.resolve":"thread.reopen") }
        }.disabled(m.pendingDiscussion)
    }
}

struct HistoryScreen: View {
    @Bindable var m: RigState
    var body: some View {
        VStack(alignment:.leading,spacing:14) {
            Text("Revision history").font(.title2.bold())
            HStack {
                List(m.history.indices,id:\.self) { i in
                    let item = m.history[i]
                    Button("Revision \(item.str("revision"))"){
                        m.run {
                            m.previous = try await m.rpc("document.get",m.documentID.plus(["revision":item.str("revision")]),scoped:true)
                        }
                    }.buttonStyle(.plain)
                }.frame(width:135)
                ScrollView {
                    VStack(alignment:.leading,spacing:10) {
                        Text(m.previous.str("title")).font(.headline)
                        Text("Revision \(m.previous.str("revision")) · \(m.previous.str("savedAt"))").foregroundStyle(.secondary)
                        let lines = m.previous["summaries"] as? [String] ?? []
                        ForEach(lines.indices,id:\.self){Text(lines[$0])}
                    }.frame(maxWidth:.infinity,alignment:.leading).textSelection(.enabled)
                }
            }
            HStack {
                Button("Close",role:.cancel){m.showHistory = false}
                Spacer()
                if !m.draftBody.isEmpty { Text("Save or discard your active draft first.").foregroundStyle(.secondary) }
                Button("Restore as draft") {
                    m.showHistory = false
                    m.run { try await m.restore() }
                }.disabled(!m.draftBody.isEmpty || m.previous.str("revision") == m.body.str("revision") || m.busy)
            }
        }.padding(20).frame(width:685,height:500)
    }
}
