import Foundation
import Darwin

struct TeamOnboardingFormatError: Error {}

struct TeamIntakeReference: Decodable, Hashable {
    let version: Int
    let sourceId, eventId: String

    var valid: Bool {
        version == 1 && [sourceId, eventId].allSatisfy { UUID(uuidString: $0)?.uuidString.lowercased() == $0 }
    }
    var label: String { "Event \(eventId) · Source \(sourceId)" }
}

extension Bridge {
    private enum PrivateRoute: String {
        case metric = "lab.transientMetric"
        case resolutions = "team.resolutions"
        case detail = "team.resolutionDetail"
        case confirm = "team.resolve"
        case resume = "session.resume"
        case directory = "team.directory"
        case teamBoard = "team.list"
        case assign = "team.assign"
        case handoff = "team.handoff"
        case propose = "team.propose"
        case promote = "team.promote"
        case withdraw = "team.withdraw"
        case pattern = "team.pattern"
        case researchOpen = "research.open"
        case researchAsk = "research.ask"
        case researchStop = "research.stop"
        case researchStage = "research.stage"

        var path: String {
            switch self {
            case .resume, .assign, .handoff, .propose, .promote, .withdraw, .pattern,
                 .researchOpen, .researchAsk, .researchStop: "/v2/rpc"
            case .confirm: "/v2/resolution"
            default: "/v2/view"
            }
        }
        var timeoutMs: Int { self == .metric ? 1200 : 5000 }
        var responseLimit: Int {
            switch self {
            case .resume, .directory, .teamBoard: 1_048_576
            case .researchOpen, .researchAsk, .researchStage: 262_144
            default: 8192
            }
        }

        var inputLimit: Int { self == .propose ? 32_768 : 4096 }
    }

    /// Keep short-lived values off the terminal, subprocess streams, URL
    /// caches and application logs.
    static func transient(_ input: Data) async throws -> Data {
        try await read(.metric, input)
    }

    static func resolutions(_ input: Data) async throws -> Data {
        try await read(.resolutions, input)
    }

    static func resolutionDetail(_ input: Data) async throws -> Data {
        try await read(.detail, input)
    }

    static func managedDirectory(context: String) async throws -> Data {
        try await managedTeamRequest(.directory, context: context)
    }

    static func managedBoard(context: String, project: String, briefTaskId: String? = nil) async throws -> Data {
        try await managedTeamRequest(.teamBoard, context: context, project: project,
                                     fields: briefTaskId.map { ["briefTaskId":$0] } ?? [:])
    }

    // The private seed has no project filter. Only the local daemon's
    // managed view route receives the selected shared project identifier.
    static func managedResearch(context:String, project:String, turn:ManagedResearchTurn?,
                                action:ManagedResearchAction) async throws -> Data {
        var fields:[String:String] = [:]
        if let turn { fields["turnId"] = turn.id }
        switch action {
        case .ask(let question):
            fields["question"] = question
            if turn == nil || turn?.scope == .personal {
                return try await managedTeamRequest(turn == nil ? .researchOpen : .researchAsk,
                                                    context:context,fields:fields)
            }
            fields["action"] = "ask"
        case .widen(let dataset):
            guard let target = turn?.scope.next, (target == .connected) == (dataset != nil) else { throw BridgeError.failed }
            fields["action"] = "widen"
            fields["scope"] = target.rawValue
            fields["dataset"] = dataset?.rawValue
        case .check:
            guard turn != nil else { throw BridgeError.failed }
            fields["action"] = "check"
        case .stop:
            guard let turn else { throw BridgeError.failed }
            if turn.scope == .personal {
                return try await managedTeamRequest(.researchStop,context:context,fields:fields)
            }
            fields["action"] = "stop"
        }
        return try await managedTeamRequest(.researchStage,context:context,project:project,fields:fields)
    }

    static func managedTeamChange(_ operation: String, context: String, project: String, fields: [String:String],
                                  intakeRef: TeamIntakeReference? = nil, audience:TeamKnowledgeAudience? = nil) async throws -> Data {
        guard let route = PrivateRoute(rawValue: operation), [.assign, .handoff, .propose, .promote, .withdraw, .pattern].contains(route) else {
            throw BridgeError.failed
        }
        if let intakeRef {
            guard intakeRef.valid, route == .handoff || route == .assign && fields["kind"] == "oncall" else {
                throw BridgeError.failed
            }
        }
        return try await managedTeamRequest(route, context: context, project: project, fields: fields,
                                            intakeRef: intakeRef, audience:audience)
    }

    private static func managedTeamRequest(_ route: PrivateRoute, context: String, project: String? = nil,
                                           fields: [String:String] = [:], intakeRef: TeamIntakeReference? = nil,
                                           audience:TeamKnowledgeAudience? = nil) async throws -> Data {
        var input: Record = fields
        if let audience {
            guard audience.valid, route == .propose || route == .promote else { throw BridgeError.failed }
            input[route == .promote ? "audienceReview" : "audience"] = audience.fields
        }
        if let intakeRef {
            input["intakeRef"] = ["version": intakeRef.version, "sourceId": intakeRef.sourceId, "eventId": intakeRef.eventId] as Record
        }
        input["contextId"] = context
        var query: Record = ["operation": route.rawValue, "input": input]
        if let project { query["projectId"] = project }
        return try await read(route, JSONSerialization.data(withJSONObject: query))
    }

    // A single attempt with a short-lived opaque decision. No raw proof,
    // chosen outcome, free text or target can be supplied by this client.
    static func confirmResolution(_ input: Data) async throws {
        let data = try await read(.confirm, input)
        struct Confirmation: Decodable {
            struct Result: Decodable { let resolved: Bool }
            let result: Result
        }
        guard try JSONDecoder().decode(Confirmation.self,from:data).result.resolved else { throw BridgeError.failed }
    }

    /// Only read an existing session here. Session creation and all other
    /// local mutations use the CLI’s unresolved-request and receipt checks.
    static func resume(_ input: Data) async throws -> Data {
        try await read(.resume, input)
    }

    private static func read(_ route: PrivateRoute, _ input: Data) async throws -> Data {
        try Task.checkCancellation()
        guard input.count <= route.inputLimit,
              var query = try JSONSerialization.jsonObject(with: input) as? Record,
              query.str("operation") == route.rawValue else { throw BridgeError.failed }
        let id = UUID().uuidString.lowercased()
        query["requestId"] = id
        query["version"] = 2
        let body = try JSONSerialization.data(withJSONObject: query)
        let env = clientEnvironment
        guard let home = env["HARNESS_HOME"] ?? env["HOME"].map({ $0 + "/.local-ai-harness" }),
              home.hasPrefix("/") else { throw BridgeError.setup }
        let io = Task.detached(priority: .userInitiated) {
            try readSocket(home: home, body: body, route: route)
        }
        let (status, data) = try await withTaskCancellationHandler {
            try await io.value
        } onCancel: {
            io.cancel()
        }
        // A cancelled search can already have consumed its previous turn.
        // Only its replacement ID may be needed for best-effort cleanup.
        let research = route == .researchOpen || route == .researchAsk || route == .researchStage
        if !research { try Task.checkCancellation() }
        guard let reply = try JSONSerialization.jsonObject(with: data) as? Record,
              reply.int("version") == 2, reply.str("requestId") == id,
              let ok = reply["ok"] as? NSNumber, CFGetTypeID(ok) == CFBooleanGetTypeID(),
              ok.boolValue == (status == 200) else { throw BridgeError.failed }
        if ok.boolValue {
            guard let result = reply["result"] as? Record, reply["error"] == nil,
                  (result["managedView"] != nil) == (route.path == "/v2/view") else { throw BridgeError.failed }
            if research, Task.isCancelled {
                let prior = query.obj("input")
                let next = result.str("turnId")
                if next != prior.str("turnId"), teamUUID(next),
                   let scope = route == .researchStage ? ManagedResearchScope(rawValue:result.str("scope")) : .personal {
                    let context = prior.str("contextId"), project = query.str("projectId")
                    let turn = ManagedResearchTurn(id:next,scope:scope)
                    Task { _ = try? await managedResearch(context:context,project:project,turn:turn,action:.stop) }
                }
                throw CancellationError()
            }
        } else {
            let error = reply.obj("error")
            if (route == .propose || route == .promote), status == 409, reply["result"] == nil,
               query.obj("input")[route == .promote ? "audienceReview" : "audience"] is Record,
               error.str("code") == "ONBOARDING_FORMAT" { throw TeamOnboardingFormatError() }
            guard route == .resume, (400...599).contains(status), reply["result"] == nil,
                  !error.str("code").isEmpty, !error.str("message").isEmpty else { throw BridgeError.failed }
        }
        return data
    }

    private static func readSocket(home: String, body: Data, route: PrivateRoute) throws -> (Int, Data) {
        let path = home + "/local.sock"
        var directory = stat(), file = stat(), addr = sockaddr_un()
        guard lstat(home, &directory) == 0, directory.st_uid == getuid(),
              directory.st_mode & S_IFMT == S_IFDIR, directory.st_mode & 0o077 == 0,
              lstat(path, &file) == 0, file.st_uid == getuid(),
              file.st_mode & S_IFMT == S_IFSOCK, file.st_mode & 0o777 == 0o600,
              path.utf8CString.count <= MemoryLayout.size(ofValue: addr.sun_path) else { throw BridgeError.failed }
        addr.sun_family = sa_family_t(AF_UNIX)
        addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: path.utf8) }
        let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw BridgeError.failed }
        defer { Darwin.close(fd) }
        let deadline = ContinuousClock.now + .milliseconds(route.timeoutMs)
        var on: Int32 = 1, timeout = timeval(tv_sec: route.timeoutMs / 1000, tv_usec: Int32(route.timeoutMs % 1000 * 1000))
        let size = socklen_t(MemoryLayout<timeval>.size)
        guard setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &on, 4) == 0,
              setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, size) == 0,
              setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, size) == 0 else { throw BridgeError.failed }
        let length = socklen_t(addr.sun_len)
        let status = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, length) }
        }
        var uid: uid_t = 0, gid: gid_t = 0
        guard status == 0, getpeereid(fd, &uid, &gid) == 0, uid == getuid() else { throw BridgeError.failed }

        let headers = "POST \(route.path) HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: \(body.count)\r\n\r\n"
        let bytes = Data(headers.utf8) + body
        try Task.checkCancellation()
        try bytes.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { throw BridgeError.failed }
            var offset = 0
            while offset < raw.count {
                let n = Darwin.write(fd, base.advanced(by: offset), raw.count - offset)
                guard n > 0 else { throw BridgeError.failed }
                offset += n
            }
        }
        var response = Data(), buffer = [UInt8](repeating: 0, count: 2048)
        let maximum = route.responseLimit + (route.responseLimit > 8192 ? 8192 : 0)
        while true {
            let remaining = ContinuousClock.now.duration(to: deadline).components
            let ms = Int32(remaining.seconds * 1000 + remaining.attoseconds / 1_000_000_000_000_000)
            var waiter = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
            guard ms > 0, Darwin.poll(&waiter, 1, ms) > 0 else { throw BridgeError.failed }
            let n = buffer.withUnsafeMutableBytes { Darwin.read(fd, $0.baseAddress, $0.count) }
            guard n >= 0, response.count + n <= maximum else { throw BridgeError.failed }
            if n == 0 { break }
            response.append(contentsOf: buffer.prefix(n))
        }
        guard let boundary = response.range(of: Data("\r\n\r\n".utf8)),
              boundary.upperBound <= 8192,
              let head = String(data: response[..<boundary.lowerBound], encoding: .ascii),
              head.hasPrefix("HTTP/1.1 "), let status = Int(head.dropFirst(9).prefix(3)),
              head.hasPrefix("HTTP/1.1 \(status) ") else { throw BridgeError.failed }
        let content = response[boundary.upperBound...]
        let fields = head.lowercased().components(separatedBy: "\r\n")
        guard content.count <= route.responseLimit, fields.contains("content-type: application/json"),
              route.path == "/v2/rpc" || fields.contains("cache-control: no-store"),
              !fields.contains(where: { $0.hasPrefix("transfer-encoding:") }),
              fields.filter({ $0.hasPrefix("content-length:") }) == ["content-length: \(content.count)"] else { throw BridgeError.failed }
        return (status, Data(content))
    }
}
