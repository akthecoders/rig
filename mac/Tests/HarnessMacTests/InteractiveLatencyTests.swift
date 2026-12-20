import AppKit
import Testing
import WebKit
@testable import HarnessMac

// Opt-in diagnostics. Idle synthetic workload, no visible window or concurrent streams.
// These timings do not establish the two-stream user-facing targets in VISION.md.
@Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["RIG_LATENCY_TEST"] == "1"))
@MainActor
struct InteractiveLatencyTests {
    private let warmup = 2, samples = 24

    private func report(_ label: String, _ elapsed: [Double]) throws {
        let sorted = elapsed.dropFirst(warmup).sorted()
        try #require(sorted.count == samples && sorted.allSatisfy { $0.isFinite && $0 >= 0 })
        let median = (sorted[(samples - 1) / 2] + sorted[samples / 2]) / 2
        let p95 = sorted[Int(ceil(Double(samples) * 0.95)) - 1]
        print(String(format: "%@, n=%d, median %.1f ms, nearest-rank p95 %.1f ms", label, samples, median, p95))
    }

    @Test func warmEditor() async throws {
        _ = NSApplication.shared
        let index = try #require(DocumentEditor.index)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.inactiveSchedulingPolicy = .none
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 780, height: 760), configuration: config)
        let link = EditorLink()
        let payload: Record = ["documentId":"rfc", "generation":"g", "revision":"1", "title":"Design",
                               "blocks":[["id":"x","type":"paragraph","text":"Retry"]]]
        var saved = ""
        let editor = DocumentEditor(payload: payload, link: link) { _, input, reply in
            let blocks = input.rows("blocks")
            saved = blocks.first?.str("text") ?? ""
            reply(blocks.map { $0.str("id") })
        }
        let coordinator = editor.makeCoordinator()
        link.view = web
        web.navigationDelegate = coordinator
        web.configuration.userContentController.add(coordinator, name: "rig")
        defer { DocumentEditor.dismantleNSView(web, coordinator: coordinator) }
        web.loadFileURL(index, allowingReadAccessTo: index.deletingLastPathComponent())
        for _ in 0..<100 {
            if link.generation == "g" { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        try #require(link.generation == "g")
        // Hidden views can suspend animation callbacks. Probe before scheduling measurements.
        _ = try await web.evaluateJavaScript("""
            const body = document.querySelector('.ProseMirror');
            body.focus();
            getSelection().collapse(body.querySelector('p').firstChild, 5);
            let edits = 0, frames = false;
            body.addEventListener('input', () => ++edits);
            requestAnimationFrame(() => requestAnimationFrame(() => frames = true));
            true
            """)
        try await Task.sleep(for: .milliseconds(400))
        let animate = try await web.evaluateJavaScript("frames") as? Bool == true
        var elapsed = [Double]()
        for n in 1...(warmup + samples) {
            let start = ContinuousClock.now
            let result = try await web.callAsyncJavaScript("""
                const start = performance.now();
                if (!document.execCommand('insertText', false, 'x')) throw Error('insertion failed');
                await Promise.resolve();
                if (edits !== n || body.textContent !== 'Retry' + 'x'.repeat(n)) throw Error('edit lost');
                if (!animate) return body.querySelector('p').getBoundingClientRect().height;
                return await new Promise((resolve, reject) => {
                    const timer = setTimeout(() => reject(Error('frames suspended')), 1500);
                    requestAnimationFrame(() => requestAnimationFrame(() => {
                        clearTimeout(timer);
                        resolve(performance.now() - start);
                    }));
                });
                """, arguments: ["n":n, "animate":animate], in: nil, contentWorld: .page)
            let duration = start.duration(to: .now).components
            let value = try #require(result as? Double)
            if !animate { try #require(value > 0) }
            elapsed.append(animate ? value : Double(duration.seconds) * 1000 + Double(duration.attoseconds) / 1e15)
        }
        // The first flush starts a draft save. Wait for the native acknowledgement outside timing.
        var flushed = await link.flushed()
        for _ in 0..<50 {
            if flushed { break }
            try await Task.sleep(for: .milliseconds(20))
            flushed = await link.flushed()
        }
        try #require(flushed && saved == "Retry" + String(repeating: "x", count: warmup + samples))
        try report(animate ? "WKWebView synthetic insertion to second animation callback (offscreen)"
                           : "No offscreen frames. Swift → WKWebView insertion + forced layout → Swift", elapsed)
    }

    @Test func warmSessionSwitch() async throws {
        try await withTimingProfile { model in
            try await model.create("First local change","Check one","feature",model.activeProject)
            let first = (model.work, model.session)
            try await model.create("Second local change","Check two","feature",model.activeProject)
            let second = (model.work, model.session)
            try #require(!first.1.isEmpty && !second.1.isEmpty && first.0.str("taskId") != second.0.str("taskId"))
            // Reuse in-memory selections and sessions. RigState still fetches fresh data via the local bridge.
            var elapsed = [Double]()
            for n in 0..<(warmup + samples) {
                let (item, session) = n.isMultiple(of: 2) ? first : second
                let start = ContinuousClock.now
                try await model.selectTask(item)
                let duration = start.duration(to: .now).components
                try #require(model.session == session && model.work.str("taskId") == item.str("taskId"))
                elapsed.append(Double(duration.seconds) * 1000 + Double(duration.attoseconds) / 1e15)
            }
            try report("RigState.selectTask warm session switch including daemon, excluding SwiftUI render", elapsed)
            do {
                try await model.open(first.0, resume:second.1)
                Issue.record("A session from another task was accepted")
            } catch let error as RequestError {
                #expect(error.code == "NOT_AVAILABLE")
            }
            #expect(model.session == second.1)
            #expect(model.checkpoint.str("taskId") == second.0.str("taskId"))
            try await model.open(second.0)
            #expect(model.session != second.1)
        }
    }
}

@MainActor
private func bindWindowCallbacks(to profile: [String:String]) throws {
    // AppKit and WebKit callbacks have no parent Task, so they see the bridge's
    // process default. Initialize it once in this dedicated opt-in test runner.
    // Fail before opening any window if the default was already initialized.
    let before = ProcessInfo.processInfo.environment
    let keys = ["HARNESS_HOME","HARNESS_CLI","HARNESS_NODE"]
    defer {
        for key in keys {
            if let value = before[key] { setenv(key,value,1) } else { unsetenv(key) }
        }
    }
    for key in keys {
        guard let value = profile[key], setenv(key,value,1) == 0 else { throw BridgeError.setup }
    }
    guard keys.allSatisfy({ Bridge.clientEnvironment[$0] == profile[$0] }) else { throw BridgeError.setup }
}

@MainActor
func withTimingProfile(resolver: Bool = false, isolatedWindow: Bool = false,
                       _ action: @MainActor (RigState) async throws -> Void) async throws {
    let env = ProcessInfo.processInfo.environment
    let node = try #require(env["HARNESS_NODE"])
    let root = env["RIG_TEST_CHECKOUT"] ?? URL(fileURLWithPath:#filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().path
    let home = "/private/tmp/rig-timing-\(UUID().uuidString)"
    let fm = FileManager.default
    try fm.createDirectory(atPath:home, withIntermediateDirectories:false, attributes:[.posixPermissions:0o700])
    defer { try? fm.removeItem(atPath:home) }
    let vars = ["HARNESS_HOME":home, "HOME":home, "HARNESS_NODE":node, "HARNESS_CLI":root + "/src/cli.ts",
                "PATH":env["PATH"] ?? "/usr/bin:/bin", "TMPDIR":home]
    let daemon = Process()
    daemon.executableURL = URL(fileURLWithPath:node)
    daemon.arguments = [root + (resolver ? "/fixtures/lab/resolver-daemon.ts" : "/src/daemon.ts")]
    daemon.environment = vars
    daemon.standardOutput = FileHandle.nullDevice
    daemon.standardError = FileHandle.nullDevice
    daemon.currentDirectoryURL = URL(fileURLWithPath:root)
    try daemon.run()
    defer {
        if daemon.isRunning { daemon.terminate() }
        daemon.waitUntilExit()
    }
    for _ in 0..<100 {
        if fm.fileExists(atPath:home + "/local.sock") { break }
        try await Task.sleep(for:.milliseconds(50))
    }
    try #require(daemon.isRunning && fm.fileExists(atPath:home + "/local.sock"))
    if isolatedWindow { try bindWindowCallbacks(to:vars) }
    try await Bridge.$clientEnvironment.withValue(vars) {
        let model = RigState()
        try await model.refresh()
        if !resolver { try await model.seed() }
        try await action(model)
    }
}
