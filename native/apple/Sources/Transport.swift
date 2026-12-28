import Foundation

struct Origin: Equatable {
    let url: URL
    var label: String { url.absoluteString.replacingOccurrences(of: "https://", with: "") }

    init(_ value: String) throws {
        let invalid = Issue("请填写账本的 HTTPS 域名，可带端口。不含路径、账号和参数。", .address)
        var raw = value.cleaned.lowercased()
        if raw.hasSuffix("/") { raw.removeLast() }
        if !raw.contains("://") { raw = "https://" + raw }
        guard raw.utf8.count <= 270, let parts = URLComponents(string: raw), let host = parts.host,
              !host.isEmpty, host.utf8.count <= 253, parts.user == nil, parts.password == nil,
              parts.path.isEmpty, parts.query == nil, parts.fragment == nil,
              let scheme = parts.scheme else { throw invalid }
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard labels.allSatisfy({ label in
            (1...63).contains(label.utf8.count) && label.first != "-" && label.last != "-" &&
            label.utf8.allSatisfy { (97...122).contains($0) || (48...57).contains($0) || $0 == 45 }
        }) else { throw invalid }
        // Numeric host spellings can resolve to an address different from the
        // one a person sees. Only accept four canonical decimal octets.
        if let end = labels.last, end.allSatisfy({ $0.isNumber }) ||
            (end.hasPrefix("0x") && end.dropFirst(2).allSatisfy({ $0.isHexDigit })) {
            guard labels.count == 4 && labels.allSatisfy({ component in
                guard let byte = UInt8(component) else { return false }
                return String(byte) == component
            }) else { throw invalid }
        }
        let port = parts.port.map { ":\($0)" } ?? ""
        guard raw == scheme + "://" + host + port, (1...65535).contains(parts.port ?? 443) else { throw invalid }
        var allowed = scheme == "https"
        #if GL_LOCAL_TEST
        if scheme == "http" && host == "127.0.0.1" && parts.port != nil { allowed = true }
        #endif
        guard allowed, let endpoint = URL(string: scheme + "://" + host + (scheme == "https" && parts.port == 443 ? "" : port)) else {
            throw invalid
        }
        url = endpoint
    }
}

enum ServiceFailure: Error, Equatable {
    case status(Int), invalidResponse, responseLimit, connection
    case business(String, Int?)

    var changed: Bool {
        if case .business = self { return true }
        return self == .status(409)
    }

    var refused: Bool {
        if case .business = self { return true }
        guard case let .status(code) = self else { return false }
        return [400, 401, 403, 409, 410, 413, 422, 429].contains(code)
    }
}

extension Error {
    var explanation: Issue {
        if let issue = self as? Issue { return issue }
        switch self as? ServiceFailure {
        case .status(400): return Issue("请检查填写的内容。")
        case .status(401): return Issue("登录已失效，请重新登录。")
        case .status(403): return .denied
        case .status(404): return Issue("未找到这条记录，请先刷新核对。")
        case .business(let code, let amount):
            switch code {
            case "party": return Issue("这张卡或往来方已改名或停用，请重新核对。")
            case "weight": return Issue("扣料卡的结存已变化，请核对实际要扣的重量。")
            case "voided": return Issue("这张单已作废或找不到了，请返回流水核对。")
            case "changed": return Issue("这张单上有新记录，请核对收付和凭证再继续。")
            case "remaining":
                guard let value = amount, value >= 0, Units.safe(value) else { return .changed }
                return Issue(value == 0 ? "这张单已收清，请勿重复收款。" : "这张单还可收 " + Units.yuan(value) + "，请核对金额。")
            case "policy": return Issue("记账方式已变，请重新核对。")
            case "member": return Issue("这名成员的权限已变化，请先核对。")
            case "decided": return Issue("这张单已处理，请查看处理记录。")
            default: return .changed
            }
        case .status(409): return .changed
        case .status(410): return Issue("核对期限已过，请查看原单和经办记录，切勿重复记账。")
        case .status(413): return Issue("本次内容过大，请分批补图。", .images)
        case .status(422): return Issue("未能保存，请核对档案、日期、金额和原单。")
        case .status(429): return Issue("尝试太频繁，请稍候再试。")
        case .invalidResponse: return Issue("没有收到完整的账本数据，请核对账本地址或联系管理员。")
        case .responseLimit: return Issue("这次返回的内容太大，请缩小查询范围后再试。")
        default: return .offline
        }
    }
}

enum ResponseMedia {
    case json, image

    var types: [String] {
        switch self {
        case .json: return ["application/json"]
        case .image: return ["image/png", "image/jpeg", "image/webp"]
        }
    }

    var accept: String { types.joined(separator: ", ") }

    func failure(mime: String?, length: Int64, limit: Int) -> ServiceFailure? {
        guard let mime = mime, types.contains(mime) else { return .invalidResponse }
        guard length <= Int64(limit) else { return .responseLimit }
        if self == .image && length <= 0 { return .invalidResponse }
        return nil
    }
}

struct HTTPContent {
    let mime: String
    let length: Int64
    let body: Data
}

protocol Transport: AnyObject, Sendable {
    func perform(_ request: URLRequest, limit: Int, expecting: ResponseMedia) async throws -> HTTPContent
}

/// Cancellation can race with installing the continuation. Register before starting or cancelling.
private final class RequestHandle: @unchecked Sendable {
    private let lock = NSLock()
    private var task: URLSessionDataTask?
    private var cancelled = false

    func start(_ current: URLSessionDataTask) {
        lock.lock()
        task = current
        let cancelNow = cancelled
        lock.unlock()
        if cancelNow { current.cancel() } else { current.resume() }
    }

    func cancel() {
        lock.lock()
        cancelled = true
        let current = task
        lock.unlock()
        current?.cancel()
    }
}

private final class ResponseSink: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    #if GL_LOCAL_TEST
    let localServer: LoopbackAuthority?
    init(localServer: LoopbackAuthority? = nil) { self.localServer = localServer }
    #endif

    private final class Request {
        let limit: Int
        let expecting: ResponseMedia
        let completion: CheckedContinuation<HTTPContent, Error>
        var body = Data()
        var failure: ServiceFailure?
        var mime: String?
        var length: Int64 = -1

        init(limit: Int, expecting: ResponseMedia, completion: CheckedContinuation<HTTPContent, Error>) {
            self.limit = limit
            self.expecting = expecting
            self.completion = completion
        }
    }

    // URLSession invokes the response callbacks serially. The lock is only for task registration.
    private let lock = NSLock()
    private var tasks: [Int: Request] = [:]

    func register(_ task: URLSessionTask, limit: Int, expecting: ResponseMedia,
                  completion: CheckedContinuation<HTTPContent, Error>) {
        lock.lock()
        tasks[task.taskIdentifier] = Request(limit: limit, expecting: expecting, completion: completion)
        lock.unlock()
    }

    private func request(for task: URLSessionTask, finishing: Bool = false) -> Request? {
        lock.lock()
        defer { lock.unlock() }
        return finishing ? tasks.removeValue(forKey: task.taskIdentifier) : tasks[task.taskIdentifier]
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        respond(to: challenge, completionHandler)
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        respond(to: challenge, completionHandler)
    }

    private func respond(to challenge: URLAuthenticationChallenge,
                         _ completionHandler: (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        #if GL_LOCAL_TEST
        if let localServer = localServer {
            if let credential = localServer.credential(for: challenge.protectionSpace) {
                completionHandler(.useCredential, credential)
            } else { completionHandler(.cancelAuthenticationChallenge, nil) }
            return
        }
        #endif
        let serverTrust = challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust
        completionHandler(serverTrust ? .performDefaultHandling : .cancelAuthenticationChallenge, nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask,
                    didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let part = request(for: dataTask), let response = response as? HTTPURLResponse else {
            completionHandler(.cancel)
            return
        }
        part.mime = response.mimeType
        part.length = response.expectedContentLength
        if response.statusCode != 200 { part.failure = .status(response.statusCode) }
        else { part.failure = part.expecting.failure(mime: part.mime, length: part.length, limit: part.limit) }
        let explanation = response.statusCode == 409 && part.mime == "application/json" && part.length <= 512
        completionHandler(part.failure == nil || explanation ? .allow : .cancel)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let part = request(for: dataTask) else { return }
        if part.failure == .status(409) {
            guard data.count <= 512 - part.body.count else { dataTask.cancel(); return }
            part.body.append(data)
            return
        }
        guard part.failure == nil else { return }
        guard data.count <= part.limit - part.body.count else {
            part.failure = .responseLimit
            dataTask.cancel()
            return
        }
        part.body.append(data)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let part = request(for: task, finishing: true) else { return }
        struct Reason: Decodable { let issue: String; let remaining: Int? }
        if part.failure == .status(409), error == nil,
           let reason = try? JSONDecoder().decode(Reason.self, from: part.body) {
            part.completion.resume(throwing: ServiceFailure.business(reason.issue, reason.remaining))
        } else if let failure = part.failure { part.completion.resume(throwing: failure) }
        else if let error = error as? URLError, error.code == .cancelled {
            part.completion.resume(throwing: CancellationError())
        } else if error == nil, let mime = part.mime {
            part.completion.resume(returning: HTTPContent(mime: mime, length: part.length, body: part.body))
        } else {
            part.completion.resume(throwing: ServiceFailure.connection)
        }
    }
}

final class HTTPTransport: Transport {
    private let sink: ResponseSink
    private let session: URLSession

    convenience init() { self.init(sink: ResponseSink()) }

    #if GL_LOCAL_TEST
    convenience init(localServer: LoopbackAuthority) { self.init(sink: ResponseSink(localServer: localServer)) }
    #endif

    private init(sink: ResponseSink) {
        let config = URLSessionConfiguration.ephemeral
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.timeoutIntervalForResource = 60
        config.httpMaximumConnectionsPerHost = 4
        self.sink = sink
        self.session = URLSession(configuration: config, delegate: sink, delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    func perform(_ request: URLRequest, limit: Int, expecting: ResponseMedia) async throws -> HTTPContent {
        let handle = RequestHandle()
        return try await withTaskCancellationHandler(operation: {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { completion in
                let task = session.dataTask(with: request)
                sink.register(task, limit: limit, expecting: expecting, completion: completion)
                handle.start(task)
            }
        }, onCancel: { handle.cancel() })
    }
}
