import Foundation
import CryptoKit

// Only a neutral page alias and three format-specific fingerprints are
// serialized. The selected row and every projected value stay with the copy.
struct ImportedTableStep: Codable, Equatable {
    let pageId, tableDigest, keyHeaderDigest, valueHeaderDigest: String
}

struct ImportedTable: Identifiable, Equatable {
    struct Column: Identifiable, Equatable {
        let id, label:String
    }

    let id, title:String
    let headers:[Column]
    let rows:[[String]]

    private static func digest(_ domain:String, _ value:String) -> String {
        let material = "rig.imported.table.v1\0"+domain+"\0"+value
        return SHA256.hash(data:Data(material.utf8)).map { String(format:"%02x",$0) }.joined()
    }

    // Limit the lookup surface to short, ordinary labels. In particular,
    // don't turn form fields, tokens, URLs or account addresses into choices.
    static func label(_ text:String) -> String? {
        let value = text.split(whereSeparator:\.isWhitespace).joined(separator:" ").precomposedStringWithCanonicalMapping
        let allowed = CharacterSet.letters.union(.nonBaseCharacters).union(.decimalDigits)
            .union(CharacterSet(charactersIn:" .,:_+-!?()/%"))
        guard (1...120).contains(value.utf16.count), value.unicodeScalars.allSatisfy(allowed.contains),
              value.rangeOfCharacter(from:.alphanumerics) != nil, !value.contains("://"),
              value.range(of:#"(?i)password|passphrase|credential|secret|token|bearer|authorization|cookie|api[ _-]?key|private[ _-]?key|[a-z0-9_-]{32,}|[0-9]{12,}"#,options:.regularExpression) == nil
        else { return nil }
        return value
    }

    static func identity(identifier:String?, caption:String?) -> String? {
        if let identifier { return label(identifier).map { digest("id",$0) } }
        return caption.flatMap(label).map { digest("caption",$0) }
    }

    init?(identifier:String?, caption:String?, headers:[String], rows:[[String]]) {
        guard let digest = Self.identity(identifier:identifier,caption:caption),
              (2...16).contains(headers.count), Set(headers).count == headers.count,
              (1...128).contains(rows.count), rows.allSatisfy({ $0.count == headers.count }),
              headers.allSatisfy({ Self.label($0) == $0 }),
              rows.allSatisfy({ $0.allSatisfy { Self.label($0) == $0 } }) else { return nil }
        id = digest
        let fallback = "Table · " + headers.prefix(2).joined(separator:" / ")
        title = (caption.flatMap(Self.label) ?? fallback) + " · " + String(digest.prefix(8))
        self.headers = headers.map { Column(id:Self.digest("header",$0),label:$0) }
        self.rows = rows
    }
}

struct ImportedTableLookup: Equatable {
    typealias Page = WebGuideImportedPage
    typealias Step = ImportedTableStep
    enum Issue: LocalizedError {
        case invalid, missingPage, missingTable, changedHeaders, ambiguousKey, missingKey
        var errorDescription:String? {
            switch self {
            case .invalid: "Choose a table and two different columns. A comparison needs two different pages with matching column labels."
            case .missingPage: "Import the required page IDs or revise the lookup to use other copies."
            case .missingTable: "The saved table is missing or ambiguous. Review the current copy and choose the table again."
            case .changedHeaders: "A column changed. Review the column choices on each copy before saving a correction."
            case .ambiguousKey: "A key appears more than once. Choose a unique key column or import a corrected copy."
            case .missingKey: "The selected key is absent from a copy. Its value and any change are unknown."
            }
        }
    }
    struct Source: Identifiable, Equatable {
        let pageId, pageTitle:String
        let presentation:UUID
        let table:ImportedTable
        var id:String { pageId + "/" + table.id }
        var label:String { pageId + " · " + table.title }
        func step(key:String,value:String) -> Step {
            Step(pageId:pageId,tableDigest:table.id,keyHeaderDigest:key,valueHeaderDigest:value)
        }
    }
    static func sources(_ pages:[Page]) -> [Source] {
        pages.flatMap { page in
            page.tables.map { Source(pageId:page.id,pageTitle:page.title,presentation:page.presentation,table:$0) }
        }
    }

    let steps:[Step]
    let ordered:[Source]
    let keys:[String]
    let keyLabel, valueLabel:String
    private let columns:[(key:Int,value:Int)]

    static func ==(lhs:Self,rhs:Self) -> Bool {
        lhs.steps == rhs.steps && lhs.ordered == rhs.ordered
    }

    init(steps:[Step], pages:[Page]) throws {
        guard !pages.isEmpty else { throw Issue.missingPage }
        guard let first = steps.first, (1...2).contains(steps.count),
              Set(steps.map(\.pageId)).count == steps.count, first.keyHeaderDigest != first.valueHeaderDigest,
              steps.allSatisfy({ $0.keyHeaderDigest == first.keyHeaderDigest && $0.valueHeaderDigest == first.valueHeaderDigest }),
              ImportedLessonPlan.Copies(pages,origins:[:]) != nil else { throw Issue.invalid }
        let sources = Self.sources(pages)
        var ordered:[Source] = []
        var columns:[(key:Int,value:Int)] = []
        for step in steps {
            guard pages.contains(where:{ $0.id == step.pageId }) else { throw Issue.missingPage }
            let matching = sources.filter { $0.pageId == step.pageId && $0.table.id == step.tableDigest }
            guard let source = matching.first, matching.count == 1 else { throw Issue.missingTable }
            let table = source.table
            guard let key = table.headers.firstIndex(where:{ $0.id == step.keyHeaderDigest }),
                  let value = table.headers.firstIndex(where:{ $0.id == step.valueHeaderDigest }) else { throw Issue.changedHeaders }
            guard Set(table.rows.map { $0[key] }).count == table.rows.count else { throw Issue.ambiguousKey }
            ordered.append(source)
            columns.append((key,value))
        }
        let table = ordered[0].table
        keyLabel = table.headers[columns[0].key].label
        valueLabel = table.headers[columns[0].value].label
        keys = table.rows.map { $0[columns[0].key] }
        self.steps = steps
        self.ordered = ordered
        self.columns = columns
    }

    func values(for key:String) throws -> [String] {
        try ordered.enumerated().map { index,source in
            let column = columns[index]
            guard let row = source.table.rows.first(where:{ $0[column.key].utf8.elementsEqual(key.utf8) })
            else { throw Issue.missingKey }
            return row[column.value]
        }
    }
}
