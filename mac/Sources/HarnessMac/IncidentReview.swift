import SwiftUI

// Use the complete, session-bound projection. Dropping a single malformed
// row could turn a dispute into an apparently uncontested timeline.
struct IncidentInvestigationSnapshot: Decodable, Identifiable {
    enum Status:String, Decodable { case recent, historical, unknown, conflict, unavailable }
    struct Note:Decodable {
        let summary:String
        let fileIds:[String]
    }
    struct Event:Decodable {
        enum State:String, Decodable { case latest, superseded, excluded, received }
        let kind, summary, freshness:String
        let state:State
        let receivedAt:Int
        let reportedAt:String?
        let late, conflict:Bool
        let fileIds:[String]
    }
    let version, asOf, total:Int
    let basis, summary:String
    let status:Status
    let validUntil:Int?
    let changes, nextChecks:[Note]
    let timeline:[Event]

    init?(_ row:Record) {
        guard let data = try? JSONSerialization.data(withJSONObject:row),
              let copy = try? JSONDecoder().decode(Self.self,from:data),
              copy.version == 1, copy.asOf >= 0, !copy.summary.isEmpty,
              copy.basis.utf8.count == 64, copy.basis.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
              copy.validUntil.map({ $0 > copy.asOf }) ?? true else { return nil }
        if copy.status == .unavailable {
            guard copy.total == 0, copy.timeline.isEmpty, copy.changes.isEmpty, copy.nextChecks.isEmpty else { return nil }
        } else {
            let ids = copy.timeline.flatMap(\.fileIds)
            let inventory = Set(ids)
            guard (1...128).contains(copy.total), ids.count == copy.total, inventory.count == ids.count,
                  !inventory.contains(""), copy.timeline.allSatisfy({ event in
                      !event.kind.isEmpty && !event.summary.isEmpty && !event.fileIds.isEmpty && event.receivedAt >= 0 &&
                      (event.state == .received ? event.freshness == "unknown" && event.reportedAt == nil :
                        ["recent","historical","future"].contains(event.freshness) && event.reportedAt?.isEmpty == false)
                  }), (copy.changes + copy.nextChecks).allSatisfy({
                      !$0.summary.isEmpty && !$0.fileIds.isEmpty && Set($0.fileIds).isSubset(of:inventory)
                  }) else { return nil }
        }
        self = copy
    }

    var id:String { basis + "/" + String(asOf) }
    var expiry:Date? { validUntil.map { Date(timeIntervalSince1970:Double($0)/1000) } }
    func isExpired(at now:Date = .now) -> Bool { expiry.map { $0 <= now } ?? false }
}

struct IncidentReview: View {
    let snapshot: IncidentInvestigationSnapshot
    let model: RigState
    private var inventory: Bool { snapshot.timeline.allSatisfy { $0.state == .received } }
    private var label:String {
        switch snapshot.status {
        case .recent: "Recent provider report"
        case .historical: "Historical provider report"
        case .unknown: "Provider time unverified"
        case .conflict: "Reports disagree"
        case .unavailable: "Evidence unavailable"
        }
    }
    private func utc(_ milliseconds:Int) -> String {
        Date(timeIntervalSince1970:Double(milliseconds)/1000).formatted(Date.ISO8601FormatStyle(includingFractionalSeconds:true))
    }

    var body: some View {
        VStack(alignment:.leading,spacing:10) {
            Label("Private incident review",systemImage:"clock.arrow.circlepath")
                .font(.headline).accessibilityAddTraits(.isHeader)
            Text(verbatim:"As of "+utc(snapshot.asOf)+" · Saved reports only")
                .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
            Text(verbatim:label).fontWeight(.semibold)
                .foregroundStyle([.unavailable,.conflict].contains(snapshot.status) ? Color.orange : Color.primary)
            Text(verbatim:snapshot.summary).textSelection(.enabled)
            if snapshot.status != .unavailable {
                notes("What changed",snapshot.changes)
                notes("Suggested next checks",snapshot.nextChecks)
                DisclosureGroup(inventory ? "Received snapshots · \(snapshot.total)" : "Event timeline · \(snapshot.timeline.count)") {
                    VStack(alignment:.leading,spacing:10) {
                        Text(inventory ? "Grouped by file type. Only receipt time is known." :
                             "Newest event first. Latest and superseded apply within each series. Late reports keep their original event time.")
                            .font(.callout).foregroundStyle(.secondary)
                        ForEach(snapshot.timeline.indices,id:\.self) { i in
                            event(snapshot.timeline[i])
                            if i + 1 < snapshot.timeline.count { Divider() }
                        }
                    }.padding(.top,6)
                }
                if model.capabilities.contains("incidentMetrics.v1") || model.capabilities.contains("incidentLogs.v1") || model.capabilities.contains("incidentPager.v1") {
                    PrometheusRead(model:model,snapshot:snapshot)
                }
            }
        }
        .padding(14).frame(maxWidth:.infinity,alignment:.leading)
        .background(.secondary.opacity(0.055),in:RoundedRectangle(cornerRadius:14))
        .overlay(RoundedRectangle(cornerRadius:14).stroke(.secondary.opacity(0.2)))
        .privacySensitive().accessibilityIdentifier("rig.incident.investigation")
    }

    @ViewBuilder private func notes(_ title:String,_ rows:[IncidentInvestigationSnapshot.Note]) -> some View {
        if !rows.isEmpty {
            DisclosureGroup("\(title) · \(rows.count)") {
                VStack(alignment:.leading,spacing:10) {
                    ForEach(rows.indices,id:\.self) { i in
                        VStack(alignment:.leading,spacing:4) {
                            Text(verbatim:rows[i].summary).font(.callout).textSelection(.enabled)
                            citations(rows[i].fileIds)
                        }
                    }
                }.padding(.top,6)
            }
        }
    }
    private func citations(_ ids:[String]) -> some View {
        DisclosureGroup("Source file IDs · \(ids.count)") {
            VStack(alignment:.leading,spacing:4) {
                ForEach(ids,id:\.self) { id in Text(verbatim:id).font(.caption.monospaced()).textSelection(.enabled) }
            }.frame(maxWidth:.infinity,alignment:.leading)
        }.font(.caption)
    }
    private func event(_ event:IncidentInvestigationSnapshot.Event) -> some View {
        let warning = event.conflict || event.state == .excluded
        let tags = [event.kind.capitalized,event.state.rawValue,event.freshness,
                    event.late ? "late receipt" : "",event.conflict ? "conflict" : ""]
        return VStack(alignment:.leading,spacing:4) {
            Label(tags.filter { !$0.isEmpty }.joined(separator:" · "),systemImage:warning ? "exclamationmark.triangle" : "circle.fill")
                .font(.callout.weight(.medium)).foregroundStyle(warning ? Color.orange : Color.primary)
            if let reported = event.reportedAt {
                Text(verbatim:"Reported "+reported).font(.caption.monospacedDigit()).textSelection(.enabled)
            }
            Text(verbatim:event.summary).font(.callout).textSelection(.enabled)
            Text(verbatim:(event.fileIds.count > 1 ? "Last receipt " : "Received ") + utc(event.receivedAt))
                .font(.caption.monospacedDigit()).foregroundStyle(.secondary).textSelection(.enabled)
            citations(event.fileIds)
        }.frame(maxWidth:.infinity,alignment:.leading)
    }
}
