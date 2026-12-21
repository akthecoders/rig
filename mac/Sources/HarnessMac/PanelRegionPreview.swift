import AppKit
import SwiftUI

// An in-memory map of known status labels. Geometry and identities are
// local checks only. Nothing here can produce a bitmap or read a label.
struct PanelRegion:Equatable {
    struct Item:Equatable {
        let id,entity:UUID
        let position:Int
        let value:PanelEvidence
        let frame:CGRect
    }
    struct Choice:Equatable {
        fileprivate let page:String
        fileprivate let window:ObjectIdentifier
        fileprivate let bounds:CGRect
        fileprivate let editor:ObjectIdentifier?
        fileprivate let access:[String]
        fileprivate let entity:UUID
        fileprivate let markers:[Int:UUID]
        let evidence:PanelEvidence
    }
    let page:String
    let items:[Item]
    private let window:ObjectIdentifier
    private let bounds:CGRect
    private let editor:ObjectIdentifier?
    private let access:[String]
    var numbers:[Int] { items.dropFirst().map(\.position) }

    @MainActor static func supported(_ client:AdaptiveClient) -> Bool {
        let model = client.model
        return PanelEvidence.pages.contains(client.page.panelID) && client.availablePages.contains(client.page) &&
            !model.capabilities.contains("teamBoard.v1") && !model.capabilities.contains("centralBoard.v1") &&
            (client.project.isEmpty ? !client.work : privatePresentationProject(model.projects,id:client.project) != nil)
    }

    init?(page:String,window:ObjectIdentifier,bounds:CGRect,editor:ObjectIdentifier? = nil,access:[String],items:[Item]) {
        guard (1...13).contains(items.count), let header = items.first(where:{ $0.position == 0 }),
              header.value.state != .none, header.value.state != .unselected, header.value.valid(page:page), header.value.positions.isEmpty,
              Set(items.map(\.position)).count == items.count, Set(items.map(\.id)).count == items.count,
              items.allSatisfy({ item in
                  item.entity == header.entity && item.value == header.value &&
                  (0...header.value.count).contains(item.position) && !item.frame.isEmpty &&
                  CGRect(x:0,y:0,width:1,height:1).insetBy(dx:-0.00001,dy:-0.00001).contains(item.frame)
              }) else { return nil }
        self.page = page
        self.items = items.sorted { $0.position < $1.position }
        self.window = window
        self.bounds = bounds
        self.editor = editor
        self.access = access
    }

    func choice(_ included:Set<Int>) -> Choice? {
        guard included.isSubset(of:Set(numbers)) else { return nil }
        var evidence = items[0].value
        evidence.positions = included.sorted()
        let markers = items.filter { $0.position == 0 || included.contains($0.position) }
        // The microphone bar can change the internal layout. The window
        // and active editor must still match the deliberate preview.
        return Choice(page:page,window:window,bounds:bounds,editor:editor,access:access,entity:items[0].entity,
                      markers:Dictionary(uniqueKeysWithValues:markers.map { ($0.position,$0.id) }),evidence:evidence)
    }

    func contains(_ reviewed:Choice) -> Bool { choice(Set(reviewed.evidence.positions)) == reviewed }

    var status:String {
        let value = items[0].value
        if value.state == .unavailable { return "Unavailable · Counts withheld" }
        func count(_ n:Int,_ noun:String) -> String { "\(n) " + noun + (n == 1 ? "" : "s") }
        let subject:String = switch page {
        case "research": count(value.count,"excerpt") + " · \(value.attention) to inspect"
        case "delivery": count(value.count,"file") + " · " +
            ([.pending,.stale].contains(value.state) ? "Refresh assessment" : count(value.attention,"assessment note"))
        default: count(value.count,"step") + " · \(value.attention) required left"
        }
        return value.state.rawValue.capitalized + " · " + subject
    }
}

private struct RegionMap:View {
    let region:PanelRegion
    let included:Set<Int>
    var body:some View {
        GeometryReader { proxy in
            ZStack(alignment:.topLeading) {
                RoundedRectangle(cornerRadius:6).fill(Color.secondary.opacity(0.12))
                ForEach(region.items,id:\.position) { item in
                    let rect = item.frame
                    let chosen = item.position == 0 || included.contains(item.position)
                    Capsule().fill(chosen ? Color.accentColor : Color.secondary.opacity(0.45))
                        .frame(width:max(4,rect.width * proxy.size.width),height:max(3,rect.height * proxy.size.height))
                        .position(x:rect.midX * proxy.size.width,y:rect.midY * proxy.size.height)
                }
            }
        }.frame(width:96,height:78).clipped().accessibilityHidden(true)
    }
}

struct PanelRegionPreview:View {
    let client:AdaptiveClient
    @State private var refresh = UUID()
    @State private var snapshot:PanelRegion?
    @State private var included = Set<Int>()
    @State private var waiting = true
    @State private var stale = false
    private var guidance:String {
        if waiting { return "Checking visible labels…" }
        if stale { return "The selected item could not be verified. Refresh it before previewing its status." }
        if client.orientation.summaries.allObjects.isEmpty {
            switch client.page {
            case .research: return "Run a search first, then preview the results. No screenshot."
            case .delivery: return "Open a saved delivery, then preview its status. No screenshot."
            case .playbooks: return "Return to an active checklist for a status preview. Stopped checklists and editors are excluded."
            default: return "This panel has no status preview."
            }
        }
        return "Bring the status line fully into view and refresh. Private text stays hidden. No screenshot."
    }
    @State private var until:ContinuousClock.Instant?

    private func clear() {
        snapshot = nil
        included = []
        until = nil
        waiting = false
    }
    private func current(_ region:PanelRegion) -> Bool {
        guard let until, ContinuousClock.now < until else { return false }
        return region == AdaptivePanelVoice.region(client)
    }
    private func review(_ id:UUID) async {
        // Let the preview take its space before observing the viewport.
        do { try await Task.sleep(for:.milliseconds(120)) } catch { return }
        guard !Task.isCancelled, id == refresh, waiting else { return }
        defer { if refresh == id { waiting = false } }
        guard let visible = AdaptivePanelVoice.region(client) else { return }
        do { try await AdaptivePanelVoice.validateSummary(client) }
        catch {
            if !Task.isCancelled, id == refresh, waiting { stale = true }
            return
        }
        guard !Task.isCancelled, id == refresh, waiting else { return }
        guard visible == AdaptivePanelVoice.region(client) else { stale = true; return }
        waiting = false
        until = ContinuousClock.now + .seconds(60)
        snapshot = visible
        while !Task.isCancelled, id == refresh, snapshot != nil {
            do { try await Task.sleep(for:.milliseconds(150)) } catch { return }
            guard !Task.isCancelled, id == refresh else { return }
            if !current(visible) { clear(); return }
        }
    }

    private func rows(_ region:PanelRegion) -> some View {
        HStack(spacing:6) {
            Text(included.isEmpty ? "Status only" : "Include").font(.caption.weight(.medium))
            if region.numbers.isEmpty {
                Text("No full row labels in view").font(.caption).foregroundStyle(.secondary)
            } else {
                ScrollView(.horizontal,showsIndicators:false) {
                    HStack(spacing:5) {
                        ForEach(region.numbers,id:\.self) { number in
                            let selected = included.contains(number)
                            Button {
                                guard current(region) else { clear(); return }
                                if selected { included.remove(number) } else { included.insert(number) }
                            } label:{
                                Text(verbatim:(selected ? "✓ " : "") + String(number))
                                    .monospacedDigit().frame(minWidth:17)
                            }
                            .accessibilityLabel("Include row number \(number)")
                            .accessibilityAddTraits(selected ? .isSelected : [])
                            .accessibilityIdentifier("rig.panelPreview.row")
                            .help("Toggle this row number in the preview. Its text stays hidden.")
                        }
                    }
                }
            }
        }.frame(height:26)
    }

    var body:some View {
        HStack(spacing:12) {
            if let snapshot {
                RegionMap(region:snapshot,included:included)
            }
            VStack(alignment:.leading,spacing:4) {
                if let snapshot {
                    Text(verbatim:snapshot.status).font(.callout.bold())
                    rows(snapshot)
                    Text("Only checked numbers are included. Text, names, paths and IDs stay hidden. No screenshot.")
                        .font(.caption).foregroundStyle(.secondary)
                } else {
                    Label("Local status preview",systemImage:"eye.slash").font(.callout.bold())
                    Text(verbatim:guidance)
                        .font(.caption).foregroundStyle(.secondary)
                }
            }.frame(maxWidth:.infinity,alignment:.leading)
            VStack(alignment:.trailing,spacing:8) {
                Button("Refresh",systemImage:"arrow.clockwise") {
                    clear()
                    stale = false
                    waiting = true
                    refresh = UUID()
                }.disabled(waiting || client.busy)
                    .accessibilityIdentifier("rig.panelPreview.refresh")
                if let snapshot, client.model.capabilities.contains("panelVoice.v1"),
                   client.model.capabilities.contains("panelEvidence.v1"),
                   let route = PanelAudioRoute(client.model.voice), AdaptivePanelVoice.microphoneAvailable() {
                    Button("Ask once",systemImage:"mic") {
                        guard current(snapshot), let choice = snapshot.choice(included) else { clear(); return }
                        client.askAboutPanel(route,preview:choice)
                    }.disabled(!AdaptivePanelVoice.mayAsk(client))
                        .help("One local microphone question about the previewed status and included numbers.")
                        .accessibilityIdentifier("rig.panelPreview.ask")
                }
            }
        }.frame(minHeight:86).padding(.horizontal,10)
            .background(.secondary.opacity(0.06),in:RoundedRectangle(cornerRadius:10))
            .task(id:refresh) { await review(refresh) }
            .onReceive(NotificationCenter.default.publisher(for:NSWindow.didResignKeyNotification)) {
                if client.owns($0.object as? NSWindow) { clear() }
            }
            .onReceive(NotificationCenter.default.publisher(for:NSWindow.willStartLiveResizeNotification)) {
                if client.owns($0.object as? NSWindow) { clear() }
            }
            .onChange(of:client.busy) { _,busy in if busy { clear() } }
            .onDisappear { clear() }
    }
}
