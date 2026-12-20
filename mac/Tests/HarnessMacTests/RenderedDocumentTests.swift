import AppKit
import Testing
import WebKit
@testable import HarnessMac

@Test(.enabled(if: ProcessInfo.processInfo.environment["RIG_WEBKIT_TEST"] == "1"))
@MainActor
func bundledEditorInWebKit() async throws {
    _ = NSApplication.shared
    let index = try #require(DocumentEditor.index)
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    let web = WKWebView(frame: CGRect(x:0,y:0,width:650,height:770),configuration:config)
    let link = EditorLink()
    let payload: Record = ["documentId":"rfc", "generation":"g", "revision":"1", "title":"Design",
                           "blocks":[["id":"x","type":"paragraph","text":"<b>A draft</b>"],
                                     ["id":"r","type":"retry","delay":2,"budget":10,"mode":"exponential"]]]
    var saved = false
    let editor = DocumentEditor(payload:payload,link:link) { op, input, reply in
        if op == "editor.commit" && input.str("documentId") == "rfc" { saved = true }
        reply(input.rows("blocks").map { $0.str("id") })
    }
    let coordinator = editor.makeCoordinator()
    link.view = web
    web.navigationDelegate = coordinator
    web.configuration.userContentController.add(coordinator,name:"rig")
    defer { DocumentEditor.dismantleNSView(web,coordinator:coordinator) }
    web.loadFileURL(index,allowingReadAccessTo:index.deletingLastPathComponent())
    for _ in 0..<100 {
        if link.generation == "g" { break }
        try await Task.sleep(for:.milliseconds(50))
    }
    try #require(link.generation == "g")
    let text = try await web.evaluateJavaScript("document.querySelector('.ProseMirror p').textContent")
    #expect(text as? String == "<b>A draft</b>")
    let passed = try await web.evaluateJavaScript("document.querySelector('output').textContent.includes('6s')")
    #expect(passed as? Bool == true)
    _ = try await web.evaluateJavaScript("document.getElementById('save').click()")
    try await Task.sleep(for:.milliseconds(400))
    #expect(saved)
}

@Test(.enabled(if: ProcessInfo.processInfo.environment["RIG_WEBKIT_TEST"] == "1"))
@MainActor
func webKitSelectionTracksOnlyRenderedDocument() async throws {
    _ = NSApplication.shared
    let index = try #require(DocumentEditor.index)
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    let web = WKWebView(frame:CGRect(x:0,y:0,width:680,height:700),configuration:config)
    // Match makeNSView before the first navigation callback.
    web.isHidden = true
    web.setAccessibilityHidden(true)
    let link = EditorLink()
    func content(_ id:String) -> Record {
        ["documentId":id,"generation":"v-"+id,"revision":"1","title":id,
         "blocks":[["id":"first","type":"paragraph","text":"Body "+id]]]
    }
    let editor = DocumentEditor(payload:content("A"),link:link) { _,_,_ in }
    let coordinator = editor.makeCoordinator()
    link.view = web
    web.navigationDelegate = coordinator
    defer { DocumentEditor.dismantleNSView(web,coordinator:coordinator) }
    func waitForRender(_ id:String) async throws {
        for _ in 0..<150 {
            if link.displays(id,generation:"v-"+id) { break }
            try #require(web.isHidden && link.generation.isEmpty && link.documentID.isEmpty)
            try await Task.sleep(for:.milliseconds(40))
        }
        try #require(link.displays(id,generation:"v-"+id))
        let current = try await web.evaluateJavaScript("document.querySelector('.ProseMirror p').textContent")
        #expect(current as? String == "Body "+id)
    }
    web.loadFileURL(index,allowingReadAccessTo:index.deletingLastPathComponent())
    try await waitForRender("A")
    // Both selections happen on the main actor before WebKit can return B.
    for id in ["B","C"] {
        coordinator.input.payload = content(id)
        coordinator.refresh()
        #expect(web.isHidden && link.generation.isEmpty && link.documentID.isEmpty)
    }
    try await waitForRender("C")
    coordinator.input.payload = content("D")
    coordinator.input.payload.removeValue(forKey:"blocks")
    coordinator.refresh()
    for _ in 0..<125 {
        if link.failedGeneration == "v-D" { break }
        try await Task.sleep(for:.milliseconds(40))
    }
    try #require(link.failedGeneration == "v-D" && web.isHidden && link.generation.isEmpty)
    coordinator.input.payload = content("D")
    link.retryRender()
    try await waitForRender("D")
    coordinator.webViewWebContentProcessDidTerminate(web)
    #expect(web.isHidden && link.failedGeneration == "v-D" && !link.displays("D",generation:"v-D"))
    link.retryRender()
    try await waitForRender("D")
}
