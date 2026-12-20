import Darwin
import CryptoKit
import Foundation

struct WebGuideImportedPage: Identifiable {
    struct Target: Identifiable, Equatable {
        enum Role: String, Codable {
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
    }

    let id, title: String
    let targets: [Target]

    func named(_ key: String) -> Self { Self(id: key, title: title, targets: targets) }

    static func isPageID(_ value: String) -> Bool {
        let bytes = value.utf8
        return (1...40).contains(bytes.count) && bytes.first.map { (97...122).contains($0) } == true &&
            bytes.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
    }

    private static let byteLimit = 256 * 1024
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
        }
        let folded = markup.lowercased()
        guard !folded.contains("<!doctype"), !folded.contains("<!entity"), !folded.contains("\0") else {
            throw ImportIssue.invalidMarkup
        }

        // Foundation's HTML recovery handles normal HTML void tags and omitted
        // closing tags. The transient tree never reaches the view or WebKit.
        let document = try XMLDocument(xmlString: markup, options: [.documentTidyHTML, .nodeLoadExternalEntitiesNever])
        guard let html = document.rootElement(), let body = html.elements(forName: "body").first else { throw ImportIssue.invalidMarkup }
        var projection = PageProjection()
        projection.collect(body)
        guard !projection.targets.isEmpty, !projection.overflow else { throw ImportIssue.invalidMarkup }
        let titleNode = html.elements(forName: "head").first?.elements(forName: "title").first
        let title = titleNode.flatMap { PageProjection.label($0) } ??
            projection.targets.first(where: { $0.role == .heading })?.label ?? "Imported page"
        let key = title.lowercased().replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
            .trimmingCharacters(in: CharacterSet(charactersIn: "-0123456789"))
        return Self(id: key.isEmpty ? "page" : String(key.prefix(40)), title: title, targets: projection.targets)
    }

    enum ImportIssue: LocalizedError {
        case invalidFile, invalidMarkup, duplicatePage, pageLimit, invalidPageID

        var errorDescription: String? {
            switch self {
            case .invalidFile: "Choose regular local UTF-8 pages up to 256 KB each."
            case .invalidMarkup: "Choose a saved HTML page with a readable heading, section, link or button."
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
        private(set) var targets: [Target] = []
        private(set) var overflow = false
        private var heading = ""

        mutating func collect(_ element: XMLElement, depth: Int = 0) {
            guard !overflow, !Self.skipped(element) else { return }
            guard depth <= 48 else { overflow = true; return }
            let tag = element.name?.lowercased() ?? ""
            if let role = Target.Role(tag: tag), let label = Self.label(element, section: role == .section) {
                guard targets.count < 64 else { overflow = true; return }
                let semanticID = element.attribute(forName: "id")?.stringValue.flatMap(Self.clean)
                let context = semanticID ?? (role == .heading ? "" : heading)
                let material = [role.rawValue, label.precomposedStringWithCanonicalMapping, context].joined(separator: "\0")
                let fingerprint = SHA256.hash(data: Data(material.utf8)).map { String(format: "%02x", $0) }.joined()
                targets.append(Target(id: String(targets.count), label: label, fingerprint: fingerprint, role: role))
                if role == .heading { heading = label }
            }
            for case let child as XMLElement in element.children ?? [] { collect(child, depth: depth + 1) }
        }

        private static func skipped(_ element: XMLElement) -> Bool {
            let tag = element.name?.lowercased() ?? ""
            let inline = (element.attribute(forName: "style")?.stringValue ?? "").lowercased().filter { !$0.isWhitespace }
            return excluded.contains(tag) || inline.contains("display:none") || inline.contains("visibility:hidden") ||
                ["hidden", "inert", "contenteditable", "disabled"].contains { element.attribute(forName: $0) != nil } ||
                ["aria-hidden", "aria-disabled"].contains { element.attribute(forName: $0)?.stringValue?.lowercased() == "true" }
        }

        static func label(_ element: XMLElement, section: Bool = false) -> String? {
            if let label = element.attribute(forName: "aria-label")?.stringValue.flatMap(clean) { return label }
            if section {
                let tags = ["h1", "h2", "h3", "h4", "h5", "h6"]
                return element.children?.compactMap { $0 as? XMLElement }.first { tags.contains($0.name?.lowercased() ?? "") }
                    .flatMap { label($0) }
            }
            var text = ""
            func gather(_ node: XMLNode, depth: Int) {
                guard depth <= 24, text.utf16.count <= 160 else { return }
                if node.kind == .text { text += node.stringValue ?? "" }
                else if let child = node as? XMLElement, !skipped(child) {
                    for node in child.children ?? [] { gather(node, depth: depth + 1) }
                }
            }
            gather(element, depth: 0)
            return clean(text)
        }

        private static func clean(_ value: String) -> String? {
            let label = value.split(whereSeparator: \.isWhitespace).joined(separator: " ")
            guard (1...120).contains(label.utf16.count),
                  !label.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains) else { return nil }
            return label
        }
    }
}

struct WebGuideImportedAnchor: Codable, Equatable {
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
        let matches = pages.first(where: { $0.id == pageID })?.targets.filter { $0.role == role && $0.fingerprint == fingerprint } ?? []
        return matches.count == 1 ? matches.first : nil
    }
}
