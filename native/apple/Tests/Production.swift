#if GL_LOCAL_TEST
import Foundation
import Security

/// The fixture CA is generated for this run only, in memory from the client's
/// perspective. Validate the TLS chain and the expected IP, without installing
/// any certificate, changing system trust or sharing credentials with other apps.
struct LoopbackAuthority {
    let certificate: Data
    let ports: Set<Int>

    func credential(for space: URLProtectionSpace) -> URLCredential? {
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              space.host == "127.0.0.1", ports.contains(space.port),
              let trust = space.serverTrust,
              let anchor = SecCertificateCreateWithData(nil, certificate as CFData),
              SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess,
              SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, space.host as CFString)) == errSecSuccess,
              SecTrustSetAnchorCertificates(trust, [anchor] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil) else { return nil }
        return URLCredential(trust: trust)
    }
}

private struct HTTPSFixture: Decodable {
    struct Site: Decodable {
        let origin: String
        let username: String
        let password: String

        func checkedPort() throws -> Int {
            let target = try Origin(origin)
            guard target.url.host == "127.0.0.1", target.url.scheme == "https", let port = target.url.port,
                  (1024...65535).contains(port) else { throw Issue.malformed }
            return port
        }
    }

    let first: Site
    let second: Site
    let root: Data
}

extension Checks {
    @MainActor static func production() async throws {
        let bootstrap = FileHandle.standardInput.readDataToEndOfFile()
        let input = try JSONDecoder().decode(HTTPSFixture.self, from: bootstrap)
        let ports: Set = try [input.first.checkedPort(), input.second.checkedPort()]
        try check(ports.count == 2 && !input.root.isEmpty)

        // An ordinary app instance must refuse the ephemeral CA before sending login information.
        let probe = URLRequest(url: try Origin(input.first.origin).url.appendingPathComponent("livez"))
        do {
            _ = try await HTTPTransport().perform(probe, limit: 128, expecting: .json)
            throw CheckFailed(file: #fileID, line: #line)
        } catch ServiceFailure.connection {} catch is CancellationError {}
        print("通过 · 默认系统信任拒绝临时测试证书")

        let transport = HTTPTransport(localServer: LoopbackAuthority(certificate: input.root, ports: ports))
        let vault = TestVault()
        let store = LedgerStore(vault: vault, transport: transport)
        var login = LoginInput(mode: .password, address: input.first.origin, username: input.first.username,
                               password: input.first.password, remember: true)
        await store.login(login)
        guard let empty = store.book, let original = await vault.load() else {
            throw CheckFailed(file: #fileID, line: #line)
        }
        try check(empty.entries == 0 && empty.revision == 0 && empty.username == input.first.username)
        try check(original.origin == input.first.origin && store.persistent)
        let first = try DirectoryDraft(name: "库存甲", opening: "2.000").review(in: empty)
        let created = try await store.save(first)
        try await eventually { store.book?.revision == created.commit.revision && !store.needsRefresh }
        guard let book = store.book else { throw Issue.malformed }
        let draft = EntryDraft(kind: .deposit, source: 0, weight: "0.005", date: Fixture.date)
        let order = try await store.save(draft.review(in: book))
        try await eventually { store.book?.revision == order.commit.revision && store.book?.entries == 1 }
        try check(store.book?.balances == [2_005] && store.pending == nil)
        try check(await vault.load()?.pending == nil)
        let firstAPI = try LedgerAPI(original, transport: transport)
        try check(try await firstAPI.summary().rows.first?.id == order.commit.row?.id)
        try check(order.commit.revision == created.commit.revision + 1)
        try await refused(307) { _ = try await firstAPI.revision() }
        guard let current = store.book, let line = current.rows.first else { throw Issue.malformed }
        let data = try Fixture.image(width: 768, height: 768, noise: true)
        try check(data.count > 1_024 * 1_024)
        let photo = try Photo.selected(data, source: "文件")
        let file = NewImage(type: line.attachmentTitle(at: -1), src: photo.source, note: "", bytes: photo.original)
        let attached = try await store.save(line.attachmentReview(images: [file], payment: -1, book: current))
        try await eventually { store.book?.revision == attached.commit.revision && !store.needsRefresh }
        guard let proof = store.book?.rows.first?.files.first else { throw Issue.malformed }
        let originalData = try await store.authorized { try await $0.original(proof) }
        try check(originalData == data)
        let preview = try await store.originalPreview(proof)
        try check(preview.width == 768 && preview.height == 768)
        print("通过 · HTTPS 生产入口超过 1 MiB 的 JSON 传图与原始二进制回读一致")
        let otherVault = TestVault()
        let reader = LedgerStore(vault: otherVault, transport: transport)
        await reader.login(login)
        try check(reader.book?.revision == store.book?.revision)
        do {
            _ = try await reader.originalPreview(proof)
            throw CheckFailed(file: #fileID, line: #line)
        } catch is CancellationError {}
        try check(reader.book == nil && reader.loginIssue != nil)
        try check(await otherVault.load() == nil)
        print("通过 · 原图传输中撤销本次登录，首次展示前重新核对并清屏")
        guard let latest = store.book else { throw Issue.malformed }
        let held = try draft.review(in: latest)
        try await refused(404) { _ = try await store.save(held) }
        guard let marker = store.pending?.marker else { throw Issue.malformed }
        try check(store.canRetry && store.confirmation == nil)
        try await refused(404) { _ = try await store.resolvePending(retry: true) }
        try check(store.pending?.marker == marker && store.pendingStatus == .absent)
        try check(await vault.load()?.pending == marker)
        try check(try await store.stopPending() == nil)
        try await eventually { store.pending == nil && !store.needsRefresh }
        try check(store.book?.entries == 1 && store.book?.revision == latest.revision)
        try check(store.book?.balances == [2_005] && store.confirmation == nil)
        try check(await vault.load()?.pending == nil)
        await store.logout()
        try check(store.book == nil && store.retainedAddress == nil && store.confirmation == nil)
        try check(await vault.load() == nil)
        try await refused(401) { _ = try await firstAPI.summary() }
        print("通过 · HTTPS 生产入口登录、建卡、保存、跨请求重读与退出撤销")

        try check(login.changeAddress(input.second.origin))
        try check(login.password.isEmpty && login.username.isEmpty && login.code.isEmpty)
        login.username = input.second.username
        login.password = input.second.password
        await store.login(login)
        guard let other = store.book, let replacement = await vault.load() else { throw Issue.malformed }
        try check(other.revision == 0 && other.entries == 0 && other.directory.names.isEmpty)
        try check(other.username == input.second.username && replacement.token != original.token)
        let label = try Origin(input.second.origin).label
        try check(replacement.origin == input.second.origin && store.retainedAddress == label)
        let added = try DirectoryDraft(name: "库存乙", opening: "0.750").review(in: other)
        _ = try await store.save(added)
        try await eventually { store.book?.balances == [750] && !store.needsRefresh }
        await store.logout()
        try check(await vault.load() == nil)
        let secondAPI = try LedgerAPI(replacement, transport: transport)
        try await refused(401) { _ = try await secondAPI.summary() }
        print("通过 · 切换到独立 HTTPS 服务和独立新库，原登录、回执和账面不串用")
    }
}
#endif
