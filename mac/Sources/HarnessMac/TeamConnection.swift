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
        let counts = rows[0].split(separator:" ").compactMap { Int($0) }
        guard counts.count == 3, counts[0] + counts[1] == counts[2] else { return nil }
        let successes = counts[0], failures = counts[1], samples = counts[2]
        var details = rows.dropFirst(2).dropLast()
        func number(_ pattern:String) -> Int? {
            guard let line = details.first, line.range(of:pattern,options:.regularExpression) != nil else { return nil }
            details.removeFirst()
            return line.split(separator:" ").compactMap { Int($0) }.first
        }
        if samples > 0 {
            guard let latency = number(#"^Most recent request took (?:0|[1-9][0-9]{0,4}) ms\.$"#),
                  latency < 60_000 else { return nil }
        }
        if details.first == "Only the latest 64 samples are included." {
            guard samples == 64 else { return nil }
            details.removeFirst()
        }
        let episode = number(#"^The interruption included (?:1 failed request|(?:[2-9]|[1-5][0-9]|6[0-4]) failed requests)\.$"#)
        let first = number(#"^First successful open after (?:0|[1-9][0-9]{0,5}) ms\.$"#)
        let second = number(#"^Second successful open after (?:0|[1-9][0-9]{0,5}) ms\.$"#)
        if let episode {
            guard episode <= failures, successes > 0 else { return nil }
        }
        if let first {
            guard episode != nil, successes >= 2, first < 300_000 else { return nil }
        }
        if let second {
            guard let first, successes >= 3, first <= second, second < 300_000 else { return nil }
        }
        switch title {
        case "An interruption was observed":
            guard failures > 0, first == nil else { return nil }
        case "One successful open since the interruption":
            guard first != nil, second == nil else { return nil }
        case "Two successful opens since the interruption":
            guard second != nil else { return nil }
        case "Authenticated open succeeded":
            guard successes > 0, episode == nil else { return nil }
        case "Another check is running":
            guard episode == nil else { return nil }
        default:
            guard samples == 0 else { return nil }
        }
        if let limit = request.limitMs {
            let verdict = second.map { $0 <= limit ? "The observed interval fits this limit." :
                "The observed interval exceeds this limit." } ?? "No confirmed interval to compare."
            guard details.popFirst() == "Selected interval \(limit) ms. " + verdict else { return nil }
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
        var keys = [m.profileID,m.context,m.activeProject,m.source,m.work.str("workItemId"),
                    m.work.str("taskId"),m.taskRevision,m.session,m.taskTab]
        for id in [m.activeProject,m.source] where !id.isEmpty {
            let project = m.projects.first { $0.str("id") == id } ?? [:]
            keys += [project.str("id"),project.str("authority"),project.str("localRevision"),
                     project.str("grantRevision"),project.str("checkoutGeneration"),
                     project["available"] as? Bool == true ? "available" : "unavailable"]
        }
        return keys
    }
}

// Keep the visibility decision and the accepted reply together. Nothing
// arriving after dismissal, deadline, or a different request may re-open it.
struct TeamConnectionDisplay {
    private(set) var deadline:ContinuousClock.Instant?
    private(set) var report:TeamConnectionReport?

    mutating func begin(now:ContinuousClock.Instant = .now) -> ContinuousClock.Instant {
        let until = now + .seconds(30)
        deadline = until
        report = nil
        return until
    }

    mutating func clear() {
        deadline = nil
        report = nil
    }

    mutating func receive(_ reply:Record, request:TeamConnectionRequest, until:ContinuousClock.Instant,
                          foreground:Bool, now:ContinuousClock.Instant = .now) {
        guard deadline == until else { return }
        guard foreground, now < until else { clear(); return }
        report = TeamConnectionReport(reply,request:request)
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
    @State private var display = TeamConnectionDisplay()
    private var deadline:ContinuousClock.Instant? { display.deadline }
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
        display.clear()
        interval = ""
        compare = false
    }
    private func finish() {
        guard !closed else { return }
        clear()
        dismiss()
    }
    private func observe() {
        guard foreground, deadline == nil, let request else { return }
        let until = display.begin()
        pending = Task { @MainActor in
            defer { pending = nil }
            guard !Task.isCancelled, foreground, deadline == until, ContinuousClock.now < until else { return }
            let reply = try? await model.rpc("sync.status",request.input)
            guard !Task.isCancelled, deadline == until else { return }
            guard foreground, ContinuousClock.now < until else { finish(); return }
            guard let reply else { return }
            display.receive(reply,request:request,until:until,foreground:foreground)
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
                    if ContinuousClock.now < deadline, let report = display.report {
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
        .onReceive(NotificationCenter.default.publisher(for:NSWindow.didMiniaturizeNotification)) { note in
            if let window = note.object as? NSWindow, window === host.window { finish() }
        }
        .onReceive(NotificationCenter.default.publisher(for:NSWindow.didChangeOcclusionStateNotification)) { note in
            if let window = note.object as? NSWindow, window === host.window,
               !window.occlusionState.contains(.visible) { finish() }
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.willSleepNotification)) { _ in finish() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.screensDidSleepNotification)) { _ in finish() }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for:NSWorkspace.sessionDidResignActiveNotification)) { _ in finish() }
    }
}
