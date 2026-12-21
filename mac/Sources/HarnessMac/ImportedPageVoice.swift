import SwiftUI

// These are complete commands. Never pass a transcript, page text, an ID,
// or a procedure name to Chat, the command dispatcher or speech synthesis.
enum ImportedPageCommand: Equatable {
    case location, nextStep, highlight, stopReplay

    init?(_ transcript: String) {
        let words = transcript.lowercased().split(whereSeparator:\.isWhitespace).joined(separator:" ")
            .trimmingCharacters(in:CharacterSet(charactersIn:".?!"))
        switch words {
        case "where am i", "describe this page": self = .location
        case "what is next", "what's next", "what’s next", "describe this step": self = .nextStep
        case "highlight this step", "highlight the current step": self = .highlight
        case "stop replay", "stop the replay": self = .stopReplay
        default: return nil
        }
    }
}

enum ImportedPageAnswer {
    case location(Int, Int, Int)
    case step(Int, Int, WebGuideImportedPage.Target.Role, WebGuideLessonReview.State)
    case noReplay

    var text: String {
        switch self {
        case let .location(page, count, targets):
            return "Saved page \(page) of \(count). \(targets) highlight targets. Links stay offline."
        case .noReplay:
            return "Select a procedure and review replay before asking about a step."
        case let .step(index, count, role, match):
            let prefix = "Step \(index) of \(count). \(role.rawValue.capitalized). "
            switch match {
            case .exact: return prefix + "One matching target. You can ask to highlight this step."
            case .missingPage: return prefix + "Import the page for this step first."
            case .ambiguous: return prefix + "More than one possible match. Choose a distinct revision."
            case .replacement: return prefix + "The target changed. Inspect the possible replacement manually."
            case .missing: return prefix + "The target is missing. Review the page manually."
            }
        }
    }
}

struct ImportedPageVoice: View {
    let voice: NativeVoice
    let replaying: Bool
    let current: () -> Bool
    let respond: (ImportedPageCommand) async -> ImportedPageAnswer?
    let close: () -> Void
    @State private var token = UUID()
    @State private var checking = true
    @State private var speak = false
    @State private var message = ""

    private struct Route: Equatable {
        let revision, input: String
        let output: String?

        @MainActor init?(_ voice: NativeVoice) {
            guard let revision = voice.revision, voice.transcribeLocal,
                  let destination = voice.transcriptionDestination else { return nil }
            self.revision = revision
            input = destination
            output = voice.speakLocal ? voice.playbackDestination : nil
        }
    }

    var body: some View {
        VStack(alignment:.leading,spacing:6) {
            HStack {
                Label("Local voice",systemImage:"mic").font(.headline)
                if checking { ProgressView().controlSize(.small) }
                else if !voice.idle { Text(voice.phase) }
                Spacer()
                if voice.recording {
                    Button("Finish request") { if current() { voice.finish() } else { close() } }
                        .accessibilityIdentifier("rig.imported.voice.finish")
                }
                Button(checking || !voice.idle ? "Stop and discard" : "Close voice") {
                    cancel()
                    close()
                }.accessibilityIdentifier("rig.imported.voice.stop")
            }
            if let route = Route(voice) {
                Text("One recording on this Mac · \(route.input). Record up to 29 seconds. Only the listed commands can act. Page text stays in this view.")
                Text(replaying ? "Say “Where am I?”, “What is next?”, “Highlight this step” or “Stop replay”." :
                    "Say “Where am I?” for the page position and target count. Start replay manually to review steps.")
                HStack {
                    Button("Record once") { begin(route) }
                        .disabled(checking || !voice.idle).accessibilityIdentifier("rig.imported.voice.record")
                    if let output = route.output {
                        Toggle("Speak counts and step guidance · \(output)",isOn:$speak)
                            .disabled(checking || !voice.idle)
                    }
                }
            } else if !checking {
                Text("Select on-device transcription in Settings, then reopen local voice.")
            }
            if !message.isEmpty { Text(message).accessibilityAddTraits(.updatesFrequently) }
            if !voice.issue.isEmpty { Text(voice.issue).foregroundStyle(.orange) }
        }
        .font(.callout)
        .task {
            let id = token
            await voice.check()
            if id == token, current() { checking = false }
        }
        .onDisappear { cancel() }
    }

    private func cancel() {
        token = UUID()
        voice.cancel()
    }

    private func begin(_ route: Route) {
        guard !checking, voice.idle, current(), route == Route(voice) else { return }
        let id = UUID()
        token = id
        checking = true
        message = ""
        let readAloud = speak && route.output != nil
        Task { @MainActor in
            let owner = voice.generation
            await voice.check()
            guard token == id, current() else { return }
            checking = false
            guard voice.generation == owner, route == Route(voice), voice.idle else { close(); return }
            voice.begin { transcript in
                guard token == id, current(), route == Route(voice) else { return }
                guard let command = ImportedPageCommand(transcript) else {
                    message = "Use one of the listed commands."
                    return
                }
                let recording = voice.generation
                checking = true
                Task { @MainActor in
                    await voice.check()
                    guard token == id, current() else { return }
                    guard voice.generation == recording, voice.idle, route == Route(voice) else { close(); return }
                    let answer = await respond(command)
                    guard token == id, current() else { return }
                    checking = false
                    guard let answer else { return }
                    message = answer.text
                    if readAloud, voice.generation == recording, voice.idle, voice.speakLocal, route == Route(voice) {
                        voice.read(answer.text)
                    }
                }
            }
        }
    }
}
