import Foundation

// The address is supplied by the operator, never taken from an HTML document.
// Validate the original bytes before allowing Foundation to interpret a URL.
struct GuidePageAddress: Equatable, Sendable {
    let url: URL

    init?(_ text: String) {
        let prefix = "http://127.0.0.1:"
        guard text.utf8.count <= 512, text.utf8.allSatisfy({ (33...126).contains($0) }),
              text.hasPrefix(prefix) else { return nil }
        let remainder = text.dropFirst(prefix.count)
        guard let slash = remainder.firstIndex(of:"/"), let port = Int(remainder[..<slash]),
              (1024...65535).contains(port), remainder[..<slash] == String(port) else { return nil }
        guard Self.simplePath(String(remainder[slash...])),
              let parsed = URL(string:text,encodingInvalidCharacters:false),
              parsed.absoluteString == text, parsed.scheme == "http", parsed.host == "127.0.0.1",
              parsed.port == port, parsed.user == nil, parsed.password == nil,
              parsed.query == nil, parsed.fragment == nil else { return nil }
        url = parsed
    }

    static func simplePath(_ input:String) -> Bool {
        guard input.hasPrefix("/") else { return false }
        var path = input.dropFirst()
        if !path.isEmpty {
            guard path.first != "/", !path.contains("//") else { return false }
            if path.last == "/" { path.removeLast() }
            for segment in path.split(separator:"/",omittingEmptySubsequences:false) {
                guard (1...80).contains(segment.count), segment.first != ".", segment.last != ".",
                      !segment.contains(".."), segment.utf8.allSatisfy({
                          (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) ||
                              $0 == 45 || $0 == 46 || $0 == 95
                      }) else { return false }
            }
        }
        return true
    }

    var request: URLRequest {
        var request = URLRequest(url:url,cachePolicy:.reloadIgnoringLocalCacheData,timeoutInterval:5)
        request.httpMethod = "GET"
        request.httpShouldHandleCookies = false
        request.setValue("text/html",forHTTPHeaderField:"Accept")
        request.setValue("identity",forHTTPHeaderField:"Accept-Encoding")
        request.setValue("*",forHTTPHeaderField:"Accept-Language")
        request.setValue("no-store",forHTTPHeaderField:"Cache-Control")
        request.setValue("LocalPageReview/1",forHTTPHeaderField:"User-Agent")
        return request
    }

    static var configuration: URLSessionConfiguration {
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.connectionProxyDictionary = [
            "HTTPEnable":false, "HTTPSEnable":false, "SOCKSEnable":false,
            "ProxyAutoConfigEnable":false, "ProxyAutoDiscoveryEnable":false,
            "ExceptionsList":["127.0.0.1"]
        ]
        config.waitsForConnectivity = false
        config.isDiscretionary = false
        config.timeoutIntervalForRequest = 5
        config.timeoutIntervalForResource = 8
        return config
    }
}

// Check the bound both before accepting the response and on every chunk.
// Never parse an oversized or truncated prefix as a successful page.
struct GuidePageReadBuffer {
    private let limit: Int
    private let exact: Bool
    private var data = Data()
    private var rejected = false

    init?(_ response: URLResponse, for address: GuidePageAddress, journey:Bool = false) {
        guard let http = response as? HTTPURLResponse, http.statusCode == 200,
              http.url?.absoluteString == address.url.absoluteString,
              let type = http.value(forHTTPHeaderField:"Content-Type"),
              type.lowercased().range(of:#"^text/html(?:[ \t]*;[ \t]*charset[ \t]*=[ \t]*(?:utf-8|"utf-8"))?[ \t]*\z"#,
                                       options:.regularExpression) != nil,
              (http.value(forHTTPHeaderField:"Content-Encoding") ?? "identity").lowercased() == "identity",
              ["Location","Refresh","Content-Range","Content-Disposition"].allSatisfy({
                  http.value(forHTTPHeaderField:$0) == nil
              }) else { return nil }
        if journey {
            guard http.allHeaderFields.count <= 128 else { return nil }
            var names = Set<String>()
            for field in http.allHeaderFields.keys {
                guard let name = (field as? String)?.lowercased(),
                      name.range(of:#"^[a-z0-9-]+\z"#,options:.regularExpression) != nil,
                      names.insert(name).inserted, !GuideJourneyText.blockedHeaders.contains(name),
                      name.range(of:GuideJourneyText.sessionHeader,options:.regularExpression) == nil else { return nil }
            }
        }
        if let length = http.value(forHTTPHeaderField:"Content-Length") {
            guard http.value(forHTTPHeaderField:"Transfer-Encoding") == nil, let count = Int(length),
                  !journey || length == String(count),
                  length.utf8.allSatisfy({ (48...57).contains($0) }), (1...WebGuideImportedPage.byteLimit).contains(count)
            else { return nil }
            limit = count
            exact = true
        } else {
            // URLSession on Darwin rewrites a decoded chunked stream to
            // Transfer-Encoding: Identity. The connection still has to
            // finish without an error and every delivered byte is bounded.
            if let transfer = http.value(forHTTPHeaderField:"Transfer-Encoding") {
                guard ["identity","chunked"].contains(transfer.lowercased()) else { return nil }
            } else if journey { return nil }
            limit = WebGuideImportedPage.byteLimit
            exact = false
        }
    }

    mutating func append(_ chunk: Data) -> Bool {
        guard !rejected, chunk.count <= limit - data.count else {
            rejected = true
            data = Data()
            return false
        }
        data.append(chunk)
        return true
    }

    var complete: Data? { rejected || data.isEmpty || (exact && data.count != limit) ? nil : data }
}

// A fresh session owns exactly one task. The serial delegate queue delivers
// chunks, while the lock also covers concurrent foreground cancellation.
final class GuidePageRead: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    typealias Completion = @MainActor @Sendable (Data?) -> Void
    private let address: GuidePageAddress
    private let journey: Bool
    private let lock = NSLock()
    private var session: URLSession?
    private var buffer: GuidePageReadBuffer?
    private var completion: Completion?

    @MainActor init(_ address: GuidePageAddress, journey:Bool = false, completion: @escaping Completion) {
        self.address = address
        self.journey = journey
        self.completion = completion
        super.init()
        let session = URLSession(configuration:GuidePageAddress.configuration,delegate:self,delegateQueue:nil)
        self.session = session
        session.dataTask(with:address.request).resume()
    }

    func cancel() {
        let active = lock.withLock {
            completion = nil
            buffer = nil
            defer { session = nil }
            return session
        }
        active?.invalidateAndCancel()
    }

    private func finish(_ succeeded: Bool) {
        let (active, data) = lock.withLock {
            defer { session = nil; buffer = nil }
            return (session,succeeded ? buffer?.complete : nil)
        }
        guard let active else { return }
        active.invalidateAndCancel()
        Task { @MainActor in
            let callback = lock.withLock {
                defer { completion = nil }
                return completion
            }
            callback?(data)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void) {
        let allow = lock.withLock {
            guard session === self.session, buffer == nil,
                  let accepted = GuidePageReadBuffer(response,for:address,journey:journey) else { return false }
            buffer = accepted
            return true
        }
        completionHandler(allow ? .allow : .cancel)
        if !allow { finish(false) }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let accepted = lock.withLock { session === self.session && buffer?.append(data) == true }
        if !accepted { finish(false) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        finish(error == nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
        finish(false)
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        completionHandler(.cancelAuthenticationChallenge,nil)
        finish(false)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        completionHandler(.cancelAuthenticationChallenge,nil)
        finish(false)
    }
}
