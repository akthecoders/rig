import SwiftUI

// A display-only copy for one foreground reply. No provider request,
// approval, repair key or save operation can be carried into the editor.
struct VoiceCodeProposal {
    enum Source: String {
        case local, primary, fallback

        var label: String {
            switch self {
            case .local: "On-device Code"
            case .primary: "Connected Code"
            case .fallback: "Connected Code fallback"
            }
        }
    }

    struct Edit {
        let fileID, text: String
        var fields: Record { ["fileId":fileID,"text":text] }
    }

    let source: Source
    let basis, previewDigest, instruction: String
    let fileIDs: [String]
    let edits: [Edit]
    private let scope: [String]
    private let stream: String
    private let deadline = ContinuousClock.now + .seconds(300)
    private var editor: Editor?

    private struct Editor: Equatable {
        let selected: String
        let revision: [String]
        let selection: NSRange
        let diff: Bool

        @MainActor init(_ files: SourceFileState) {
            selected = files.selected
            revision = files.file?.entry.voiceBasis ?? []
            selection = files.selection
            diff = files.diff != nil
        }
    }

    @MainActor private static func location(_ m: RigState, project: Record) -> [String] {
        [m.profileID,m.context,m.source,m.activeProject,m.work.str("workItemId"),m.work.str("taskId"),
         m.session,m.taskRevision,project.str("id"),project.str("grantRevision"),
         project.str("localRevision"),project.str("checkoutGeneration")]
    }

    static func payload(_ value: Record, taskRevision:String, connected:Bool, fallbackAllowed:Bool)
        -> (Source, String, [String], [Edit])? {
        func digest(_ key: String) -> Bool {
            let bytes = value.str(key).utf8
            return bytes.count == 64 && bytes.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
        }
        let selection = value.obj("selection"), rawEdits = value.rows("edits")
        let request = selection.str("instruction")
        guard !taskRevision.isEmpty, taskRevision == selection.str("expectedTaskRevision"),
              Set(value.keys) == ["version","source","basis","previewDigest","selection","edits"],
              value.int("version") == 1, digest("basis"), digest("previewDigest"),
              let source = Source(rawValue:value.str("source")),
              connected == (source != .local), source != .fallback || fallbackAllowed,
              Set(selection.keys) == ["fileIds","instruction","expectedTaskRevision"],
              !request.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty, request.utf16.count <= 400,
              let ids = selection["fileIds"] as? [String], (1...6).contains(ids.count),
              Set(ids).count == ids.count, ids.allSatisfy({ UUID(uuidString:$0)?.uuidString.lowercased() == $0 }),
              rawEdits.map({ $0.str("fileId") }) == ids,
              rawEdits.allSatisfy({ Set($0.keys) == ["fileId","text"] && $0["text"] is String }),
              rawEdits.reduce(0,{ $0 + $1.str("text").utf16.count }) <= 24_000 else { return nil }
        return (source,request,ids,rawEdits.map { Edit(fileID:$0.str("fileId"),text:$0.str("text")) })
    }

    @MainActor init?(_ value: Record, model: RigState, connected: Bool, route: WorkChatRoute?) {
        guard let project = privatePresentationProject(model.projects,id:model.source),
              model.selected, !model.profileID.isEmpty, !model.context.isEmpty, connected == (route != nil),
              let parsed = Self.payload(value,taskRevision:model.taskRevision,connected:connected,
                                         fallbackAllowed:route?.fallback != nil) else { return nil }
        (source,instruction,fileIDs,edits) = parsed
        basis = value.str("basis")
        previewDigest = value.str("previewDigest")
        scope = Self.location(model,project:project)
        stream = model.workVoiceStream
    }

    @MainActor func sameReply(_ m: RigState) -> Bool {
        guard let project = privatePresentationProject(m.projects,id:m.source) else { return false }
        return stream == m.workVoiceStream && ContinuousClock.now < deadline &&
            scope == Self.location(m,project:project) && m.taskTab == "files" && m.body.isEmpty
    }

    @MainActor func ready(_ m: RigState) -> Bool {
        sameReply(m) && current(m)
    }

    @MainActor func boundToEditor(_ m: RigState) -> Self {
        var proposal = self
        proposal.editor = Editor(m.sourceFiles)
        return proposal
    }

    @MainActor func current(_ m: RigState, verified: Record? = nil) -> Bool {
        guard let project = privatePresentationProject(m.projects,id:m.source),
              m.capabilities.contains("delivery.v1"), m.selected, m.taskTab == "files",
              m.activeProject.isEmpty || m.activeProject == m.source, m.body.isEmpty, !m.pendingDiscussion,
              !m.sourceFiles.hasPendingChanges, !m.sourceFiles.checking, m.sourceFiles.newer == nil,
              editor == nil || editor == Editor(m.sourceFiles),
              scope == Self.location(m,project:project) else { return false }
        guard let verified else { return true }
        return privatePresentationProject([verified],id:m.source) != nil && scope == Self.location(m,project:verified)
    }
}

struct VoiceCodeEditor: View {
    let client: AdaptiveClient
    let proposal: VoiceCodeProposal
    let close: () -> Void

    var body: some View {
        VStack(alignment:.leading,spacing:12) {
            Text("Work by voice · \(client.title)").font(.title3.bold())
            if client.current, !client.invalid {
                Text("Voice has ended. This editor works locally. Review the combined diff before saving private drafts.")
                if client.busy { ProgressView().controlSize(.small) }
                if !client.message.isEmpty {
                    Text(verbatim:client.message).foregroundStyle(.orange).accessibilityAddTraits(.updatesFrequently)
                }
                ScrollView {
                    AdaptiveCoordinatedChangeView(c:client, availableFiles:[], close:close, didSave:{
                        if proposal.current(client.model) { try await client.model.sourceFiles.load(client.model) }
                    }, voiceProposal:proposal)
                }.disabled(client.busy)
            } else {
                Text("Return to the current task to review a new proposal.")
                Button("Close",action:close)
            }
        }.padding(22).frame(minWidth:610,idealWidth:770,minHeight:465,idealHeight:630)
            .privacySensitive().interactiveDismissDisabled().onDisappear { client.close() }
    }
}
