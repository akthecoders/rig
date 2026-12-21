import Foundation
import CryptoKit

// The only retained part of a walk. Every new attachment, including one for
// a saved lesson, requires a user-entered address and a fresh origin review.
struct GuideJourneyStep: Codable, Equatable {
    let fromDigest, linkDigest, toDigest, outcomeDigest:String

    func changes(from previous:Self) -> [String] {
        var fields:[String] = []
        if fromDigest != previous.fromDigest { fields.append("start path") }
        if linkDigest != previous.linkDigest { fields.append("link text") }
        if toDigest != previous.toDigest { fields.append("destination path") }
        if outcomeDigest != previous.outcomeDigest { fields.append("result heading") }
        return fields
    }
}

struct GuideJourneyVisit: Equatable {
    let from:GuideJourneyAddress
    let link:GuideJourneyPage.Link
    let heading:String
    // An automatic repeat can check more than the required heading. Keep
    // these in the current walk only, never in the saved procedure.
    let startHeadings,resultHeadings:[String]

    init(from:GuideJourneyAddress,link:GuideJourneyPage.Link,heading:String,
         startHeadings:[String] = [],resultHeadings:[String]? = nil) {
        self.from = from
        self.link = link
        self.heading = heading
        self.startHeadings = startHeadings
        self.resultHeadings = resultHeadings ?? [heading]
    }

    func matchesStart(_ page:GuideJourneyPage,value:String) -> Bool {
        page.address == from && page.next(step(value),value:value) == link &&
            startHeadings.count == page.headings.count &&
            zip(startHeadings,page.headings).allSatisfy { $0.utf8.elementsEqual($1.utf8) }
    }

    func matchesResult(_ page:GuideJourneyPage,value:String) -> Bool {
        page.address == link.address && page.result(step(value),value:value) == heading &&
            resultHeadings.count == page.headings.count &&
            zip(resultHeadings,page.headings).allSatisfy { $0.utf8.elementsEqual($1.utf8) }
    }

    // Path segments and label words use different boundaries. Never interpolate
    // a partial word, the host, a query, an attribute or a provider expression.
    private func replacing(_ value:String, with replacement:String) -> Self? {
        guard GuideJourneyPage.validInput(value), GuideJourneyPage.validInput(replacement),
              value.isEmpty == replacement.isEmpty else { return nil }
        if value == replacement { return self }
        func address(_ a:GuideJourneyAddress) -> GuideJourneyAddress? {
            let path = a.journeyPath.components(separatedBy:"/").map { $0 == value ? replacement : $0 }.joined(separator:"/")
            return a.destination(path)
        }
        guard let start = address(from), let end = address(link.address), start != end else { return nil }
        let label = Self.words(link.label, value, replacement)
        let expected = Self.words(heading, value, replacement)
        let before = startHeadings.map { Self.words($0,value,replacement) }
        let headings = resultHeadings.map { Self.words($0,value,replacement) }
        guard label.utf16.count <= 120, GuideJourneyPage.safe(label),
              headings.filter({ $0 == expected }).count == 1,
              (before+headings).allSatisfy({ $0.utf16.count <= 120 && GuideJourneyPage.safe($0) }) else { return nil }
        let changed = Self(from:start,link:.init(label:label,address:end),heading:expected,
                           startHeadings:before,resultHeadings:headings)
        // A second occurrence of the new parameter elsewhere is ambiguous.
        return changed.step(replacement) == step(value) ? changed : nil
    }

    private static func words(_ text:String, _ value:String, _ replacement:String) -> String {
        guard !value.isEmpty else { return text }
        let word = #"(?<![\p{L}\p{M}\p{N}_-])"# + NSRegularExpression.escapedPattern(for:value) +
            #"(?![\p{L}\p{M}\p{N}_-])"#
        return text.replacingOccurrences(of:word,with:replacement,options:.regularExpression)
    }

    private static func digest(_ text:String,policy:GuideJourneyPolicy?) -> String {
        let scope = policy.map { $0.fingerprintScope + "\u{0}" } ?? ""
        return SHA256.hash(data:Data(("rig.localJourney.v1\u{0}"+scope+text).utf8)).map { String(format:"%02x",$0) }.joined()
    }

    static func path(_ address:GuidePageAddress, _ value:String) -> String {
        path(GuideJourneyAddress(address),value)
    }

    static func path(_ address:GuideJourneyAddress, _ value:String) -> String {
        digest(address.journeyPath.components(separatedBy:"/").map {
            !value.isEmpty && $0 == value ? "\u{1f}" : $0
        }.joined(separator:"/"),policy:address.policy)
    }

    static func caption(_ text:String, _ value:String,policy:GuideJourneyPolicy? = nil) -> String {
        digest(words(text,value,"\u{1f}"),policy:policy)
    }

    func step(_ value:String) -> GuideJourneyStep {
        GuideJourneyStep(fromDigest:Self.path(from,value),linkDigest:Self.caption(link.label,value,policy:from.policy),
                         toDigest:Self.path(link.address,value),outcomeDigest:Self.caption(heading,value,policy:link.address.policy))
    }

    // Only the four saved fields bind a parameter. An incidental mention
    // in another heading must not turn a fixed procedure into a variable one.
    static func usesInput(_ value:String,in visits:[Self]) -> Bool {
        !value.isEmpty && GuideJourneyPage.validInput(value) &&
            visits.contains { $0.step(value) != $0.step("") }
    }

    static func reviewed(_ visits:[Self], value:String, replacement:String) -> [Self]? {
        guard value.isEmpty || usesInput(value,in:visits) else { return nil }
        let plan = visits.compactMap { $0.replacing(value,with:replacement) }
        guard (1...4).contains(plan.count), plan.count == visits.count,
              let first = plan.first, plan.allSatisfy({
                  $0.from.journeyOrigin == first.from.journeyOrigin &&
                  $0.link.address.journeyOrigin == first.from.journeyOrigin &&
                  $0.from.policy == first.from.policy && $0.link.address.policy == first.from.policy
              }), zip(plan,plan.dropFirst()).allSatisfy({ $0.link.address == $1.from }),
              value == replacement || zip(plan,visits).contains(where:{
                  $0.from != $1.from || $0.link != $1.link || $0.heading != $1.heading
              }) else { return nil }
        return plan
    }
}

extension GuideJourneyVisit {
    init(from:GuidePageAddress,link:GuideJourneyPage.Link,heading:String) {
        self.init(from:GuideJourneyAddress(from),link:link,heading:heading)
    }
}

extension GuidePageAddress {
    var journeyOrigin:String { GuideJourneyAddress(self).journeyOrigin }
    var journeyPath:String { GuideJourneyAddress(self).journeyPath }
    func destination(_ href:String) -> Self? { GuideJourneyAddress(self).destination(href)?.local }
}

// Decode just the static link/heading vocabulary. No external HTML, CSS,
// hrefs or document parser callbacks are installed in a web view. In
// particular do not use Tidy's recovery here: it can silently remove a form.
struct GuideJourneyPage {
    struct Link:Equatable {
        let label:String
        let address:GuideJourneyAddress
    }
    let presentation = UUID()
    let address:GuideJourneyAddress
    let headings:[String]
    let links:[Link]
    // For presentation only. A preceding heading never disambiguates a
    // duplicate link or becomes part of a saved target.
    private(set) var precedingHeading:[Int?] = []

    static func validInput(_ value:String) -> Bool {
        value.isEmpty || (value.range(of:#"^[A-Za-z0-9][A-Za-z0-9_-]{0,29}\z"#,options:.regularExpression) != nil && safe(value))
    }

    static func safe(_ text:String) -> Bool {
        let blocked = #"(?i)password|passphrase|credentials?|secret|token|bearer|authorization|cookies?|api[ _-]?key|private[ _-]?key|[a-z0-9]{32,}|[0-9]{12,}|(?:^|[^a-z0-9])(?:log[ _-]?(?:in|out)|sign[ _-]?(?:in|out|up)|auth(?:enticate|entication)?|oauth2?|sso|mfa|otp|2fa|totp|webauthn|saml2?|pass[ _-]?key|one[ _-]?time[ _-]?(?:code|pin)|verification[ _-]?code|enter[ _-]?(?:your[ _-]?)?pin|session[ _-]?expired|verify[ _-]?identity|delete|revoke|submit|purchase|pay|approve|execute|deploy)(?:$|[^a-z0-9])"#
        let normalized = text.precomposedStringWithCompatibilityMapping
        return text.range(of:blocked,options:.regularExpression) == nil &&
            (normalized == text || normalized.range(of:blocked,options:.regularExpression) == nil) &&
            !text.unicodeScalars.contains {
                $0.properties.generalCategory == .format ||
                    (CharacterSet.controlCharacters.contains($0) && !CharacterSet.whitespacesAndNewlines.contains($0))
            }
    }

    static func parse(_ data:Data, at address:GuidePageAddress) -> Self? {
        parse(data,at:GuideJourneyAddress(address))
    }

    static func parse(_ data:Data, at address:GuideJourneyAddress) -> Self? {
        guard data.count <= WebGuideImportedPage.byteLimit, let raw = String(data:data,encoding:.utf8),
              safe(address.journeyPath) else { return nil }
        var html = raw.trimmingCharacters(in:.whitespacesAndNewlines.union(CharacterSet(charactersIn:"\u{feff}")))
        if let prefix = html.range(of:#"^<!doctype\s+html\s*>"#, options:[.regularExpression,.caseInsensitive]) {
            html.removeSubrange(prefix)
        }
        guard !html.contains("<!"), !html.contains("<?"), !html.contains("\u{0}") else { return nil }
        // Handle common void elements only. A refresh, arbitrary metadata or
        // malformed document is rejected instead of guessed into a safe page.
        // Keep the tag until its parent is checked. Deleting it here could
        // join two fragments of a malformed href into an allowed path.
        html = html.replacingOccurrences(of:#"<meta\s+charset\s*=\s*(?:"utf-8"|'utf-8'|utf-8)\s*/?>"#,
                                         with:#"<meta charset="utf-8"/>"#,options:[.regularExpression,.caseInsensitive])
            .replacingOccurrences(of:#"<br\s*>"#,with:"<br/>",options:.regularExpression)
        let bytes = Data(html.utf8)
        let parser = XMLParser(data:bytes)
        parser.shouldResolveExternalEntities = false
        parser.externalEntityResolvingPolicy = .never
        let reader = JourneyReader(address)
        parser.delegate = reader
        guard parser.parse(), parser.parserError == nil else { return nil }
        return reader.finish()
    }

    // Foundation's XMLDocument folds some inter-element spaces into
    // serialization metadata. The streaming reader preserves them in the
    // label, so "1<b>2</b>", "1<br/>2" and "1 <b>2</b>" compare as seen.
    private final class JourneyReader: NSObject, XMLParserDelegate {
        let address:GuideJourneyAddress
        let plain:Set<String> = ["main","nav","header","footer","div","section","article","aside","ul","li","ol","p",
                                 "dl","dt","dd","table","th","tr","tbody","thead","td","a","h1","h2","h3","h4","h5","h6"]
        let inline:Set<String> = ["span","strong","b","i","em","small","code","br"]
        let headings:Set<String> = ["h1","h2","h3","h4","h5","h6"]
        var stack = [String](), seenHead = false, seenBody = false, count = 0
        var labels = [String](), targets = [Link](), sections = [Int?]()
        var pageText = "", caption:String?, destination:GuideJourneyAddress?
        var failed = false

        init(_ address:GuideJourneyAddress) { self.address = address }

        private func reject(_ parser:XMLParser) {
            failed = true
            parser.abortParsing()
        }

        func parser(_ parser: XMLParser, didStartElement tag:String, namespaceURI:String?,
                    qualifiedName:String?, attributes attrs:[String:String]) {
            count += 1
            guard stack.count <= 32, count <= 2048 else { return reject(parser) }
            let parent = stack.last ?? ""
            if tag == "meta" {
                guard parent == "head", attrs == ["charset":"utf-8"] else { return reject(parser) }
                stack.append(tag)
                return
            }
            guard attrs.allSatisfy({ key, value in
                GuideJourneyPage.safe(value) && (["id","class","lang"].contains(key) || tag == "a" && key == "href")
            }) else { return reject(parser) }
            switch parent {
            case "": guard count == 1, tag == "html" else { return reject(parser) }
            case "html":
                if tag == "head", !seenHead, !seenBody { seenHead = true }
                else if tag == "body", !seenBody { seenBody = true }
                else { return reject(parser) }
            case "head": guard tag == "title" else { return reject(parser) }
            case "meta","br": return reject(parser)
            default:
                guard inline.contains(tag) || (caption == nil && !stack.contains("title") && plain.contains(tag)) else {
                    return reject(parser)
                }
            }
            if tag == "a" {
                guard let path=attrs["href"], let next=address.destination(path) else { return reject(parser) }
                destination = next
            }
            if headings.contains(tag) || tag == "a" { caption = "" }
            if tag == "br" { pageText.append(" "); caption?.append(" ") }
            stack.append(tag)
        }

        func parser(_ parser:XMLParser, foundCharacters text:String) {
            let parent=stack.last
            guard parent != "br", parent != "meta",
                  (parent != "html" && parent != "head") || text.allSatisfy(\.isWhitespace) else {
                return reject(parser)
            }
            pageText.append(text)
            caption?.append(text)
        }

        func parser(_ parser:XMLParser, foundIgnorableWhitespace text:String) {
            self.parser(parser,foundCharacters:text)
        }

        func parser(_ parser: XMLParser, didEndElement tag:String, namespaceURI:String?, qualifiedName:String?) {
            guard stack.popLast() == tag else { return reject(parser) }
            if !inline.contains(tag) { pageText.append(" ") }
            guard tag == "a" || headings.contains(tag) else { return }
            let text = (caption ?? "").split(whereSeparator:\.isWhitespace).joined(separator:" ")
            caption = nil
            guard (1...120).contains(text.utf16.count), GuideJourneyPage.safe(text), targets.count + labels.count < 64
                else { return reject(parser) }
            if tag == "a" {
                guard let next=destination else { return reject(parser) }
                targets.append(Link(label:text,address:next))
                sections.append(labels.indices.last)
                destination = nil
            } else { labels.append(text) }
        }

        func finish() -> GuideJourneyPage? {
            guard !failed, stack.isEmpty, seenBody, !labels.isEmpty || !targets.isEmpty,
                  GuideJourneyPage.safe(pageText),
                  GuideJourneyPage.safe(pageText.split(whereSeparator:\.isWhitespace).joined(separator:" ")) else { return nil }
            return GuideJourneyPage(address:address,headings:labels,links:targets,precedingHeading:sections)
        }
    }

    var hasUniqueHeading:Bool {
        headings.contains { label in headings.filter { $0 == label }.count == 1 }
    }

    func unique(_ link:Link) -> Bool {
        links.contains(link) && links.filter { $0.label == link.label }.count == 1 && link.address != address
    }

    func next(_ step:GuideJourneyStep, value:String) -> Link? {
        guard GuideJourneyVisit.path(address,value) == step.fromDigest else { return nil }
        let candidates = links.filter {
            GuideJourneyVisit.caption($0.label,value,policy:address.policy) == step.linkDigest &&
                GuideJourneyVisit.path($0.address,value) == step.toDigest
        }
        guard candidates.count == 1, let link = candidates.first, unique(link) else { return nil }
        return link
    }

    func result(_ step:GuideJourneyStep, value:String) -> String? {
        let candidates = headings.filter { GuideJourneyVisit.caption($0,value,policy:address.policy) == step.outcomeDigest }
        guard candidates.count == 1, let label = candidates.first,
              headings.filter({ $0 == label }).count == 1 else { return nil }
        return label
    }
}

extension GuideJourneyPage.Link {
    init(label:String,address:GuidePageAddress) {
        self.init(label:label,address:GuideJourneyAddress(address))
    }
}
