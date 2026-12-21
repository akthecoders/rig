import Foundation
import CoreFoundation

// Only local highlights and reversible disclosures. No review, Chat
// selection, repeat, query, transcript or arbitrary control is a candidate.
struct PanelSelection {
    let position:Int
    let evidence:PanelEvidence
    let page:String
    let expanded:Bool?
    let clearing:Bool
    static let intent = "highlightResult"
    var verb:String {
        if clearing { return "clearHighlight" }
        guard let expanded else { return Self.intent }
        return expanded ? "collapseItem" : "expandItem"
    }
    private static let ordinals = ["one","two","three","four","five","six","seven","eight",
                                   "nine","ten","eleven","twelve","thirteen","fourteen","fifteen","sixteen"]

    private static func words(_ input:String) -> [String] {
        guard input.utf8.count <= 64, input.utf8.allSatisfy({ (32...126).contains($0) }) else { return [] }
        var phrase = input.lowercased().trimmingCharacters(in:.whitespaces)
        if let last = phrase.last, ".!?".contains(last) { phrase.removeLast() }
        return phrase.split(separator:" ").map(String.init)
    }

    static func isClear(_ input:String) -> Bool {
        let command = words(input)
        return command == ["clear","highlight"] || command == ["clear","the","highlight"]
    }

    private static func parts(_ input:String) -> (String,String,Int)? {
        let words = Self.words(input)
        guard words.count == 3 || (words.count == 4 && words[2] == "number"), let number = words.last else { return nil }
        if let index = ordinals.firstIndex(of:number) { return (words[0],words[1],index + 1) }
        guard let value = Int(number), String(value) == number, (1...ordinals.count).contains(value) else { return nil }
        return (words[0],words[1],value)
    }

    static func parse(_ input:String) -> Int? {
        guard let (verb,noun,value) = parts(input), ["highlight","select"].contains(verb), noun == "result" else { return nil }
        return value
    }

    static func disclosure(_ input:String,page:String) -> (position:Int,expanded:Bool)? {
        guard let (verb,noun,value) = parts(input), ["expand","collapse"].contains(verb),
              (page == "delivery" && noun == "change" && value <= 10) ||
                (page == "playbooks" && noun == "step" && value <= 12) else { return nil }
        return (value,verb == "collapse")
    }

    static func authorizedState(page:String,evidence:PanelEvidence) -> Bool {
        guard evidence.valid(page:page), evidence.count > 0 else { return false }
        switch page {
        case "research": return [.results,.partial,.conflict].contains(evidence.state) && evidence.count <= ordinals.count
        case "delivery": return [.draft,.reviewed].contains(evidence.state) && evidence.count <= 10
        case "playbooks": return [.open,.complete].contains(evidence.state)
        default: return false
        }
    }

    init?(position:Int,evidence:PanelEvidence,page:String = "research",expanded:Bool? = nil,clearing:Bool = false) {
        guard Self.authorizedState(page:page,evidence:evidence), evidence.positions.contains(position),
              (page == "research") == (expanded == nil), !clearing || page == "research" else { return nil }
        self.position = position
        self.evidence = evidence
        self.page = page
        self.expanded = expanded
        self.clearing = clearing
    }

    func validated(_ reply:Record,controls:[String],observationId:String) -> Int? {
        var fields:Set<String> = ["version","intent","page","controls","position","evidence","observationId","validForMs"]
        if let expanded {
            fields.insert("expanded")
            guard let state = reply["expanded"] as? NSNumber, CFGetTypeID(state) == CFBooleanGetTypeID(),
                  state.boolValue == expanded else { return nil }
        }
        let extra = page == "research" ? ["question","sources","search"] :
            page == "delivery" ? ["newDelivery","coordinate","refresh"] : []
        guard Set(reply.keys) == fields,
              teamUUID(observationId), reply.str("observationId") == observationId,
              reply.str("page") == page, reply.str("intent") == verb,
              controls.contains("stop"), controls == Set(controls).sorted(),
              controls.allSatisfy({ ["stop","close","panels"].contains($0) || extra.contains($0) }),
              reply["controls"] as? [String] == controls, evidence.matches(reply.obj("evidence")),
              let version = reply["version"] as? NSNumber, CFGetTypeID(version) != CFBooleanGetTypeID(), version == 1,
              let number = reply["position"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(),
              number == NSNumber(value:position),
              let ms = reply["validForMs"] as? NSNumber, CFGetTypeID(ms) != CFBooleanGetTypeID(),
              (1...1500).contains(ms.intValue), NSNumber(value:ms.intValue) == ms else { return nil }
        return ms.intValue
    }
}
