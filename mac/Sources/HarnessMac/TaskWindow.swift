import AppKit
import SwiftUI

struct TaskWindowTarget {
    let project: String
    let work: String
    let task: String
    let session: String?

    init(item: Record, session: String? = nil) {
        project = item.str("projectId")
        work = item.str("workItemId")
        task = item.str("taskId")
        self.session = session
    }
}

@MainActor
final class TaskWindowController: NSWindowController, NSWindowDelegate {
    private static var active = [ObjectIdentifier:TaskWindowController]()
    private let model = RigState()
    private var canClose = false

    private init(target: TaskWindowTarget) {
        let window = NSWindow(contentRect:NSRect(x:0,y:0,width:1120,height:760),
                              styleMask:[.titled,.closable,.miniaturizable,.resizable],
                              backing:.buffered,defer:false)
        window.title = "Rig Task"
        window.isRestorable = false
        window.isReleasedWhenClosed = false
        super.init(window:window)
        window.delegate = self
        window.contentViewController = NSHostingController(rootView:RigWorkspace(model:model,assistant:false,target:target))
        window.center()
    }

    required init?(coder:NSCoder) { return nil }

    static func present(_ target: TaskWindowTarget) {
        let controller = TaskWindowController(target:target)
        active[ObjectIdentifier(controller)] = controller
        controller.showWindow(nil)
        controller.window?.makeKeyAndOrderFront(nil)
    }

    func windowShouldClose(_ sender:NSWindow) -> Bool {
        model.voice.cancel()
        if canClose { return true }
        guard !model.runningAction else { return false }
        if !model.selected { return true }
        model.run { [weak self,weak sender] in
            guard let self else { return }
            try await self.model.leave()
            self.canClose = true
            sender?.close()
        }
        return false
    }

    func windowWillClose(_ notification:Notification) {
        model.voice.cancel()
        Self.active.removeValue(forKey:ObjectIdentifier(self))
    }
}
