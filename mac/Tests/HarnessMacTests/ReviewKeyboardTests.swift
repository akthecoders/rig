import AppKit
import SwiftUI
import Testing
import WebKit
@testable import HarnessMac

// Bind callbacks to a disposable profile in a dedicated runner. Deliver
// keyboard events only to this process's hidden, non-activating panel.
@Test(.enabled(if: ProcessInfo.processInfo.environment["RIG_NAV_TEST"] == "1"))
@MainActor
func reviewKeyboardNavigation() async throws {
    _ = NSApplication.shared
    try await withTimingProfile(isolatedWindow:true) { model in
        let feature = try #require(model.assistantTasks.first { $0.str("reference") == "DEV-284" })
        try await model.selectTask(feature)
        try await model.simulate()
        try await model.preview()
        try await model.confirmPreview()
        let document = model.body.str("documentId")
        let quote = "Retry server errors twice with exponential backoff."
        let block = try #require(model.body.rows("blocks").first { $0.str("text") == quote })
        model.comment = ["anchor":["blockId":block.str("id"),"from":0,"to":quote.count,"quote":quote],
                         "message":"How long will the retries take?"]
        try await model.postComment()
        try await model.inspect()
        let thread = model.discussion.str("threadId"), suggestion = model.suggestion.str("suggestionId")
        // Only the fixture setup above selects work directly. Start the route
        // from Assistant at a width where the Activity shortcut is absent.
        try await model.home()
        try #require(!model.selected && model.body.isEmpty && model.assistantTasks.count == 2)
        try #require(!NSApp.isFullKeyboardAccessEnabled, "This route tests the default Mac button-skipping key loop.")

        let panel = NSPanel(contentRect:NSRect(x:0,y:0,width:1090,height:700),
                            styleMask:[.titled,.nonactivatingPanel],backing:.buffered,defer:false)
        panel.isReleasedWhenClosed = false
        let host = NSHostingView(rootView:RigWorkspace(model:model))
        panel.contentView = host
        defer { panel.close() }

        @MainActor func waitFor(_ label:String, _ condition:() -> Bool) async throws {
            for _ in 0..<200 {
                if condition() { return }
                try await Task.sleep(for:.milliseconds(20))
            }
            try #require(condition(), "\(label)")
        }
        @MainActor func key(_ char:String, _ code:UInt16, _ flags:NSEvent.ModifierFlags = [.command,.option]) async throws {
            @MainActor func event(_ type:NSEvent.EventType) throws -> NSEvent {
                try #require(NSEvent.keyEvent(with:type,location:.zero,modifierFlags:flags,
                    timestamp:ProcessInfo.processInfo.systemUptime,windowNumber:panel.windowNumber,context:nil,
                    characters:char,charactersIgnoringModifiers:char,isARepeat:false,keyCode:code))
            }
            let down = try event(.keyDown)
            if flags.contains(.command) {
                try #require(panel.performKeyEquivalent(with:down))
            } else {
                panel.sendEvent(down)
                panel.sendEvent(try event(.keyUp))
            }
            try await Task.sleep(for:.milliseconds(120))
        }

        // A hidden panel has no system key window. Ask AppKit to traverse
        // its real key loop for native buttons. Deliver shortcuts, Space,
        // editor keys and editable-field Tab events directly to this panel.
        @MainActor func nativeStep(backward:Bool = false) async throws {
            host.layoutSubtreeIfNeeded()
            panel.recalculateKeyViewLoop()
            let previous = panel.firstResponder
            if previous === panel { panel.selectKeyView(following:host) }
            else if backward { panel.selectPreviousKeyView(nil) }
            else { panel.selectNextKeyView(nil) }
            try await Task.sleep(for:.milliseconds(75))
            let target = try #require(panel.firstResponder as? NSView)
            try #require(target !== previous && target.window === panel && target.visibleRect.intersects(target.bounds))
        }
        try await Task.sleep(for:.milliseconds(250))
        try await key("2",19,[.command,.shift])
        try await nativeStep()
        let firstTask = try #require(panel.firstResponder as? NSView)
        try await nativeStep()
        try await nativeStep(backward:true)
        try #require(panel.firstResponder === firstTask)
        try await key(" ",49,[])
        try await waitFor("Selected DEV-284") {
            !model.busy && model.selected && model.work.str("taskId") == feature.str("taskId")
        }
        try #require(model.documents.first?.str("documentId") == document)
        // Other task → Behavior → Checkpoint → Documents.
        for _ in 0..<4 { try await nativeStep() }
        try await key(" ",49,[])
        try #require(field("New document title",in:host) != nil)
        // Lab sources → Files → Activity (Guide-capable daemon) → first document.
        let tabSteps = model.capabilities.contains("macGuide.v1") ? 4 : 3
        for _ in 0..<tabSteps { try await nativeStep() }
        try await key(" ",49,[])
        try await waitFor("Mounted RFC-12") {
            !model.busy && model.body.str("documentId") == document &&
            model.body.str("title").hasPrefix("RFC-12") && !model.editor.generation.isEmpty &&
            model.editor.generation == model.body.str("generation")
        }
        try #require(model.discussion.isEmpty && model.threads.count == 1)
        try await Task.sleep(for:.milliseconds(180))
        let web = try #require(model.editor.view)
        @MainActor func inEditor() -> Bool {
            guard let view = panel.firstResponder as? NSView else { return false }
            return view === web || view.isDescendant(of:web)
        }
        @MainActor func field(_ label:String, in view:NSView) -> NSTextField? {
            if let f = view as? NSTextField, f.isEditable, f.placeholderString == label { return f }
            for child in view.subviews {
                if let result = field(label,in:child) { return result }
            }
            return nil
        }
        @MainActor func checkWebFocus(_ expected:String) async throws {
            try #require(inEditor())
            let target = try await web.evaluateJavaScript("""
                (() => {
                    const a = document.activeElement, style = getComputedStyle(a);
                    if (style.outlineStyle !== 'solid' || parseFloat(style.outlineWidth) < 2) return 'no outline';
                    if (a.closest('figure') && !a.hasAttribute('data-control-focus')) return 'no focus marker';
                    return a.getAttribute('aria-label') || a.textContent;
                })()
                """)
            try #require(target as? String == expected)
        }
        @MainActor func verifyInspection() async throws {
            try await waitFor("Inspected the original pending suggestion") {
                !model.busy && model.suggestion.str("suggestionId") == suggestion
            }
            #expect(model.suggestion.str("before") == quote && model.suggestion.str("after").contains("6 seconds"))
            #expect(model.reply.isEmpty && !model.pendingDiscussion && model.draftBody.isEmpty)
            // Return as soon as the response lands, before a delayed
            // comparison can take the first responder back.
            try await key("1",18)
            try await checkWebFocus("Document body")
        }

        try await key("1",18)
        try await checkWebFocus("Document body")
        for modifiers:NSEvent.ModifierFlags in [[],.option] {
            for label in ["Retry delay","Exponential","Fixed"] {
                try await key("\t",48,modifiers)
                try await checkWebFocus(label)
            }
            for label in ["Exponential","Retry delay","Document body"] {
                try await key("\u{19}",48,modifiers.union(.shift))
                try await checkWebFocus(label)
            }
        }
        let unchanged = try await web.evaluateJavaScript("""
            document.querySelector('figure input').value === '2' &&
            document.querySelector('figure [aria-pressed=true]').textContent === 'Exponential' &&
            document.querySelector('figure output').textContent.includes('6s / 10s')
            """)
        #expect(unchanged as? Bool == true)

        // Tab can leave the last embedded control. The Threads shortcut
        // reaches the quote and reverse traversal reaches its filter.
        for _ in 0..<4 { try await key("\t",48,[]) }
        try #require(!inEditor())
        let filter = try #require(panel.firstResponder as? NSView)
        try await key("1",18)
        try await checkWebFocus("Document body")
        try await key("2",19)
        try #require(!inEditor() && model.discussion.isEmpty && panel.firstResponder !== filter)
        try await nativeStep(backward:true)
        try #require(panel.firstResponder === filter)
        @MainActor func commentFilter(_ view:NSView) -> NSSegmentedControl? {
            if let control = view as? NSSegmentedControl, control.segmentCount == 2,
               control.label(forSegment:0) == "Open" { return control }
            for child in view.subviews {
                if let control = commentFilter(child) { return control }
            }
            return nil
        }
        let picker = try #require(commentFilter(host))
        try #require(picker.selectedSegment == 0)
        try await key("\u{f703}",124,[.function,.numericPad])
        try #require(picker.selectedSegment == 1)
        try await key("\u{f702}",123,[.function,.numericPad])
        try #require(picker.selectedSegment == 0)
        try await nativeStep()
        try await key(" ",49,[])
        try await waitFor("Opened thread") { !model.busy && model.discussion.str("threadId") == thread }
        try await nativeStep()
        try #require(field("Reply to thread",in:host)?.currentEditor() != nil)
        try await key("\t",48,[])
        try await key(" ",49,[])
        try await verifyInspection()
        try await model.readThread(thread)
        try await Task.sleep(for:.milliseconds(150))
        try await key("3",20)
        try await verifyInspection()

        // Each direction should reach the enabled Inspect button, even
        // when macOS would skip buttons or Option-Tab would insert a tab.
        for reverse in [false,true] {
            for option in [false,true] {
                try await model.readThread(thread)
                try await Task.sleep(for:.milliseconds(150))
                let label = reverse ? "Your proposed wording" : "Reply to thread"
                let input = try #require(field(label,in:host))
                try #require(panel.makeFirstResponder(input))
                var flags:NSEvent.ModifierFlags = option ? [.option] : []
                if reverse { flags.insert(.shift) }
                try await key(reverse ? "\u{19}" : "\t",48,flags)
                try #require(model.reply.isEmpty && model.replacement.isEmpty && input.currentEditor() == nil)
                try await key(" ",49,[])
                try await verifyInspection()
            }
        }

        // A pending reply must never be dropped, submitted, or turned into
        // an inspection. Only modify the disposable local field in this test.
        try await model.readThread(thread)
        model.reply = "Unsent"
        try await Task.sleep(for:.milliseconds(150))
        try await key("2",19)
        let reply = try #require(field("Reply to thread",in:host))
        try #require(reply.currentEditor() != nil)
        try await key("\t",48,[.option])
        #expect(model.reply == "Unsent" && model.suggestion.isEmpty)
        let saved = try await model.rpc("thread.get",model.discussionIDs,scoped:true)
        #expect(saved.str("threadRevision") == "1" && saved.str("pendingSuggestionId") == suggestion)
        let current = try await model.rpc("document.get",model.documentID,scoped:true)
        #expect(current.str("revision") == "1" && current.rows("drafts").isEmpty)
        #expect(!panel.isVisible)
    }
}
