import AppKit
import Testing
import WebKit
@testable import HarnessMac

// Exercise the packaged editor offscreen. The DOM events below are synthetic.
// Real input methods, system shortcuts and assistive technology require a live session.
@Test(.enabled(if: ProcessInfo.processInfo.environment["RIG_WEBKIT_TEST"] == "1"))
@MainActor
func editorInputInWebKit() async throws {
    _ = NSApplication.shared
    let index = try #require(DocumentEditor.index)
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.preferences.javaScriptCanOpenWindowsAutomatically = false
    let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 780, height: 760), configuration: config)
    let link = EditorLink()
    let originalTitle = "RFC-12 · Delivery safety and retries after a lost acknowledgement"
    let payload: Record = [
        "documentId":"rfc", "generation":"g", "revision":"1", "title":originalTitle,
        "blocks":[["id":"x", "type":"paragraph", "text":"Retry 🧪"],
                  ["id":"r", "type":"retry", "delay":2, "budget":10, "mode":"exponential"]]
    ]
    var received: [(String, Record)] = []
    let editor = DocumentEditor(payload: payload, link: link) { operation, input, reply in
        received.append((operation, input))
        reply(input.rows("blocks").enumerated().map { $0.element.str("id","admitted-\($0.offset)") })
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

    // A 390 CSS pixel viewport should reflow without scrolling the whole page sideways.
    web.pageZoom = 2
    let layout = try await web.evaluateJavaScript("""
        window.innerWidth === 390 && document.documentElement.scrollWidth <= window.innerWidth &&
        document.querySelector('.ProseMirror[role="textbox"][aria-label="Document body"][aria-multiline="true"]') !== null &&
        document.querySelector('output[aria-live="polite"]') !== null &&
        document.querySelector('#status[role="status"]') !== null
        """)
    #expect(layout as? Bool == true)

    // A single-line input can overflow internally even if the page fits.
    // Check the control itself after WebKit has applied the zoom resize.
    func titleHeightAtDoubleZoom(_ expected: String, width: Int = 390, restoredHeight: Int? = nil) async throws -> Int? {
        var dimensions = ""
        for _ in 0..<40 {
            let fit = try await web.evaluateJavaScript("""
                (() => {
                    const field = document.querySelector('textarea#title[aria-label="Document title"]');
                    if (!field || field.disabled || field.readOnly) return {};
                    const page = document.documentElement.scrollWidth;
                    const fits = page <= innerWidth && field.scrollWidth <= field.clientWidth + 1 &&
                        field.scrollHeight <= field.clientHeight + 1 && field.scrollTop === 0 && field.scrollLeft === 0 &&
                        field.clientHeight > 2 * parseFloat(getComputedStyle(field).lineHeight);
                    return {fits, value:field.value, width:innerWidth, height:field.clientHeight,
                        dimensions:[innerWidth,page,field.clientWidth,field.scrollWidth,field.clientHeight,field.scrollHeight].join('/')};
                })()
                """)
            if let field = fit as? Record {
                dimensions = field.str("dimensions")
                let height = field.int("height")
                if field["fits"] as? Bool == true, field.str("value") == expected, field.int("width") == width,
                   restoredHeight == nil || height == restoredHeight { return height }
            }
            try await Task.sleep(for: .milliseconds(25))
        }
        Issue.record("Title at 200% did not fit \(width) CSS pixels. View/page, field/scroll width and height \(dimensions)")
        return nil
    }
    _ = try #require(try await titleHeightAtDoubleZoom(originalTitle))

    _ = try await web.evaluateJavaScript("""
        const body = document.querySelector('.ProseMirror');
        body.focus();
        const text = body.querySelector('p').firstChild;
        getSelection().setBaseAndExtent(text, 0, text, 5);
        document.dispatchEvent(new Event('selectionchange'));
        """)
        try await Task.sleep(for: .milliseconds(75))
        let opened = try await web.evaluateJavaScript("""
        body.dispatchEvent(new KeyboardEvent('keydown', {key:'m', code:'KeyM', keyCode:77,
            metaKey:true, altKey:true, bubbles:true, cancelable:true}));
        JSON.stringify([!document.querySelector('#composer').hidden,document.activeElement.id,
            document.querySelector('blockquote').textContent])
        """)
    #expect(opened as? String == #"[true,"message","Retry"]"#)
    let navigatingWithComposer = await link.flushed()
    #expect(!navigatingWithComposer)
    let dismissed = try await web.evaluateJavaScript("""
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}));
        document.querySelector('#composer').hidden && document.activeElement === body
        """)
    #expect(dismissed as? Bool == true)

    // Body layout and focus changes should work without animations at either motion preference.
    let staticLayout = try await web.evaluateJavaScript("""
        [...document.querySelectorAll('main, main *')].every(element => {
            const style = getComputedStyle(element);
            return style.animationName === 'none' && style.transitionDuration === '0s';
        })
        """)
    #expect(staticLayout as? Bool == true)

    // Invalid bridge messages must be ignored. The subsequent valid save is a positive control.
    _ = try await web.evaluateJavaScript("""
        for (const [operation, documentId, generation] of [
            ['document.delete','rfc','g'], ['editor.thread','other','g'], ['editor.thread','rfc','stale']
        ]) window.webkit.messageHandlers.rig.postMessage({operation,input:{documentId,generation,threadId:'t'}});
        body.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
        body.querySelector('p').firstChild.appendData(' 再試行');
        body.dispatchEvent(new InputEvent('input',{inputType:'insertCompositionText',isComposing:true,bubbles:true}));
        """)
    try await Task.sleep(for: .milliseconds(750))
    #expect(received.isEmpty)
    _ = try await web.evaluateJavaScript("""
        body.dispatchEvent(new CompositionEvent('compositionend',{data:'再試行',bubbles:true}))
        """)
    for _ in 0..<60 {
        if !received.isEmpty { break }
        try await Task.sleep(for: .milliseconds(50))
    }
    try #require(received.count == 1)
    #expect(received[0].0 == "editor.draft")
    #expect(received[0].1.str("title") == originalTitle)
    let blocks = try #require(received[0].1["blocks"] as? [Record])
    #expect(blocks.first?.str("text") == "Retry 🧪 再試行")

    // An explicit save during composition must survive the autosave debounce.
    _ = try await web.evaluateJavaScript("""
        body.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
        body.querySelector('p').firstChild.appendData(' 終');
        body.dispatchEvent(new InputEvent('input',{inputType:'insertCompositionText',isComposing:true,bubbles:true}));
        document.querySelector('#save').click();
        """)
    try await Task.sleep(for: .milliseconds(650))
    #expect(received.count == 1)
    _ = try await web.evaluateJavaScript("""
        body.dispatchEvent(new CompositionEvent('compositionend',{data:'終',bubbles:true}))
        """)
    for _ in 0..<60 {
        if received.count > 1 { break }
        try await Task.sleep(for: .milliseconds(50))
    }
    try #require(received.count == 2)
    #expect(received[1].0 == "editor.commit")
    let submitted = try #require(received[1].1["blocks"] as? [Record])
    #expect(submitted.first?.str("text") == "Retry 🧪 再試行 終")

    // A split initially needs a new identity. The next edit must use the
    // server's admitted ID without rebuilding the editor or resetting undo.
    _ = try await web.evaluateJavaScript("""
        body.focus();
        const firstLine=body.querySelector('p').firstChild;
        getSelection().setBaseAndExtent(firstLine, 2, firstLine, 2);
        document.dispatchEvent(new Event('selectionchange'));
        """)
    // In Safari ProseMirror ignores Enter for 200 ms after compositionend
    // as part of confirming the previous IME candidate.
    try await Task.sleep(for:.milliseconds(275))
    _ = try await web.evaluateJavaScript("""
        body.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:13,bubbles:true,cancelable:true}));
        body.dispatchEvent(new KeyboardEvent('keydown',{key:'s',code:'KeyS',metaKey:true,bubbles:true,cancelable:true}));
        """)
    for _ in 0..<40 {
        if received.count > 2 { break }
        try await Task.sleep(for:.milliseconds(50))
    }
    try #require(received.count == 3)
    #expect(received[2].0 == "editor.commit")
    let split = received[2].1.rows("blocks")
    try #require(split.count == 3)
    #expect(split[0].str("id") == "x")
    #expect(split[1]["id"] == nil)
    #expect(received[2].1.obj("selection").int("blockIndex") == 1)
    // An edited, unbroken identifier must wrap in the native title field.
    // Command-S during composition sends the exact committed title once.
    let amendedTitle = "An amended design · CarrierNotificationIdempotencyAcrossWebhooks 再試行"
    let focus = try await web.evaluateJavaScript("""
        const title = document.querySelector('#title');
        title.focus();
        title.value = 'An amended design · CarrierNotificationIdempotencyAcrossWebhooks ';
        title.dispatchEvent(new InputEvent('input',{bubbles:true}));
        title.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
        title.value += '再試行';
        title.setSelectionRange(title.value.length,title.value.length);
        title.dispatchEvent(new InputEvent('input',{inputType:'insertCompositionText',isComposing:true,bubbles:true}));
        title.dispatchEvent(new KeyboardEvent('keydown',{key:'s',code:'KeyS',metaKey:true,bubbles:true,cancelable:true}));
        document.activeElement === title && title.selectionStart === title.value.length
        """)
    #expect(focus as? Bool == true)
    _ = try #require(try await titleHeightAtDoubleZoom(amendedTitle))
    try await Task.sleep(for: .milliseconds(600))
    #expect(received.count == 3)
    _ = try await web.evaluateJavaScript("""
        title.dispatchEvent(new CompositionEvent('compositionend',{data:'再試行',bubbles:true}));
        """)
    for _ in 0..<40 {
        if received.count > 3 { break }
        try await Task.sleep(for:.milliseconds(50))
    }
    try #require(received.count == 4)
    #expect(received[3].0 == "editor.commit")
    #expect(received[3].1.str("title") == amendedTitle)
    #expect(received[3].1.rows("blocks").map { $0.str("id") } == ["x","admitted-1","r"])
    #expect(received[3].1.obj("selection").str("blockId") == "admitted-1")

    // Switch to the actual seeded Relay title. The same field must grow and
    // shrink as the editor split changes without producing even a draft.
    let seededTitle = "RFC-12 · Webhook delivery guarantees"
    coordinator.input.payload["generation"] = "relay"
    coordinator.input.payload["title"] = seededTitle
    coordinator.refresh()
    let wide = try #require(try await titleHeightAtDoubleZoom(seededTitle))
    web.setFrameSize(NSSize(width: 520, height: 760))
    let medium = try #require(try await titleHeightAtDoubleZoom(seededTitle, width: 260))
    web.setFrameSize(NSSize(width: 330, height: 760))
    let minimum = try #require(try await titleHeightAtDoubleZoom(seededTitle, width: 165))
    #expect(minimum > medium && medium > wide)
    web.setFrameSize(NSSize(width: 520, height: 760))
    _ = try #require(try await titleHeightAtDoubleZoom(seededTitle, width: 260, restoredHeight: medium))
    web.setFrameSize(NSSize(width: 780, height: 760))
    _ = try #require(try await titleHeightAtDoubleZoom(seededTitle, restoredHeight: wide))
    try await Task.sleep(for: .milliseconds(600))
    #expect(received.count == 4)
    #expect(await link.flushed())

    // Unknown components fail closed and clear the previous document.
    let rejected = try await web.evaluateJavaScript("""
        (() => {
            try { window.rigDocument.load({blocks:[{type:'unknown'}]}); }
            catch (error) {
                return error.message === 'Unknown component' && document.querySelector('main').hidden &&
                    !document.querySelector('.ProseMirror');
            }
            return false;
        })()
        """)
    #expect(rejected as? Bool == true)
}

// Exercise DOM focus in the bundled editor. Offscreen WebKit cannot establish
// the platform Tab sequence or the native focus handoff across the web view.
@Test(.enabled(if: ProcessInfo.processInfo.environment["RIG_WEBKIT_TEST"] == "1"))
@MainActor
func editorFocusInWebKit() async throws {
    _ = NSApplication.shared
    let index = try #require(DocumentEditor.index)
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    let web = WKWebView(frame: CGRect(x:0, y:0, width:700, height:430), configuration:config)
    let link = EditorLink()
    let payload: Record = [
        "documentId":"rfc", "generation":"focus", "revision":"1", "title":"RFC-12 · Webhook delivery guarantees",
        "blocks":[["id":"h", "type":"heading", "level":2, "text":"Problem"],
                  ["id":"p", "type":"paragraph", "text":"A transient 503 currently drops the event. Preserve the original delivery ID."],
                  ["id":"q", "type":"heading", "level":2, "text":"Proposal"],
                  ["id":"b", "type":"paragraph", "text":"Retry server errors twice with exponential backoff."],
                  ["id":"r", "type":"retry", "delay":2, "budget":10, "mode":"exponential"]]
    ]
    let editor = DocumentEditor(payload:payload, link:link) { _,_,_ in
        Issue.record("Moving focus unexpectedly sent an editor action")
    }
    let coordinator = editor.makeCoordinator()
    link.view = web
    web.navigationDelegate = coordinator
    web.configuration.userContentController.add(coordinator, name:"rig")
    defer { DocumentEditor.dismantleNSView(web, coordinator:coordinator) }
    web.loadFileURL(index, allowingReadAccessTo:index.deletingLastPathComponent())
    for _ in 0..<100 {
        if link.generation == "focus" { break }
        try await Task.sleep(for: .milliseconds(50))
    }
    try #require(link.generation == "focus")
    // Programmatic focus is deliberate. Synthetic Tab events do not move
    // platform focus in WKWebView. Wait for scrolling before testing geometry.
    func focus(_ selector: String, inFigure: Bool) async throws {
        _ = try await web.evaluateJavaScript("document.querySelector('\(selector)').focus()")
        for _ in 0..<40 {
            let ready = try await web.evaluateJavaScript("""
                (() => {
                    const field = document.querySelector('\(selector)');
                    if (document.activeElement !== field) return false;
                    const markers = document.querySelectorAll('[data-control-focus]');
                    if (!\(inFigure)) return markers.length === 0;
                    if (markers.length !== 1 || markers[0] !== field) return false;
                    const style = getComputedStyle(field);
                    if (style.outlineStyle !== 'solid' || parseFloat(style.outlineWidth) < 2 ||
                        style.outlineColor === 'rgba(0, 0, 0, 0)') return false;
                    const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
                    const rect = field.getBoundingClientRect();
                    const container = field.closest('figure').getBoundingClientRect();
                    const header = document.querySelector('header').getBoundingClientRect();
                    return rect.top - ring >= Math.max(0,header.bottom,container.top) &&
                        rect.bottom + ring <= Math.min(innerHeight,container.bottom) &&
                        rect.left - ring >= Math.max(0,container.left) &&
                        rect.right + ring <= Math.min(innerWidth,container.right);
                })()
                """)
            if ready as? Bool == true { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        Issue.record("Unexpected simulator focus indicator or clipping on \(selector) at \(web.pageZoom)×")
    }
    for zoom in [1, 2] {
        web.pageZoom = CGFloat(zoom)
        try await focus("#title", inFigure:false)
        try await focus(".ProseMirror", inFigure:false)
        try await focus("figure input[type=range]", inFigure:true)
        try await focus("figure button", inFigure:true)
        try await focus("figure input[type=range]", inFigure:true)
        try await focus(".ProseMirror", inFigure:false)
        try await focus("#title", inFigure:false)
    }
    #expect(await link.flushed())
}
