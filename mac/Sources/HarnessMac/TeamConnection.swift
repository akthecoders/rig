import AppKit
import SwiftUI

struct TeamConnectionRequest {
    let limitMs:Int?
    init?(_ interval:String?) {
        guard let interval else { limitMs = nil; return }
        guard (1...6).contains(interval.utf8.count), interval.utf8.allSatisfy({ (48...57).contains($0) }),
              let value = Int(interval), (1...300000).contains(value), String(value) == interval else { return nil }
        limitMs = value
    }
    var input:Record {
        var fields:Record = ["report":"recovery"]
        if let limitMs { fields["limitMs"] = limitMs }
        return fields
    }
}

// Only the daemon's compact, inert diagnostic can appear here. Reject full
// sync records, extra fields, free-form service errors and unrelated limits.
struct TeamConnectionReport {
    let heading:String
    let lines:[String]

    init?(_ reply:Record, request:TeamConnectionRequest) {
        guard Set(reply.keys) == ["version","source","heading","lines"],
              let version = reply["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(),
              version.stringValue == "1", reply.str("source") == "sync/open",
              let title = reply["heading"] as? String, title.utf8.count <= 64,
              ["No authenticated samples yet","Another check is running","Authenticated open succeeded",
               "An interruption was observed","One successful open since the interruption",
               "Two successful opens since the interruption","Previous sample history cannot be used",
               "The last observation is too old"].contains(title),
              let rows = reply["lines"] as? [String], (3...9).contains(rows.count),
              rows.allSatisfy({ (1...120).contains($0.utf8.count) && $0.utf8.allSatisfy { (32...126).contains($0) } }),
              rows[1] == "This client keeps up to 64 observations over five minutes. A minute between samples resets the history.",
              rows.last == "Intervals include time between requests. They do not measure server downtime, data loss or failover."
        else { return nil }
        let count = #"(?:[0-9]|[1-5][0-9]|6[0-4])"#
        let totals = #"^\#(count) successful opens and \#(count) interrupted in \#(count) recent samples\.$"#
        guard rows[0].range(of:totals,options:.regularExpression) != nil else { return nil }
        var details = rows.dropFirst(2).dropLast()
        if let limit = request.limitMs {
            let prefix = "Selected interval \(limit) ms. "
            guard let comparison = details.popLast(),
                  ["No confirmed interval to compare.","The observed interval fits this limit.",
                   "The observed interval exceeds this limit."].contains(where:{ prefix + $0 == comparison }) else { return nil }
        }
        @discardableResult func consume(_ pattern:String) -> Bool {
            guard let line = details.first, line.range(of:pattern,options:.regularExpression) != nil else { return false }
            details.removeFirst()
            return true
        }
        consume(#"^Most recent request took [0-9]{1,5} ms\.$"#)
        if details.first == "Only the latest 64 samples are included." { details.removeFirst() }
        if consume(#"^The interruption included [0-9]{1,2} failed requests?\.$"#),
           consume(#"^First successful open after [0-9]{1,6} ms\.$"#) {
            consume(#"^Second successful open after [0-9]{1,6} ms\.$"#)
        }
        guard details.isEmpty else { return nil }
        heading = title
        lines = rows
    }
}

struct TeamConnectionScope: Identifiable {
    let id = UUID()
    let keys:[String]

    // Location only fences this presentation. No project or task keys go
    // into the request, and opening the sheet performs no access check.
    @MainActor static func current(_ m:RigState) -> [String]? {
        guard m.capabilities.contains("serviceRecovery.v1"), !m.profileID.isEmpty, !m.context.isEmpty,
              !m.busy, !m.inference, m.body.isEmpty, m.choiceTask.isEmpty, m.proposed.isEmpty,
              !m.making, !m.legacy, !m.showingVoiceHelp, m.workspaceSwitch == nil, m.navigationProposal == nil,
              m.guide.grant == nil, m.guide.pending == nil, m.webGuide.attachmentID == nil,
              [m.voice,m.workVoice,m.guide.voice].allSatisfy({ $0.idle && !$0.microphoneOn && !$0.conversing })
        else { return nil }
        return [m.profileID,m.context,m.activeProject,m.source,m.work.str("workItemId"),
                m.work.str("taskId"),m.taskRevision,m.session,m.taskTab]
    }
}

struct TeamConnection: View {
    let model:RigState
    let scope:TeamConnectionScope
    let available: @MainActor () -> Bool
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var host = AdaptiveWindowReference()
    @State private var compare = false
    @State private var interval = ""
    @State private var report:TeamConnectionReport?
    @State private var deadline:ContinuousClock.Instant?
    @State private var closed = false
    @State private var pending:Task<Void,Never>?

    private var request:TeamConnectionRequest? { TeamConnectionRequest(compare ? interval : nil) }
    private var current:Bool {
        !closed && phase == .active && available() && TeamConnectionScope.current(model) == scope.keys
    }
    private var foreground:Bool {
        guard current, NSApp.isActive, let window = host.window else { return false }
        return window === NSApp.keyWindow && window.isKeyWindow && window.isVisible && !window.isMiniaturized &&
            window.attachedSheet == nil && window.occlusionState.contains(.visible)
    }

    private func clear() {
        closed = true
        pending?.cancel()
        pending = nil
        report = nil
        interval = ""
        compare = false
        deadline = nil
    }
    private func finish() {
        guard !closed else { return }
        clear()
        dismiss()
    }
    private func observe() {
        guard foreground, deadline == nil, let request else { return }
        let until = ContinuousClock.now + .seconds(30)
        deadline = until
        pending = Task { @MainActor in
            defer { pending = nil }
            guard !Task.isCancelled, foreground, deadline == until, ContinuousClock.now < until else { return }
            let reply = try? await model.rpc("sync.status",request.input)
            guard !Task.isCancelled, foreground, deadline == until, ContinuousClock.now < until, let reply else { return }
            report = TeamConnectionReport(reply,request:request)
        }
    }

    var body:some View {
        VStack(alignment:.leading,spacing:14) {
            HStack {
                Label("Team connection",systemImage:"network").font(.title2.bold())
                Spacer()
                Button("Close",action:finish).keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("rig.teamConnection.close")
            }
            if current {
                if let deadline {
                    if ContinuousClock.now < deadline, let report {
                        Text(verbatim:report.heading).font(.headline)
                        ScrollView {
                            VStack(alignment:.leading,spacing:10) {
                                ForEach(report.lines.indices,id:\.self) { index in
                                    Text(verbatim:report.lines[index]).fixedSize(horizontal:false,vertical:true)
                                }
                            }.frame(maxWidth:.infinity,alignment:.leading)
                        }.frame(height:300)
                    } else if pending != nil {
                        ProgressView("Checking the team connection…")
                    } else {
                        Text("The connection report is unavailable.").foregroundStyle(.secondary)
                    }
                } else {
                    Text("Check once with the connected team service and review recent authenticated requests from this client. This view closes 30 seconds after you start the check.")
                        .fixedSize(horizontal:false,vertical:true)
                    Toggle("Compare the observed recovery interval with a limit",isOn:$compare)
                        .accessibilityIdentifier("rig.teamConnection.compare")
                        .onChange(of:compare) { _,_ in interval = "" }
                    if compare {
                        TextField("Limit in milliseconds",text:Binding(get:{ interval },set:{ value in
                            interval = value.utf8.count <= 6 && value.utf8.allSatisfy({ (48...57).contains($0) }) ? value : ""
                        })).accessibilityIdentifier("rig.teamConnection.limit")
                        Text("Enter 1 to 300000 ms. This limit applies only to this report.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Button("Check connection",action:observe).buttonStyle(.borderedProminent)
                        .disabled(request == nil).accessibilityIdentifier("rig.teamConnection.observe")
                }
            }
        }
        .padding(24).frame(width:510,alignment:.leading)
        .privacySensitive()
        .background(PrivateWindow(onWindow:{ host.window = $0 },onDeactivate:finish).accessibilityHidden(true))
        .onChange(of:current) { _, permitted in if !permitted { finish() } }
        .onDisappear { clear() }
        .task(id:deadline) {
            guard let until = deadline else { return }
            do { try await ContinuousClock().sleep(until:until,tolerance:.zero) } catch { return }
            if !Task.isCancelled, deadline == until { finish() }
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.willSleepNotification)) { _ in finish() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.screensDidSleepNotification)) { _ in finish() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.sessionDidResignActiveNotification)) { _ in finish() }
    }
}
