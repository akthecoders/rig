import SwiftUI
import WebKit

// This is a local index of an already reviewed read. Never hand the site
// response, its URLs, CSS, or a search term to a WebKit navigation API.
struct GuideJourneyOutline {
    enum Target:Equatable { case link(Int), heading(Int) }
    struct Row:Equatable {
        let target:Target
        let heading:Int?
        let label:String
        let path:String?
        let reason:String
        let eligible:Bool
    }
    let rows:[Row]

    init(_ page:GuideJourneyPage, expectingHeading:Bool, expected:GuideJourneyStep?,
         input:String, stopped:Bool, canRead:Bool = true) {
        let next = expected.flatMap { page.next($0,value:input) }
        let result = expected.flatMap { page.result($0,value:input) }
        let captions = page.headings.enumerated().map { i,label in
            let unique = page.headings.filter { $0 == label }.count == 1
            let match = expected == nil || result == label
            let reason:String
            if !unique { reason = "Repeated heading" }
            else if !expectingHeading { reason = "Page heading" }
            else if !match { reason = "Different result" }
            else { reason = expected == nil ? "Choose as result" : "Recorded result" }
            return Row(target:.heading(i),heading:i,label:label,path:nil,reason:reason,
                       eligible:!stopped && expectingHeading && unique && match)
        }
        let links = page.links.enumerated().map { i,link in
            let repeated = page.links.filter { $0.label == link.label }.count > 1
            let reason:String
            if repeated { reason = "Repeated link name" }
            else if link.address == page.address { reason = "Current page" }
            else if expectingHeading { reason = "Page link" }
            else if !canRead && !stopped { reason = "Too few reads left" }
            else if let expected {
                let name = GuideJourneyVisit.caption(link.label,input,policy:page.address.policy) == expected.linkDigest
                let path = GuideJourneyVisit.path(link.address,input) == expected.toDigest
                if name && path { reason = next == link ? "Recorded link" : "Start changed or ambiguous" }
                else if name { reason = "Destination changed" }
                else { reason = path ? "Link name changed" : "Different link and path" }
            } else { reason = "Review destination" }
            return Row(target:.link(i),heading:page.precedingHeading.indices.contains(i) ? page.precedingHeading[i] : nil,
                       label:link.label,path:link.address.journeyPath,reason:reason,
                       eligible:!stopped && canRead && !expectingHeading && page.unique(link) && (expected == nil || next == link))
        }
        var ordered = links.filter { $0.heading == nil }
        for caption in captions {
            ordered.append(caption)
            ordered.append(contentsOf:links.filter { $0.heading == caption.heading })
        }
        rows = ordered
    }

    // Eligibility is always computed on the complete, unfiltered page.
    func visible(_ filter:String,eligibleOnly:Bool) -> [Int] {
        let terms = filter.split(whereSeparator:\.isWhitespace).map { $0.lowercased() }
        let headings = rows.filter { $0.path == nil }
        return rows.indices.filter { i in
            let row = rows[i]
            if eligibleOnly && !row.eligible { return false }
            let section = row.heading.map { headings[$0].label } ?? ""
            let text = [row.label,row.reason,row.path ?? "",section].joined(separator:" ").lowercased()
            return terms.allSatisfy { text.contains($0) }
        }
    }

    func document(_ visible:[Int],id:UUID) -> Data {
        func escape(_ text:String) -> String {
            text.replacingOccurrences(of:"&",with:"&amp;").replacingOccurrences(of:"<",with:"&lt;")
                .replacingOccurrences(of:">",with:"&gt;").replacingOccurrences(of:"\"",with:"&quot;")
        }
        var html = """
        <!doctype html><html lang="en"><head><meta charset="utf-8"><title>Local page outline</title>
        <style>
        :root{color-scheme:dark;background:#14171e;color:#f1f3fa;font:menu;font-size:15px}
        body{margin:12px}details{margin-bottom:10px}summary{cursor:pointer;font-weight:600;padding:5px}
        a{display:block;text-decoration:none;color:inherit;padding:9px 12px;margin:5px 2px;
        border-radius:7px;background:#202632;border-left:3px solid #414b60;overflow-wrap:anywhere}
        a.ready{border-color:#65d7b2}a:hover,a:focus{background:#303b4e;outline:2px solid #86baff}
        small,code{display:block;margin-top:4px;color:#bdc9de}.ready small{color:#83e2c6}
        </style></head><body>
        """
        var group:Int?
        for i in visible {
            let row = rows[i]
            if let heading = row.heading, group != heading {
                if group != nil { html += "</details>" }
                group = heading
                let caption = rows.first { $0.heading == heading && $0.path == nil }?.label ?? ""
                html += "<details open><summary><bdi>\(escape(caption))</bdi></summary>"
            }
            let kind = row.path == nil ? "Heading" : "Link"
            let style = row.eligible ? "ready" : "inspect"
            html += "<a class=\"\(style)\" href=\"\(Self.url(id))/\(i)\"><bdi>\(escape(row.label))</bdi>"
            if let path = row.path { html += "<code>\(escape(path))</code>" }
            html += "<small>\(kind) · \(escape(row.reason))</small></a>"
        }
        if group != nil { html += "</details>" }
        return Data((html+"</body></html>").utf8)
    }

    static func url(_ id:UUID) -> String { "rig-outline://local/"+id.uuidString.lowercased() }
}

// The local outline is optional. A pick here can only reveal a native
// inspector. Review and all requests stay with GuideJourneySession.
struct GuideJourneyBrowser:View {
    let page:GuideJourneyPage
    let session:GuideJourneySession
    let access:GuideJourneySession.Access
    let stopped:Bool
    @State private var rules:WKContentRuleList?
    @State private var failed = false
    @State private var filter = ""
    @State private var eligibleOnly = false
    @State private var selection:Int?
    @State private var generation = UUID()
    @State private var rendered:UUID?
    @State private var loaded = false

    private var outline:GuideJourneyOutline {
        GuideJourneyOutline(page,expectingHeading:session.target != nil,
            expected:session.approvedVisit?.step(session.input) ?? session.expected,input:session.input,stopped:stopped,
            canRead:session.canReadNext)
    }
    private var current:Bool {
        !session.busy && session.validGrant && session.pending == nil && session.page?.presentation == page.presentation &&
            session.phase == (stopped ? .drift : .walking) && access.foreground() &&
            ContinuousClock.now < session.deadline
    }

    var body:some View {
        let index = outline
        let visible = index.visible(filter,eligibleOnly:eligibleOnly)
        let token = generation
        VStack(alignment:.leading,spacing:9) {
            Text("Local outline · Search names, headings and paths. Inspect any row without contacting the site.")
                .font(.callout).foregroundStyle(.secondary)
            HStack {
                TextField("Filter this page",text:Binding(get:{ filter },set:{ text in
                    filter = String(text.prefix(96))
                    reset()
                })).autocorrectionDisabled().accessibilityIdentifier("rig.journey.filter")
                if !filter.isEmpty {
                    Button("Clear") { filter = ""; reset() }
                }
                if !stopped {
                    Toggle("Eligible only",isOn:Binding(get:{ eligibleOnly },set:{ value in
                        eligibleOnly = value
                        reset()
                    })).accessibilityIdentifier("rig.journey.eligible")
                }
            }
            if failed {
                Text("Outline unavailable. Switch to the list to continue.")
            } else if visible.isEmpty {
                Text("No matching rows. Clear the filter to check the whole page.")
            } else if let rules, token == rendered {
                Text("\(visible.count) of \(index.rows.count) · Grouped by preceding heading").font(.caption)
                OutlineWebView(rules:rules,id:token,data:index.document(visible,id:token),visible:visible,
                    pick:{ i in
                        guard token == generation, !failed, current, visible.contains(i) else { return }
                        selection = i
                    },ready:{ success in
                        guard token == generation else { return }
                        loaded = success
                        failed = !success
                        if !success { selection = nil }
                    })
                    .frame(height:245).id(token)
                    .accessibilityIdentifier("rig.journey.outline")
                if loaded, let selection, visible.contains(selection) {
                    inspector(index.rows[selection],id:token)
                }
            } else { ProgressView("Preparing local outline…").frame(height:245) }
        }
        .task(id:token) {
            // Invalidate the old view immediately, but avoid instantiating
            // a new web content process on every search keystroke.
            if !filter.isEmpty {
                do { try await Task.sleep(for:.milliseconds(180)) } catch { return }
            }
            if !Task.isCancelled, token == generation { rendered = token }
        }
        .task {
            do {
                let store:WKContentRuleListStore = .default()
                let rules:WKContentRuleList? = try await store.compileContentRuleList(
                    forIdentifier:"rig-journey-outline-v1",encodedContentRuleList:OutlineWebView.contentRules)
                guard !Task.isCancelled else { return }
                self.rules = rules
                failed = rules == nil
            } catch { if !Task.isCancelled { failed = true } }
        }
        .onDisappear { reset(); filter = ""; rules = nil }
    }

    private func reset() {
        generation = UUID()
        selection = nil
        loaded = false
    }

    @ViewBuilder private func inspector(_ row:GuideJourneyOutline.Row,id:UUID) -> some View {
        Divider()
        Text(verbatim:row.label).font(.headline)
        Text(verbatim:row.reason)
        switch row.target {
        case .link(let i):
            let link = page.links[i]
            Text(verbatim:link.address.url.absoluteString).font(.caption.monospaced())
            if row.eligible {
                Button("Review this GET…") {
                    guard current, loaded, generation == id, let selection,
                          outline.rows[selection] == row else { return }
                    session.stageLink(link,on:page.presentation)
                }.buttonStyle(.borderedProminent).accessibilityIdentifier("rig.journey.outline.review")
            }
        case .heading(let i):
            if row.eligible {
                Button(session.expected == nil ? "Require this heading" : "Confirm matching result") {
                    guard current, loaded, generation == id, let selection,
                          outline.rows[selection] == row else { return }
                    session.chooseHeading(page.headings[i],on:page.presentation,access:access)
                }.buttonStyle(.borderedProminent).accessibilityIdentifier("rig.journey.outline.heading")
            }
        }
    }
}

private struct OutlineWebView:NSViewRepresentable {
    let rules:WKContentRuleList
    let id:UUID
    let data:Data
    let visible:[Int]
    let pick:@MainActor (Int) -> Void
    let ready:@MainActor (Bool) -> Void

    static let contentRules = #"""
    [
      {"trigger":{"url-filter":".*"},"action":{"type":"block"}},
      {"trigger":{"url-filter":"^rig-outline://local/[0-9a-f-]+(/[0-9]+)?$",
                  "url-filter-is-case-sensitive":true,"resource-type":["document"]},
       "action":{"type":"ignore-previous-rules"}}
    ]
    """#

    func makeCoordinator() -> Driver { Driver(self) }

    func makeNSView(context:Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.userContentController.add(rules)
        let driver = context.coordinator
        config.setURLSchemeHandler(driver,forURLScheme:"rig-outline")
        let web = FixtureOnlyWebView(frame:.zero,configuration:config)
        web.rejectedLoad = { [weak driver] in driver?.stop() }
        web.suppressContextMenu = true
        web.unregisterDraggedTypes()
        web.navigationDelegate = driver
        web.uiDelegate = driver
        web.allowsLinkPreview = false
        web.allowsBackForwardNavigationGestures = false
        web.isInspectable = false
        driver.web = web
        driver.navigation = web.openFixture(URLRequest(url:driver.document))
        return web
    }

    func updateNSView(_ web:WKWebView,context:Context) {}

    static func dismantleNSView(_ web:WKWebView,coordinator:Driver) {
        coordinator.detach()
    }

    @MainActor final class Driver:NSObject,WKNavigationDelegate,WKUIDelegate,WKURLSchemeHandler {
        enum Phase { case fresh, accepted, served, received, committed, ready, closed }
        weak var web:WKWebView?
        var navigation:WKNavigation?
        let document:URL
        private var view:OutlineWebView?
        private var phase:Phase = .fresh

        init(_ view:OutlineWebView) {
            document = URL(string:GuideJourneyOutline.url(view.id))!
            self.view = view
        }

        func detach() {
            phase = .closed
            view = nil
            navigation = nil
            web?.navigationDelegate = nil
            web?.uiDelegate = nil
            web?.stopLoading()
            web = nil
        }

        func stop() {
            let callback = view?.ready
            detach()
            callback?(false)
        }

        private func read(_ request:URLRequest) -> Bool {
            request.httpMethod == "GET" && request.httpBody == nil && request.httpBodyStream == nil
        }

        func webView(_ web:WKWebView,decidePolicyFor action:WKNavigationAction,
                     decisionHandler:@escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            guard self.web === web, !action.shouldPerformDownload, action.targetFrame?.isMainFrame == true,
                  read(action.request), let view else { decisionHandler(.cancel); stop(); return }
            if phase == .fresh, action.navigationType == .other, action.request.url == document {
                phase = .accepted
                decisionHandler(.allow)
                return
            }
            // Pick URLs are opaque references into this generation only.
            // Never navigate them or pass a URL to the native review code.
            let item = view.visible.first { action.request.url?.absoluteString == document.absoluteString+"/\($0)" }
            guard phase == .ready, web.url == document, action.navigationType == .linkActivated,
                  action.sourceFrame.isMainFrame, action.sourceFrame.request.url == document,
                  NSApp.isActive, web.window?.isKeyWindow == true, !web.isHiddenOrHasHiddenAncestor,
                  !web.visibleRect.isEmpty, let item else { decisionHandler(.cancel); stop(); return }
            decisionHandler(.cancel)
            if phase == .ready { view.pick(item) }
        }

        func webView(_ web:WKWebView,start task:any WKURLSchemeTask) {
            let policy = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'"
            guard self.web === web, phase == .accepted, read(task.request), task.request.url == document,
                  let view, let response = HTTPURLResponse(url:document,statusCode:200,httpVersion:"HTTP/1.1",
                    headerFields:["Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store",
                                  "Content-Security-Policy":policy,"X-Content-Type-Options":"nosniff",
                                  "Referrer-Policy":"no-referrer"]) else {
                task.didFailWithError(URLError(.unsupportedURL))
                stop()
                return
            }
            phase = .served
            task.didReceive(response)
            task.didReceive(view.data)
            task.didFinish()
        }

        func webView(_ web:WKWebView,stop task:any WKURLSchemeTask) {}

        func webView(_ web:WKWebView,decidePolicyFor response:WKNavigationResponse,
                     decisionHandler:@escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
            guard self.web === web, phase == .served, response.isForMainFrame, response.canShowMIMEType,
                  response.response.url == document, response.response.mimeType == "text/html",
                  (response.response as? HTTPURLResponse).map({ $0.statusCode == 200 }) ?? true
            else { decisionHandler(.cancel); stop(); return }
            phase = .received
            decisionHandler(.allow)
        }
        func webView(_ web:WKWebView,didCommit navigation:WKNavigation!) {
            guard self.web === web, phase == .received, let navigation, navigation === self.navigation
            else { stop(); return }
            phase = .committed
        }
        func webView(_ web:WKWebView,didFinish navigation:WKNavigation!) {
            guard self.web === web, phase == .committed, let navigation, navigation === self.navigation,
                  web.url == document else { stop(); return }
            phase = .ready
            view?.ready(true)
        }
        func webView(_ web:WKWebView,didFail navigation:WKNavigation!,withError error:any Error) { stop() }
        func webView(_ web:WKWebView,didFailProvisionalNavigation navigation:WKNavigation!,withError error:any Error) { stop() }
        func webView(_ web:WKWebView,didReceiveServerRedirectForProvisionalNavigation navigation:WKNavigation!) { stop() }
        func webViewWebContentProcessDidTerminate(_ web:WKWebView) { stop() }
        func webView(_ web:WKWebView,didReceive challenge:URLAuthenticationChallenge,
                     completionHandler:@escaping @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
            completionHandler(.cancelAuthenticationChallenge,nil)
            stop()
        }
        func webView(_ web:WKWebView,navigationAction:WKNavigationAction,didBecome download:WKDownload) {
            download.cancel(nil)
            stop()
        }
        func webView(_ web:WKWebView,navigationResponse:WKNavigationResponse,didBecome download:WKDownload) {
            download.cancel(nil)
            stop()
        }
        func webView(_ web:WKWebView,createWebViewWith configuration:WKWebViewConfiguration,
                     for navigationAction:WKNavigationAction,windowFeatures:WKWindowFeatures) -> WKWebView? {
            stop()
            return nil
        }
        func webView(_ web:WKWebView,requestMediaCapturePermissionFor origin:WKSecurityOrigin,
                     initiatedByFrame frame:WKFrameInfo,type:WKMediaCaptureType,
                     decisionHandler:@escaping @MainActor (WKPermissionDecision) -> Void) {
            decisionHandler(.deny)
            stop()
        }
        func webView(_ web:WKWebView,runOpenPanelWith parameters:WKOpenPanelParameters,
                     initiatedByFrame frame:WKFrameInfo,completionHandler:@escaping @MainActor ([URL]?) -> Void) {
            completionHandler(nil)
            stop()
        }
    }
}
