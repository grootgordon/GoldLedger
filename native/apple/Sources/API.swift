import Foundation

/// All endpoints are rooted at the validated origin. Responses are bounded during download.
struct LedgerAPI {
    private let transport: Transport
    let origin: Origin
    let credential: Credential

    init(_ credential: Credential, transport: Transport) throws {
        self.transport = transport
        self.credential = try credential.validated()
        self.origin = try Origin(credential.origin)
    }

    private static func fetch(_ path: String, origin: Origin, transport: Transport,
                              token: String?, body: Data?, limit: Int, media: ResponseMedia,
                              knownRevision: Int? = nil, work: String? = nil) async throws -> HTTPContent {
        let endpoint = origin.url.appendingPathComponent("api").appendingPathComponent(path)
        var request = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData)
        request.timeoutInterval = path == "ledger" || path.hasPrefix("originals/") ? 45 : 12
        request.httpMethod = body == nil ? "GET" : "POST"
        request.httpBody = body
        request.setValue(media.accept, forHTTPHeaderField: "Accept")
        if media == .image { request.setValue("identity", forHTTPHeaderField: "Accept-Encoding") }
        if body != nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        if let token = token { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
        if path == "revision", let version = knownRevision {
            request.setValue(String(version), forHTTPHeaderField: "GoldLedger-Revision")
            if let work = work { request.setValue(work, forHTTPHeaderField: "GoldLedger-Work") }
        }
        if path == "ledger" && body != nil {
            request.setValue("summary", forHTTPHeaderField: "GoldLedger-Return")
        }
        let reply = try await transport.perform(request, limit: limit, expecting: media)
        if let failure = media.failure(mime: reply.mime, length: reply.length, limit: limit) { throw failure }
        guard reply.body.count <= limit else { throw ServiceFailure.responseLimit }
        return reply
    }

    private static func request<Result: Decodable>(_ path: String, origin: Origin, transport: Transport,
                                                    token: String? = nil, body: Data? = nil, limit: Int) async throws -> Result {
        let reply = try await fetch(path, origin: origin, transport: transport, token: token,
                                    body: body, limit: limit, media: .json)
        do { return try JSONDecoder().decode(Result.self, from: reply.body) }
        catch { throw ServiceFailure.invalidResponse }
    }

    private func call<Result: Decodable>(_ path: String, body: Data? = nil, limit: Int = 4_096) async throws -> Result {
        try await Self.request(path, origin: origin, transport: transport,
                               token: credential.token, body: body, limit: limit)
    }

    private func change<Input: Encodable>(_ path: String, _ input: Input) async throws {
        let result: ChangeReply = try await call(path, body: JSONEncoder().encode(input))
        guard result.ok else { throw ServiceFailure.invalidResponse }
    }

    static func login(_ input: LoginInput, transport: Transport) async throws -> LedgerAPI {
        let (origin, fields) = try input.request()
        let joining = input.mode == .join
        do {
            let answer: LoginReply = try await request(joining ? "join" : "login", origin: origin,
                                                      transport: transport, body: JSONEncoder().encode(fields), limit: 4_096)
            guard answer.token.isHex(count: 64) else { throw ServiceFailure.invalidResponse }
            return try LedgerAPI(Credential(origin: origin.url.absoluteString, token: answer.token), transport: transport)
        } catch ServiceFailure.status(401) {
            throw joining
                ? Issue("加入码无效或已过期，请核对账本地址和数字，或请管理人重新授权。", .code)
                : Issue("账号或密码不正确，或账号已停用。请核对地址后再试。", .password)
        } catch ServiceFailure.status(404) {
            throw Issue("没有找到此登录方式，请核对账本地址或联系管理员。", .address)
        } catch ServiceFailure.connection where joining {
            throw Issue("未能确认加入结果，请先请管理人核对已登录设备。")
        }
    }

    func logout() async throws {
        try await change("logout", [String: String]())
    }

    func summary(minimum: Int = 0, expected: Ledger? = nil) async throws -> Ledger {
        let reply: Ledger = try await call("ledger/summary", limit: 16 * 1_024 * 1_024)
        return try reply.checked(minimum: minimum, expected: expected)
    }

    func revision() async throws -> Int {
        let reply: HeadReply = try await call("revision")
        guard (0...Int(Int32.max)).contains(reply.revision) else { throw ServiceFailure.invalidResponse }
        return reply.revision
    }

    func changes(since version: Int, work: String? = nil, expected: Ledger? = nil) async throws -> (revision: Int, page: Ledger?) {
        let reply = try await Self.fetch("revision", origin: origin, transport: transport,
                                         token: credential.token, body: nil, limit: 16 * 1_024 * 1_024,
                                         media: .json, knownRevision: version, work: work)
        guard (0...Int(Int32.max)).contains(version),
              let head = try? JSONDecoder().decode(HeadReply.self, from: reply.body),
              (version...Int(Int32.max)).contains(head.revision) else { throw ServiceFailure.invalidResponse }
        if (head.revision == version && work == nil) || head.entries == nil { return (head.revision, nil) }
        guard let page = try? JSONDecoder().decode(Ledger.self, from: reply.body) else {
            throw ServiceFailure.invalidResponse
        }
        return (head.revision, try page.checked(minimum: head.revision, expected: expected))
    }

    func page(_ book: Ledger, before: Int?, search: Search = Search(), limit: Int = 50) async throws -> Page {
        let end = before ?? book.entries
        guard (1...100).contains(limit), (0...book.entries).contains(end),
              (search.q?.utf16.count ?? 0) <= 64 else {
            throw Issue("请检查筛选条件，关键词最多填写 64 个字。")
        }
        if end == 0 { return Page(revision: book.revision, before: 0, rows: [], entries: book.entries) }
        let response: Page
        if search.filtered {
            let body = SearchRequest(revision: book.revision, before: before, limit: limit, search: search)
            response = try await call("search", body: JSONEncoder().encode(body), limit: 16 * 1_024 * 1_024)
        } else {
            response = try await call("ledger/page/\(book.revision)/\(end)/\(limit)", limit: 16 * 1_024 * 1_024)
        }
        return try response.checked(in: book, before: end, limit: limit, filtered: search.filtered)
    }

    func entry(_ index: Int, in book: Ledger) async throws -> Entry {
        guard (0..<book.entries).contains(index) else { throw Issue.changed }
        if let cached = book.rows.first(where: { $0.i == index }) { return cached }
        let reply: EntryReply = try await call("ledger/entry/\(book.revision)/\(index)", limit: 8 * 1_024 * 1_024)
        guard reply.revision == book.revision, reply.row.i == index else { throw Issue.malformed }
        try reply.row.validate(in: book.directory)
        return reply.row
    }

    func original(_ image: Evidence) async throws -> Data {
        guard image.valid else { throw Issue.malformed }
        let path = "originals/" + image.asset
        // Original char counts include the data URI prefix and base64 padding.
        let limit = min(Photo.maxBytes, max(0, image.chars - "data:image/png;base64,".count) / 4 * 3)
        guard limit > 0 else { throw Issue.malformed }
        do {
            let result = try await Self.fetch(path + "/bytes", origin: origin, transport: transport,
                                              token: credential.token, body: nil, limit: limit, media: .image)
            guard result.length == Int64(result.body.count) else { throw Issue.malformed }
            return try Photo.verifiedOriginal(result.body, mime: result.mime, chars: image.chars)
        } catch ServiceFailure.status(404) {
            // Only older service versions without the binary route need the data URI.
            try Task.checkCancellation()
        }
        let response: OriginalReply = try await call(path, limit: 14_000_256)
        let bytes = response.bytes
        guard bytes.utf8.count == image.chars,
              let mime = ResponseMedia.image.types.first(where: { bytes.hasPrefix("data:" + $0 + ";base64,") }),
              let data = Data(base64Encoded: String(bytes.dropFirst(("data:" + mime + ";base64,").count))),
              data.count <= limit else { throw Issue("凭证内容不完整，请重新读取原图。") }
        return try Photo.verifiedOriginal(data, mime: mime, chars: image.chars)
    }

    func submit(_ operation: PendingWrite, book: Ledger) async throws -> Commit {
        guard let body = operation.body, operation.marker.valid else { throw Issue.malformed }
        let reply: Commit = try await call("ledger", body: body, limit: 16 * 1_024 * 1_024)
        return try reply.checked(for: operation, book: book)
    }

    func receipt(_ operation: PendingWrite, book: Ledger) async throws -> Commit {
        guard operation.marker.valid else { throw Issue.malformed }
        let reply: Commit = try await call("operations/" + operation.marker.id, limit: 16 * 1_024 * 1_024)
        return try reply.checked(for: operation, book: book)
    }

    /// Atomically resolve a missing receipt. A nil result requires the server to have
    /// permanently closed the operation ID, even if the first request later arrives.
    func stop(_ operation: PendingWrite, book: Ledger) async throws -> Commit? {
        guard operation.marker.valid else { throw Issue.malformed }
        let body = try JSONEncoder().encode(["revision": operation.marker.revision])
        let reply: StopReply = try await call("operations/" + operation.marker.id + "/resolve",
                                              body: body, limit: 16 * 1_024 * 1_024)
        switch (reply.state, reply.result) {
        case ("confirmed", .some(let result)): return try result.checked(for: operation, book: book)
        case ("cancelled", nil): return nil
        default: throw ServiceFailure.invalidResponse
        }
    }

    func devices() async throws -> [Device] {
        let reply: DeviceReply = try await call("devices", limit: 2 * 1_024 * 1_024)
        guard Set(reply.devices.map(\.id)).count == reply.devices.count,
              reply.devices.filter(\.current).count == 1 else { throw Issue.malformed }
        return reply.devices
    }

    func report(_ period: Period) async throws -> Report {
        let reply: Report = try await call("report", body: JSONEncoder().encode(period), limit: 16_384)
        return try reply.checked(period)
    }

    func exportPage(_ period: Period) async throws -> ExportPage {
        try await call("export", body: JSONEncoder().encode(period), limit: 16 * 1_024 * 1_024)
    }

    func revoke(_ device: Device) async throws {
        guard !device.current else { throw Issue("请在「我的」中退出本机。") }
        try await change("devices/revoke", ["id": device.id])
    }

    func worklist(history: Bool = false, before: Int = 0) async throws -> WorkList {
        guard before >= 0 else { throw Issue.malformed }
        let path = "workflow/" + (history ? "history/" : "open/") + String(before)
        let result: WorkList = try await call(path, limit: 4 * 1_024 * 1_024)
        return try result.checked()
    }

    func decide(_ input: WorkAction) async throws {
        try await change("workflow", input)
    }

    func invite(name: String, role: LedgerRole, renew: Bool) async throws -> Invitation {
        guard role == .editor || role == .viewer else { throw Issue.denied }
        let input = InviteRequest(username: try LoginInput.memberName(name, label: "设备名称"),
                                  role: role, renew: renew ? true : nil)
        let reply: Invitation = try await call("invitations", body: JSONEncoder().encode(input))
        guard reply.code.asciiDigits, reply.code.count == 10, BusinessClock.isoDate(reply.expires) != nil else {
            throw ServiceFailure.invalidResponse
        }
        return reply
    }

    func cancel(_ invitation: Invitation) async throws {
        try await change("invitations/cancel", ["code": invitation.code])
    }

    func updatePassword(current: String, next: String) async throws {
        try LoginInput.checkPassword(current)
        try LoginInput.checkPassword(next, field: .nextPassword)
        guard current != next else { throw Issue("新密码请换成和当前密码不同的内容。", .nextPassword) }
        try await change("password", ["password": current, "nextPassword": next])
    }
}

private struct LoginReply: Decodable { let token: String }
private struct ChangeReply: Decodable { let ok: Bool }
private struct HeadReply: Decodable { let revision: Int; let entries: Int? }
private struct StopReply: Decodable { let state: String; let result: Commit? }
private struct EntryReply: Decodable { let revision: Int; let row: Entry }
private struct OriginalReply: Decodable { let bytes: String }
private struct DeviceReply: Decodable { let devices: [Device] }
private struct InviteRequest: Encodable { let username: String; let role: LedgerRole; let renew: Bool? }

private struct SearchRequest: Encodable {
    let revision: Int
    let before: Int?
    let limit: Int
    let search: Search

    enum CodingKeys: String, CodingKey { case revision, before, limit }

    func encode(to encoder: Encoder) throws {
        try search.encode(to: encoder)
        var keys = encoder.container(keyedBy: CodingKeys.self)
        try keys.encode(revision, forKey: .revision)
        try keys.encodeIfPresent(before, forKey: .before)
        try keys.encode(limit, forKey: .limit)
    }
}
