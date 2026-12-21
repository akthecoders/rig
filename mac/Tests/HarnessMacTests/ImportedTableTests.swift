import Foundation
import Testing
@testable import HarnessMac

struct ImportedTableTests {
    private func page(_ name:String,_ table:String) throws -> WebGuideImportedPage {
        try WebGuideImportedPage.parse(Data("<html><body><h1>Snapshot</h1>\(table)</body></html>".utf8)).named(name)
    }
    private let a = """
    <table id="services"><thead><tr><th>Service</th><th>Backlog</th></tr></thead><tbody>
    <tr><td>media</td><td>32</td></tr><tr><td>index</td><td>19</td></tr></tbody></table>
    """
    private let b = """
    <table id="backlog"><tr><th>Backlog</th><th>Service</th></tr>
    <tr><td>100</td><td>index</td></tr><tr><td>0</td><td>media</td></tr></table>
    """

    @Test func alignKeysAcrossColumnsAndRecheckReplacements() throws {
        let first = try page("before",a), second = try page("after",b)
        let sources = ImportedTableLookup.sources([first,second])
        try #require(sources.count == 2)
        let headers = sources[0].table.headers
        let steps = sources.map { $0.step(key:headers[0].id,value:headers[1].id) }
        let lookup = try ImportedTableLookup(steps:steps,pages:[second,first])
        #expect(try lookup.values(for:"media") == ["32","0"])
        #expect(try lookup.values(for:"index") == ["19","100"])
        #expect(throws:ImportedTableLookup.Issue.self) { try lookup.values(for:"MEDIA") }
        let saved = try JSONEncoder().encode(steps)
        for secret in ["Backlog","media","index","Service","services"] {
            #expect(!String(decoding:saved,as:UTF8.self).contains(secret))
        }
        let missing = try page("after",b.replacingOccurrences(of:"media",with:"mail"))
        let partial = try ImportedTableLookup(steps:steps,pages:[first,missing])
        #expect(throws:ImportedTableLookup.Issue.self) { try partial.values(for:"media") }
        for changed in [b.replacingOccurrences(of:"media",with:"index"),b.replacingOccurrences(of:"Backlog",with:"Peak"),
                        b.replacingOccurrences(of:"backlog",with:"counts"),b+b] {
            let other = try page("after",changed)
            #expect(throws:ImportedTableLookup.Issue.self) { try ImportedTableLookup(steps:steps,pages:[first,other]) }
        }
        #expect(throws:ImportedTableLookup.Issue.self) { try ImportedTableLookup(steps:steps,pages:[first]) }
    }

    @Test func refuseAmbiguousAndSensitiveTables() throws {
        for replacement in ["<td hidden>media</td>","<td colspan='1'>media</td>","<td><b>media</b></td>",
                            "<td>Access Token</td>","<td>person@example.invalid</td>","<td aria-hidden='true'>media</td>"] {
            let copy = try page("before",a.replacingOccurrences(of:"<td>media</td>",with:replacement))
            #expect(copy.tables.isEmpty)
        }
        let repeated = try page("before",a.replacingOccurrences(of:"Backlog",with:"Service"))
        #expect(repeated.tables.isEmpty)
    }
}
