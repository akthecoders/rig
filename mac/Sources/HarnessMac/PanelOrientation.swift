import AppKit
import SwiftUI

// Only the app's own confirmation state is named here. System dialogs,
// including file choosers, are opaque and can only cover the workspace.
enum PanelConfirmation:Hashable {
    case stopGoal, removeSource, withdrawSkill, recordReview, discardProposal, discardDrafts

    var message:String {
        switch self {
        case .stopGoal: "Goals · Stop the selected goal, or cancel to return to its plan."
        case .removeSource: "Project map · Removing the selected source also removes its mapped evidence from this project."
        case .withdrawSkill: "Private skills · Withdraw the selected skill, or cancel to keep it available."
        case .recordReview: "Delivery review · Record a private review only. This will not publish changes or run checks."
        case .discardProposal: "File changes · Discard the unsaved proposal, or cancel to keep editing."
        case .discardDrafts: "Delivery reversal · This restores each reviewed file to its private base. Other deliveries using these drafts can become stale. Your checkout stays untouched."
        }
    }
}

@MainActor @Observable
final class PanelOrientation {
    enum Interruption {
        case focus, selection, view, missingResult, ambiguousResult
        case missingDisclosure, ambiguousDisclosure, unchangedDisclosure
        var message:String {
            switch self {
            case .focus: "Voice stopped when focus left the panel. Check the current view before asking again."
            case .selection: "The selection or its status changed. Voice stopped. Review the new selection before asking again."
            case .view: "The panel moved or focus changed. Voice stopped. Bring the status line into view before asking again."
            case .missingResult: "No highlight changed. Bring an available result button fully into view and try again."
            case .ambiguousResult: "No highlight changed. Say one number, for example “Highlight result two”."
            case .missingDisclosure: "No view changed. Bring a current numbered change or step prompt fully into view. Other controls stay manual."
            case .ambiguousDisclosure: "No view changed. Say expand or collapse with one visible change or step number."
            case .unchangedDisclosure: "That item is already in the requested state. Nothing changed."
            }
        }
    }
    private var confirmations:Set<PanelConfirmation> = []
    private var covered = false
    // The button binds the original selection before a session exists.
    // Weak references don't retain a closed panel or its contents.
    let summaries = NSHashTable<NSView>.weakObjects()
    let numbered = NSHashTable<NSView>.weakObjects()
    let regions = NSHashTable<NSView>.weakObjects()
    var hasResults = false
    var disclosure:(page:AdaptivePage,entity:UUID)?
    private(set) var interruption:Interruption?
    var blocked:Bool { covered || !confirmations.isEmpty }
    var message:String? {
        if !confirmations.isEmpty { return "A confirmation is open. Use its controls to continue or cancel." }
        if covered { return "A dialog is open. Panel voice is unavailable until you return." }
        return interruption?.message
    }
    func interrupt(_ reason:Interruption,_ session:AdaptivePanelVoice?) {
        guard let session, session.presented else { return }
        interruption = reason
        session.stop()
    }
    func resetNotice() { interruption = nil }
    func note(_ reason:Interruption) { interruption = reason }
    func cover(_ open:Bool,_ session:AdaptivePanelVoice?) {
        covered = open
        if open { interrupt(.focus,session) }
    }
    func confirmation(_ kind:PanelConfirmation,open:Bool,_ session:AdaptivePanelVoice?) {
        if open {
            confirmations.insert(kind)
            interrupt(.focus,session)
        } else {
            confirmations.remove(kind)
        }
    }
}

extension View {
    // A native confirmation can be presented inline or in a child window.
    // No synthetic speech, focus command or inferred approval on dismissal.
    func panelConfirmation(_ kind:PanelConfirmation,open:Bool,client:AdaptiveClient) -> some View {
        onChange(of:open,initial:true) { _,value in
            client.orientation.confirmation(kind,open:value,client.panelVoice)
        }.onDisappear {
            client.orientation.confirmation(kind,open:false,client.panelVoice)
        }
    }
}
