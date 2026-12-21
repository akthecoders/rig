import Foundation
import CoreFoundation

// This is the entire panel-specific projection sent to local guidance.
// Never serialize a display label, search term, citation, model response,
// path or the private identity used to reject replaced views.
struct PanelEvidence: Equatable {
    enum State:String {
        case none, unselected, pending, partial, stale
        case results, empty, conflict
        case draft, reviewed, unavailable
        case open, complete
    }
    let state:State
    let count,attention:Int
    var positions:[Int] = []
    static let none = PanelEvidence(state:.none,count:0,attention:0)
    static let unselected = PanelEvidence(state:.unselected,count:0,attention:0)
    static let pages:Set<String> = ["research","delivery","playbooks"]

    struct Marker {
        let entity:UUID
        let fact:PanelEvidence
        let position:Int
        let expiry:ContinuousClock.Instant?
    }

    var fields:Record {
        ["state":state.rawValue,"count":count,"attention":attention,"positions":positions]
    }
    func valid(page:String) -> Bool {
        guard Self.pages.contains(page), (0...64).contains(count), (0...64).contains(attention),
              positions.count <= 12, positions == Set(positions).sorted(),
              positions.allSatisfy({ $0 > 0 && $0 <= count }) else { return false }
        if state == .none { return self == Self.none }
        if state == .unselected { return self == Self.unselected }
        switch page {
        case "research":
            return [.results,.empty,.pending,.partial,.stale,.conflict].contains(state) &&
                attention == count && (state != .empty || count == 0) &&
                (![.results,.conflict].contains(state) || count > 0)
        case "delivery":
            return [.draft,.reviewed,.pending,.partial,.stale,.unavailable].contains(state) &&
                (state != .unavailable || count == 0 && attention == 0)
        case "playbooks":
            return [.open,.complete,.pending,.partial,.stale].contains(state) &&
                (1...12).contains(count) && attention <= count && (state != .complete || attention == 0)
        default: return false
        }
    }
    func matches(_ row:Record) -> Bool {
        func number(_ value:Any?,_ n:Int) -> Bool {
            guard let raw = value as? NSNumber, CFGetTypeID(raw) != CFBooleanGetTypeID() else { return false }
            return raw == NSNumber(value:n)
        }
        guard Set(row.keys) == ["state","count","attention","positions"], row.str("state") == state.rawValue,
              number(row["count"],count), number(row["attention"],attention),
              let values = row["positions"] as? [Any], values.count == positions.count else { return false }
        return zip(values,positions).allSatisfy { number($0,$1) }
    }
}
