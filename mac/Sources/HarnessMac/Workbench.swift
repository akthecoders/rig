import SwiftUI
import Foundation

struct Project: Decodable, Identifiable, Sendable {
    let id: String, name: String, root: String, objective: String, verified: String, blocker: String, next: String
    let revision: Int
    let available: Bool
}
struct Registry: Decodable, Sendable { let projects: [Project]; let suggestedId: String?; let syncEnabled: Bool }
struct SharedProject: Decodable, Identifiable, Sendable { let id: String; let name: String }
struct SharedDirectory: Decodable, Sendable { let projects: [SharedProject] }
struct SyncReceipt: Decodable, Sendable { let pushed: Int; let pulled: Int }
struct EvidenceEntry: Decodable, Identifiable, Sendable {
    let id: String
    let kind: String
    let source: String
    let verification: String
}
struct ProjectKnowledge: Decodable, Sendable { let entries: [EvidenceEntry] }

struct Wire: Encodable, Sendable {
    var op: String
    var id: String? = nil
    var root: String? = nil
    var revision: Int? = nil
    var next: String? = nil
}
enum BridgeError: LocalizedError {
    case setup, failed
    var errorDescription: String? {
        switch self {
        case .setup: "Open the app with ./run-mac from the project checkout."
        case .failed: "Local registry request failed. Check the daemon and refresh."
        }
    }
}
enum Bridge {
    static func send<T: Decodable & Sendable>(_ input: Wire, as type: T.Type) async throws -> T {
        let data = try await Bridge.transport(JSONEncoder().encode(input))
        return try JSONDecoder().decode(T.self, from: data)
    }
}
@main
@MainActor
enum HarnessMac {
    private static var workspace: some Scene {
        WindowGroup("Rig") { RigWorkspace() }
            .windowStyle(.hiddenTitleBar)
            .defaultSize(width:1320,height:820)
    }

    // SceneBuilder cannot switch between scene types with if/else. Select
    // once at launch, keeping the AppKit window guard on both OS versions.
    @available(macOS 15, *)
    private struct PrivateWindows: App {
        var body: some Scene { workspace.restorationBehavior(.disabled) }
    }
    private struct Mac14: App {
        var body: some Scene { workspace }
    }
    static func main() {
        if CommandLine.arguments.dropFirst().elementsEqual(["--check-resources"]) {
            guard Bundle.main.bundleIdentifier == "org.rig.HarnessMac",
                  let usage = Bundle.main.object(forInfoDictionaryKey:"NSMicrophoneUsageDescription") as? String,
                  !usage.isEmpty, let resources = Bundle.main.resourceURL?.resolvingSymlinksInPath(),
                  let index = DocumentEditor.index?.resolvingSymlinksInPath(),
                  index.path.hasPrefix(resources.path + "/"),
                  FileManager.default.isReadableFile(atPath:index.path) else { exit(1) }
            print("Rig app resources ready.")
            return
        }
        if #available(macOS 15, *) { PrivateWindows.main() }
        else { Mac14.main() }
    }
}
struct Workbench: View {
    @State private var projects: [Project] = []
    @State private var tabs: [String] = []
    @State private var selected: String?
    @State private var error: String?
    @State private var search = ""
    @State private var busy = false
    @State private var shared: [SharedProject] = []
    @State private var syncEnabled = false

    private var active: Project? { projects.first { $0.id == selected } }
    private var filtered: [Project] {
        search.isEmpty ? projects : projects.filter { $0.name.localizedCaseInsensitiveContains(search) }
    }
    var body: some View {
        NavigationSplitView {
            List(selection: Binding(get: { selected }, set: { if let id = $0 { open(id) } })) {
                ForEach(filtered) { project in
                    Label(project.name, systemImage: project.available ? "folder" : "folder.badge.questionmark")
                        .tag(project.id)
                }
                if syncEnabled && !shared.isEmpty {
                    Section("Synced · Choose local folder") {
                        ForEach(shared) { item in
                            Button { chooseFolder(relink: nil, sharedID: item.id) } label: {
                                Label(item.name, systemImage: "link")
                            }.disabled(busy)
                        }
                    }
                }
            }
            .searchable(text: $search, prompt: "Find a project")
            .navigationTitle("Projects")
            .toolbar {
                Button("Add folder", systemImage: "plus") { chooseFolder(relink: nil) }.disabled(busy)
                if syncEnabled { Button("Sync projects", systemImage: "arrow.trianglehead.clockwise") { Task { await sync() } }.disabled(busy) }
                Button("Refresh", systemImage: "arrow.clockwise") { Task { await refresh() } }.disabled(busy)
            }
        } detail: {
            VStack(alignment: .leading, spacing: 0) {
                if !tabs.isEmpty {
                    ScrollView(.horizontal) {
                        HStack {
                            ForEach(tabs, id: \.self) { id in
                                if let p = projects.first(where: { $0.id == id }) {
                                    HStack(spacing: 5) {
                                        Button(p.name) { open(id) }
                                            .fontWeight(id == selected ? .semibold : .regular)
                                        Button { close(id) } label: { Image(systemName: "xmark") }
                                            .buttonStyle(.borderless)
                                            .accessibilityLabel("Close \(p.name)")
                                    }.padding(5)
                                }
                            }
                        }.padding(.horizontal)
                    }
                    Divider()
                }
                if let error { Text(error).foregroundStyle(.red).padding() }
                if let project = active {
                    ResumeView(project: project, busy: busy,
                               onSave: { next in Task { await save(project, next) } },
                               onRelink: { chooseFolder(relink: project) })
                        .id("\(project.id)-\(project.revision)")
                } else {
                    ContentUnavailableView("Select a project", systemImage: "folder",
                                           description: Text("Add an existing folder or choose one from the sidebar."))
                }
            }.frame(minWidth: 450, minHeight: 350)
        }.task { await refresh() }
    }
    private func open(_ id: String) { if !tabs.contains(id) { tabs.append(id) }; selected = id }
    private func close(_ id: String) { tabs.removeAll { $0 == id }; if selected == id { selected = tabs.last } }
    @MainActor private func refresh() async {
        busy = true; defer { busy = false }
        do {
            let result = try await Bridge.send(Wire(op: "list"), as: Registry.self)
            projects = result.projects
            syncEnabled = result.syncEnabled
            if syncEnabled {
                let directory = try await Bridge.send(Wire(op: "synced"), as: SharedDirectory.self)
                let local = Set(projects.map(\.id)); shared = directory.projects.filter { !local.contains($0.id) }
            } else { shared = [] }
            let ids = Set(projects.map(\.id)); tabs = tabs.filter { ids.contains($0) }
            if let selected, !ids.contains(selected) { self.selected = tabs.last }
            error = nil
        } catch { self.error = error.localizedDescription }
    }
    @MainActor private func change(_ wire: Wire) async {
        busy = true
        do {
            let project = try await Bridge.send(wire, as: Project.self)
            await refresh()
            if projects.contains(where: { $0.id == project.id }) { open(project.id) }
        } catch { self.error = error.localizedDescription; busy = false }
    }
    @MainActor private func save(_ p: Project, _ next: String) async {
        await change(Wire(op: "resume", id: p.id, revision: p.revision, next: next))
    }
    @MainActor private func sync() async {
        busy = true
        do { _ = try await Bridge.send(Wire(op: "sync"), as: SyncReceipt.self); await refresh() }
        catch { self.error = error.localizedDescription; busy = false }
    }
    @MainActor private func chooseFolder(relink p: Project?, sharedID: String? = nil) {
        let picker = NSOpenPanel()
        picker.canChooseDirectories = true; picker.canChooseFiles = false
        guard picker.runModal() == .OK, let url = picker.url else { return }
        Task {
            await change(Wire(op: sharedID != nil ? "link" : (p == nil ? "add" : "relink"), id: sharedID ?? p?.id,
                              root: url.path, revision: p?.revision))
        }
    }
}
struct ResumeView: View {
    let project: Project
    let busy: Bool
    let onSave: (String) -> Void
    let onRelink: () -> Void
    @State private var next = ""
    @State private var knowledge: [EvidenceEntry] = []
    @State private var knowledgeError: String?
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 15) {
                Text(project.name).font(.largeTitle.bold())
                Text(project.root).foregroundStyle(.secondary).textSelection(.enabled)
                if !project.available { Button("Folder unavailable · Relink", action: onRelink).disabled(busy) }
                row("Objective", project.objective)
                row("Last verified", project.verified)
                row("Blocker", project.blocker)
                TextField("Next step", text: $next)
                Button("Save next step") { onSave(next) }.disabled(busy || next == project.next)
                Divider()
                HStack {
                    Text("Local project knowledge").font(.headline)
                    Spacer()
                    Button("Refresh") { Task { await loadKnowledge() } }
                }
                if let knowledgeError { Text(knowledgeError).foregroundStyle(.red) }
                else if knowledge.isEmpty { Text("No evidence captured yet.").foregroundStyle(.secondary) }
                ForEach(knowledge) { entry in
                    VStack(alignment: .leading, spacing: 3) {
                        Text(entry.kind == "git_revision" ? "Git revision" : "Synthetic MCP contract").fontWeight(.medium)
                        Text(entry.source).font(.caption.monospaced()).textSelection(.enabled)
                    }
                }
            }.frame(maxWidth: .infinity, alignment: .leading).padding(24)
        }.onAppear { next = project.next }.task { await loadKnowledge() }
    }
    @MainActor private func loadKnowledge() async {
        do {
            let result = try await Bridge.send(Wire(op: "knowledge", id: project.id), as: ProjectKnowledge.self)
            knowledge = result.entries
            knowledgeError = nil
        } catch { knowledgeError = error.localizedDescription }
    }
    private func row(_ label: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.headline)
            Text(text.isEmpty ? "None recorded" : text).foregroundStyle(.secondary)
        }
    }
}
