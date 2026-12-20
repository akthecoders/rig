import AppKit
import Observation
import SwiftUI
import WebKit

@MainActor @Observable
final class WebGuideImportedCanvas: NSObject, WKNavigationDelegate, WKUIDelegate, WKURLSchemeHandler {
    private(set) var web: WKWebView?
    private(set) var ready = false
    private(set) var unavailable = false

    private static let scheme = "rig-imported-page"
    private static let rules = #"""
    [
      {"trigger":{"url-filter":".*"},"action":{"type":"block"}},
      {"trigger":{"url-filter":"^rig-imported-page://render/[0-9a-f-]+$",
                  "url-filter-is-case-sensitive":true,"resource-type":["document"]},
       "action":{"type":"ignore-previous-rules"}}
    ]
    """#
    private static let world = WKContentWorld.world(name: "rig.imported-page-focus")
    private static let reveal = """
        if (document.documentElement.getAttribute('data-rig-ticket') !== ticket) return false;
        const target = document.getElementById('rig-target-' + identifier);
        if (!target || !target.isConnected || !target.getClientRects().length) return false;
        for (const former of document.querySelectorAll('[data-rig-highlight]')) {
            former.removeAttribute('data-rig-highlight');
        }
        target.setAttribute('data-rig-highlight', '');
        target.scrollIntoView({ block: 'center', inline: 'nearest' });
        const rect = target.getBoundingClientRect();
        return target.hasAttribute('data-rig-highlight') && rect.width > 0 && rect.height > 0 &&
            rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
        """

    @ObservationIgnored private var desired: WebGuideImportedPage?
    @ObservationIgnored private var installID = UUID()
    @ObservationIgnored private var operation: Load?
    @ObservationIgnored private var timeout: Task<Void, Never>?
    @ObservationIgnored var onSelection: (@MainActor (UUID, WebGuideImportedPage.Target) -> Void)?

    private final class Load {
        let page: WebGuideImportedPage
        var navigation: WKNavigation?
        var accepted = false
        var served = false
        var approvedResponse = false
        var committed = false

        init(_ page: WebGuideImportedPage) { self.page = page }
    }

    func install() async {
        guard web == nil else { return }
        let id = UUID()
        installID = id
        do {
            let store: WKContentRuleListStore = WKContentRuleListStore.default()
            let rules: WKContentRuleList? = try await store.compileContentRuleList(forIdentifier: "rig-imported-render-v1",
                                                                                  encodedContentRuleList: Self.rules)
            guard installID == id, !Task.isCancelled else { return }
            guard let rules else { unavailable = true; return }
            let config = WKWebViewConfiguration()
            config.websiteDataStore = .nonPersistent()
            config.defaultWebpagePreferences.allowsContentJavaScript = false
            config.preferences.javaScriptCanOpenWindowsAutomatically = false
            config.userContentController.add(rules)
            config.setURLSchemeHandler(self, forURLScheme: Self.scheme)
            let view = FixtureOnlyWebView(frame: .zero, configuration: config)
            view.rejectedLoad = { [weak self, weak view] in if let view { self?.fail(view) } }
            view.navigationDelegate = self
            view.uiDelegate = self
            view.allowsLinkPreview = false
            view.allowsBackForwardNavigationGestures = false
            view.isInspectable = false
            view.suppressContextMenu = true
            view.unregisterDraggedTypes()
            web = view
            if let desired { show(desired) }
        } catch {
            if installID == id, !Task.isCancelled { unavailable = true }
        }
    }

    func show(_ page: WebGuideImportedPage) {
        desired = page
        guard let view = web as? FixtureOnlyWebView else { return }
        if operation?.page.presentation == page.presentation { return }
        ready = false
        unavailable = false
        timeout?.cancel()
        operation = nil
        view.stopLoading()
        let load = Load(page)
        operation = load
        var request = URLRequest(url: page.address, cachePolicy: .reloadIgnoringLocalCacheData)
        request.httpShouldHandleCookies = false
        load.navigation = view.openFixture(request)
        guard load.navigation != nil else { fail(view); return }
        timeout = Task { [weak self, weak view] in
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
            guard let self, let view, self.operation === load, !self.ready else { return }
            self.fail(view)
        }
    }

    func detach() {
        installID = UUID()
        desired = nil
        operation = nil
        timeout?.cancel()
        timeout = nil
        let previous = web
        web = nil
        ready = false
        unavailable = false
        previous?.navigationDelegate = nil
        previous?.uiDelegate = nil
        previous?.stopLoading()
    }

    private func fail(_ view: WKWebView) {
        guard web === view else { return }
        operation = nil
        timeout?.cancel()
        timeout = nil
        ready = false
        unavailable = true
        view.stopLoading()
    }

    private func isPresented(_ view: WKWebView) -> Bool {
        guard let window = view.window else { return false }
        return window.isVisible && window.isKeyWindow && !window.isMiniaturized &&
            !view.isHiddenOrHasHiddenAncestor && !view.visibleRect.isEmpty
    }

    func highlight(_ target: WebGuideImportedPage.Target, on page: WebGuideImportedPage,
                   permitted: @MainActor () -> Bool) async -> Bool {
        guard permitted(), page.targets.contains(target), !Task.isCancelled else { return false }
        show(page)
        let deadline = ContinuousClock.now + .seconds(5)
        while !ready || web.map({ !isPresented($0) }) != false {
            guard permitted(), !unavailable, desired?.presentation == page.presentation, ContinuousClock.now < deadline else { return false }
            do { try await Task.sleep(for: .milliseconds(25)) } catch { return false }
        }
        guard permitted(), !Task.isCancelled, let web, let operation, operation.page.presentation == page.presentation,
              web.url == page.address, isPresented(web) else { return false }
        do {
            let result = try await web.callAsyncJavaScript(Self.reveal, arguments: ["ticket": page.ticket, "identifier": target.id],
                                                            in: nil, contentWorld: Self.world)
            return result as? Bool == true && !Task.isCancelled && permitted() && self.web === web && ready &&
                self.operation === operation && web.url == page.address && isPresented(web)
        } catch { return false }
    }

    func webView(_ view: WKWebView, start task: any WKURLSchemeTask) {
        guard web === view, let operation, task.request.url == operation.page.address else {
            task.didFailWithError(URLError(.unsupportedURL))
            return
        }
        guard operation.accepted, !operation.served, task.request.httpMethod == "GET",
              task.request.httpBody == nil, task.request.httpBodyStream == nil,
              let response = HTTPURLResponse(url: operation.page.address, statusCode: 200, httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
                               "Content-Security-Policy": WebGuideImportedPage.contentPolicy + "; frame-ancestors 'none'",
                               "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"]) else {
            task.didFailWithError(URLError(.unsupportedURL))
            fail(view)
            return
        }
        operation.served = true
        task.didReceive(response)
        task.didReceive(operation.page.document)
        task.didFinish()
    }

    func webView(_ view: WKWebView, stop task: any WKURLSchemeTask) {}

    func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard web === view, let operation, action.targetFrame?.isMainFrame == true, !action.shouldPerformDownload,
              action.request.httpMethod == "GET", action.request.httpBody == nil, action.request.httpBodyStream == nil else {
            decisionHandler(.cancel)
            return
        }
        if !operation.accepted, action.navigationType == .other, action.request.url == operation.page.address {
            operation.accepted = true
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
            if ready, action.navigationType == .linkActivated, action.sourceFrame.isMainFrame,
               action.sourceFrame.request.url == operation.page.address, view.url == operation.page.address,
               isPresented(view), let target = operation.page.targets.first(where: { operation.page.pickURL($0) == action.request.url }) {
                onSelection?(operation.page.presentation, target)
            }
        }
    }

    func webView(_ view: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        guard web === view, let operation, response.response.url == operation.page.address else {
            decisionHandler(.cancel)
            return
        }
        guard operation.served, !operation.approvedResponse, response.isForMainFrame,
              response.canShowMIMEType, response.response.mimeType == "text/html",
              (response.response as? HTTPURLResponse).map({ $0.statusCode == 200 }) ?? true else {
            decisionHandler(.cancel)
            fail(view)
            return
        }
        operation.approvedResponse = true
        decisionHandler(.allow)
    }

    func webView(_ view: WKWebView, didCommit navigation: WKNavigation!) {
        guard web === view, let operation, operation.navigation === navigation else { return }
        guard operation.approvedResponse else { fail(view); return }
        operation.committed = true
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        guard web === view, let operation, operation.navigation === navigation else { return }
        guard operation.committed, view.url == operation.page.address else { fail(view); return }
        timeout?.cancel()
        timeout = nil
        ready = true
    }

    func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        if let operation, operation.navigation === navigation { fail(view) }
    }

    func webView(_ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        if let operation, operation.navigation === navigation { fail(view) }
    }

    func webView(_ view: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) { fail(view) }
    func webViewWebContentProcessDidTerminate(_ view: WKWebView) { fail(view) }

    func webView(_ view: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { nil }

    func webView(_ view: WKWebView, didReceive challenge: URLAuthenticationChallenge,
                 completionHandler: @escaping @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        completionHandler(.cancelAuthenticationChallenge, nil)
        fail(view)
    }

    func webView(_ view: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.cancel(nil); fail(view) }
    func webView(_ view: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.cancel(nil); fail(view) }

    func webView(_ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) { completionHandler(nil) }

    func webView(_ view: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) { decisionHandler(.deny) }

}

struct WebGuideImportedWebView: NSViewRepresentable {
    let web: WKWebView

    func makeNSView(context: Context) -> WKWebView { web }
    func updateNSView(_ view: WKWebView, context: Context) {}
}
