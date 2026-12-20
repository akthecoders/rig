import Foundation
import SwiftUI
import WebKit

/// This bridge only exchanges presentation data and bounded edit intents.
/// The native client supplies the session and owns every RPC and confirmation.
@MainActor @Observable
final class EditorLink {
    @ObservationIgnored weak var view: WKWebView?
    fileprivate(set) var generation = ""
    fileprivate(set) var documentID = ""
    fileprivate(set) var failedGeneration:String?
    @ObservationIgnored fileprivate var retry:(() -> Void)?
    func retryRender() { retry?() }

    func displays(_ id:String, generation expected:String) -> Bool {
        !expected.isEmpty && generation == expected && documentID == id && view?.isHidden == false
    }

    var hasFocus: Bool {
        guard let view, let current = view.window?.firstResponder as? NSView else { return false }
        return current === view || current.isDescendant(of:view)
    }

    // WebKit can keep the window's first responder even after SwiftUI
    // updates its focus binding. Relinquish only this editor's focus.
    func leaveFocus() -> Bool {
        !hasFocus || view?.window?.makeFirstResponder(nil) == true
    }

    func focusBody() {
        guard let view, !generation.isEmpty, view.url == DocumentEditor.index,
              view.window?.makeFirstResponder(view) == true else { return }
        view.evaluateJavaScript("""
            if (document.getElementById('composer')?.hidden === false) document.getElementById('message')?.focus();
            else document.querySelector('[role="textbox"][contenteditable="true"]')?.focus();
            """,completionHandler:nil)
    }

    /// Navigation waits if an edit is still being acknowledged. Never resubmit a commit.
    func flushed() async -> Bool {
        guard let view else { return true }
        // A masked replacement has never accepted edits. Navigating again
        // is safe while it renders, including after a failed load.
        if generation.isEmpty && view.isHidden { return true }
        let previous = generation
        guard !previous.isEmpty && !view.isHidden else { return false }
        do {
            let pending = try await view.evaluateJavaScript("window.rigDocument.flush()")
            return self.view === view && previous == generation && !view.isHidden && (pending as? Bool) == false
        } catch { return false }
    }
}

struct DocumentEditor: NSViewRepresentable {
    // SwiftPM's debug accessor may fall back to the original build directory.
    // A packaged app must only load the editor sealed inside its own bundle.
    static let index: URL? = {
        let assets: Bundle
        if Bundle.main.bundleURL.pathExtension == "app" && Bundle.main.bundleIdentifier == "org.rig.HarnessMac" {
            guard let url = Bundle.main.url(forResource:"HarnessMac_HarnessMac",withExtension:"bundle"),
                  let embedded = Bundle(url:url) else { return nil }
            assets = embedded
        } else {
            assets = Bundle.module
        }
        return assets.url(forResource:"index",withExtension:"html",subdirectory:"Review")
    }()
    var payload: Record
    var link: EditorLink
    var pageZoom: CGFloat = 1
    var acceptsRender: (@MainActor (String,String) -> Bool)? = nil
    var onMessage: (String, Record, @escaping ([String]?) -> Void) -> Void

    @MainActor
    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        var input: DocumentEditor
        var loaded = false
        private var rendering:UUID?
        private var renderDeadline:Task<Void,Never>?
        private var pageNavigation:WKNavigation?
        private var restoreEditorFocus = false
        private weak var focusAfterMask:NSResponder?
        private weak var focusWindow:NSWindow?
        let resource = DocumentEditor.index
        init(_ input: DocumentEditor) { self.input = input }

        func webView(_ target: WKWebView, decidePolicyFor action: WKNavigationAction,
                     decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            let valid = !loaded && action.targetFrame?.isMainFrame == true && resource != nil && action.request.url == resource
            decisionHandler(valid ? .allow : .cancel)
        }

        func webView(_ target:WKWebView,didStartProvisionalNavigation navigation:WKNavigation!) {
            guard input.link.view === target else { return }
            pageNavigation = navigation
            loaded = false
            stopRender()
            mask(target)
        }

        func webView(_ target: WKWebView, didFinish navigation: WKNavigation!) {
            guard input.link.view === target, navigation === pageNavigation, target.url == resource else { return }
            loaded = true
            refresh()
        }

        private func mask(_ target:WKWebView) {
            let link = input.link
            if !target.isHidden {
                restoreEditorFocus = link.hasFocus
                focusWindow = target.window
            }
            link.generation = ""
            link.documentID = ""
            target.isHidden = true
            target.setAccessibilityHidden(true)
            if restoreEditorFocus { focusAfterMask = target.window?.firstResponder }
        }

        fileprivate func stopRender() {
            renderDeadline?.cancel()
            renderDeadline = nil
            rendering = nil
        }

        fileprivate func failed(_ target:WKWebView) {
            guard input.link.view === target else { return }
            stopRender()
            mask(target)
            restoreEditorFocus = false
            input.link.failedGeneration = input.payload.str("generation")
            input.link.retry = { [weak self, weak target] in
                guard let self, let target, self.input.link.view === target, let resource = self.resource else { return }
                self.loaded = false
                self.input.link.failedGeneration = nil
                target.loadFileURL(resource,allowingReadAccessTo:resource.deletingLastPathComponent())
            }
        }

        func webViewWebContentProcessDidTerminate(_ target:WKWebView) {
            loaded = false
            failed(target)
        }

        func webView(_ target:WKWebView,didFailProvisionalNavigation navigation:WKNavigation!,withError error:Error) {
            guard navigation === pageNavigation else { return }
            loaded = false
            failed(target)
        }

        func webView(_ target:WKWebView,didFail navigation:WKNavigation!,withError error:Error) {
            guard navigation === pageNavigation else { return }
            loaded = false
            failed(target)
        }

        func refresh() {
            guard let target = input.link.view else { return }
            let generation = input.payload.str("generation"), doc = input.payload.str("documentId")
            guard !input.link.displays(doc,generation:generation) else { return }
            if !target.isHidden || !input.link.generation.isEmpty { mask(target) }
            if !loaded, let previous = input.link.failedGeneration, previous != generation {
                if resource != nil { input.link.retryRender() } else { failed(target) }
                return
            }
            guard loaded, rendering == nil, !generation.isEmpty, !doc.isEmpty,
                  input.acceptsRender?(doc,generation) ?? true, input.link.failedGeneration != generation else { return }
            let ticket = UUID()
            rendering = ticket
            renderDeadline = Task { [weak self, weak target] in
                do { try await Task.sleep(for:.seconds(8)) } catch { return }
                guard let self, let target, self.rendering == ticket else { return }
                self.failed(target)
            }
            input.link.failedGeneration = nil
            input.link.retry = nil
            // Only one load is in flight. If the selected document changes
            // again, keep this view hidden until the newest load succeeds.
            let script = """
                window.rigDocument.load(documentData);
                return !document.querySelector('main').hidden &&
                    document.getElementById('title').value === documentData.title &&
                    !!document.querySelector('#editor [contenteditable="true"]');
                """
            target.callAsyncJavaScript(script,arguments:["documentData":input.payload],in:nil,in:.page) { [weak self, weak target] result in
                guard let self, let target, self.input.link.view === target, self.rendering == ticket else { return }
                self.stopRender()
                guard self.input.payload.str("generation") == generation, self.input.payload.str("documentId") == doc else {
                    self.refresh()
                    return
                }
                // SwiftUI may not have delivered the new representable input
                // yet after the model has already selected another document.
                guard self.input.acceptsRender?(doc,generation) ?? true else { return }
                guard self.loaded, target.url == self.resource, case .success(let value) = result, value as? Bool == true else {
                    self.failed(target)
                    return
                }
                let link = self.input.link
                link.documentID = doc
                link.generation = generation
                target.isHidden = false
                target.setAccessibilityHidden(false)
                if self.restoreEditorFocus, let window = self.focusWindow, target.window === window,
                   window.isKeyWindow, window.attachedSheet == nil, window.firstResponder === self.focusAfterMask {
                    link.focusBody()
                }
                self.restoreEditorFocus = false
            }
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard loaded, message.name == "rig", message.webView === input.link.view,
                  let resource, message.frameInfo.isMainFrame, message.frameInfo.request.url == resource,
                  let record = message.body as? Record, record.count == 2,
                  let op = record["operation"] as? String, let fields = record["input"] as? Record,
                  let raw = try? JSONSerialization.data(withJSONObject: fields, options: .withoutEscapingSlashes), raw.count <= 256 * 1024,
                  let generation = fields["generation"] as? String, generation == input.link.generation,
                  let doc = fields["documentId"] as? String, doc == input.payload["documentId"] as? String,
                  input.link.displays(doc,generation:generation),
                  input.acceptsRender?(doc,generation) ?? true else { return }
            let keys = Set(fields.keys).subtracting(["generation", "documentId"])
            switch op {
            case "editor.draft", "editor.commit":
                guard keys.subtracting(["selection"]) == ["editId", "title", "blocks"],
                      let editID = fields["editId"] as? Int, editID > 0, fields["title"] is String,
                      let blocks = fields["blocks"] as? [Record], blocks.count <= 256 else { return }
            case "editor.comment":
                guard keys == ["editId","anchor", "message"], fields["editId"] is Int, fields["anchor"] is Record,
                      let note = fields["message"] as? String, note.unicodeScalars.count <= 2000 else { return }
            case "editor.thread":
                guard keys == ["threadId"], fields["threadId"] is String else { return }
            default: return
            }
            input.onMessage(op, fields) { [weak self] ids in
                guard let self, generation == self.input.link.generation, let editID = fields["editId"] as? Int else { return }
                let reply: Record = ["generation":generation, "editId":editID, "ok":ids != nil, "blockIds":ids ?? []]
                self.input.link.view?.callAsyncJavaScript("window.rigDocument.ack(reply)", arguments: ["reply":reply],
                                                         in: nil, in: .page) { _ in }
            }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeNSView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.userContentController.add(context.coordinator, name: "rig")
        let web = WKWebView(frame: .zero, configuration: config)
        web.appearance = NSAppearance(named:context.environment.colorScheme == .dark ? .darkAqua : .aqua)
        web.pageZoom = pageZoom
        web.navigationDelegate = context.coordinator
        web.allowsLinkPreview = false
        web.isHidden = true
        web.setAccessibilityHidden(true)
        link.view = web
        link.generation = ""
        link.documentID = ""
        link.failedGeneration = nil
        link.retry = nil
        if let index = context.coordinator.resource {
            web.loadFileURL(index, allowingReadAccessTo: index.deletingLastPathComponent())
        } else { context.coordinator.failed(web) }
        return web
    }

    func updateNSView(_ web: WKWebView, context: Context) {
        let appearance:NSAppearance.Name = context.environment.colorScheme == .dark ? .darkAqua : .aqua
        if web.appearance?.name != appearance { web.appearance = NSAppearance(named:appearance) }
        if web.pageZoom != pageZoom { web.pageZoom = pageZoom }
        context.coordinator.input = self
        context.coordinator.refresh()
    }

    static func dismantleNSView(_ web: WKWebView, coordinator: Coordinator) {
        coordinator.stopRender()
        if coordinator.input.link.view === web {
            coordinator.input.link.view = nil
            coordinator.input.link.generation = ""
            coordinator.input.link.documentID = ""
            coordinator.input.link.failedGeneration = nil
            coordinator.input.link.retry = nil
        }
        web.isHidden = true
        web.setAccessibilityHidden(true)
        web.configuration.userContentController.removeScriptMessageHandler(forName: "rig")
        web.stopLoading()
        web.evaluateJavaScript("window.rigDocument?.clear()")
        web.navigationDelegate = nil
    }
}
