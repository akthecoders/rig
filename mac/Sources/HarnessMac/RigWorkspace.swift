import SwiftUI
import Charts

extension Color {
    static let rig = Color(red: 0.33, green: 0.28, blue: 0.93)
}

// Keep navigation available when the system Tab loop skips standard buttons.
// The same action handles pointer, accessibility and unmodified Space.
struct NavigationButton<Label: View>: View {
    let action: () -> Void
    @ViewBuilder var label: () -> Label
    @FocusState private var focused: Bool

    var body: some View {
        Button(action:action,label:label)
            .focusable(true,interactions:.edit)
            .focused($focused)
            .keyboardActivation(focused:focused,action:action)
    }
}

extension View {
    func keyboardActivation(focused: Bool, action: @escaping () -> Void) -> some View {
        onKeyPress(keys:[.space], phases:.down) { key in
            guard key.modifiers.subtracting(.capsLock).isEmpty else { return .ignored }
            action()
            return .handled
        }
        .navigationFocusRing(focused)
    }

    func navigationFocusRing(_ focused: Bool) -> some View {
        focusEffectDisabled().overlay {
            if focused {
                RoundedRectangle(cornerRadius:6).strokeBorder(.tint,lineWidth:2).allowsHitTesting(false)
            }
        }
    }
}

struct Panel<Content: View>: View {
    @ViewBuilder var content: () -> Content
    var body: some View {
        VStack(alignment:.leading, spacing:14,content:content)
            .frame(maxWidth:.infinity,alignment:.leading).padding(20)
            .background(.background,in:RoundedRectangle(cornerRadius:16))
            .overlay(RoundedRectangle(cornerRadius:16).stroke(.quaternary))
    }
}

struct WorkChoice: View {
    let item: Record
    let active: Bool
    var lab = false
    var action: ()->Void
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        let accent = scheme == .dark ? Color(red:0.65,green:0.73,blue:1) : Color.rig
        NavigationButton(action:action) {
            HStack(alignment:.top,spacing:10) {
                WorkGlyph(kind:item.str("kind"))
                VStack(alignment:.leading,spacing:4) {
                    Text(item.taskDisplayTitle).fontWeight(.semibold).foregroundStyle(active ? accent : Color.primary)
                        .lineLimit(2).truncationMode(item.int("taskNumber") > 0 ? .middle : .tail)
                    Text([item.str("projectName"),lab ? "Lab" : "",item.str("reference")].filter{ !$0.isEmpty }.joined(separator:" · "))
                        .font(.caption).foregroundStyle(.secondary)
                    let reason = item.str("reason")
                    let unseen = item["unreviewed"] as? Bool == true
                    if unseen || (!reason.isEmpty && reason != "Available") {
                        Text([unseen ? "Unseen" : "", reason == "Available" ? "" : reason]
                            .filter { !$0.isEmpty }.joined(separator:" · "))
                            .font(.caption.weight(.medium)).foregroundStyle(accent)
                    }
                }
                Spacer()
            }.padding(10).contentShape(Rectangle())
        }.buttonStyle(.plain).background(.background.opacity(active ? 0.88 : 0),in:RoundedRectangle(cornerRadius:12))
            .overlay(RoundedRectangle(cornerRadius:12).stroke(Color.rig.opacity(active ? 0.18 : 0)))
            .accessibilityAddTraits(active ? .isSelected : [])
    }
}

struct CreateWork: View {
    @Bindable var m: RigState
    @State private var title = ""
    @State private var objective = ""
    @State private var project = ""
    @State var kind = "local"
    var body: some View {
        Form {
            Text("Start new work").font(.title2.bold())
            Picker("Project",selection:$project) {
                Text("Choose a project").tag("")
                ForEach(Array(m.projects.enumerated()),id:\.offset) { _, project in
                    Text(project.str("name") + (project["lab"] as? Bool == true ? " · Lab" : "")).tag(project.str("id"))
                }
            }
            Picker("Type",selection:$kind){
                ForEach(["local","feature","incident","design"],id:\.self){Text($0.capitalized).tag($0)}
            }
            TextField("Title",text:$title)
            TextField("Goal",text:$objective,axis:.vertical).lineLimit(3...8)
            HStack {
                Button("Cancel",role:.cancel){m.making = false}
                Button("Create work"){ m.run {try await m.create(title,objective,kind,project)}}
                    .buttonStyle(.borderedProminent).disabled(title.isEmpty||objective.isEmpty||project.isEmpty||m.busy)
            }
            if !m.notice.isEmpty { Text(m.notice).foregroundStyle(.orange) }
        }.padding(26).frame(width:470)
        .onAppear { project = m.activeProject.isEmpty ? m.source : m.activeProject }
    }
}

struct CheckpointEditor: View {
    let m: RigState
    private let labels = ["nextStep":"Next step","objective":"Objective","blocker":"Blocker",
                          "failedApproaches":"Failed approaches","unresolved":"Unresolved questions"]
    private var overlaps: [String] { m.conflict["collisions"] as? [String] ?? [] }

    var body: some View {
        if m.conflict["reload"] != nil {
            Button("Reload saved draft") { m.run { try await m.reloadNote() } }
        } else {
            input("nextStep")
            DisclosureGroup("More checkpoint fields") {
                VStack(alignment:.leading, spacing:10) {
                    ForEach(Array(RigState.noteFields.dropFirst()),id:\.self) { key in input(key) }
                }.padding(.top,8)
            }
            if m.conflict.isEmpty {
                Button("Save checkpoint") { m.run { try await m.saveNote() } }
                    .keyboardShortcut("s")
                    .disabled(!m.dirtyNote && m.draft.isEmpty)
            } else {
                comparison
            }
        }
    }
    private func input(_ key: String) -> some View {
        VStack(alignment:.leading, spacing:4) {
            Text(labels[key] ?? key).font(.caption.bold()).foregroundStyle(.secondary)
            TextField(key == "nextStep" ? "What should you do next?" : labels[key] ?? key,
                      text:Binding(get:{ m.notes[key] ?? "" },set:{ m.notes[key] = $0; m.edited(note:true) }),
                      axis:.vertical).lineLimit(2...6).accessibilityLabel(labels[key] ?? key)
        }
    }
    @ViewBuilder private var comparison: some View {
        let separate = m.conflict["separate"] as? Bool == true
        let latest = m.conflict["otherDraft"] as? Bool == true ? "Other draft" : "Checkpoint " + m.conflict.str("head")
        Label(separate ? "Another client changed this draft" : "Review checkpoint changes",systemImage:"arrow.triangle.branch")
            .font(.headline).foregroundStyle(.orange)
        ForEach(m.conflict["fields"] as? [String] ?? [],id:\.self) { key in
            VStack(alignment:.leading,spacing:4) {
                Text((labels[key] ?? key) + (!separate && overlaps.contains(key) ? " · Both changed" : "")).bold()
                line("Base",m.conflict.obj("base").str(key))
                line("Your draft",m.notes[key] ?? "")
                line(latest,m.conflict.obj("latest").str(key))
            }.textSelection(.enabled)
        }
        if separate {
            Button("Keep my edits as a separate private draft") { m.run { try await m.mergeNote(prefer:"separate") } }
        } else if overlaps.isEmpty {
            Button("Merge changes into private draft") { m.run { try await m.mergeNote(prefer:"draft") } }
        } else {
            Text("Choose which values to keep for all fields marked Both changed. Other edits merge automatically into your private draft.")
            HStack {
                Button("Keep my values") { m.run { try await m.mergeNote(prefer:"draft") } }
                Button("Keep checkpoint values") { m.run { try await m.mergeNote(prefer:"latest") } }
            }
        }
    }
    private func line(_ label: String, _ value: String) -> some View {
        HStack(alignment:.top) {
            Text(label).foregroundStyle(.secondary).frame(width:120,alignment:.leading)
            Text(verbatim:value.isEmpty ? "(empty)" : value)
        }
    }
}

struct RetryPanel: View {
    @Bindable var m: RigState
    var body: some View {
        VStack(alignment:.leading,spacing:18) {
            if m.lab.isEmpty {
                Button("Read evidence") { m.run { try await m.readEvidence() } }
            } else {
                RetryAttempts(m:m)
            }
            HStack {
                Picker("Strategy",selection:Binding(get:{m.mode},set:{m.mode = $0;m.edited()})) {
                    Text("Exponential").tag("exponential"); Text("Fixed").tag("fixed")
                }.pickerStyle(.segmented).frame(maxWidth:285)
                Spacer()
                Stepper("Delay   \(m.delay)s",value:Binding(get:{m.delay},set:{m.delay = $0;m.edited()}),in:1...5)
            }
            if !m.simulation.isEmpty {
                DisclosureGroup("Proposed change") {
                    Text(m.simulation.str("proposal")).font(.body.monospaced()).textSelection(.enabled)
                }
            }
            DisclosureGroup("Alternative approach") {
                TextField("Draft an alternative",text:Binding(get:{m.alternative},set:{m.alternative = $0;m.edited()}),axis:.vertical)
            }.disabled(m.lab.isEmpty)
            Divider()
            HStack {
                Text(m.simulation.str("summary","Simulation only")).font(.callout).foregroundStyle(.secondary)
                Spacer()
                Button("Design from change"){m.run {try await m.preview()}}.disabled(m.lab.isEmpty)
                Button { m.run {try await m.simulate()} } label: {
                    Label("Run checks",systemImage:"play").fontWeight(.semibold)
                        .foregroundStyle(.white).padding(.horizontal,13).padding(.vertical,9)
                        .background(Color.rig,in:RoundedRectangle(cornerRadius:9))
                }.buttonStyle(.plain).disabled(m.lab.isEmpty)
            }
        }
    }
}

/// Render the engine's observed statuses and waits. Before a run the API
/// supplies only the retry count and budget, never an assumed result.
struct RetryAttempts: View {
    let m: RigState
    var body: some View {
        let attempts = m.simulation.rows("attempts")
        let feature = m.lab.obj("feature")
        VStack(spacing:18) {
            HStack {
                Text("HTTP 5xx").font(.caption.monospaced())
                Spacer()
                Text("\(feature.int("budgetSeconds"))s wait budget").font(.caption)
            }.foregroundStyle(.secondary)
            HStack(spacing:0) {
                let count = attempts.isEmpty ? feature.int("retries")+1 : attempts.count
                ForEach(0..<count,id:\.self){ i in
                    let status = attempts.isEmpty ? nil : attempts[i]["status"] as? Int
                    if i != 0 {
                        let wait = attempts.isEmpty ? nil : attempts[i]["wait"] as? Int
                        VStack(spacing:6) {
                            if let wait { Text("+\(wait)s").font(.caption.bold()).foregroundStyle(.tint) }
                            Rectangle().fill(.tint.opacity(0.45)).frame(height:1)
                        }.offset(y:-17)
                    }
                    VStack(spacing:8) {
                        let tint: Color = status == nil ? .rig : status == 200 ? .teal : .pink
                        Image(systemName:status == nil ? "arrow.right" : status == 200 ? "checkmark" : "xmark")
                            .font(.title3.bold()).foregroundStyle(tint).frame(width:42,height:42)
                            .background(.background,in:Circle()).overlay(Circle().stroke(tint.opacity(0.45)))
                            .shadow(color:tint.opacity(0.22),radius:5)
                        Text(i == 0 ? "Initial" : "Retry \(i)").font(.subheadline.weight(.semibold))
                        if let status { Text("HTTP \(status)").font(.caption.monospacedDigit()) }
                    }.frame(minWidth:70).accessibilityElement(children:.combine)
                }
            }.padding(.horizontal,20)
        }.padding(18).background(.tint.opacity(0.065),in:RoundedRectangle(cornerRadius:16))
            .accessibilityElement(children:.contain).accessibilityLabel(attempts.isEmpty ? "Proposed attempts" : "Simulated attempts")
    }
}

struct IncidentChartHeader: View {
    let p95Ms: Int?
    @Binding var minutes: Int
    let read: () -> Void

    private var measurement: some View {
        HStack {
            Label("Latency · p95",systemImage:"waveform.path.ecg").font(.headline).fixedSize()
            Spacer(minLength:8)
            if let p95Ms {
                Text("\(p95Ms) ms").font(.title3.bold()).foregroundStyle(.orange).fixedSize()
            } else {
                Button("Read evidence",action:read)
            }
        }
    }

    private var range: some View {
        Picker("Range",selection:$minutes) {
            ForEach([15,30,60],id:\.self) { Text("\($0)m").tag($0) }
        }.pickerStyle(.segmented).fixedSize()
    }

    var body: some View {
        if p95Ms == nil {
            measurement
        } else {
            // Keep the label and all three segments together when space is tight.
            ViewThatFits(in:.horizontal) {
                HStack(spacing:12) { measurement; range }
                VStack(alignment:.leading,spacing:8) { measurement; range }
            }
        }
    }
}

struct IncidentPanel: View {
    @Bindable var m: RigState
    @State private var minutes = 60
    var body: some View {
        let evidence = m.lab.obj("incident")
        let series = Array((evidence["series"] as? [Double] ?? []).suffix(minutes+1))
        Panel {
            IncidentChartHeader(p95Ms:evidence.isEmpty ? nil : evidence.int("p95Ms"), minutes:$minutes) {
                m.run { try await m.readEvidence() }
            }
            if !evidence.isEmpty {
                Chart(series.indices,id:\.self) { i in
                    LineMark(x:.value("Minutes from latest",i+1-series.count),y:.value("p95 ms",series[i]))
                        .foregroundStyle(Color.orange)
                }.frame(height:145).voiceControl(.incidentChart,basis:VoiceScreenObservation.Chart(evidence)?.basis ?? [])
                Text(m.lab.str("summary")).textSelection(.enabled)
            }
            TransientMetric(m:m)
            TextField("Draft an unsent incident update",text:Binding(get:{m.incident},set:{m.incident = $0;m.edited()}),axis:.vertical)
                .lineLimit(3...10)
            HStack {
                Button("Prepare update"){m.run {try await m.preview()}}.buttonStyle(.borderedProminent)
                Text(m.dirtyFlow ? "Unsent · editing" : "Unsent · private").foregroundStyle(.secondary)
            }
        }
    }
}

struct PreviewScreen: View {
    @Bindable var m: RigState
    var body: some View {
        VStack(alignment:.leading,spacing:16){
            Text(m.proposed.str("title","Preview")).font(.title2.bold())
            ScrollView {
                VStack(alignment:.leading,spacing:12) {
                    Text(m.proposed.str("summary"))
                    Text(m.proposed.str("text"))
                    ForEach(Array(m.proposed.rows("blocks").enumerated()),id:\.offset) { _, block in
                        if block.str("type") == "retry" {
                            Text("\(block.str("mode").capitalized) · \(block.int("delay"))s · \(block.int("budget"))s budget")
                        } else { Text(block.str("text")) }
                    }
                    ForEach(Array(m.proposed.rows("sources").enumerated()),id:\.offset) { _, ref in
                        Text("\(ref.str("evidenceId")) · \(ref.str("revision"))").font(.caption.monospaced())
                    }
                }.textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)
            }
            HStack {
                Button("Cancel",role:.cancel){m.proposed = [:]}
                Button(m.isFeature ? "Create private design" : "Save unsent draft"){m.run {try await m.confirmPreview()}}
                    .buttonStyle(.borderedProminent)
            }
        }.padding(26).frame(width:580,height:480)
    }
}
