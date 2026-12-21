import Foundation

extension AdaptivePage {
    var panelID:String {
        switch self {
        case .research: "research"
        case .delivery: "delivery"
        case .context: "context"
        case .skills: "skills"
        case .goals: "goals"
        case .playbooks: "playbooks"
        }
    }
}

// Deliberately separate from repeatable spoken guidance. Only the verb and
// a possible destination enter the local observation, never the draft.
enum PanelVoiceAction:Equatable {
    case closePanel, focusQuestion, switchPanel(AdaptivePage)
    case dictateQuestion(String), correctQuestion(String)

    static func parse(_ words:String) -> Self? {
        guard words.utf16.count <= 640, words.unicodeScalars.allSatisfy({ scalar in
            switch scalar.properties.generalCategory {
            case .control,.format,.lineSeparator,.paragraphSeparator: false
            default: true
            }
        }) else { return nil }
        let line = words.trimmingCharacters(in:.whitespaces)
        for verb in ["dictate question","correct question"] {
            guard line.prefix(verb.count).lowercased() == verb else { continue }
            var rest = line.dropFirst(verb.count)
            if rest.first == ":" || rest.first == "," { rest = rest.dropFirst() }
            guard rest.first == " " else { return nil }
            let draft = String(rest.drop(while:{ $0 == " " }))
            guard (1...300).contains(draft.unicodeScalars.count),
                  draft.rangeOfCharacter(from:.alphanumerics) != nil else { return nil }
            return verb == "dictate question" ? .dictateQuestion(draft) : .correctQuestion(draft)
        }
        let command = line.lowercased().replacingOccurrences(of:#"[.!?]\z"#,with:"",options:.regularExpression)
        if command == "close panel" { return .closePanel }
        if command == "focus question" { return .focusQuestion }
        for verb in ["open ","switch to "] where command.hasPrefix(verb) {
            let title = command.dropFirst(verb.count)
            for page in AdaptivePage.allCases {
                let name = page.rawValue.lowercased()
                if title == name || title == name + " panel" { return .switchPanel(page) }
            }
        }
        return nil
    }

    var intent:String {
        switch self {
        case .closePanel: "closePanel"
        case .focusQuestion: "focusQuestion"
        case .switchPanel: "switchPanel"
        case .dictateQuestion: "dictateQuestion"
        case .correctQuestion: "correctQuestion"
        }
    }
    var role:PanelVoiceControl {
        switch self {
        case .closePanel: .close
        case .switchPanel: .panels
        default: .question
        }
    }

    func validated(_ reply:Record,page:String,controls:[String],observationId:String) -> Int? {
        var keys:Set<String> = ["version","page","intent","controls","validForMs","observationId"]
        if case .switchPanel(let target) = self {
            keys.insert("targetPage")
            guard target.panelID != page, reply.str("targetPage") == target.panelID else { return nil }
        }
        guard Set(reply.keys) == keys, teamUUID(observationId), reply.str("observationId") == observationId,
              let version = reply["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1,
              AdaptivePage.allCases.contains(where:{ $0.panelID == page }), reply.str("page") == page,
              role != .question || page == "research", controls.contains(role.rawValue),
              controls.contains("stop"), controls == Set(controls).sorted(),
              controls.allSatisfy({ PanelVoiceControl(rawValue:$0) != nil }),
              reply["controls"] as? [String] == controls, reply.str("intent") == intent,
              let ms = reply["validForMs"] as? NSNumber, CFGetTypeID(ms) != CFBooleanGetTypeID(),
              (1...3000).contains(ms.intValue), NSNumber(value:ms.intValue) == ms else { return nil }
        return ms.intValue
    }
}
