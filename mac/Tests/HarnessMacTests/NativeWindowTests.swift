import AppKit
import SwiftUI
import Testing
import WebKit
@testable import HarnessMac

// Opt in only on an interactive Mac. Use a separate process for this filter.
// The test sends input directly to its own NSPanel, never through the system
// event stream. It reads AX attributes only for the current process.
@MainActor
private final class Frames: NSObject {
    private(set) var ticks = [ContinuousClock.Instant]()
    var count: Int { ticks.count }
    @objc func tick(_ link: CADisplayLink) { ticks.append(.now) }
}

@MainActor @Observable
private final class Reads {
    var count = [0, 0]
    var error: Error?

    func stream(_ i: Int, _ model: RigState) -> Task<Void, Never> {
        let target = model.target, project = model.source
        let client = RigState()
        client.context = model.context
        return Task {
            do {
                while !Task.isCancelled {
                    let reply = try await client.rpc("session.resume", target, project:project)
                    guard reply.str("sessionId") == target.str("sessionId") else { throw BridgeError.failed }
                    count[i] += 1
                    try await Task.sleep(for:.milliseconds(40))
                }
            } catch {
                if !Task.isCancelled { self.error = error }
            }
        }
    }
}

@MainActor
private func onscreen(_ panel: NSPanel) -> Bool {
    guard panel.isVisible,
          let info = CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(panel.windowNumber)) as? [Record],
          let own = info.first, own.int(kCGWindowOwnerPID as String) == getpid() else { return false }
    return own[kCGWindowIsOnscreen as String] as? Bool == true
}

@MainActor
private func ax(_ element: AXUIElement, _ key: String) -> AnyObject? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success else { return nil }
    return value
}

@MainActor
private func findAX(_ phrase: String, role: String? = nil) -> AXUIElement? {
    func search(_ node: AXUIElement, _ depth: Int) -> AXUIElement? {
        guard depth < 40 else { return nil }
        let nodeRole = ax(node,kAXRoleAttribute) as? String
        // Look for real native controls. The web document can contain the
        // same wording as the native review panel in a different AX process.
        guard nodeRole != "AXWebArea" else { return nil }
        if role == nil || nodeRole == role {
            for name in [kAXTitleAttribute,kAXDescriptionAttribute,kAXValueAttribute] {
                if let text = ax(node,name) as? String, text.contains(phrase) { return node }
            }
        }
        for child in ax(node,depth==0 ? kAXWindowsAttribute : kAXChildrenAttribute) as? [AXUIElement] ?? [] {
            if let result = search(child,depth+1) { return result }
        }
        return nil
    }
    return search(AXUIElementCreateApplication(getpid()),0)
}

// SwiftUI exposes AX actions dynamically. Invoke the control directly inside
// this process, without sending system input or asking for AX permission.
@MainActor
private func press(_ node: NSObject, _ phrases: [String], depth: Int = 0) -> Bool {
    func value(_ key: String) -> Any? {
        node.responds(to:NSSelectorFromString(key)) ? node.value(forKey:key) : nil
    }
    guard depth < 32 else { return false }
    if value("accessibilityRole") as? String == kAXButtonRole {
        let label = ["accessibilityLabel","accessibilityTitle","accessibilityValue"]
            .compactMap { value($0) as? String }.joined(separator:" ")
        if phrases.allSatisfy({ label.contains($0) }) {
            return (node as AnyObject).accessibilityPerformPress?() == true
        }
    }
    let children = value("accessibilityChildrenInNavigationOrder") ?? value("accessibilityChildren")
    return (children as? [NSObject] ?? []).contains { press($0,phrases,depth:depth+1) }
}

@MainActor
private func descendant<T: NSView>(_ type: T.Type, in view: NSView) -> T? {
    if let result = view as? T { return result }
    for child in view.subviews {
        if let result = descendant(type, in:child) { return result }
    }
    return nil
}

@MainActor
private func waitFor(_ label: String, _ condition: () -> Bool) async throws {
    let deadline = ContinuousClock.now.advanced(by:.seconds(3))
    repeat {
        if condition() { return }
        try await Task.sleep(for:.milliseconds(10))
    } while ContinuousClock.now < deadline
    try #require(condition(), "\(label)")
}

@MainActor
private func confirmSheet(_ title: String, on panel:NSPanel, model:RigState) async throws {
    try await waitFor("presented \(title) sheet") {
        panel.attachedSheet?.isVisible == true && findAX(title,role:kAXButtonRole) != nil
    }
    let sheet = try #require(panel.attachedSheet?.contentView)
    try #require(press(sheet,[title]))
    try await waitFor("dismissed \(title) sheet") { !model.busy && panel.attachedSheet == nil }
    // The diagnostic nonactivating panel does not automatically regain key
    // status when AppKit finishes dismissing its sheet.
    panel.makeKey()
    try await waitFor("focused workspace") { panel.isKeyWindow }
}

@MainActor
private func measureFrames(_ name: String, _ frame: Frames, _ reads: Reads,
                           _ action: (Int) async throws -> Void) async throws {
    let before = reads.count
    var ready = [Double](), values = [Double]()
    for i in 0..<26 {
        let start = ContinuousClock.now
        try await action(i)
        let verified = start.duration(to:.now).components
        if i >= 2 { ready.append(Double(verified.seconds)*1000 + Double(verified.attoseconds)/1e15) }
        let goal = frame.count + 2
        try await waitFor("two display callbacks") { frame.count >= goal }
        let delta = start.duration(to:frame.ticks[goal - 1]).components
        if i >= 2 { values.append(Double(delta.seconds) * 1000 + Double(delta.attoseconds) / 1e15) }
    }
    if let error = reads.error { throw error }
    let a = reads.count[0] - before[0], b = reads.count[1] - before[1]
    try #require(a > 0 && b > 0)
    let samples = values.sorted()
    ready.sort()
    print(String(format:"%@, n=24, median %.1f ms, nearest-rank p95 %.1f ms",
                 name, (ready[11] + ready[12])/2, ready[22]))
    print(String(format:"%@ + two display callbacks, n=24, median %.1f ms, nearest-rank p95 %.1f ms, stream reads %d/%d",
                 name, (samples[11] + samples[12])/2, samples[22], a, b))
}

@Test(.enabled(if: ProcessInfo.processInfo.environment["RIG_NATIVE_WINDOW_TEST"] == "1"))
@MainActor
func nativeRigWindow() async throws {
    try await withTimingProfile(isolatedWindow:true) { model in
        let reads = Reads()
        let feature = try #require(model.items.first { $0.str("reference") == "DEV-284" })
        let incident = try #require(model.items.first { $0.str("reference") == "INC-42" })
        try await model.selectTask(feature)
        model.next = "Review retry backoff"
        model.notes["blocker"] = "Waiting for metrics"
        model.dirtyNote = true
        try await model.saveNote()
        let first = reads.stream(0,model)
        defer { first.cancel() }
        try await model.selectTask(incident)
        let second = reads.stream(1,model)
        defer { second.cancel() }
        let app = NSApplication.shared
        app.finishLaunching()
        let panel = NSPanel(contentRect:NSRect(x:0,y:0,width:1200,height:800), styleMask:[.titled,.nonactivatingPanel],
                            backing:.buffered, defer:false)
        panel.isReleasedWhenClosed = false
        panel.hidesOnDeactivate = false
        panel.appearance = NSAppearance(named:.darkAqua)
        panel.isRestorable = true // The production view must opt out.
        panel.title = "Rig • Synthetic client checks"
        panel.level = .floating
        let host = NSHostingView(rootView:RigWorkspace(model:model,assistant:false).environment(\.scenePhase,.active))
        panel.contentView = host
        panel.center()
        panel.orderFrontRegardless()
        panel.makeKey()
        defer { panel.close() }
        let clock = Frames()
        let link = host.displayLink(target:clock,selector:#selector(Frames.tick(_:)))
        link.add(to:.main,forMode:.common)
        defer { link.invalidate() }
        try await Task.sleep(for:.milliseconds(200))
        try await waitFor("on-screen active diagnostic panel") {
            panel.isKeyWindow && app.isActive && onscreen(panel) && clock.count > 2
        }
        host.layoutSubtreeIfNeeded()
        try #require(!panel.isRestorable)
        try #require(host.effectiveAppearance.bestMatch(from:[.darkAqua,.aqua]) == .darkAqua)
        try #require(findAX("Open Rig Assistant",role:kAXButtonRole) != nil)
        try await waitFor("accessibility control for temporary read") { findAX("Show for up to") != nil }
        try await waitFor("incident control mounted") { descendant(MetricWindowGuard.self,in:host) != nil }
        let monitor = try #require(descendant(MetricWindowGuard.self,in:host))
        let overlay = try #require(monitor.overlay as? QueueMetricOverlay)
        let scope = try #require(QueueMetricScope(model))
        let pending = overlay.begin(scope)
        let reply = try await Bridge.transient(scope.request())
        panel.orderOut(nil)
        overlay.receive(reply,id:pending,current:scope)
        try #require(overlay.window == nil)
        panel.orderFrontRegardless()
        panel.makeKey()
        // SwiftUI may still be processing deactivation when AppKit first
        // reports the key window. Let focus and layout settle before pressing.
        let reopened = clock.count
        try await waitFor("reopened panel") {
            panel.isKeyWindow && panel.isVisible && app.isActive && clock.count > reopened + 3
        }
        host.layoutSubtreeIfNeeded()
        monitor.scrollToVisible(monitor.bounds)
        try await waitFor("visible temporary control") { !monitor.visibleRect.isEmpty }
        try #require(press(host,["Show for up to"]))
        try await waitFor("temporary read accepted by the current control") { overlay.window != nil }
        try await waitFor("current, unexpired temporary read") { overlay.visible(in:scope) != nil }
        try await waitFor("temporary metric in native accessibility tree") {
            findAX("1387") != nil || findAX("1,387") != nil
        }
        panel.orderOut(nil)
        try #require(overlay.window == nil)
        panel.orderFrontRegardless()
        panel.makeKey()
        try await waitFor("accessibility value removed") {
            findAX("Show for up to") != nil && findAX("1387") == nil && findAX("1,387") == nil
        }
        print("Window order-out invalidated a pending and displayed read. AX clear on reopen.")
        try #require(findAX("DEV-284",role:kAXButtonRole) != nil)
        try #require(!feature.str("projectName").isEmpty)
        try #require(press(host,["DEV-284","Blocked",feature.str("projectName")]))
        try await waitFor("pressed blocked task restored checkpoint") {
            !model.busy && model.notes["blocker"] == "Waiting for metrics" && model.work.str("taskId") == feature.str("taskId")
        }
        print("AX pressed the blocked DEV-284 button identified by project. Saved blocker restored.")
        try #require(model.next == "Review retry backoff")
        try await measureFrames("Workspace button press to task-specific AX control",clock,reads) { i in
            let item = i.isMultiple(of:2) ? incident : feature
            let control = i.isMultiple(of:2) ? "Prepare update" : "Design from change"
            try #require(press(host,[item.str("reference"),item.str("projectName")]))
            try await waitFor("task resumed in desktop") {
                !model.busy && model.work.str("taskId") == item.str("taskId") &&
                findAX(control,role:kAXButtonRole) != nil
            }
        }
        try await model.readEvidence()
        try await model.simulate()
        try await model.preview()
        try await confirmSheet("Create private design",on:panel,model:model)
        let quote = "Retry server errors twice with exponential backoff."
        let block = try #require(model.body.rows("blocks").first { $0.str("text") == quote })
        model.comment = ["anchor":["blockId":block.str("id"),"from":0,"to":quote.count,"quote":quote],"message":"How long?"]
        try await confirmSheet("Post comment",on:panel,model:model)
        try await waitFor("discussion opened") { findAX("Lab retry suggestion",role:kAXButtonRole) != nil }
        try #require(press(host,["Lab retry suggestion"]))
        try await waitFor("review prepared") { !model.busy && !model.suggestion.str("before").isEmpty }
        try await waitFor("mounted editor") { model.editor.generation == model.body.str("generation") && !model.editor.generation.isEmpty }
        let web = try #require(model.editor.view)
        for label in ["How long?","Original wording","Suggested wording","Document zoom","Filter comments"] {
            try await waitFor("missing review control \(label)") { findAX(label) != nil }
        }
        try #require(press(host,["Focus editor"]))
        try await waitFor("keyboard focus moved to editor") {
            guard let focus = panel.firstResponder as? NSView else { return false }
            return focus === web || focus.isDescendant(of:web)
        }
        try #require(web.window === panel && !web.isHiddenOrHasHiddenAncestor && !web.visibleRect.isEmpty)
        let visibility = try await web.evaluateJavaScript("document.visibilityState") as? String
        print("Mounted WebKit visibility: \(visibility ?? "unknown"). Measuring glyph layout and native display callbacks.")
        _ = try await web.evaluateJavaScript("""
            const editorBody = document.querySelector('.ProseMirror');
            editorBody.focus();
            getSelection().collapse(editorBody.querySelector(':scope > p').firstChild,0);
            const originalLength = editorBody.textContent.length;
            let keyCount=0;
            editorBody.addEventListener('input', e => { if (e.data === 'x') keyCount++ });
            function verifiedGlyph() {
                const {anchorNode: node, anchorOffset: end} = getSelection();
                if (!editorBody.contains(node) || !end || !keyCount ||
                    editorBody.textContent.length !== originalLength+keyCount ||
                    node.textContent[end-1] !== 'x') return 0;
                const glyph = document.createRange();
                glyph.setStart(node,end-1);
                glyph.setEnd(node,end);
                const rect = glyph.getBoundingClientRect();
                return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight ? keyCount : 0;
            }
            true
            """)
        try await Task.sleep(for:.milliseconds(100))
        try await measureFrames("Native key to WKWebView text and forced glyph layout",clock,reads) { i in
            let event = try #require(NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:[],
                timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:panel.windowNumber,context:nil,
                characters:"x",charactersIgnoringModifiers:"x",isARepeat:false,keyCode:7))
            web.keyDown(with:event)
            for _ in 0..<100 {
                if try await web.evaluateJavaScript("verifiedGlyph()") as? Int == i + 1 { return }
                try await Task.sleep(for:.milliseconds(2))
            }
            let state = try await web.evaluateJavaScript("""
                [keyCount,verifiedGlyph(),editorBody.textContent.length-originalLength,document.visibilityState,
                    document.activeElement===editorBody,editorBody.isConnected].join(',')
                """) as? String
            Issue.record("Missing input \(i+1) (received, layout, delta, visibility, focus, mounted): \(state ?? "unknown")")
            throw BridgeError.failed
        }
        try #require(onscreen(panel))
        let client = try #require((panel.firstResponder as? NSView)?.inputContext?.client)
        let insert = NSRange(location:NSNotFound,length:0)
        client.setMarkedText("再", selectedRange:NSRange(location:1,length:0), replacementRange:insert)
        try await Task.sleep(for:.milliseconds(70))
        client.insertText("再試行",replacementRange:insert)
        try await Task.sleep(for:.milliseconds(200))
        let composed = try await web.evaluateJavaScript("editorBody.textContent.includes('再試行')")
        try #require(composed as? Bool == true)
        print("Native text input client accepted marked and committed content.")
        try await Task.sleep(for:.milliseconds(100))
        let split = try #require(NSEvent.keyEvent(with:.keyDown,location:.zero,modifierFlags:[],
            timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:panel.windowNumber,context:nil,
            characters:"\r",charactersIgnoringModifiers:"\r",isARepeat:false,keyCode:36))
        web.keyDown(with:split)
        try await Task.sleep(for:.milliseconds(200))
        _ = await model.editor.flushed()
        try await waitFor("profile-bound draft saved") {
            !model.busy && model.draftBody.rows("blocks").contains { $0.str("text").contains("再試行") }
        }
        let clean = await model.editor.flushed()
        try #require(clean)
        try #require(model.draftBody.rows("blocks").count == model.body.rows("blocks").count + 1)
        let selection = model.draftBody.obj("selection")
        try #require(!selection.str("blockId").isEmpty)
        let original = model.draftBody.str("draftId")
        try await model.readDocument(model.body.str("documentId"))
        let restored = model.draftBody.obj("selection")
        try #require(model.draftBody.str("draftId") == original && restored.str("blockId") == selection.str("blockId"))
        try #require(restored.int("from") == selection.int("from") && restored.int("to") == selection.int("to"))
        try await waitFor("recovered WebKit generation") { model.editor.generation == model.body.str("generation") }
        let recovered = try await web.evaluateJavaScript("document.querySelector('.ProseMirror').textContent.includes('再試行')")
        try #require(recovered as? Bool == true)
        let restoredClean = await model.editor.flushed()
        try #require(restoredClean)
        print("Paragraph split, saved draft and selection restored.")
        try #require(!panel.isRestorable)
        try await model.selectTask(incident)
        try await waitFor("incident mounted before close") { descendant(MetricWindowGuard.self,in:host) != nil }
        let last = try #require(descendant(MetricWindowGuard.self,in:host)?.overlay as? QueueMetricOverlay)
        let outstanding = last.begin(scope)
        panel.close()
        last.receive(reply,id:outstanding,current:scope)
        try #require(!panel.isVisible && last.window == nil)
    }
}
