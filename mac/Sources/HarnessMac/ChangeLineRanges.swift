import SwiftUI

struct ChangeLineFocus: Decodable, Equatable {
    struct Span: Decodable, Equatable, Identifiable {
        let fileId: String
        let startLine, endLine: Int
        var id: String { fileId }
        var label: String { startLine == endLine ? "Line \(startLine)" : "Lines \(startLine)–\(endLine)" }
        var fields: Record { ["fileId":fileId,"startLine":startLine,"endLine":endLine] }
    }

    let version: Int
    let ranges: [Span]
    var fields: Record { ["version":version,"ranges":ranges.map(\.fields)] }
}

// Work in the saved text's UTF-8 bytes. LF ends both LF and CRLF lines.
// Keep the terminator inside its span, including on the final numbered line.
struct ChangeSourceLines {
    let text: String
    private let starts: [String.Index]
    var count: Int { starts.count }

    init(_ text:String) {
        self.text = text
        let bytes = text.utf8
        var offsets = [bytes.startIndex]
        for i in bytes.indices where bytes[i] == 10 {
            let next = bytes.index(after:i)
            if next != bytes.endIndex { offsets.append(next) }
        }
        starts = offsets
    }

    private func bounds(_ start:Int, _ end:Int) -> Range<String.Index>? {
        guard start > 0, start <= end, end <= starts.count else { return nil }
        return starts[start-1]..<(end == starts.count ? text.endIndex : starts[end])
    }

    func line(_ number:Int) -> String {
        guard let range = bounds(number,number) else { return "" }
        var result = text[range]
        if result.last == "\n" || result.last == "\r\n" { result = result.dropLast() }
        return String(result)
    }

    func excerpt(_ span:ChangeLineFocus.Span) -> String? {
        guard let range = bounds(span.startLine,span.endLine) else { return nil }
        return String(text[range])
    }

    func preservesOutside(_ span:ChangeLineFocus.Span, candidate:String) -> Bool {
        guard let range = bounds(span.startLine,span.endLine) else { return false }
        let before = text.utf8[..<range.lowerBound], after = text.utf8[range.upperBound...]
        return candidate.utf8.count >= before.count + after.count && candidate.utf8.starts(with:before) &&
            candidate.utf8.suffix(after.count).elementsEqual(after)
    }
}

struct ChangeLinePicker: View {
    struct File: Identifiable {
        let id, name: String
        let lines: ChangeSourceLines
        var first, last: String

        init(id:String, name:String, text:String, span:ChangeLineFocus.Span?) {
            self.id = id
            self.name = name
            lines = ChangeSourceLines(text)
            first = span.map { String($0.startLine) } ?? ""
            last = span.map { String($0.endLine) } ?? ""
        }
        var span: ChangeLineFocus.Span? {
            guard let start = Int(first), let end = Int(last), start >= 1, start <= end, end <= lines.count else { return nil }
            return .init(fileId:id,startLine:start,endLine:end)
        }
    }

    @State var files: [File]
    let apply: (ChangeLineFocus) -> Void
    let cancel: () -> Void

    private var focus: ChangeLineFocus? {
        let ranges = files.compactMap(\.span)
        guard !ranges.isEmpty, ranges.count == files.count else { return nil }
        return .init(version:1,ranges:ranges)
    }

    var body: some View {
        VStack(alignment:.leading,spacing:10) {
            Text("Choose original lines for each file").font(.headline)
            Text("Use one inclusive range per saved file. Line numbers start at 1. The full files stay in Rig. Applying ranges sends nothing to Code.")
            ForEach($files) { $file in
                Divider()
                Text(verbatim:file.name+" · "+String(file.lines.count)+" lines").bold()
                numbered($file)
            }
            HStack {
                Button("Apply line ranges") { if let focus { apply(focus) } }
                    .buttonStyle(.borderedProminent).disabled(focus == nil)
                    .accessibilityIdentifier("rig.delivery.applyRanges")
                Button("Cancel",action:cancel)
            }
        }
    }

    private func numbered(_ binding:Binding<File>) -> some View {
        let file = binding.wrappedValue
        return ScrollViewReader { scroll in
            VStack(alignment:.leading,spacing:6) {
                HStack {
                    TextField("First line",text:binding.first).frame(maxWidth:140)
                        .accessibilityLabel("First line of "+file.name)
                    TextField("Last line",text:binding.last).frame(maxWidth:140)
                        .accessibilityLabel("Last line of "+file.name)
                    Button("Show range") {
                        if let span = file.span { scroll.scrollTo(span.startLine,anchor:.topLeading) }
                    }.disabled(file.span == nil)
                }
                ScrollView([.horizontal,.vertical]) {
                    LazyVStack(alignment:.leading,spacing:0) {
                        ForEach(1...file.lines.count,id:\.self) { line in
                            let included = file.span.map { ($0.startLine...$0.endLine).contains(line) } ?? false
                            HStack(alignment:.top,spacing:10) {
                                Text(String(line)).frame(width:52,alignment:.trailing).foregroundStyle(.secondary)
                                Text(verbatim:file.lines.line(line)).textSelection(.enabled)
                            }.font(.caption.monospaced()).padding(.vertical,2)
                                .background(included ? Color.accentColor.opacity(0.2) : Color.clear).id(line)
                        }
                    }
                }.frame(height:145).border(.quaternary)
            }
        }
    }
}
