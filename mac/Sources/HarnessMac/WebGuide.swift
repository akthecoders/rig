import AppKit
import CFNetwork
import Observation
import PDFKit
import SwiftUI
import WebKit

enum WebGuideRoute: String, CaseIterable, Sendable {
    case overview
    case history
    case logs

    var label: String {
        switch self {
        case .overview: "Overview"
        case .history: "History"
        case .logs: "Logs"
        }
    }

    var url: URL { URL(string: "rig-guide-fixture://training/\(rawValue)")! }
}

struct FixtureLogQuery: Equatable, Sendable {
    enum Service: String, CaseIterable, Sendable { case routing, media, identity }
    enum Level: String, CaseIterable, Sendable { case error, warning, info }
    let service: Service
    let level: Level
    var revised = false

    static let defaultQuery = Self(service: .routing, level: .error)

    var matches: Bool {
        switch level {
        case .error: service == .routing || service == .media && !revised
        case .warning: service == .identity
        case .info: service == .media
        }
    }
    var outcome: String { "logs.\(matches ? "matches" : "empty").\(revised ? "v2" : "v1")" }
}

enum WebGuideFixture {
    static let scheme = "rig-guide-fixture"
    static let contentPolicy = "default-src 'none'; script-src 'none'; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
    static let contentRules = #"""
    [
      {"trigger":{"url-filter":".*"},"action":{"type":"block"}},
      {"trigger":{"url-filter":"^rig-guide-fixture://training/overview$",
                  "url-filter-is-case-sensitive":true,"resource-type":["document"]},
       "action":{"type":"ignore-previous-rules"}},
      {"trigger":{"url-filter":"^rig-guide-fixture://training/history$",
                  "url-filter-is-case-sensitive":true,"resource-type":["document"]},
       "action":{"type":"ignore-previous-rules"}},
      {"trigger":{"url-filter":"^rig-guide-fixture://training/logs$",
                  "url-filter-is-case-sensitive":true,"resource-type":["document"]},
       "action":{"type":"ignore-previous-rules"}}
    ]
    """#

    static func route(for request: URLRequest) -> WebGuideRoute? {
        guard request.httpMethod == "GET", request.httpBody == nil, request.httpBodyStream == nil,
              let url = request.url else { return nil }
        return WebGuideRoute.allCases.first { $0.url.absoluteString == url.absoluteString }
    }

    static func title(_ route: WebGuideRoute, query: FixtureLogQuery? = nil) -> String {
        guard route == .logs else { return "Rig fixture · \(route.label)" }
        let query = query ?? .defaultQuery
        return "Rig fixture · Logs · \(query.service.rawValue) · \(query.level.rawValue) · \(query.outcome)"
    }

    static func passage(_ route: WebGuideRoute, query: FixtureLogQuery?) -> String {
        switch route {
        case .overview: return "Relay practice workspace. Review the sample service state before opening History."
        case .history: return "Sample history. The fictional release entered review at 09:10 UTC."
        case .logs:
            let query = query ?? .defaultQuery
            let result = query.matches ? "One synthetic event matched. The fixture collected the event at 09:10 UTC." : "No synthetic events matched."
            return "Service \(query.service.rawValue), severity \(query.level.rawValue). \(result)"
        }
    }

    static func document(_ route: WebGuideRoute, query: FixtureLogQuery? = nil) -> Data {
        let passage = Self.passage(route, query: query)
        return Data("""
            <!doctype html><html lang="en"><head>
            <meta charset="utf-8">
            <meta name="color-scheme" content="light dark">
            <meta http-equiv="Content-Security-Policy" content="\(contentPolicy)">
            <title>\(title(route, query: query))</title>
            </head><body><main><h1>\(route.label)</h1><p>\(passage)</p></main></body></html>
            """.utf8)
    }
}

// Reject unrecognized inputs before handing them to WebKit. Navigation
// policy callbacks alone run too late to rule out a speculative connection.
@MainActor
final class FixtureOnlyWebView: WKWebView {
    weak var owner: WebGuideSession?
    var rejectedLoad: (() -> Void)?
    var suppressContextMenu = false

    func openFixture(_ request: URLRequest) -> WKNavigation? {
        super.load(request)
    }
    private func deny() -> WKNavigation? {
        owner?.invalidated(self)
        rejectedLoad?()
        return nil
    }
    override func load(_ request: URLRequest) -> WKNavigation? { deny() }
    override func loadHTMLString(_ string:String,baseURL:URL?) -> WKNavigation? { deny() }
    override func loadFileURL(_ url:URL,allowingReadAccessTo readAccessURL:URL) -> WKNavigation? { deny() }
    override func load(_ data:Data,mimeType:String,characterEncodingName:String,baseURL:URL) -> WKNavigation? { deny() }
    override func reload() -> WKNavigation? { deny() }
    override func reloadFromOrigin() -> WKNavigation? { deny() }
    override func goBack() -> WKNavigation? { deny() }
    override func goForward() -> WKNavigation? { deny() }
    override func go(to item: WKBackForwardListItem) -> WKNavigation? { deny() }
    override func menu(for event: NSEvent) -> NSMenu? { suppressContextMenu ? nil : super.menu(for: event) }
}

struct WebGuidePage: Equatable {
    let attachment, ticket: UUID
    let route: WebGuideRoute
    let query: FixtureLogQuery?
    let url: URL
}

@MainActor @Observable
final class WebGuideSession {
    private(set) var attachmentID: UUID?
    private(set) var route: WebGuideRoute?
    private(set) var logQuery: FixtureLogQuery?
    private(set) var committedNavigationTicket: UUID?
    fileprivate private(set) var webView: WKWebView?
    fileprivate private(set) var unavailable = false
    private(set) var failureStage = ""
    @ObservationIgnored var onInvalidation: (@MainActor () -> Void)?
    @ObservationIgnored private var recorder: (id: UUID, append: @MainActor (WebGuidePage, String) -> Void)?
    var recordingID: UUID? { recorder?.id }

    func startRecording(_ id: UUID, append: @escaping @MainActor (WebGuidePage, String) -> Void) {
        recorder = (id, append)
    }

    func stopRecording(_ id: UUID) {
        if recordingID == id { recorder = nil }
    }

    // A click or confirmed Act can finish after review, discard, or the
    // beginning of a new recording. Only its original recorder may see it.
    func record(_ id: UUID?, route: WebGuideRoute, query: FixtureLogQuery?) {
        guard let id, let recorder, recorder.id == id, let page = presentedPage,
              page.route == route, page.query == query, route != .logs || query != nil,
              let outcome else { return }
        recorder.append(page, outcome)
    }

    private(set) var localSite = false
    private var site: LocalGuideSite?
    var originLabel: String { localSite ? site?.origin?.absoluteString ?? "Starting local site" : "rig-guide-fixture://training" }

    private func address(_ route: WebGuideRoute) -> URL? {
        localSite ? site?.origin?.appendingPathComponent(route.rawValue) : route.url
    }

    private func directRoute(_ url: URL) -> Bool {
        guard let settings = CFNetworkCopySystemProxySettings()?.takeRetainedValue(),
              let proxies = CFNetworkCopyProxiesForURL(url as CFURL,settings).takeRetainedValue() as? [[String:Any]],
              !proxies.isEmpty else { return false }
        return proxies.allSatisfy { ($0[kCFProxyTypeKey as String] as? String) == (kCFProxyTypeNone as String) }
    }

    @ObservationIgnored private var driver: WebGuideDriver?
    @ObservationIgnored private var load: Load?
    @ObservationIgnored private var install: Task<Void, Never>?
    @ObservationIgnored private var timeout: Task<Void, Never>?
    @ObservationIgnored private var siteLifetime: Task<Void, Never>?

    @MainActor
    private final class Load {
        let attachment: UUID
        let ticket: UUID
        let target: WebGuideRoute
        let query: FixtureLogQuery?
        let permitted: @MainActor () -> Bool
        let result: CheckedContinuation<Bool, Never>?
        var navigation: WKNavigation?
        var accepted = false
        var served = false
        var responseAccepted = false
        var committed = false
        var checkingBody = false

        init(attachment: UUID, ticket: UUID, target: WebGuideRoute, query: FixtureLogQuery? = nil,
             permitted: @escaping @MainActor () -> Bool,
             result: CheckedContinuation<Bool, Never>? = nil) {
            self.attachment = attachment
            self.ticket = ticket
            self.target = target
            self.query = query
            self.permitted = permitted
            self.result = result
        }
    }

    init() {}

    // These are populated only after the real main-frame load finishes.
    var committedPage: WebGuidePage? {
        guard let attachmentID, let ticket = committedNavigationTicket, load == nil,
              let route, let url = address(route), let webView, webView.url == url,
              webView.title == WebGuideFixture.title(route, query: logQuery) else { return nil }
        return WebGuidePage(attachment: attachmentID, ticket: ticket, route: route, query: logQuery, url: url)
    }
    var presentedPage: WebGuidePage? {
        guard let webView, presented(webView) else { return nil }
        return committedPage
    }
    var verifiedURL: URL? { committedPage?.url }

    var outcome: String? {
        guard presentedPage != nil else { return nil }
        switch route {
        case .overview: return "overview.v1"
        case .history: return "history.v1"
        case .logs: return logQuery?.outcome
        case nil: return nil
        }
    }

    func attach(localSite requestedSite: Bool = false) {
        guard attachmentID == nil else { return }
        let id = UUID()
        unavailable = false
        failureStage = ""
        localSite = requestedSite
        attachmentID = id
        armTimeout(for: id)
        if requestedSite {
            siteLifetime = Task { [weak self] in
                do { try await Task.sleep(for:.seconds(900)) } catch { return }
                if self?.attachmentID == id { self?.detach() }
            }
            let site = LocalGuideSite()
            self.site = site
            site.page = { [weak self] route,ticket in
                guard let self, let load = self.load, let web = self.webView,
                      load.accepted, !load.served, load.target == route,
                      load.ticket.uuidString.lowercased() == ticket, self.allowed(load, web) else { return nil }
                load.served = true
                return WebGuideFixture.document(route,query:load.query)
            }
            do {
                try site.start(ready:{ [weak self] in self?.installRules(id) },
                               failed:{ [weak self] in self?.invalidate(failed:true) })
            } catch { invalidate(failed:true) }
        } else { installRules(id) }
    }

    private func installRules(_ id: UUID) {
        guard attachmentID == id else { return }
        let ruleID: String, rulesText: String
        if localSite {
            guard let origin = site?.origin, directRoute(origin) else { invalidate(failed:true); return }
            var entries:[[String:Any]] = [["trigger":["url-filter":".*"],"action":["type":"block"]]]
            for route in WebGuideRoute.allCases {
                guard let address = address(route) else { invalidate(failed:true); return }
                let pattern = "^" + NSRegularExpression.escapedPattern(for:address.absoluteString) + "$"
                entries.append(["trigger":["url-filter":pattern,"url-filter-is-case-sensitive":true,"resource-type":["document"]],
                                "action":["type":"ignore-previous-rules"]])
            }
            guard let json = try? JSONSerialization.data(withJSONObject:entries), let encoded = String(data:json,encoding:.utf8) else {
                invalidate(failed:true); return
            }
            rulesText = encoded
            ruleID = "rig-loopback-" + id.uuidString
        } else {
            ruleID = "rig-guide-fixture-v1"
            rulesText = WebGuideFixture.contentRules
        }
        let ephemeral = localSite
        install = Task { [weak self] in
            do {
                let store:WKContentRuleListStore = WKContentRuleListStore.default()
                let rules: WKContentRuleList? = try await store.compileContentRuleList(forIdentifier:ruleID,encodedContentRuleList:rulesText)
                if ephemeral { try? await store.removeContentRuleList(forIdentifier:ruleID) }
                guard !Task.isCancelled, let self, self.attachmentID == id else { return }
                guard let rules else { self.invalidate(failed:true); return }
                self.installView(rules,attachment:id)
            } catch {
                guard !Task.isCancelled, let self, self.attachmentID == id else { return }
                self.invalidate(failed:true)
            }
        }
    }

    func detach() { invalidate(failed: false) }

    func isVisible(_ target: WebGuideRoute) -> Bool {
        attachmentID != nil && verifiedURL != nil && webView.map(presented) == true &&
            WebGuideRoute.allCases.contains(target)
    }

    func activate(_ target: WebGuideRoute, query: FixtureLogQuery? = nil,
                  permitted: @escaping @MainActor () -> Bool) async -> Bool {
        guard !Task.isCancelled, isVisible(target), let id = attachmentID, let webView else { return false }
        guard target == .logs || query == nil else { return false }
        let query = target == .logs ? query ?? .defaultQuery : nil
        if route == target, query == logQuery {
            return permitted() && attachmentID == id && isVisible(target)
        }
        let ticket = UUID()
        let opened:Bool = await withTaskCancellationHandler {
            await withCheckedContinuation { result in
                guard !Task.isCancelled, attachmentID == id, isVisible(target) else {
                    result.resume(returning: false)
                    return
                }
                begin(Load(attachment: id, ticket: ticket, target: target, query: query, permitted: permitted, result: result), in: webView)
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                guard let self, self.load?.ticket == ticket else { return }
                self.invalidate(failed: true)
            }
        }
        return opened && !Task.isCancelled && attachmentID == id && committedNavigationTicket == ticket && verifiedURL != nil
    }

    private func installView(_ rules: WKContentRuleList, attachment: UUID) {
        let driver = WebGuideDriver(self)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.userContentController.add(rules)
        if !localSite { config.setURLSchemeHandler(driver, forURLScheme: WebGuideFixture.scheme) }

        let web = FixtureOnlyWebView(frame: .zero, configuration: config)
        web.owner = self
        web.navigationDelegate = driver
        web.uiDelegate = driver
        web.allowsLinkPreview = false
        web.allowsBackForwardNavigationGestures = false
        web.isInspectable = false
        self.driver = driver
        webView = web
        begin(Load(attachment: attachment, ticket: UUID(), target: .overview, permitted: { true }), in: web)
    }

    private func presented(_ web: WKWebView) -> Bool {
        guard let window = web.window else { return false }
        return window.isVisible && !window.isMiniaturized && !web.isHiddenOrHasHiddenAncestor && !web.visibleRect.isEmpty
    }

    private func begin(_ operation: Load, in web: WKWebView) {
        guard load == nil, matches(operation, web) else {
            operation.result?.resume(returning: false)
            return
        }
        load = operation
        route = nil
        logQuery = nil
        committedNavigationTicket = nil
        armTimeout(for: operation.attachment)
        guard allowed(operation, web) else {
            invalidate(failed: true)
            return
        }
        guard let url = address(operation.target), !localSite || directRoute(url) else { invalidate(failed:true); return }
        var request = URLRequest(url:url,cachePolicy:.reloadIgnoringLocalCacheData)
        request.httpShouldHandleCookies = false
        if localSite { request.setValue(operation.ticket.uuidString.lowercased(),forHTTPHeaderField:"X-Rig-Navigation") }
        operation.navigation = (web as? FixtureOnlyWebView)?.openFixture(request)
        if operation.navigation == nil { invalidate(failed: true) }
    }

    private func matches(_ operation: Load, _ web: WKWebView) -> Bool {
        attachmentID == operation.attachment && webView === web
    }

    private func allowed(_ operation: Load, _ web: WKWebView) -> Bool {
        matches(operation, web) && (operation.result == nil || presented(web)) &&
            operation.permitted() && matches(operation, web)
    }

    private func armTimeout(for attachment: UUID) {
        timeout?.cancel()
        timeout = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(5)) } catch { return }
            guard let self, self.attachmentID == attachment else { return }
            self.invalidate(failed: true)
        }
    }

    private func invalidate(failed: Bool) {
        guard attachmentID != nil else { return }
        recorder = nil
        if failed {
            if let pending=load {
                failureStage = pending.committed ? "finish" : pending.responseAccepted ? "commit" :
                    pending.served ? "response" : pending.accepted ? "request" : "navigation"
            } else { failureStage = webView == nil ? "rule installation" : "presentation" }
        }
        let operation = load
        let web = webView
        load = nil
        committedNavigationTicket = nil
        route = nil
        logQuery = nil
        attachmentID = nil
        siteLifetime?.cancel()
        siteLifetime = nil
        site?.stop()
        site = nil
        localSite = false
        webView = nil
        install?.cancel()
        install = nil
        timeout?.cancel()
        timeout = nil
        web?.navigationDelegate = nil
        web?.uiDelegate = nil
        web?.stopLoading()
        driver = nil
        unavailable = failed
        operation?.result?.resume(returning: false)
        onInvalidation?()
    }

    fileprivate func invalidated(_ web: WKWebView) {
        if webView === web { invalidate(failed: true) }
    }

    fileprivate func accept(_ action: WKNavigationAction, in web: WKWebView) -> Bool {
        guard let load, !load.accepted, action.targetFrame?.isMainFrame == true,
              action.navigationType == .other, !action.shouldPerformDownload,
              action.request.httpMethod == "GET", action.request.httpBody == nil, action.request.httpBodyStream == nil,
              let address = address(load.target), action.request.url == address,
              !localSite || directRoute(address),
              allowed(load, web) else { return false }
        load.accepted = true
        return true
    }

    fileprivate func serve(_ request: URLRequest, in web: WKWebView) -> (WebGuideRoute, FixtureLogQuery?)? {
        guard !localSite, let load, load.accepted, !load.served,
              let route = WebGuideFixture.route(for: request), route == load.target,
              allowed(load, web) else { return nil }
        load.served = true
        return (route, load.query)
    }

    fileprivate func accept(_ response: WKNavigationResponse, in web: WKWebView) -> Bool {
        guard let load, load.served, !load.responseAccepted, response.isForMainFrame, response.canShowMIMEType,
              let address = address(load.target), response.response.url == address, response.response.mimeType == "text/html",
              !localSite || (response.response as? HTTPURLResponse)?.statusCode == 200,
              // The in-process scheme handler is the only response authority.
              // WebKit may project non-HTTP responses as NSURLResponse.
              (response.response as? HTTPURLResponse).map({ $0.statusCode == 200 }) ?? true,
              allowed(load, web) else { return false }
        load.responseAccepted = true
        return true
    }

    fileprivate func commit(_ navigation: WKNavigation?, in web: WKWebView) {
        guard let load, load.responseAccepted, let navigation, navigation === load.navigation,
              allowed(load, web) else {
            invalidated(web)
            return
        }
        load.committed = true
    }

    fileprivate func finish(_ navigation: WKNavigation?, in web: WKWebView) {
        guard let load, load.committed, let navigation, navigation === load.navigation,
              let address = address(load.target), web.url == address,
              allowed(load, web) else {
            invalidated(web)
            return
        }
        // Title KVO may arrive just after didFinish. Never deliver an
        // unverified result, and retain the existing timeout and Stop gate.
        if !presented(web) || web.title != WebGuideFixture.title(load.target, query: load.query) {
            Task { @MainActor [weak self, weak web] in
                try? await Task.sleep(for:.milliseconds(25))
                guard let self, let web, self.load === load else { return }
                self.finish(navigation, in:web)
            }
            return
        }
        guard !load.checkingBody else { return }
        load.checkingBody = true
        // Inspect only this ticket's script-free, single-page fixture rendering.
        // The PDF stays in memory. A matching URL and title alone do not attest
        // to the navigation result in the body.
        web.createPDF { [weak self, weak web] result in
            guard let self, let web, self.load === load else { return }
            guard self.allowed(load, web), self.presented(web), web.url == address,
                  web.title == WebGuideFixture.title(load.target, query:load.query),
                  case .success(let data) = result, data.count <= 512 * 1024,
                  let document = PDFDocument(data:data), document.pageCount == 1,
                  let body = document.page(at:0)?.string else { self.invalidated(web); return }
            let rendered = body.precomposedStringWithCompatibilityMapping.split(whereSeparator: \.isWhitespace).joined(separator:" ")
            let expected = load.target.label + " " + WebGuideFixture.passage(load.target, query:load.query)
            guard rendered == expected else { self.invalidated(web); return }
            self.load = nil
            self.timeout?.cancel()
            self.timeout = nil
            self.route = load.target
            self.logQuery = load.query
            self.committedNavigationTicket = load.ticket
            load.result?.resume(returning: true)
        }
    }
}

@MainActor
private final class WebGuideDriver: NSObject, WKNavigationDelegate, WKUIDelegate, WKURLSchemeHandler {
    weak var session: WebGuideSession?
    init(_ session: WebGuideSession) { self.session = session }

    func webView(_ web: WKWebView, start task: any WKURLSchemeTask) {
        guard let (target, query) = session?.serve(task.request, in: web),
              let response = HTTPURLResponse(url: target.url, statusCode: 200, httpVersion: "HTTP/1.1",
                headerFields: [
                    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
                    "Content-Security-Policy": WebGuideFixture.contentPolicy + "; frame-ancestors 'none'",
                    "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"
                ]) else {
            task.didFailWithError(URLError(.unsupportedURL))
            session?.invalidated(web)
            return
        }
        task.didReceive(response)
        task.didReceive(WebGuideFixture.document(target, query: query))
        task.didFinish()
    }

    func webView(_ web: WKWebView, stop task: any WKURLSchemeTask) {}

    func webView(_ web: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        let accepted = session?.accept(action, in: web) == true
        decisionHandler(accepted ? .allow : .cancel)
        if !accepted { session?.invalidated(web) }
    }

    func webView(_ web: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        let accepted = session?.accept(response, in: web) == true
        decisionHandler(accepted ? .allow : .cancel)
        if !accepted { session?.invalidated(web) }
    }

    func webView(_ web: WKWebView, didCommit navigation: WKNavigation!) { session?.commit(navigation, in: web) }
    func webView(_ web: WKWebView, didFinish navigation: WKNavigation!) { session?.finish(navigation, in: web) }
    func webView(_ web: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { session?.invalidated(web) }
    func webView(_ web: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) {
        session?.invalidated(web)
    }
    func webView(_ web: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) {
        session?.invalidated(web)
    }
    func webViewWebContentProcessDidTerminate(_ web: WKWebView) { session?.invalidated(web) }

    func webView(_ web: WKWebView, didReceive challenge: URLAuthenticationChallenge,
                 completionHandler: @escaping @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        completionHandler(.cancelAuthenticationChallenge, nil)
        session?.invalidated(web)
    }

    func webView(_ web: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.cancel(nil)
        session?.invalidated(web)
    }

    func webView(_ web: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.cancel(nil)
        session?.invalidated(web)
    }

    func webView(_ web: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        session?.invalidated(web)
        return nil
    }

    func webView(_ web: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
        session?.invalidated(web)
    }

    func webView(_ web: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) {
        completionHandler(nil)
        session?.invalidated(web)
    }
}

struct WebGuideView: View {
    var session: WebGuideSession

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let route = session.committedPage?.route {
                Text((session.localSite ? "Local test site · " : "Fixture view · ") + route.label)
                    .accessibilityIdentifier("rig.webGuide.route.\(route.rawValue)")
            } else if session.unavailable {
                Text("Fixture view unavailable during \(session.failureStage).")
            } else if session.attachmentID != nil {
                ProgressView("Opening fixture")
            } else {
                Text("Fixture view detached")
            }
            if let web = session.webView {
                FixtureWebView(web: web, session: session)
                    .frame(minHeight: 160)
                    .accessibilityHidden(session.committedPage == nil)
                    .overlay {
                        if session.committedPage == nil { Color(nsColor:.windowBackgroundColor) }
                    }
                    .id(session.attachmentID)
            }
        }
        .onDisappear { session.detach() }
    }
}

private struct FixtureWebView: NSViewRepresentable {
    let web: WKWebView
    let session: WebGuideSession

    func makeCoordinator() -> WebGuideSession { session }
    func makeNSView(context: Context) -> WKWebView { web }
    func updateNSView(_ web: WKWebView, context: Context) {}

    static func dismantleNSView(_ web: WKWebView, coordinator: WebGuideSession) {
        if coordinator.webView === web { coordinator.detach() }
    }
}
