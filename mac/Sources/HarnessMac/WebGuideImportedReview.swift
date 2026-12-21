import SwiftUI

struct WebGuideProcedureRevision: Decodable, Identifiable, Equatable {
    let revision, name: String
    let steps: [WebGuideImportedAnchor]
    var id: String { revision }
}

struct WebGuideOutlineComparison: View {
    let review: WebGuideOutlineReview

    private func description(_ row: WebGuideOutlineReview.Row) -> String {
        let prior = row.before?.label ?? ""
        let current = row.after?.label ?? ""
        switch row.state {
        case .exact: return "Match · " + current
        case .replacement: return "Possible replacement · " + prior + " → " + current
        case .ambiguous: return "Ambiguous · " + prior
        case .missing: return "Missing · " + prior
        case .unmatched: return "Unmatched in new copy · " + current
        }
    }

    var body: some View {
        let exact = review.rows.filter { $0.state == .exact }.count
        let previous = review.rows.filter { $0.before != nil }.count
        let unmatched = review.rows.filter { $0.state == .unmatched }.count
        DisclosureGroup("Compare targets · \(exact) of \(previous) matched · \(unmatched) unmatched in new copy") {
            VStack(alignment:.leading,spacing:5) {
                Text("Based on sanitized headings and controls in these two copies. Possible replacements need a separate review.")
                    .foregroundStyle(.secondary)
                ForEach(review.rows) { row in
                    HStack(alignment:.firstTextBaseline) {
                        if let role = (row.before ?? row.after)?.role {
                            Image(systemName:role.symbol).accessibilityLabel(Text(role.rawValue))
                        }
                        Text(verbatim:description(row)).textSelection(.enabled)
                    }
                }
            }.frame(maxWidth:.infinity,alignment:.leading).font(.callout)
        }
    }
}

struct WebGuideProcedureReview: View {
    let review: WebGuideLessonReview
    let revision: String?
    let history: [WebGuideProcedureRevision]
    @State private var earlier = ""

    private func description(_ row: WebGuideLessonReview.Row) -> String {
        let label = row.target?.label ?? ""
        switch row.state {
        case .exact: return "Match · " + label
        case .replacement: return "Review replacement · " + label
        case .ambiguous: return "Ambiguous target"
        case .missing: return "Missing target"
        case .missingPage: return "Choose this page"
        }
    }

    private func anchor(_ step: WebGuideImportedAnchor?) -> String {
        guard let step else { return "No step" }
        return "\(step.pageID) · \(step.role.rawValue) · \(step.fingerprint.prefix(12))"
    }

    @ViewBuilder private func changes(_ prior: WebGuideProcedureRevision) -> some View {
        let steps = review.rows.map(\.step)
        let positions = (0..<max(prior.steps.count,steps.count)).filter { index in
            !prior.steps.indices.contains(index) || !steps.indices.contains(index) || steps[index] != prior.steps[index]
        }
        if positions.isEmpty { Text("The saved step fingerprints are identical.") }
        ForEach(positions,id:\.self) { i in
            let before = prior.steps.indices.contains(i) ? prior.steps[i] : nil
            let after = steps.indices.contains(i) ? steps[i] : nil
            Text(verbatim:"\(i+1). \(anchor(before)) → \(anchor(after))").textSelection(.enabled)
        }
    }

    var body: some View {
        let label = revision.map { "Revision \($0)" } ?? "Unsaved demonstration"
        let missing = review.missingPageIDs
        DisclosureGroup("\(label) · \(review.exactCount) of \(review.rows.count) steps match") {
            ScrollView {
                VStack(alignment:.leading,spacing:5) {
                    Text("Each step still needs a verified highlight.").foregroundStyle(.secondary)
                    ForEach(review.rows) { row in
                        Text(verbatim:"\(row.id+1). \(row.step.pageID) · \(row.step.role.rawValue) · \(description(row))")
                            .textSelection(.enabled)
                    }
                    if !history.isEmpty {
                        Divider()
                        Picker("Compare with",selection:$earlier) {
                            Text("Choose an earlier revision").tag("")
                            ForEach(history) { item in
                                Text(verbatim:"Revision \(item.revision) · \(item.name)").tag(item.id)
                            }
                        }
                        if let prior = history.first(where:{ $0.id == earlier }) {
                            Text("Earlier → current · Page ID, role and fingerprint prefix. Earlier revisions are read-only.")
                                .foregroundStyle(.secondary)
                            changes(prior)
                        }
                    }
                }.font(.callout).frame(maxWidth:.infinity,alignment:.leading)
            }.frame(maxHeight:135)
        }
        if !missing.isEmpty {
            Text(verbatim:"Choose saved pages for " + missing.joined(separator:", "))
                .font(.callout).foregroundStyle(.secondary).textSelection(.enabled).lineLimit(2)
        }
    }
}
