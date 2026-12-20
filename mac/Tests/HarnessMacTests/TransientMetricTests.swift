import Foundation
import AppKit
import Testing
@testable import HarnessMac

@Suite("Synthetic queue timing")
@MainActor
struct TransientMetricTests {
    @Test(.enabled(if: ProcessInfo.processInfo.environment["RIG_MAC_TEST"] == "1"))
    func offscreenWindowClearsReadingsAndLateReplies() throws {
        _ = NSApplication.shared
        let scope = try #require(QueueMetricScope(incident()))
        let app = NotificationCenter(), workspace = NotificationCenter()
        let state = QueueMetricOverlay()
        let monitor = MetricWindowGuard(state, app:app, workspace:workspace)
        // Real AppKit view lifecycle, injected notifications. No session
        // changes, sleep requests, activation or posted system events.
        let window = NSWindow(contentRect:NSRect(x:0,y:0,width:180,height:50),styleMask:.borderless,
                              backing:.buffered,defer:false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        window.isRestorable = true
        window.contentView = monitor
        #expect(!window.isRestorable)
        #expect(!window.isVisible)
        let events: [(NotificationCenter,Notification.Name,AnyObject?)] = [
            (app, NSWindow.didResignKeyNotification,window), (app,NSWindow.willMiniaturizeNotification,window),
            (app,NSWindow.didBecomeKeyNotification,window), (app,NSWindow.willBeginSheetNotification,window),
            (app, NSWindow.didChangeOcclusionStateNotification,window), (app,NSWindow.didDeminiaturizeNotification,window),
            (app,NSWindow.willCloseNotification,window), (app,NSApplication.willResignActiveNotification,nil),
            (app,NSApplication.didBecomeActiveNotification,nil), (app,NSApplication.didUnhideNotification,nil),
            (app,NSApplication.willTerminateNotification,nil),
            (app,NSApplication.willHideNotification,nil), (workspace,NSWorkspace.willSleepNotification,nil),
            (workspace,NSWorkspace.screensDidSleepNotification,nil),
            (workspace,NSWorkspace.didWakeNotification,nil), (workspace,NSWorkspace.screensDidWakeNotification,nil),
            (workspace,NSWorkspace.sessionDidResignActiveNotification,nil),
            (workspace,NSWorkspace.sessionDidBecomeActiveNotification,nil)
        ]
        let field = NSTextField(labelWithString:"")
        for (center,name,object) in events {
            let id = state.begin(scope)
            state.receive(try reply(), id:id, current:scope)
            let request = try #require(state.window)
            state.render(field,for:request,current:scope)
            try #require(field.stringValue == "43 ms")
            center.post(name:name,object:object)
            #expect(state.visible(in:scope) == nil)
            #expect(field.stringValue.isEmpty)
            state.render(field,for:request,current:scope)
            #expect(field.stringValue.isEmpty)
            let pending = state.begin(scope)
            center.post(name:name,object:object)
            state.receive(try reply(), id:pending, current:scope)
            #expect(state.window == nil)
        }
        let hidden = state.begin(scope)
        monitor.isHidden = true
        state.receive(try reply(), id:hidden, current:scope)
        #expect(state.window == nil)
        monitor.isHidden = false
        let current = state.begin(scope)
        state.receive(try reply(), id:current, current:scope)
        window.contentView = nil
        #expect(state.window == nil)
    }

    private func incident() -> RigState {
        let m = RigState()
        m.work = ["reference":"INC-42", "kind":"incident", "projectId":"relay",
                  "workItemId":"incident", "taskId":"triage"]
        m.context = "ctx"
        m.session = "s1"
        m.projects = [["id":"relay", "lab":true, "enabled":true, "grantRevision":"7"]]
        return m
    }

    private func reply(_ change: (inout Record) -> Void = { _ in }) throws -> Data {
        var result: Record = [
            "metricMs":43, "synthetic":true,
            "managedView":["scopeId":"relay", "contextId":"ctx", "generation":"7",
                           "incarnation":"relay", "policyVersion":"1", "visibilityVersion":"7",
                           "validForMs":1200] as Record
        ]
        change(&result)
        return try JSONSerialization.data(withJSONObject: ["ok":true, "result":result] as Record)
    }

    @Test func bindsOnlyTheSelectedIncident() throws {
        let m = incident()
        let scope = try #require(QueueMetricScope(m))
        let wire = try #require(JSONSerialization.jsonObject(with: scope.request()) as? Record)
        #expect(wire.str("operation") == "lab.transientMetric")
        #expect(wire.str("projectId") == "relay")
        let fields = try #require(wire["input"] as? [String:String])
        #expect(fields == ["workItemId":"incident", "taskId":"triage", "sessionId":"s1",
                           "contextId":"ctx", "expectedRevision":"7"])
        m.projects[0]["enabled"] = false
        #expect(QueueMetricScope(m) == nil)
        m.projects[0]["enabled"] = true
        m.projects[0]["grantRevision"] = "07"
        #expect(QueueMetricScope(m) == nil)
        m.projects[0]["grantRevision"] = "7"
        m.projects[0]["lab"] = false
        #expect(QueueMetricScope(m) == nil)
    }

    @Test func rejectsMalformedOrMismatchedProtection() throws {
        let scope = try #require(QueueMetricScope(incident()))
        let overlay = QueueMetricOverlay()
        var invalid = [
            Data(), try reply { $0["managedView"] = nil }, try reply { $0["synthetic"] = false },
            try reply { $0["metricMs"] = true }, try reply { $0["metricMs"] = -1 }
        ]
        let cases: [(String,Any?)] = [
            ("scopeId","other"), ("contextId","stale"), ("generation","8"), ("generation",7),
            ("incarnation","other"), ("policyVersion","2"), ("visibilityVersion","6"),
            ("validForMs",nil), ("validForMs",0), ("validForMs",1201),
            ("validForMs",true), ("validForMs","1200"), ("validForMs",0.5)
        ]
        for (field, value) in cases {
            invalid.append(try reply { result in
                var protection = result.obj("managedView")
                protection[field] = value
                result["managedView"] = protection
            })
        }
        for data in invalid {
            let id = overlay.begin(scope)
            overlay.receive(data, id: id, current: scope)
            #expect(overlay.window == nil)
            #expect(overlay.visible(in: scope) == nil)
        }
    }

    @Test func transportConsumesTheWindowAndRenderingRechecksExpiry() throws {
        let scope = try #require(QueueMetricScope(incident()))
        let overlay = QueueMetricOverlay()
        let start = ContinuousClock.now
        let slow = overlay.begin(scope, at: start)
        overlay.receive(try reply(), id: slow, current: scope, at: start.advanced(by: .milliseconds(1300)))
        #expect(overlay.window == nil)

        let live = overlay.begin(scope, at: start)
        overlay.receive(try reply(), id: live, current: scope, at: start.advanced(by: .milliseconds(850)))
        #expect(overlay.visible(in: scope, at: start.advanced(by: .milliseconds(1199))) == 43)
        // Repaint after a missed timer cannot expose the old reading.
        #expect(overlay.visible(in: scope, at: start.advanced(by: .milliseconds(1200))) == nil)
        let short = overlay.begin(scope, at: start)
        let limited = try reply { $0["managedView"] = $0.obj("managedView").plus(["validForMs":150]) }
        overlay.receive(limited, id: short, current: scope, at: start.advanced(by: .milliseconds(100)))
        #expect(overlay.visible(in: scope, at: start.advanced(by: .milliseconds(149))) == 43)
        #expect(overlay.visible(in: scope, at: start.advanced(by: .milliseconds(150))) == nil)
    }

    @Test func changedSelectionBlocksLateResultsAndRepaint() throws {
        let changes: [(RigState) -> Void] = [
            { $0.session = "s2" }, { $0.context = "new" }, { $0.activeProject = "other" },
            { $0.work["taskId"] = "another" }, { $0.work["workItemId"] = "other" },
            { $0.work["projectId"] = "elsewhere" }, { $0.projects[0]["grantRevision"] = "8" },
            { $0.projects[0]["enabled"] = false }, { $0.clear() }
        ]
        for change in changes {
            let m = incident()
            let scope = try #require(QueueMetricScope(m))
            let overlay = QueueMetricOverlay()
            let first = overlay.begin(scope)
            overlay.receive(try reply(), id: first, current: scope)
            #expect(overlay.visible(in: scope) == 43)
            change(m)
            #expect(overlay.visible(in: QueueMetricScope(m)) == nil)
            let pending = overlay.begin(scope)
            overlay.receive(try reply(), id: pending, current: QueueMetricScope(m))
            #expect(overlay.window == nil)
            #expect(overlay.visible(in: scope) == nil)
        }
    }

    @Test func invalidationClearsTheValueAndFencesOldRequests() throws {
        let scope = try #require(QueueMetricScope(incident()))
        let overlay = QueueMetricOverlay()
        let first = overlay.begin(scope)
        overlay.receive(try reply(), id: first, current: scope)
        #expect(overlay.visible(in: scope) == 43)
        overlay.invalidate()
        #expect(overlay.visible(in: scope) == nil)
        #expect(overlay.window == nil)
        let next = overlay.begin(scope)
        overlay.receive(try reply(), id: first, current: scope)
        #expect(overlay.visible(in: scope) == nil)
        #expect(overlay.window?.id == next)
        overlay.invalidate()
        overlay.receive(try reply(), id: next, current: scope)
        #expect(overlay.visible(in: scope) == nil)
        #expect(overlay.window == nil)
    }

    @Test func accessChecksOnlyRevokeAndPreserveOrdinaryDrafts() throws {
        let m = incident()
        m.incident = "Unsent private draft"
        let scope = try #require(QueueMetricScope(m))
        let project = m.projects[0]
        let overlay = QueueMetricOverlay()
        let failures: [Record?] = [nil, [:], project.plus(["enabled":false]),
                                   project.plus(["id":"other"]), project.plus(["grantRevision":"8"])]
        for failure in failures {
            let id = overlay.begin(scope)
            overlay.receive(try reply(), id: id, current: scope)
            let displayed = try #require(overlay.window)
            overlay.check(project, for: displayed, current: scope)
            #expect(overlay.window == displayed)
            #expect(overlay.visible(in: scope) == 43)
            overlay.check(failure, for: displayed, current: scope)
            #expect(overlay.visible(in: scope) == nil)
            #expect(overlay.window == nil)
            #expect(m.incident == "Unsent private draft")
            let newer = overlay.begin(scope)
            overlay.check(failure, for: displayed, current: scope)
            #expect(overlay.window?.id == newer)
        }
    }
}
