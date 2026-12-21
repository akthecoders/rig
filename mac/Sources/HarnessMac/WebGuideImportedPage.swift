import Darwin
import CryptoKit
import Foundation

struct WebGuideImportedPage: Identifiable {
    struct Target: Identifiable, Equatable {
        enum Role: String, Codable, Hashable {
            case heading, section, link, button

            init?(tag: String) {
                switch tag {
                case "h1", "h2", "h3", "h4", "h5", "h6": self = .heading
                case "section", "article", "nav": self = .section
                case "a": self = .link
                case "button": self = .button
                default: return nil
                }
            }

            var symbol: String {
                switch self {
                case .heading: "textformat.size"
                case .section: "rectangle.split.1x2"
                case .link: "link"
                case .button: "rectangle"
                }
            }
        }

        let id, label, fingerprint: String
        let role: Role
        // A hint for comparing two reviewed copies in memory. Never part of a saved anchor.
        let elementKey: SHA256.Digest?
    }

    let id, title: String
    let targets: [Target]
    let tables: [ImportedTable]
    let presentation: UUID
    private let body: String

    func named(_ key: String) -> Self { Self(id:key,title:title,targets:targets,tables:tables,presentation:presentation,body:body) }
    var ticket: String { presentation.uuidString.lowercased() }
    var address: URL { URL(string: "rig-imported-page://render/\(ticket)")! }

    func pickURL(_ target: Target) -> URL { URL(string: "rig-imported-page://pick/\(ticket)/\(target.id)")! }

    static let contentPolicy = "default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; " +
        "worker-src 'none'; frame-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"

    var document: Data {
        Data("""
        <!doctype html><html lang="en" data-rig-ticket="\(ticket)"><head><meta charset="utf-8">
        <meta name="color-scheme" content="light dark">
        <meta http-equiv="Content-Security-Policy" content="\(Self.contentPolicy)">
        <title>\(Self.escape(title))</title><style>
        body { font: 16px/1.55 -apple-system, sans-serif; margin: 0 auto; padding: 24px; max-width: 76ch; }
        section, article, nav { margin-block: 1rem; padding: .6rem; border: 1px solid GrayText; border-radius: 6px; }
        a { color: LinkText; text-underline-offset: .15em; }
        .rig-control { display: inline-block; padding: .15em .45em; border: 1px solid LinkText; border-radius: 5px; }
        .rig-section { display: block; width: fit-content; font-size: .86em; }
        table { border-collapse: collapse; max-width: 100%; }
        th, td { padding: .3em .55em; border: 1px solid GrayText; }
        [data-rig-highlight] { outline: 3px solid Highlight; outline-offset: 4px; background: Mark; color: MarkText; }
        [data-rig-highlight] a, a[data-rig-highlight] { color: MarkText; }
        </style></head><body>\(body)</body></html>
        """.utf8)
    }

    private static func escape(_ value: String) -> String {
        value.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;")
    }

    static func isPageID(_ value: String) -> Bool {
        let bytes = value.utf8
        return (1...40).contains(bytes.count) && bytes.first.map { (97...122).contains($0) } == true &&
            bytes.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
    }

    static let byteLimit = 256 * 1024
    static let pageLimit = 8

    static func read(_ url: URL) throws -> Self {
        guard url.isFileURL else { throw ImportIssue.invalidFile }
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        let location = try? url.resourceValues(forKeys: [.volumeIsLocalKey, .isUbiquitousItemKey])
        guard location?.volumeIsLocal == true, location?.isUbiquitousItem != true else { throw ImportIssue.invalidFile }
        let fd = url.withUnsafeFileSystemRepresentation { path in
            path.map { Darwin.open($0, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC) } ?? -1
        }
        guard fd >= 0 else { throw ImportIssue.invalidFile }
        defer { Darwin.close(fd) }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_mode & mode_t(S_IFMT) == mode_t(S_IFREG),
              info.st_size > 0, info.st_size <= Int64(byteLimit) else { throw ImportIssue.invalidFile }
        let size = Int(info.st_size)
        var data = Data(count: size + 1)
        let count = try data.withUnsafeMutableBytes { bytes in
            guard let start = bytes.baseAddress else { throw ImportIssue.invalidFile }
            var offset = 0
            while offset < bytes.count {
                let count = Darwin.read(fd, start.advanced(by: offset), bytes.count - offset)
                if count == 0 { break }
                if count < 0 && errno == EINTR { continue }
                guard count > 0 else { throw ImportIssue.invalidFile }
                offset += count
            }
            return offset
        }
        var current = stat()
        guard count == size, fstat(fd, &current) == 0, current.st_size == info.st_size,
              current.st_mtimespec.tv_sec == info.st_mtimespec.tv_sec, current.st_mtimespec.tv_nsec == info.st_mtimespec.tv_nsec,
              current.st_ctimespec.tv_sec == info.st_ctimespec.tv_sec, current.st_ctimespec.tv_nsec == info.st_ctimespec.tv_nsec else {
            throw ImportIssue.invalidFile
        }
        return try parse(data.prefix(count))
    }

    static func parse(_ data: Data) throws -> Self {
        guard data.count <= byteLimit, let decoded = String(data: data, encoding: .utf8) else { throw ImportIssue.invalidFile }
        var markup = decoded.trimmingCharacters(in: .whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FEFF}")))
        if let doctype = markup.range(of: #"^<!doctype\s+html\s*>"#, options: [.regularExpression, .caseInsensitive]) {
            markup.removeSubrange(doctype)
            markup = markup.trimmingCharacters(in:.whitespacesAndNewlines)
        }
        let folded = markup.lowercased()
        guard !folded.contains("<!doctype"), !folded.contains("<!entity"), !folded.contains("\0") else {
            throw ImportIssue.invalidMarkup
        }

        // HTML recovery drops modern landmarks and entire icon-only buttons
        // on some macOS versions. Preserve intact copies when we can parse
        // them exactly. No original elements or attributes enter the WebView.
        let document: XMLDocument
        if let exact = intactDocument(markup) {
            document = exact
        } else {
            document = try XMLDocument(xmlString: markup, options: [.documentTidyHTML, .nodeLoadExternalEntitiesNever])
        }
        guard let html = document.rootElement(), let body = html.elements(forName: "body").first else { throw ImportIssue.invalidMarkup }
        let presentation = UUID()
        var projection = PageProjection(ticket: presentation.uuidString.lowercased())
        let rendered = projection.render(body)
        guard !projection.overflow, !projection.targets.isEmpty || !projection.tables.isEmpty else { throw ImportIssue.invalidMarkup }
        let titleNode = html.elements(forName: "head").first?.elements(forName: "title").first
        let title = titleNode.flatMap { PageProjection.label($0) } ??
            projection.targets.first(where: { $0.role == .heading })?.label ?? "Imported page"
        let key = title.lowercased().replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "-0123456789"))
        return Self(id: key.isEmpty ? "page" : String(key.prefix(40)), title: title, targets: projection.targets,
                    tables:projection.tables, presentation: presentation, body: rendered)
    }

    private static func intactDocument(_ markup:String) -> XMLDocument? {
        // Retain HTML recovery for fragments, unclosed elements, HTML entities
        // and names requiring HTML case folding. Never honor a DTD, processing
        // instruction or encoding declaration from an imported page.
        guard markup.hasPrefix("<html"), !markup.contains("<!"), !markup.contains("<?"),
              markup.contains("aria-label") || markup.contains("<section") || markup.contains("<nav") ||
              markup.contains("<article") else { return nil }
        let data=Data(markup.utf8)
        let parser=XMLParser(data:data)
        parser.shouldResolveExternalEntities=false
        parser.externalEntityResolvingPolicy = .never
        guard parser.parse(), parser.parserError == nil,
              let result=try? XMLDocument(data:data,options:[.nodeLoadExternalEntitiesNever]),
              let root=result.rootElement(), root.name == "html", root.elements(forName:"body").count == 1 else { return nil }
        var count=0
        func unambiguous(_ element:XMLElement,depth:Int) -> Bool {
            count += 1
            guard depth <= 48, count <= 4096, let name=element.name, name == name.lowercased(), !name.contains(":"),
                  (element.attributes ?? []).allSatisfy({ attr in
                      guard let key=attr.name else { return false }
                      // Case-sensitive SVG geometry is inert in the projection.
                      if name == "svg", ["viewBox","preserveAspectRatio"].contains(key) { return true }
                      return key == key.lowercased() && !key.contains(":")
                  }) else { return false }
            for case let child as XMLElement in element.children ?? [] {
                if !unambiguous(child,depth:depth+1) { return false }
            }
            return true
        }
        return unambiguous(root,depth:0) ? result : nil
    }

    enum ImportIssue: LocalizedError {
        case invalidFile, invalidMarkup, duplicatePage, pageLimit, invalidPageID

        var errorDescription: String? {
            switch self {
            case .invalidFile: "Choose regular local UTF-8 pages up to 256 KB each."
            case .invalidMarkup: "Choose a saved HTML page with a readable heading, section, link, button or named data table."
            case .duplicatePage: "Each selected page needs a distinct page ID."
            case .pageLimit: "This teaching view can hold up to eight pages."
            case .invalidPageID: "Assign page IDs of up to 40 lowercase letters, digits or hyphens, starting with a letter."
            }
        }
    }

    private struct PageProjection {
        private static let excluded = Set([
            "script", "style", "template", "noscript", "form", "input", "textarea", "select", "option", "label",
            "iframe", "frame", "object", "embed", "audio", "video", "canvas", "svg", "math", "meta", "link", "base", "pre", "code"
        ])
        private static let supported = Set([
            "address", "article", "aside", "blockquote", "caption", "dd", "div", "dl", "dt", "em", "figcaption", "figure",
            "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "li", "main", "nav", "ol", "p", "section", "small",
            "span", "strong", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul"
        ])
        private static let secretShape = #"-----BEGIN [^-\r\n]*PRIVATE KEY-----|\b(?:password|secret|access[_-]?token|api[_-]?key|cookie|authorization)\s*[:=]\s*\S+|\bbearer\s+[a-z0-9._-]{8,}"#
        let ticket: String
        private(set) var targets: [Target] = []
        private(set) var tables: [ImportedTable] = []
        private var identities = Set<String>()
        private var tableDepth = 0
        private(set) var overflow = false
        private var heading = ""
        private var nodeCount = 0

        init(ticket: String) { self.ticket = ticket }

        mutating func render(_ node: XMLNode, depth: Int = 0) -> String {
            guard !overflow else { return "" }
            nodeCount += 1
            guard depth <= 48, nodeCount <= 4096 else { overflow = true; return "" }
            if node.kind == .text {
                let text = node.stringValue ?? ""
                return Self.sensitive(text) ? "[Private text omitted]" : WebGuideImportedPage.escape(text)
            }
            guard let element = node as? XMLElement, !Self.skipped(element) else { return "" }
            let tag = element.name?.lowercased() ?? ""
            if tag == "table" {
                if tableDepth == 0 { collectTable(element) }
                tableDepth += 1
                defer { tableDepth -= 1 }
                return "<table>" + renderChildren(element,depth:depth) + "</table>"
            }
            let role = Target.Role(tag: tag)
            // An unusable heading also ends the preceding heading's scope.
            if role == .heading { heading = "" }
            if let role, let label = Self.label(element, section: role == .section) {
                guard targets.count < 64 else { overflow = true; return "" }
                let semanticID = element.attribute(forName: "id")?.stringValue.flatMap(Self.clean)
                let context = semanticID ?? (role == .heading ? "" : heading)
                let material = [role.rawValue, label.precomposedStringWithCanonicalMapping, context].joined(separator: "\0")
                let fingerprint = SHA256.hash(data: Data(material.utf8)).map { String(format: "%02x", $0) }.joined()
                let id = String(targets.count)
                targets.append(Target(id: id, label: label, fingerprint: fingerprint, role: role,
                                      elementKey: semanticID.map { SHA256.hash(data: Data($0.utf8)) }))
                if role == .heading { heading = label }
                let pick = "rig-imported-page://pick/\(ticket)/\(id)"
                let text = WebGuideImportedPage.escape(label)
                switch role {
                case .link: return "<a id=\"rig-target-\(id)\" href=\"\(pick)\">\(text)</a>"
                case .button: return "<a class=\"rig-control\" id=\"rig-target-\(id)\" href=\"\(pick)\">\(text)</a>"
                case .heading: return "<\(tag) id=\"rig-target-\(id)\"><a href=\"\(pick)\">\(text)</a></\(tag)>"
                case .section:
                    return "<\(tag) id=\"rig-target-\(id)\"><a class=\"rig-section\" href=\"\(pick)\">Select \(text) section</a>" +
                        renderChildren(element, depth: depth) + "</\(tag)>"
                }
            }
            if tag == "br" || tag == "hr" { return "<\(tag)>" }
            let children = renderChildren(element, depth: depth)
            return Self.supported.contains(tag) ? "<\(tag)>\(children)</\(tag)>" : children
        }

        private mutating func renderChildren(_ node: XMLNode, depth: Int) -> String {
            var result = ""
            for child in node.children ?? [] { result += render(child, depth: depth + 1) }
            return result
        }

        // Read only a strict subset of the same text the projection renders.
        // A skipped row, merged cell or nested control rules out the whole
        // table. We never infer a missing cell or use an attribute as a value.
        private mutating func collectTable(_ element:XMLElement) {
            func tag(_ node:XMLElement) -> String { node.name?.lowercased() ?? "" }
            func children(_ container:XMLElement) -> [XMLElement]? {
                var result:[XMLElement] = []
                for child in container.children ?? [] {
                    if child.kind == .text, child.stringValue?.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty == true { continue }
                    guard let node = child as? XMLElement, !Self.skipped(node) else { return nil }
                    result.append(node)
                }
                return result
            }
            func plain(_ cell:XMLElement) -> String? {
                guard !Self.skipped(cell), cell.attribute(forName:"colspan") == nil,
                      cell.attribute(forName:"rowspan") == nil,
                      let nodes = cell.children, !nodes.isEmpty, nodes.allSatisfy({ $0.kind == .text }),
                      let value = cell.stringValue else { return nil }
                return Self.clean(value)?.precomposedStringWithCanonicalMapping
            }
            let identifier = element.attribute(forName:"id")?.stringValue
            let captions = (element.children ?? []).compactMap { $0 as? XMLElement }.filter { tag($0) == "caption" }
            let caption = captions.first.flatMap(plain)
            guard let identity = ImportedTable.identity(identifier:identifier,caption:caption) else { return }
            guard identities.insert(identity).inserted else {
                tables.removeAll { $0.id == identity }
                return
            }
            guard tables.count < 8, captions.count <= 1, captions.isEmpty || caption != nil,
                  var parts = children(element) else { return }
            if !captions.isEmpty {
                guard let first = parts.first, tag(first) == "caption" else { return }
                parts.removeFirst()
            }
            var rows:[XMLElement] = []
            if let head = parts.first, tag(head) == "thead" {
                guard let header = children(head), header.count == 1 else { return }
                rows = header
                parts.removeFirst()
            }
            if let body = parts.first, tag(body) == "tbody" {
                guard parts.count == 1, let records = children(body) else { return }
                rows += records
            } else { rows += parts }
            guard (2...129).contains(rows.count) else { return }
            var values:[[String]] = []
            for (index,row) in rows.enumerated() {
                guard tag(row) == "tr", let cells = children(row), (2...16).contains(cells.count),
                      cells.allSatisfy({ index == 0 ? tag($0) == "th" : tag($0) == "th" || tag($0) == "td" })
                else { return }
                let labels = cells.compactMap(plain)
                guard labels.count == cells.count else { return }
                values.append(labels)
            }
            if let table = ImportedTable(identifier:identifier,caption:caption,headers:values[0],rows:Array(values.dropFirst())) {
                tables.append(table)
            }
        }

        private static func hidden(_ element:XMLElement) -> Bool {
            let inline = (element.attribute(forName: "style")?.stringValue ?? "").lowercased().filter { !$0.isWhitespace }
            return element.attribute(forName:"hidden") != nil || inline.contains("display:none") || inline.contains("visibility:hidden")
        }

        private static func skipped(_ element: XMLElement) -> Bool {
            excluded.contains(element.name?.lowercased() ?? "") || hidden(element) ||
                ["inert", "contenteditable", "disabled"].contains { element.attribute(forName: $0) != nil } ||
                ["aria-hidden", "aria-disabled"].contains { element.attribute(forName: $0)?.stringValue?.lowercased() == "true" }
        }

        // aria-hidden alone need not hide a caption from sight. Check only
        // structure in omitted subtrees, never extract their text as a label.
        private static func mayMaskCaption(_ element:XMLElement, depth:Int, inIcon:Bool = false) -> Bool {
            guard depth <= 24 else { return true }
            let tag = element.name?.lowercased() ?? ""
            if ["script","style","template","title","desc"].contains(tag) || hidden(element) { return false }
            if ["form","input","textarea","select","option","iframe","frame","object","embed","canvas"].contains(tag) { return true }
            let icon = inIcon || tag == "svg"
            if icon, ["text","tspan","textpath","foreignobject"].contains(tag) { return true }
            for node in element.children ?? [] {
                if !icon, node.kind == .text { return true }
                if let child = node as? XMLElement, mayMaskCaption(child,depth:depth+1,inIcon:icon) { return true }
            }
            return false
        }

        static func label(_ element: XMLElement, section: Bool = false) -> String? {
            guard !skipped(element) else { return nil }
            let attribute = element.attribute(forName: "aria-label")?.stringValue ?? ""
            let accessible = clean(attribute)
            guard accessible != nil || attribute.allSatisfy(\.isWhitespace) else { return nil }
            if section {
                let heading = element.children?.compactMap { $0 as? XMLElement }.first {
                    Target.Role(tag:$0.name?.lowercased() ?? "") == .heading
                }
                if let heading {
                    guard let title = label(heading), accessible == nil || accessible == title else { return nil }
                    return title
                }
                guard accessible != nil else { return nil }
            }
            var text = ""
            var remaining = 4096
            func gather(_ node: XMLNode, depth: Int) {
                // An incomplete prefix must never match a taught label or result.
                guard depth <= 24, remaining >= 0 else { remaining = -1; return }
                if node.kind == .text {
                    let fragment = node.stringValue ?? ""
                    remaining -= fragment.utf16.count
                    if remaining >= 0 { text += fragment }
                }
                else if let child = node as? XMLElement {
                    let tag = child.name?.lowercased() ?? ""
                    if skipped(child) {
                        // A partial caption cannot establish an exact match.
                        if mayMaskCaption(child,depth:depth) { remaining = -1 }
                        return
                    }
                    // Independent controls do not name their containing landmark.
                    if section, depth > 0, let role = Target.Role(tag:tag), role != .heading { return }
                    if tag == "br" { remaining -= 1; text += " "; return }
                    for node in child.children ?? [] { gather(node, depth: depth + 1) }
                }
            }
            gather(element, depth: 0)
            guard remaining >= 0 else { return nil }
            // Keep icon-only labels. Never hide a conflicting, oversized or
            // sensitive visible caption behind a stale accessible name.
            if text.allSatisfy(\.isWhitespace) { return accessible }
            guard let visible = clean(text), accessible == nil || accessible == visible else { return nil }
            return visible
        }

        private static func clean(_ value: String) -> String? {
            let label = value.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            guard (1...120).contains(label.utf16.count), !sensitive(label),
                  !label.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else { return nil }
            return label
        }

        private static func sensitive(_ text: String) -> Bool {
            text.range(of: secretShape, options: [.regularExpression, .caseInsensitive]) != nil
        }
    }
}

struct WebGuideImportedAnchor: Codable, Hashable {
    let pageID: String
    let role: WebGuideImportedPage.Target.Role
    let fingerprint: String

    enum CodingKeys: String, CodingKey { case pageID = "pageId", role, fingerprint }

    init(pageID: String, target: WebGuideImportedPage.Target) {
        self.pageID = pageID
        role = target.role
        fingerprint = target.fingerprint
    }

    func resolve(in pages: [WebGuideImportedPage]) -> WebGuideImportedPage.Target? {
        if case let .exact(target) = recovery(in: pages) { return target }
        return nil
    }

    enum Recovery: Equatable {
        case exact(WebGuideImportedPage.Target)
        case replacement(WebGuideImportedPage.Target)
        case ambiguous, missing
    }

    func recovery(in pages: [WebGuideImportedPage], previous: [WebGuideImportedPage.Target] = []) -> Recovery {
        if previous.isEmpty { return candidate(in:pages,previous:[]) }
        return WebGuideTargetMapping(steps:[self],pages:pages,previous:[pageID:previous]).recovery(for:self)
    }

    fileprivate func candidate(in pages: [WebGuideImportedPage], previous: [WebGuideImportedPage.Target]) -> Recovery {
        let copies = pages.filter { $0.id == pageID }
        guard let page = copies.first else { return .missing }
        guard copies.count == 1 else { return .ambiguous }
        let exact = match(in: page.targets)
        guard exact == .missing else { return exact }
        // No ordinal matching. A previous label or element ID may suggest a new
        // highlight for review, but neither can resolve the original step.
        let prior = match(in: previous)
        guard case let .exact(original) = prior else { return prior }
        let proposed = page.targets.filter {
            $0.role == role && ($0.label == original.label ||
                (original.elementKey != nil && $0.elementKey == original.elementKey))
        }
        guard let target = proposed.first else { return .missing }
        guard proposed.count == 1, isDistinct(target, in: page.targets) else { return .ambiguous }
        return .replacement(target)
    }

    func match(in targets: [WebGuideImportedPage.Target]) -> Recovery {
        let matches = targets.filter { $0.role == role && $0.fingerprint == fingerprint }
        guard let target = matches.first else { return .missing }
        guard matches.count == 1, isDistinct(target, in: targets) else { return .ambiguous }
        return .exact(target)
    }

    private func isDistinct(_ target: WebGuideImportedPage.Target, in targets: [WebGuideImportedPage.Target]) -> Bool {
        guard let key = target.elementKey else { return true }
        return targets.filter { $0.elementKey == key }.count == 1
    }
}

// All claims are scoped by page, role and fingerprint. Element ordinals
// repeat across pages and a procedure can intentionally revisit a control.
private struct WebGuideTargetMapping {
    typealias Anchor = WebGuideImportedAnchor
    typealias Page = WebGuideImportedPage
    private var candidates: [Anchor:Anchor.Recovery] = [:]
    private var owners: [Anchor:Set<Anchor>] = [:]

    init(steps:[Anchor], pages:[Page], previous:[String:[Page.Target]]) {
        var originals = Set(steps)
        // A suggested replacement must survive the same ambiguity checks
        // as the whole outline, even if just one old control was taught.
        for id in Set(steps.map(\.pageID)) {
            for target in previous[id] ?? [] { originals.insert(Anchor(pageID:id,target:target)) }
        }
        for original in originals {
            let result = original.candidate(in:pages,previous:previous[original.pageID] ?? [])
            candidates[original] = result
            switch result {
            case .exact(let target), .replacement(let target):
                let key = Anchor(pageID:original.pageID,target:target)
                owners[key,default:[]].insert(original)
            case .missing, .ambiguous: break
            }
        }
    }

    func recovery(for step:Anchor) -> Anchor.Recovery {
        guard let result = candidates[step] else { return .missing }
        // An exact identity survives. A competing suggestion never does.
        if case .replacement(let target) = result,
           owners[Anchor(pageID:step.pageID,target:target)]?.count != 1 { return .ambiguous }
        return result
    }

    func available(_ replacement:Anchor, for original:Anchor, steps:[Anchor]) -> Bool {
        let claimed = owners[replacement] ?? []
        return claimed.count <= 1 && !steps.contains { $0 != original && claimed.contains($0) }
    }
}

// Compare only projected targets from two user-selected copies. These
// results carry no rendered page, load ticket, path or replay permission.
struct WebGuideOutlineReview {
    typealias Target = WebGuideImportedPage.Target
    enum State: Equatable { case exact, replacement, missing, ambiguous, unmatched }
    struct Row: Identifiable {
        let state: State
        let before, after: Target?
        var id: String { before.map { "before/" + $0.id } ?? "after/" + (after?.id ?? "") }
    }
    let rows: [Row]

    init(previous: [Target], page: WebGuideImportedPage) {
        var matches = Set<String>()
        var results: [Row] = []
        let anchors = previous.map { WebGuideImportedAnchor(pageID:page.id,target:$0) }
        let mapping = WebGuideTargetMapping(steps:anchors,pages:[page],previous:[page.id:previous])
        for (original,anchor) in zip(previous,anchors) {
            guard case .exact = anchor.match(in:previous) else {
                results.append(Row(state:.ambiguous,before:original,after:nil))
                continue
            }
            let state: State
            let current: Target?
            switch mapping.recovery(for:anchor) {
            case .exact(let target): state = .exact; current = target
            case .replacement(let target): state = .replacement; current = target
            case .ambiguous: state = .ambiguous; current = nil
            case .missing: state = .missing; current = nil
            }
            if let current { matches.insert(current.id) }
            results.append(Row(state:state,before:original,after:current))
        }
        for target in page.targets where !matches.contains(target.id) {
            results.append(Row(state:.unmatched,before:nil,after:target))
        }
        rows = results
    }
}

// Match across the whole procedure, independently of the visible page.
// Only an exact step can be offered for display verification.
struct WebGuideLessonReview {
    typealias Target = WebGuideImportedPage.Target
    typealias Anchor = WebGuideImportedAnchor
    enum State: Equatable { case exact, replacement, missing, ambiguous, missingPage }
    struct Row: Identifiable {
        let id: Int
        let step: WebGuideImportedAnchor
        let state: State
        let target: Target?
    }
    let rows: [Row]
    private let mapping:WebGuideTargetMapping
    private let pageIDs:[String]
    private let presentations:[UUID]
    var exactCount: Int { rows.filter { $0.state == .exact }.count }
    var missingPageIDs: [String] {
        Set(rows.filter { $0.state == .missingPage }.map { $0.step.pageID }).sorted()
    }

    init(steps: [WebGuideImportedAnchor], pages: [WebGuideImportedPage], previous: [String:[Target]] = [:]) {
        let mapping = WebGuideTargetMapping(steps:steps,pages:pages,previous:previous)
        self.mapping = mapping
        pageIDs = pages.map(\.id)
        presentations = pages.map(\.presentation)
        rows = steps.enumerated().map { index,step in
            let state: State
            let current: Target?
            switch mapping.recovery(for:step) {
            case .exact(let target): state = .exact; current = target
            case .replacement(let target): state = .replacement; current = target
            case .ambiguous: state = .ambiguous; current = nil
            case .missing:
                state = pages.contains(where:{ $0.id == step.pageID }) ? .missing : .missingPage
                current = nil
            }
            return Row(id:index,step:step,state:state,target:current)
        }
    }

    func recovery(for anchor:Anchor) -> Anchor.Recovery { mapping.recovery(for:anchor) }

    // A correction is one explicit choice for every occurrence of the
    // original identity. Never turn two different steps into a repeated one.
    func correcting(_ original:Anchor, with replacement:Anchor, in pages:[WebGuideImportedPage]) -> [Anchor]? {
        let steps = rows.map(\.step)
        guard pageIDs == pages.map(\.id), presentations == pages.map(\.presentation),
              steps.contains(original), !steps.contains(replacement), original.role == replacement.role,
              recovery(for:original) != .ambiguous, replacement.resolve(in:pages) != nil,
              mapping.available(replacement,for:original,steps:steps) else { return nil }
        return steps.map { $0 == original ? replacement : $0 }
    }

    func restartRequired(at index: Int, replacing ids: Set<String>) -> Bool {
        guard rows.indices.contains(index) else { return true }
        return rows.prefix(index).contains { ids.contains($0.step.pageID) }
    }
}

struct WebGuideImportedObservation: Equatable {
    let id = UUID()
    let pageID: String
    let presentation: UUID
    let target: WebGuideImportedPage.Target

    init(page: WebGuideImportedPage, target: WebGuideImportedPage.Target) {
        pageID = page.id
        presentation = page.presentation
        self.target = target
    }

    func matches(_ current: Self?, on page: WebGuideImportedPage) -> Bool {
        self == current && presentation == page.presentation && pageID == page.id &&
            WebGuideImportedAnchor(pageID: pageID, target: target).resolve(in: [page]) == target
    }
}
