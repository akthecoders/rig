import AppKit
import Observation
import SwiftUI
import WebKit

@MainActor @Observable
final class WebGuideImportedCanvas: NSObject, WKNavigationDelegate, WKUIDelegate, WKURLSchemeHandler {
    private(set) var web: WKWebView?
    private(set) var ready = false
    private(set) var unavailable = false
    private(set) var observation: WebGuideImportedObservation?
    // A one-time page mapping must not survive a manual target selection,
    // rejected navigation or an unavailable canvas, even during a recheck.
    private(set) var unreviewedEvent = UUID()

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
        const matches = document.querySelectorAll('#rig-target-' + identifier);
        if (matches.length !== 1) return false;
        const target = matches[0];
        const projectedRole = element => element.matches('a.rig-control') ? 'button' : element.matches('a') ? 'link' :
            element.matches('section, article, nav') ? 'section' : element.matches('h1, h2, h3, h4, h5, h6') ? 'heading' : '';
        if (projectedRole(target) !== role) return false;
        const link = target.matches('a') ? target : target.firstElementChild;
        if (!link || !link.matches('a') || link.getAttribute('href') !== pick ||
            link.textContent !== label || !link.getClientRects().length) return false;
        for (let node = link; node; node = node.parentElement) {
            const style = getComputedStyle(node);
            if (style.visibility !== 'visible' || style.opacity === '0' || node.hidden || node.inert) return false;
        }
        if (strictResult) {
            const controls = Array.from(document.querySelectorAll('[id^="rig-target-"]'));
            const matching = controls.filter(element => {
                const caption = element.matches('a') ? element : element.firstElementChild;
                return projectedRole(element) === role && caption?.textContent === label;
            });
            if (document.readyState !== 'complete' || controls.length !== targetCount ||
                matching.length !== 1 || matching[0] !== target || link.childElementCount ||
                document.querySelectorAll('a').length !== targetCount || document.getAnimations().length) return false;
            if (verifyOnly) {
                const pending = globalThis.rigResultCheck;
                if (!pending || pending.id !== observationID) return false;
                delete globalThis.rigResultCheck;
                const changed = pending.changed || pending.observer.takeRecords().length > 0;
                pending.observer.disconnect();
                if (changed) return false;
            }
        }
        if (!verifyOnly) {
            // A cancelled review leaves no reusable observation. A new
            // highlight on the same in-memory page gets a fresh observer.
            globalThis.rigResultCheck?.observer.disconnect();
            delete globalThis.rigResultCheck;
            for (const former of document.querySelectorAll('[data-rig-highlight]')) {
                former.removeAttribute('data-rig-highlight');
            }
            target.setAttribute('data-rig-highlight', observationID);
            link.scrollIntoView({ block: 'center', inline: 'nearest' });
        }
        if (strictResult) {
            const visible = Array.from(link.getClientRects()).every(rect => {
                if (rect.left < 0 || rect.top < 0 || rect.right > innerWidth || rect.bottom > innerHeight ||
                    rect.width <= 0 || rect.height <= 0) return false;
                return [0.05, 0.5, 0.95].every(fraction =>
                    link.contains(document.elementFromPoint(rect.left + rect.width * fraction, rect.top + rect.height / 2)));
            });
            if (!visible || link.innerText !== label) return false;
            if (!verifyOnly) {
                // Only a change bit survives between the two explicit checks
                // in this isolated world. Do not inspect mutation contents.
                const pending = { id: observationID, changed: false };
                pending.observer = new MutationObserver(() => {
                    pending.changed = true;
                    pending.observer.disconnect();
                });
                pending.observer.observe(document, {
                    subtree: true, childList: true, attributes: true, characterData: true
                });
                globalThis.rigResultCheck = pending;
            }
        }
        return target.getAttribute('data-rig-highlight') === observationID &&
            document.querySelectorAll('[data-rig-highlight]').length === 1 &&
            Array.from(link.getClientRects()).some(rect => {
                const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
                const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
                return right > left && bottom > top &&
                    link.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2));
            });
        """

    @ObservationIgnored private var desired: WebGuideImportedPage?
    @ObservationIgnored private var installID = UUID()
    @ObservationIgnored private var operation: Load?
    @ObservationIgnored private var timeout: Task<Void, Never>?
    @ObservationIgnored private var highlightID: UUID?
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

    func show(_ page: WebGuideImportedPage, resetHighlight:Bool = false) {
        if resetHighlight || desired?.presentation != page.presentation || desired?.id != page.id { invalidateHighlight() }
        desired = page
        guard let view = web as? FixtureOnlyWebView else { return }
        if !resetHighlight, operation?.page.presentation == page.presentation, operation?.page.id == page.id { return }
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
        unreviewedEvent = UUID()
        invalidateHighlight()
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
        unreviewedEvent = UUID()
        invalidateHighlight()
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

    func isShowing(_ page: WebGuideImportedPage) -> Bool {
        guard ready, !unavailable, let web, let operation, operation.committed,
              operation.page.id == page.id, operation.page.presentation == page.presentation,
              web.url == page.address else { return false }
        return isPresented(web)
    }

    private func invalidateHighlight() {
        highlightID = nil
        observation = nil
    }

    func highlight(_ target: WebGuideImportedPage.Target, on page: WebGuideImportedPage, strictResult:Bool = false,
                   permitted: @MainActor () -> Bool) async -> Bool {
        invalidateHighlight()
        let candidate = WebGuideImportedObservation(page: page, target: target)
        guard permitted(), candidate.matches(candidate, on: page), !Task.isCancelled else { return false }
        show(page)
        highlightID = candidate.id
        let deadline = ContinuousClock.now + .seconds(5)
        while !ready || web.map({ !isPresented($0) }) != false {
            guard permitted(), !unavailable, highlightID == candidate.id, desired?.presentation == page.presentation,
                  ContinuousClock.now < deadline else { return false }
            do { try await Task.sleep(for: .milliseconds(25)) } catch { return false }
        }
        guard await inspect(candidate, on: page, verifyOnly: false, strictResult:strictResult, permitted: permitted),
              highlightID == candidate.id, permitted(), !Task.isCancelled else { return false }
        observation = candidate
        return true
    }

    func verify(_ reviewed: WebGuideImportedObservation, on page: WebGuideImportedPage, strictResult:Bool = false,
                permitted: @MainActor () -> Bool) async -> Bool {
        guard reviewed.matches(observation, on: page) else { return false }
        let valid = await inspect(reviewed, on: page, verifyOnly: true, strictResult:strictResult, permitted: permitted)
        if !valid, highlightID == reviewed.id { invalidateHighlight() }
        return valid && reviewed.matches(observation, on: page)
    }

    private func inspect(_ candidate: WebGuideImportedObservation, on page: WebGuideImportedPage, verifyOnly: Bool, strictResult:Bool,
                         permitted: @MainActor () -> Bool) async -> Bool {
        @MainActor func visible(_ view: WKWebView) -> Bool {
            isPresented(view) && (!strictResult || view.visibleRect.contains(view.bounds.insetBy(dx:0.5,dy:0.5)))
        }
        guard permitted(), !Task.isCancelled, highlightID == candidate.id, ready, let web, let operation,
              operation.page.presentation == page.presentation, operation.page.id == page.id,
              web.url == page.address, visible(web) else { return false }
        do {
            let target = candidate.target
            let arguments: [String: Any] = ["ticket": page.ticket, "identifier": target.id, "verifyOnly": verifyOnly,
                "strictResult":strictResult,"targetCount":page.targets.count,
                "observationID": candidate.id.uuidString, "pick": page.pickURL(target).absoluteString, "role": target.role.rawValue,
                "label": target.role == .section ? "Select \(target.label) section" : target.label]
            let result = try await web.callAsyncJavaScript(Self.reveal, arguments: arguments, in: nil, contentWorld: Self.world)
            return result as? Bool == true && !Task.isCancelled && permitted() && highlightID == candidate.id && self.web === web && ready &&
                self.operation === operation && web.url == page.address && visible(web)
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
            if web === view { unreviewedEvent = UUID() }
            decisionHandler(.cancel)
            return
        }
        if !operation.accepted, action.navigationType == .other, action.request.url == operation.page.address {
            operation.accepted = true
            decisionHandler(.allow)
        } else {
            unreviewedEvent = UUID()
            decisionHandler(.cancel)
            invalidateHighlight()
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
            if web === view { unreviewedEvent = UUID() }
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
