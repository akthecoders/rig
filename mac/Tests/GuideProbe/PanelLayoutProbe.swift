import AppKit
import SwiftUI

// Host the actual SwiftUI status and numbered rows in a panel that cannot
// take focus. This does not establish foreground access, input or speech.
@MainActor func runPanelLayout() async throws {
    func skip() -> Never { print("SKIP: hidden native controls unavailable"); exit(77) }
    guard let area = NSScreen.main?.visibleFrame, area.width >= 720, area.height >= 600 else { skip() }
    let run = PlaybookRun(runId:UUID().uuidString.lowercased(),revision:"1",reviewToken:"fixture",
        templateId:UUID().uuidString.lowercased(),templateRevision:"1",status:.open,
        definition:.init(name:"Fixture",steps:[.init(id:"one",label:"Review",prompt:"Review local details")]),
        progress:[.init(stepId:"one",detail:"Ready",reason:nil,goalId:nil,state:.ready,
                        canRecord:true,canSkip:false,canReopen:false)],goals:[])
    try require(run.valid)
    let orientation = PanelOrientation()
    let content = VStack {
        PlaybookSessionView(run:run,pending:.constant(false),refresh:{},decide:{ _ in },stop:{})
        Button("Stop voice") {}.panelVoiceControl(.stop)
    }.padding(16).environment(orientation)
    let host = NSHostingView(rootView:content)
    let frame = NSRect(x:area.midX-360,y:area.midY-300,width:720,height:600)
    let window = NSPanel(contentRect:frame,styleMask:[.borderless,.nonactivatingPanel],backing:.buffered,defer:false)
    window.isReleasedWhenClosed = false
    window.ignoresMouseEvents = true
    defer { window.close() }
    let clip = NSClipView(frame:NSRect(origin:.zero,size:frame.size))
    window.contentView = clip
    host.frame = clip.bounds
    host.autoresizingMask = []
    clip.documentView = host
    func descendants(_ node:NSView) -> [NSView] { [node] + node.subviews.flatMap { descendants($0) } }
    typealias Mark = PanelVoiceMarker.Marker
    func shown() -> [Mark] {
        descendants(host).compactMap { $0 as? Mark }.filter { $0.window === window && $0.visible }
    }
    for _ in 0..<40 {
        clip.layoutSubtreeIfNeeded()
        if shown().count >= 3 { break }
        try await Task.sleep(for:.milliseconds(25))
    }
    try require(!window.isVisible && !window.isKeyWindow && !NSApp.isActive)
    let labels = descendants(host).compactMap { $0 as? ProbeMarker.Marker }
    guard window.screen != nil, !labels.isEmpty, !host.bounds.isEmpty else { skip() }
    try require(labels.map(\.label) == ["Open · 1 step · 1 required step left"])
    try require(VoiceViewport(labels[0],in:window)?.complete(behind:nil) == true)
    let marks = shown()
    let controls = marks.compactMap { $0.role?.rawValue }.sorted()
    try require(controls == ["stop"] && marks.count == 3)
    let headers = marks.filter { $0.evidence?.position == 0 && orientation.summaries.contains($0) }
    let rows = marks.filter { $0.evidence?.position == 1 && orientation.numbered.contains($0) }
    try require(headers.count == 1 && rows.count == 1)
    let header = try require(headers[0].evidence)
    let row = try require(rows[0].evidence)
    try require(header.entity == row.entity && header.fact == row.fact && rows[0].expanded == true)
    var fact = header.fact
    fact.positions = [row.position]
    let env = ProcessInfo.processInfo.environment
    let bytes = Data(try require(env["RIG_REPLY"]).utf8)
    let reply = try require(try JSONSerialization.jsonObject(with:bytes) as? Record)
    func validate(_ value:PanelEvidence) -> String? {
        PanelVoiceIntent.details.validated(reply,page:"playbooks",controls:controls,
            evidence:value,observationId:env["RIG_OBSERVATION"])?.summary
    }
    try require(validate(fact) == "Playbooks. 1 playbook step. 1 required step remaining. Included visible row number is 1.")
    try require(validate(header.fact) == nil && validate(.none) == nil)
    orientation.cover(true,nil)
    try require(orientation.blocked)
    orientation.confirmation(.recordReview,open:true,nil)
    orientation.cover(false,nil)
    try require(orientation.blocked)
    orientation.confirmation(.recordReview,open:false,nil)
    try require(!orientation.blocked)
    window.setContentSize(NSSize(width:720,height:4))
    clip.layoutSubtreeIfNeeded()
    try require(clip.bounds.height <= 4 && shown().isEmpty && !window.isVisible && !NSApp.isActive)
    print("Compared hidden playbook layout, description binding, clipping and nested cover state. Foreground and audio unobserved.")
}
