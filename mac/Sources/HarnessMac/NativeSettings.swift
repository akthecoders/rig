import AppKit
import SwiftUI
import WebKit

struct NativeSettingsSheet: View {
    let onReview: (GuideTarget) -> Bool
    var initialSection: String? = nil
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    @State private var settings = NativeSettingsSession()
    @State private var reviewUnavailable = false

    private func finish(review target: GuideTarget? = nil) {
        if settings.confirmation != nil { settings.respond(false); return }
        settings.requestClose {
            if let target, !onReview(target) { reviewUnavailable = true; return }
            settings.close()
            dismiss()
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Rig Settings", systemImage: "gearshape").font(.title2.bold())
                Spacer()
                Button("Done") { finish() }.keyboardShortcut(.cancelAction)
                    .disabled(settings.checkingClose || settings.confirmation != nil)
            }
            if !settings.unavailable {
                Text("Switching away closes this private session and discards unsaved settings.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            if !settings.closeNotice.isEmpty {
                Text(settings.closeNotice).font(.callout).accessibilityAddTraits(.updatesFrequently)
            }
            Divider()
            if reviewUnavailable {
                Text("Open the target task in Workspace to review a navigation suggestion.").foregroundStyle(.secondary)
            }
            if let confirmation = settings.confirmation {
                GroupBox("Confirm in Rig Settings") {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(verbatim: confirmation.message).fixedSize(horizontal: false, vertical: true)
                        HStack {
                            Button("Cancel") { settings.respond(false) }
                            Button(confirmation.accept) { settings.respond(true) }.buttonStyle(.borderedProminent)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            if let web = settings.web {
                SettingsWebSurface(web: web).allowsHitTesting(settings.confirmation == nil && !settings.checkingClose)
                    .accessibilityHidden(settings.confirmation != nil || settings.checkingClose)
            } else if settings.unavailable {
                Text("The private settings session closed. Reopen Settings to try again.")
                    .foregroundStyle(.secondary).frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ProgressView("Opening settings…").frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .padding(20)
        .frame(minWidth: 730, idealWidth: 815, minHeight: 520, idealHeight: 645)
        .privacySensitive()
        .interactiveDismissDisabled()
        .onExitCommand { finish() }
        .background(PrivateWindow(onDeactivate: { settings.close(unavailable: true) }).accessibilityHidden(true))
        .task {
            await settings.start(initialSection:initialSection) { finish(review: $0) }
        }
        .onDisappear { settings.close() }
        .onChange(of: phase) { _, value in
            if value != .active { settings.close(unavailable: true) }
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.willSleepNotification)) { _ in
            settings.close(unavailable: true)
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.screensDidSleepNotification)) { _ in
            settings.close(unavailable: true)
        }
        .onReceive(NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.sessionDidResignActiveNotification)) { _ in
            settings.close(unavailable: true)
        }
    }
}

private struct SettingsWebSurface: NSViewRepresentable {
    let web: WKWebView
    func makeNSView(context: Context) -> WKWebView { web }
    func updateNSView(_ web: WKWebView, context: Context) {}
    static func dismantleNSView(_ web: WKWebView, coordinator: ()) { web.stopLoading() }
}

@MainActor @Observable
final class NativeSettingsSession {
    struct Link: Decodable { let link: String }
    struct Confirmation {
        let message, accept: String
    }
    struct ConfirmationRequest {
        let prompt: Confirmation
        let respond: @MainActor (Bool) -> Void
    }

    private(set) var web: WKWebView?
    private(set) var unavailable = false
    private(set) var confirmation: Confirmation?
    private(set) var checkingClose = false
    private(set) var closeNotice = ""
    @ObservationIgnored private var confirmationResponse: (@MainActor (Bool) -> Void)?
    @ObservationIgnored private var child: Process?
    @ObservationIgnored private var stdin: FileHandle?
    @ObservationIgnored private var reader: Task<Data, Error>?
    @ObservationIgnored private var timeout: Task<Void, Never>?
    @ObservationIgnored private var delegate: SettingsBrowserDelegate?
    @ObservationIgnored private var generation = UUID()

    func start(initialSection:String? = nil,review: @escaping (GuideTarget) -> Void) async {
        let env = Bridge.clientEnvironment
        let ticket = generation
        guard child == nil, !unavailable, let node = env["HARNESS_NODE"], node.hasPrefix("/"),
              let cli = env["HARNESS_CLI"], cli.hasPrefix("/") else {
            close(unavailable: true)
            return
        }
        let process = Process(), input = Pipe(), output = Pipe()
        process.executableURL = URL(fileURLWithPath: node)
        process.arguments = [cli, "settings", "--pipe"]
        process.environment = env.filter { ["HARNESS_HOME", "HOME", "PATH", "TMPDIR", "LANG"].contains($0.key) }
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        process.terminationHandler = { [weak self] _ in
            Task { @MainActor in
                guard let self, self.generation == ticket else { return }
                self.close(unavailable: true)
            }
        }
        child = process
        stdin = input.fileHandleForWriting
        do {
            try process.run()
            let handle = output.fileHandleForReading
            let reader = Task.detached(priority: .userInitiated) {
                var line = Data()
                while let byte = try handle.read(upToCount: 1), let value = byte.first {
                    try Task.checkCancellation()
                    if value == 10 { return line }
                    guard line.count < 1024 else { throw BridgeError.failed }
                    line.append(value)
                }
                throw BridgeError.failed
            }
            self.reader = reader
            timeout = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(8)) } catch { return }
                guard let self, generation == ticket else { return }
                close(unavailable: true)
            }
            let data = try await withTaskCancellationHandler { try await reader.value } onCancel: { reader.cancel() }
            guard let destination = Self.destination(try JSONDecoder().decode(Link.self, from: data).link) else {
                throw BridgeError.failed
            }
            guard generation == ticket, !Task.isCancelled else { return }
            let rules = try await Self.contentRules(destination.port)
            guard generation == ticket, !Task.isCancelled else { return }
            timeout?.cancel()
            timeout = nil
            self.reader = nil

            let proxy = SettingsBrowserDelegate(destination.url, port: destination.port, review: review, confirm: { [weak self] request in
                guard let self, generation == ticket, confirmation == nil else { request.respond(false); return }
                confirmation = request.prompt
                confirmationResponse = request.respond
            }) { [weak self] in
                guard let self, self.generation == ticket else { return }
                self.close(unavailable: true)
            }
            let configuration = WKWebViewConfiguration()
            configuration.websiteDataStore = .nonPersistent()
            configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
            configuration.userContentController.add(rules)
            configuration.userContentController.add(proxy, name: "rigNavigate")
            // Keep the one-use settings URL and its navigation policy intact.
            // The trusted page can focus one rail heading after the first load.
            if let initialSection, ["routes","providers","connectors","records","intake","diagnostics","assistant"].contains(initialSection) {
                let script = WKUserScript(source:"document.documentElement.dataset.rigSettingsSection = '\(initialSection)'",
                                          injectionTime:.atDocumentEnd,forMainFrameOnly:true,in:.defaultClient)
                configuration.userContentController.addUserScript(script)
            }
            let browser = WKWebView(frame: .zero, configuration: configuration)
            browser.navigationDelegate = proxy
            browser.uiDelegate = proxy
            browser.allowsLinkPreview = false
            browser.allowsBackForwardNavigationGestures = false
            delegate = proxy
            web = browser
            browser.load(URLRequest(url: destination.url, cachePolicy: .reloadIgnoringLocalCacheData))
        } catch {
            if generation == ticket { close(unavailable: true) }
        }
    }

    // Read one status from the trusted settings page in an isolated world.
    // No provider IDs, credentials or form values cross into the Mac sheet.
    func requestClose(_ proceed: @escaping @MainActor () -> Void) {
        guard !checkingClose, confirmation == nil else { return }
        guard let web, delegate?.loaded == true else { proceed(); return }
        let ticket = generation
        checkingClose = true
        closeNotice = ""
        Task { @MainActor [self,web] in
            defer { if generation == ticket { checkingClose = false } }
            guard generation == ticket, self.web === web, delegate?.visible(web) == true else { return }
            let state = try? await web.callAsyncJavaScript("""
                if (document.querySelector('dialog[open]')) return 'review';
                return document.getElementById('save-state')?.dataset.closeState || 'unknown';
                """, arguments: [:], in: nil, contentWorld: .defaultClient)
            guard generation == ticket, self.web === web, confirmation == nil,
                  delegate?.visible(web) == true else { return }
            switch state as? String {
            case "clean": proceed()
            case "pending": closeNotice = "A save was in progress. Check the outcome, then choose Done again."
            case "review": closeNotice = "Finish or cancel the open review before closing Settings."
            default:
                let dirty = state as? String == "dirty"
                confirmation = Confirmation(message: dirty ? "Discard unsaved settings and close?" :
                    "Rig could not verify the save outcome. Close Settings and discard the local edits? Reopen Settings to check the saved configuration.",
                    accept: dirty ? "Discard changes" : "Close Settings")
                confirmationResponse = { [weak self, weak web] accepted in
                    guard accepted, let self, let web, self.generation == ticket, self.web === web,
                          self.delegate?.visible(web) == true else { return }
                    proceed()
                }
            }
        }
    }

    func close(unavailable: Bool = false) {
        generation = UUID()
        checkingClose = false
        closeNotice = ""
        respond(false)
        timeout?.cancel()
        timeout = nil
        reader?.cancel()
        reader = nil
        if let web {
            web.stopLoading()
            web.configuration.userContentController.removeScriptMessageHandler(forName: "rigNavigate")
            web.navigationDelegate = nil
            web.uiDelegate = nil
            web.isHidden = true
            web.removeFromSuperview()
            web.loadHTMLString("", baseURL: nil)
        }
        web = nil
        delegate = nil
        try? stdin?.close()
        stdin = nil
        if child?.isRunning == true { child?.terminate() }
        child = nil
        self.unavailable = unavailable
    }

    func respond(_ accepted: Bool) {
        guard let response = confirmationResponse else { return }
        confirmation = nil
        confirmationResponse = nil
        response(accepted)
    }

    private static func destination(_ address: String) -> (url: URL, port: Int)? {
        guard let parts = URLComponents(string: address), parts.scheme == "http", parts.host == "127.0.0.1",
              parts.user == nil, parts.password == nil, parts.query == nil, parts.percentEncodedPath == "/settings.html",
              let port = parts.port, (1024...65535).contains(port), let fragment = parts.percentEncodedFragment,
              fragment.hasPrefix("key="), fragment.utf8.count == 68, fragment.utf8.dropFirst(4).allSatisfy({
                  (48...57).contains($0) || (97...102).contains($0)
              }), let url = parts.url, address == "http://127.0.0.1:\(port)/settings.html#\(fragment)" else { return nil }
        return (url, port)
    }

    private static func contentRules(_ port: Int) async throws -> WKContentRuleList {
        let rules = [
            ["trigger": ["url-filter": ".*"], "action": ["type": "block"]],
            ["trigger": ["url-filter": "^http://127[.]0[.]0[.]1:\(port)/"], "action": ["type": "ignore-previous-rules"]]
        ]
        let source = String(decoding: try JSONSerialization.data(withJSONObject: rules), as: UTF8.self)
        // Compile into a per-session store and remove the stored rule after the
        // WebKit content controller takes a reference. It contains no session key.
        let id = "org.rig.settings." + UUID().uuidString
        let compiled: WKContentRuleList? = try await WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: id, encodedContentRuleList: source)
        guard let compiled else { throw BridgeError.failed }
        try? await WKContentRuleListStore.default().removeContentRuleList(forIdentifier: id)
        return compiled
    }
}

@MainActor
private final class SettingsBrowserDelegate: NSObject, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    let url: URL
    let port: Int
    let review: (GuideTarget) -> Void
    let confirm: (NativeSettingsSession.ConfirmationRequest) -> Void
    let failed: () -> Void
    private var started = false
    private(set) var loaded = false

    init(_ url: URL, port: Int, review: @escaping (GuideTarget) -> Void,
         confirm: @escaping (NativeSettingsSession.ConfirmationRequest) -> Void,
         failed: @escaping () -> Void) {
        self.url = url
        self.port = port
        self.review = review
        self.confirm = confirm
        self.failed = failed
    }

    private func isSettings(_ candidate: URL?) -> Bool {
        guard let candidate, let parts = URLComponents(url: candidate, resolvingAgainstBaseURL: false) else { return false }
        return parts.scheme == "http" && parts.host == "127.0.0.1" && parts.port == port &&
            parts.user == nil && parts.password == nil && parts.query == nil && parts.percentEncodedPath == "/settings.html"
    }

    func visible(_ browser: WKWebView) -> Bool {
        guard loaded, NSApp.isActive, let window = browser.window, window.isKeyWindow, window.isVisible,
              !window.isMiniaturized, window.occlusionState.contains(.visible), !browser.isHiddenOrHasHiddenAncestor else { return false }
        return isSettings(browser.url)
    }

    private func trusted(_ browser: WKWebView, frame: WKFrameInfo) -> Bool {
        let origin = frame.securityOrigin
        return frame.isMainFrame && origin.protocol == "http" && origin.host == "127.0.0.1" && origin.port == port &&
            isSettings(frame.request.url) && visible(browser)
    }

    private func acceptedHeaders(_ response: HTTPURLResponse) -> Bool {
        let policy = Set(response.value(forHTTPHeaderField: "Content-Security-Policy")?.split(separator: ";")
            .map { String($0).trimmingCharacters(in: .whitespaces) } ?? [])
        return response.statusCode == 200 && response.value(forHTTPHeaderField: "Cache-Control") == "no-store" &&
            response.value(forHTTPHeaderField: "X-Content-Type-Options") == "nosniff" &&
            response.value(forHTTPHeaderField: "Referrer-Policy") == "no-referrer" &&
            policy.isSuperset(of: ["default-src 'none'", "script-src 'self'", "connect-src 'self'", "frame-src 'none'", "form-action 'none'"])
    }

    func webView(_ browser: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard !started, action.targetFrame?.isMainFrame == true, action.request.url == url,
              action.request.httpMethod == "GET", !action.shouldPerformDownload else {
            decisionHandler(.cancel)
            return
        }
        started = true
        decisionHandler(.allow)
    }

    func webView(_ browser: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        guard started, !loaded, response.isForMainFrame, response.canShowMIMEType,
              isSettings(response.response.url), response.response.mimeType == "text/html",
              let http = response.response as? HTTPURLResponse, acceptedHeaders(http) else {
            decisionHandler(.cancel)
            failed()
            return
        }
        loaded = true
        decisionHandler(.allow)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "rigNavigate", let browser = message.webView, trusted(browser, frame: message.frameInfo),
              let name = message.body as? String, let target = GuideTarget(rawValue: name) else { return }
        review(target)
    }

    func webView(_ browser: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor (Bool) -> Void) {
        guard trusted(browser, frame: frame), let prompt = Self.confirmation(for: message) else {
            completionHandler(false)
            return
        }
        confirm(.init(prompt: prompt, respond: { [weak self, weak browser] accepted in
            guard accepted, let self, let browser, self.trusted(browser, frame: frame) else {
                completionHandler(false)
                return
            }
            completionHandler(true)
        }))
    }

    private static func confirmation(for message: String) -> NativeSettingsSession.Confirmation? {
        if message == "Discard unsaved settings and load the saved configuration?" {
            return .init(message: message, accept: "Discard changes")
        }
        let prefix = "Poll ", separator = " and import new evidence into "
        let suffix = " for up to 15 minutes? This permission is separate from model settings."
        guard message.hasPrefix(prefix), message.hasSuffix(suffix), message.utf16.count <= 500,
              message.rangeOfCharacter(from: .controlCharacters) == nil,
              let split = message.range(of: separator), split.upperBound < message.index(message.endIndex, offsetBy: -suffix.count) else { return nil }
        let start = message.index(message.startIndex, offsetBy: prefix.count)
        guard split.lowerBound > start, let url = URLComponents(string: String(message[start..<split.lowerBound])),
              url.scheme == "http", url.host == "127.0.0.1", url.percentEncodedPath == "/rig/v1/events",
              url.user == nil, url.password == nil, url.fragment == nil, url.query == nil,
              let port = url.port, (1...65535).contains(port) else { return nil }
        return .init(message: message, accept: "Start monitoring")
    }

    func webView(_ browser: WKWebView, didReceiveServerRedirectForProvisionalNavigation navigation: WKNavigation!) { failed() }
    func webView(_ browser: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error) { failed() }
    func webView(_ browser: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { failed() }
    func webViewWebContentProcessDidTerminate(_ browser: WKWebView) { failed() }
    func webView(_ browser: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { nil }
    func webView(_ browser: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void) { decisionHandler(.deny) }
    func webView(_ browser: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor ([URL]?) -> Void) { completionHandler(nil) }
    func webView(_ browser: WKWebView, didReceive challenge: URLAuthenticationChallenge,
                 completionHandler: @escaping @MainActor (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        completionHandler(.cancelAuthenticationChallenge, nil)
    }
}
