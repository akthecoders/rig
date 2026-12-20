import Foundation
@preconcurrency import Network

/// Serves only the three synthetic pages, for the lifetime of an explicit
/// attachment. The browser supplies a fresh, single-use ticket on each GET.
@MainActor final class LocalGuideSite {
    private var listener: NWListener?
    private var clients: [UUID: NWConnection] = [:]
    private var deadlines: [UUID: Task<Void, Never>] = [:]
    private(set) var origin: URL?
    var page: ((WebGuideRoute, String) -> Data?)?

    func start(ready: @escaping @MainActor () -> Void, failed: @escaping @MainActor () -> Void) throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let server = try NWListener(using: parameters)
        listener = server
        server.stateUpdateHandler = { [weak self, weak server] state in
            Task { @MainActor in
                guard let self, let server, self.listener === server else { return }
                switch state {
                case .ready:
                    guard let port = server.port,
                          let origin = URL(string: "http://127.0.0.1:\(port.rawValue)") else { failed(); return }
                    self.origin = origin
                    ready()
                case .failed: failed()
                default: break
                }
            }
        }
        server.newConnectionHandler = { [weak self, weak server] connection in
            Task { @MainActor in
                guard let self, let server, self.listener === server, self.origin != nil,
                      self.clients.count < 8 else { connection.cancel(); return }
                let id = UUID()
                self.clients[id] = connection
                self.deadlines[id] = Task { [weak self] in
                    do { try await Task.sleep(for:.seconds(3)) } catch { return }
                    self?.close(id)
                }
                connection.start(queue:.main)
                self.receive(id, prefix:Data())
            }
        }
        server.start(queue:.main)
    }

    func stop() {
        page = nil
        origin = nil
        listener?.newConnectionHandler = nil
        listener?.stateUpdateHandler = nil
        listener?.cancel()
        listener = nil
        for id in Array(clients.keys) { close(id) }
    }

    private func close(_ id: UUID) {
        deadlines.removeValue(forKey:id)?.cancel()
        clients.removeValue(forKey:id)?.cancel()
    }

    private func receive(_ id: UUID, prefix: Data) {
        guard let client = clients[id] else { return }
        client.receive(minimumIncompleteLength:1, maximumLength:8192-prefix.count) { [weak self] bytes, _, complete, error in
            Task { @MainActor in
                guard let self, let client = self.clients[id] else { return }
                guard error == nil, let bytes, !bytes.isEmpty else { self.close(id); return }
                let data = prefix + bytes
                guard let boundary = data.range(of:Data([13,10,13,10])) else {
                    if complete || data.count >= 8192 { self.close(id) }
                    else { self.receive(id, prefix:data) }
                    return
                }
                let result = boundary.upperBound == data.endIndex ? self.respond(to:Data(data[..<boundary.lowerBound])) : nil
                let body = result ?? Data()
                let headers = [
                    result == nil ? "HTTP/1.1 404 Not Found" : "HTTP/1.1 200 OK",
                    "Content-Type: text/html; charset=utf-8", "Content-Length: \(body.count)", "Cache-Control: no-store",
                    "Connection: close", "Referrer-Policy: no-referrer", "X-Content-Type-Options: nosniff",
                    "Content-Security-Policy: \(WebGuideFixture.contentPolicy); frame-ancestors 'none'",
                    "", ""
                ].joined(separator:"\r\n")
                client.send(content:Data(headers.utf8) + body, completion:.contentProcessed { [weak self] _ in
                    Task { @MainActor in self?.close(id) }
                })
            }
        }
    }

    private func respond(to data: Data) -> Data? {
        guard let origin, let port = origin.port, let request = String(data:data,encoding:.ascii) else { return nil }
        let lines = request.components(separatedBy:"\r\n")
        guard let first = lines.first, let route = WebGuideRoute.allCases.first(where: { first == "GET /\($0.rawValue) HTTP/1.1" }) else { return nil }
        var host:String?, ticket:String?
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of:":"), line.first != " ", line.first != "\t" else { return nil }
            let value = String(line[line.index(after:colon)...]).trimmingCharacters(in:.whitespaces)
            switch line[..<colon].lowercased() {
            case "host": guard host == nil else { return nil }; host = value
            case "x-rig-navigation": guard ticket == nil else { return nil }; ticket = value
            case "content-length": guard value == "0" else { return nil }
            case "transfer-encoding", "authorization", "proxy-authorization", "cookie", "origin", "referer": return nil
            default: continue
            }
        }
        guard host == "127.0.0.1:\(port)", let ticket else { return nil }
        return page?(route,ticket)
    }
}
