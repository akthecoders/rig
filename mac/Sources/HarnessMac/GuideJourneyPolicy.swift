import Foundation

// Only the scoped daemon can present this grant or read the remote site.
// A path in the grant is eligible for explicit review, never pre-approved.
struct GuideJourneyPolicy:Equatable,Sendable {
    let grantId:String
    let origin:String
    let routes:[String]
    let expiresAt:Int
    var expiry:Date { Date(timeIntervalSince1970:Double(expiresAt)/1000) }

    private static func integer(_ value:Any?) -> Int? {
        guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
        return Int(exactly:n.doubleValue)
    }

    // Usage is a decreasing counter shared across windows, not part of
    // the stable grant identity or a saved lesson fingerprint.
    static func allowance(_ row:Record) -> Int? {
        guard let reads = integer(row["remainingReads"]), (0...10).contains(reads) else { return nil }
        return reads
    }

    init?(_ row:Record,now:Date = .now) {
        guard Set(row.keys) == ["version","enabled","grantId","origin","routes","expiresAt","remainingReads"],
              Self.integer(row["version"]) == 1, Self.allowance(row) != nil,
              let on = row["enabled"] as? NSNumber, CFGetTypeID(on) == CFBooleanGetTypeID(), on.boolValue,
              let grantId = row["grantId"] as? String, UUID(uuidString:grantId)?.uuidString.lowercased() == grantId,
              let origin = row["origin"] as? String, origin.hasPrefix("https://"),
              origin.utf8.count <= 261, origin.utf8.allSatisfy({ $0 < 128 }),
              let routes = row["routes"] as? [String], (1...32).contains(routes.count),
              Set(routes).count == routes.count, routes.allSatisfy({
                  $0.utf8.count <= 490 && $0.utf8.count + origin.utf8.count <= 512 &&
                      GuidePageAddress.simplePath($0) && GuideJourneyPage.safe($0)
              }),
              let expiresAt = Self.integer(row["expiresAt"]),
              Double(expiresAt) > now.timeIntervalSince1970*1000,
              Double(expiresAt) <= now.timeIntervalSince1970*1000 + 300_000 else { return nil }
        let host = String(origin.dropFirst(8))
        let labels = host.split(separator:".",omittingEmptySubsequences:false)
        guard labels.count >= 2, labels.allSatisfy({ label in
            (1...63).contains(label.utf8.count) && label.first != "-" && label.last != "-" && !label.hasPrefix("xn--") &&
                label.utf8.allSatisfy({ (97...122).contains($0) || (48...57).contains($0) || $0 == 45 })
        }), let suffix = labels.last, suffix.count >= 2, suffix.utf8.allSatisfy({ (97...122).contains($0) }),
           !["localhost","local","internal","onion","arpa"].contains(String(suffix)),
           let canonical = URL(string:origin,encodingInvalidCharacters:false),
           canonical.absoluteString == origin, canonical.host == host else { return nil }
        self.grantId = grantId
        self.origin = origin
        self.routes = routes
        self.expiresAt = expiresAt
    }

    // The private lesson may be used under a new grant only for the same
    // exact origin and route set. Grants and addresses are never persisted.
    var fingerprintScope:String { (["https.v1",origin] + routes.sorted()).joined(separator:"\u{1e}") }

    func html(_ row:Record,at address:GuideJourneyAddress,now:Date = .now) -> Data? {
        let limit = WebGuideImportedPage.byteLimit
        guard address.policy == self, now < expiry,
              Set(row.keys) == ["version","grantId","origin","path","expiresAt","htmlBase64"],
              Self.integer(row["version"]) == 1, Self.integer(row["expiresAt"]) == expiresAt,
              row.str("grantId") == grantId, row.str("origin") == origin,
              row.str("path").utf8.elementsEqual(address.journeyPath.utf8), routes.contains(address.journeyPath),
              let encoded = row["htmlBase64"] as? String, encoded.utf8.count <= ((limit+2)/3)*4,
              let data = Data(base64Encoded:encoded), (1...limit).contains(data.count),
              data.base64EncodedString() == encoded else { return nil }
        return data
    }
}

// A relay destination cannot be used to construct a GuidePageRead. That
// transport continues to accept only the original numeric loopback type.
struct GuideJourneyAddress:Equatable,Sendable {
    let url:URL
    let local:GuidePageAddress?
    let policy:GuideJourneyPolicy?

    init(_ address:GuidePageAddress) {
        url = address.url
        local = address
        policy = nil
    }

    init?(policy:GuideJourneyPolicy,path:String) {
        guard path.utf8.allSatisfy({ $0 < 128 }), policy.routes.contains(path),
              let url = URL(string:policy.origin+path,encodingInvalidCharacters:false),
              url.absoluteString == policy.origin+path else { return nil }
        self.url = url
        local = nil
        self.policy = policy
    }

    var journeyOrigin:String { policy?.origin ?? "http://127.0.0.1:" + String(url.port ?? 0) }
    var journeyPath:String { String(url.absoluteString.dropFirst(journeyOrigin.count)) }

    func destination(_ href:String) -> Self? {
        guard href.utf8.allSatisfy({ $0 < 128 }) else { return nil }
        let absolute:String
        if href.hasPrefix("/") {
            absolute = journeyOrigin + href
        } else if href.hasPrefix(journeyOrigin+"/") {
            absolute = href
        } else {
            guard let slash = url.absoluteString.lastIndex(of:"/"), !href.isEmpty, !href.contains(":") else { return nil }
            absolute = String(url.absoluteString[...slash]) + href
        }
        if let policy {
            guard absolute.hasPrefix(policy.origin+"/") else { return nil }
            return Self(policy:policy,path:String(absolute.dropFirst(policy.origin.count)))
        }
        guard let address = GuidePageAddress(absolute), address.journeyOrigin == journeyOrigin,
              GuideJourneyPage.safe(address.journeyPath) else { return nil }
        return Self(address)
    }
}
