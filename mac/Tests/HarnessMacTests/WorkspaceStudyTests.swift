import AppKit
import SwiftUI
import Testing
@testable import HarnessMac

// Host the same root used by HarnessMac in a non-key, offscreen window.
// The daemon and all project data belong to withTimingProfile's temporary home.
@Test(.enabled(if:ProcessInfo.processInfo.environment["RIG_MAC_TEST"] == "1"))
@MainActor
func studyWorkspaceWithPrivateDaemon() async throws {
    _ = NSApplication.shared
    // Rendering starts SwiftUI tasks outside the parent task-local scope.
    // Capture in a dedicated process and verify the real briefing arrived.
    let capture = ProcessInfo.processInfo.environment["RIG_CAPTURE_STUDY"] == "1"
    try await withTimingProfile(isolatedWindow:capture) { model in
        let window = NSWindow(contentRect:NSRect(x:0,y:0,width:1320,height:820),styleMask:.borderless,
                              backing:.buffered,defer:false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        let host = NSHostingView(rootView:RigWorkspace(model:model))
        window.isRestorable = true
        window.contentView = host
        @MainActor func render(_ name:String) async throws {
            try await Task.sleep(for:.milliseconds(240))
            host.layoutSubtreeIfNeeded()
            #expect(!window.isVisible)
            #expect(!window.isRestorable)
            #expect(host.bounds.width > 800)
            if capture {
                try #require(model.notice.isEmpty)
                if name == "assistant" { try #require(!model.briefingSummary.isEmpty) }
                let rep = try #require(host.bitmapImageRepForCachingDisplay(in:host.bounds))
                host.cacheDisplay(in:host.bounds,to:rep)
                let data = try #require(rep.representation(using:.png,properties:[:]))
                let url = FileManager.default.temporaryDirectory.appendingPathComponent("rig-study-\(UUID())-\(name).png")
                try data.write(to:url,options:.withoutOverwriting)
                print("Synthetic \(name) \(url.path)")
            }
        }
        if capture {
            for _ in 0..<100 {
                if !model.briefingSummary.isEmpty || !model.notice.isEmpty { break }
                try await Task.sleep(for:.milliseconds(35))
            }
        }
        try await render("assistant")
        let scope = model.activeProject
        model.question = "Open DEV-284"
        try await model.ask()
        #expect(model.recentRequests == ["Open DEV-284"])
        model.activeProject = ""
        #expect(model.recentRequests.isEmpty)
        model.activeProject = scope
        try await model.selectTask(try #require(model.assistantTasks.first { $0.str("reference") == "DEV-284" }))
        try await model.simulate()
        #expect(model.simulation.rows("attempts").map { $0.int("status") } == [503,503,200])
        model.next = "Review the retry budget"
        model.edited(note:true)
        try await model.saveNote()
        try await render("desktop")
        let savedSession = model.session
        model.next += " — practice notex"
        model.edited(note:true)
        try await model.selectTask(try #require(model.assistantTasks.first { $0.str("reference") == "INC-42" }))
        let incidentSession = model.session
        for size in [NSSize(width:840,height:590), NSSize(width:1320,height:820)] {
            window.setContentSize(size)
            try await render("incident-\(Int(size.width))")
            #expect(host.bounds.size == size)
            #expect(model.session == incidentSession && model.source == scope)
            #expect(model.lab.obj("incident").int("p95Ms") == 2400)
        }
        try await model.selectTask(try #require(model.assistantTasks.first { $0.str("reference") == "DEV-284" }))
        #expect(model.session == savedSession)
        #expect(model.next == "Review the retry budget — practice notex")
        #expect(model.checkpoint.obj("checkpoint").str("nextStep") == "Review the retry budget")
        model.clear()
        #expect(model.recentRequests.isEmpty && !model.selected && model.lab.isEmpty)
        let reopened = RigState()
        try await reopened.refresh()
        #expect(reopened.recentRequests.isEmpty && !reopened.selected && reopened.lab.isEmpty)
        #expect(!reopened.assistantTasks.isEmpty)
    }
}

// AppKit callbacks require the disposable profile as the process default.
// Run in its own test process, like nativeRigWindow, without showing the window.
@Test(.enabled(if:ProcessInfo.processInfo.environment["RIG_FIELD_TEST"] == "1"))
@MainActor
func nativeDraftFieldRoundTrip() async throws {
    _ = NSApplication.shared
    try await withTimingProfile(isolatedWindow:true) { model in
        let feature = try #require(model.assistantTasks.first { $0.str("reference") == "DEV-284" })
        let incident = try #require(model.assistantTasks.first { $0.str("reference") == "INC-42" })
        try await model.selectTask(feature)
        let session = model.session
        model.next = "Review the retry budget"
        model.edited(note:true)
        try await model.saveNote()
        let window = NSWindow(contentRect:NSRect(x:0,y:0,width:1320,height:820),styleMask:.borderless,
                              backing:.buffered,defer:false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        let host = NSHostingView(rootView:RigWorkspace(model:model,assistant:false))
        window.contentView = host
        try await Task.sleep(for:.milliseconds(240))
        host.layoutSubtreeIfNeeded()
        // Exercise the SwiftUI binding via its own AppKit field editor. This
        // non-key window never receives input from the system event stream.
        @MainActor func input(_ view:NSView) -> NSTextField? {
            if let field = view as? NSTextField, field.isEditable, field.stringValue == model.next { return field }
            for child in view.subviews {
                if let field = input(child) { return field }
            }
            return nil
        }
        let field = try #require(input(host))
        try #require(window.makeFirstResponder(field))
        let editor = try #require(field.currentEditor() as? NSTextView)
        editor.insertText(" — practice note", replacementRange:NSRange(location:editor.string.utf16.count,length:0))
        for _ in 0..<200 {
            if model.draft.str("revision") == "1" && !model.busy { break }
            try await Task.sleep(for:.milliseconds(20))
        }
        try #require(model.next == "Review the retry budget — practice note" && !model.dirtyNote)
        try #require(field.currentEditor() === editor && field.isEnabled)
        editor.insertText("x", replacementRange:NSRange(location:editor.string.utf16.count,length:0))
        try await Task.sleep(for:.milliseconds(80))
        try await model.selectTask(incident)
        try await model.selectTask(feature)
        #expect(model.session == session && !window.isVisible)
        #expect(model.next == "Review the retry budget — practice notex")
        #expect(model.draft.str("revision") == "2" && model.notice.isEmpty)
        #expect(model.checkpoint.obj("checkpoint").str("nextStep") == "Review the retry budget")
    }
}

@Test @MainActor
func protectUnsentDiscussionOnSwitch() async throws {
    let model = RigState()
    model.reply = "Is the proposed behavior backwards compatible?"
    do { try await model.leave(); Issue.record("Switch accepted an unsent reply") }
    catch let error as RequestError { #expect(error.code == "DRAFT_PENDING") }
    #expect(!model.reply.isEmpty)
    model.reply = ""
    model.suggestion = ["after":"Proposed wording"]
    model.replacement = "Edited wording"
    #expect(model.pendingDiscussion)
    model.replacement = model.suggestion.str("after")
    #expect(!model.pendingDiscussion)
    try await model.leave()
}
