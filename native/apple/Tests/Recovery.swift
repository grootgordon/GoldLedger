import Foundation

/// Return a real response only after the caller has left the view or changed
/// session. Ignore task cancellation here to exercise the delivery guard.
private actor DelayedService {
    private var suspended: CheckedContinuation<Void, Never>?

    func pause() async {
        await withCheckedContinuation { suspended = $0 }
    }

    func ready() async throws {
        let deadline = DispatchTime.now().uptimeNanoseconds + 3_000_000_000
        while suspended == nil && DispatchTime.now().uptimeNanoseconds < deadline {
            try await Task.sleep(nanoseconds: 2_000_000)
        }
        try check(suspended != nil)
    }

    func release() {
        suspended?.resume()
        suspended = nil
    }
}

private actor Recorder: Transport {
    enum Response {
        case json(Data), failure(ServiceFailure), delayed(Data), binary(HTTPContent)
        case held(DelayedService, HTTPContent)

        static func value<T: Encodable>(_ object: T) throws -> Response { .json(try JSONEncoder().encode(object)) }
    }

    var script: [(String, Response)] = []
    var requests: [URLRequest] = []
    var mismatches = 0

    func queue(_ route: String, _ response: Response) {
        script.append((route, response))
    }

    func perform(_ request: URLRequest, limit: Int, expecting: ResponseMedia) async throws -> HTTPContent {
        requests.append(request)
        guard !script.isEmpty else { mismatches += 1; throw ServiceFailure.invalidResponse }
        let (expected, response) = script.removeFirst()
        let route = request.url?.path ?? ""
        let isLogin = ["/api/login", "/api/join"].contains(route)
        let token = request.value(forHTTPHeaderField: "Authorization")
        if !route.hasPrefix("/api/" + expected) || request.url?.host != "ledger.example.org" ||
            request.value(forHTTPHeaderField: "Accept") != expecting.accept ||
            (route.hasSuffix("/bytes") != (expecting == .image)) ||
            (expected.hasPrefix("originals/") && route != "/api/" + expected) ||
            (expecting == .image && (request.httpMethod != "GET" || limit > Photo.maxBytes ||
                                     request.value(forHTTPHeaderField: "Accept-Encoding") != "identity")) ||
            request.url?.query != nil || token != (isLogin ? nil : "Bearer " + Fixture.token) {
            mismatches += 1
            throw ServiceFailure.invalidResponse
        }
        switch response {
        case .json(let data): return .json(data)
        case .binary(let result): return result
        case .failure(let error): throw error
        case .held(let service, let result):
            await service.pause()
            return result
        case .delayed(let data):
            try await Task.sleep(nanoseconds: 70_000_000)
            return .json(data)
        }
    }

    func assertComplete() throws { try check(script.isEmpty && mismatches == 0) }

    func submissions() -> [Data] {
        requests.filter { $0.url?.path == "/api/ledger" && $0.httpMethod == "POST" }.compactMap(\.httpBody)
    }
}

extension Checks {
    @MainActor private static func delayedImage() async throws {
        let photo = try Fixture.image()
        let image = Evidence(asset: String(repeating: "b", count: 32), who: Fixture.account, time: Fixture.day,
                             type: "测试", src: "文件", note: "", chars: 22 + photo.base64EncodedString().count)
        let binary = "originals/" + image.asset + "/bytes"
        let response = HTTPContent(mime: "image/png", length: Int64(photo.count), body: photo)
        for switched in [false, true] {
            let network = Recorder()
            let vault = TestVault()
            let store = try await connected(network, vault: vault)
            let old = store.epoch
            let delayed = DelayedService()
            await network.queue(binary, .held(delayed, response))
            let task = Task { try await store.originalPreview(image) }
            try await delayed.ready()
            if switched {
                // A foreground summary changed role while an original was in flight.
                let readOnly = Fixture.book(role: .viewer)
                await network.queue("ledger/summary", try .value(readOnly))
                await store.check(force: true)
                try check(store.book == nil && store.epoch != old)
                try check(await vault.load() == nil)
                await network.queue("login", try .value(["token": Fixture.token]))
                await network.queue("ledger/summary", try .value(readOnly))
                await store.login(Fixture.login)
            } else { task.cancel() }
            await delayed.release()
            do {
                _ = try await task.value
                throw CheckFailed(file: #fileID, line: #line)
            } catch is CancellationError {}
            try check(store.book?.memberRole == (switched ? .viewer : .owner))
            try check(store.loginIssue == nil && store.pending == nil)
            try await network.assertComplete()
        }
        print("通过 · 用户取消查看或切至只读会话后，迟到的原图都无法返回界面")
    }

    @MainActor private static func offlineResume() async throws {
        let network = Recorder()
        let vault = TestVault()
        let store = try await connected(network, vault: vault)
        await network.queue("ledger/summary", .failure(.connection))
        store.setActive(true)
        try await eventually { store.disconnected }
        try check(store.resuming && store.book != nil)
        await network.queue("ledger/summary", try .value(Fixture.book()))
        await store.check(force: true)
        try check(!store.resuming && !store.disconnected && store.book != nil)
        store.setActive(false)
        try check(store.resuming)
        let delayed = DelayedService()
        let old = try JSONEncoder().encode(Fixture.book())
        await network.queue("ledger/summary", .held(delayed, .json(old)))
        store.setActive(true)
        try await delayed.ready()
        store.setActive(false)
        await delayed.release()
        await network.queue("ledger/summary", .failure(.status(401)))
        store.setActive(true)
        try await eventually { store.book == nil && !store.signingOut }
        try check(!store.resuming && store.loginIssue != nil && store.pending == nil)
        try check(await vault.load() == nil)
        try await network.assertComplete()
        print("通过 · 前台断网保持遮挡，重新核对后恢复，迟到响应无法覆盖撤销")
    }

    @MainActor private static func delayedWrite(_ review: Review, result: Commit) async throws {
        let vault = TestVault()
        let network = Recorder()
        let store = try await connected(network, vault: vault)
        let delayed = DelayedService()
        await network.queue("ledger", .held(delayed, .json(try JSONEncoder().encode(result))))
        let write = Task { try await store.save(review) }
        try await delayed.ready()
        try check(store.pending != nil && store.saving)
        await network.queue("revision", .failure(.status(401)))
        do {
            _ = try await store.authorized { try await $0.revision() }
            throw CheckFailed(file: #fileID, line: #line)
        } catch is CancellationError {}
        try check(store.book == nil && store.loginIssue?.message.contains("核对原单") == true)
        try check(await vault.load() == nil)
        await network.queue("login", try .value(["token": Fixture.token]))
        await network.queue("ledger/summary", try .value(Fixture.book(role: .viewer)))
        await store.login(Fixture.login)
        await delayed.release()
        do {
            _ = try await write.value
            throw CheckFailed(file: #fileID, line: #line)
        } catch is CancellationError {}
        try check(store.book?.memberRole == .viewer && store.book?.entries == 0)
        try check(store.confirmation == nil && store.pending == nil && !store.saving)
        try check(await vault.load()?.pending == nil)
        try check(await network.submissions().count == 1)
        try await network.assertComplete()
        print("通过 · 保存途中撤销后，迟到的成功回执未进入新会话")
    }

    private static func readOriginal() async throws {
        let network = Recorder()
        let api = try LedgerAPI(Fixture.user, transport: network)
        let png = try Fixture.image()
        let count = Int64(png.count)
        let uri = "data:image/png;base64," + png.base64EncodedString()
        let image = Evidence(asset: String(repeating: "e", count: 32), who: Fixture.account, time: Fixture.day,
                             type: "测试", src: "文件", note: "", chars: uri.count)
        let legacy = "originals/" + image.asset
        let binary = legacy + "/bytes"
        await network.queue(binary, .binary(HTTPContent(mime: "image/png", length: count, body: png)))
        try check(try await api.original(image) == png)
        await network.queue(binary, .failure(.status(404)))
        await network.queue(legacy, try .value(["bytes": uri]))
        try check(try await api.original(image) == png)
        for code in [401, 403, 409, 413, 429, 500, 503] {
            await network.queue(binary, .failure(.status(code)))
            try await refused(code) { _ = try await api.original(image) }
        }
        let invalid = [
            HTTPContent(mime: "image/png", length: count - 1, body: png),
            HTTPContent(mime: "image/png", length: -1, body: png),
            HTTPContent(mime: "image/png", length: Int64(Photo.maxBytes) + 1, body: png),
            HTTPContent(mime: "application/json", length: count, body: png),
            HTTPContent(mime: "image/gif", length: count, body: png),
            HTTPContent(mime: "image/jpeg", length: count, body: png),
            HTTPContent(mime: "image/png", length: count, body: Data(repeating: 1, count: png.count)),
            HTTPContent(mime: "image/png", length: count - 3, body: png.dropLast(3))
        ]
        for response in invalid {
            await network.queue(binary, .binary(response))
            do {
                _ = try await api.original(image)
                throw CheckFailed(file: #fileID, line: #line)
            } catch is Issue {} catch is ServiceFailure {}
        }
        try rejected { _ = try Photo.verifiedOriginal(png, mime: "image/jpeg", chars: uri.count + 1) }
        try await network.assertComplete()
        print("通过 · 原图二进制按类型与长度读取，仅 404 兼容旧服务，异常响应不降级")
    }

    @MainActor static func eventually(_ condition: () -> Bool,
                                      file: String = #fileID, line: Int = #line) async throws {
        let limit = Date().addingTimeInterval(5)
        while !condition() && Date() < limit { try await Task.sleep(nanoseconds: 10_000_000) }
        try check(condition(), file: file, line: line)
    }

    @MainActor private static func connected(_ network: Recorder, vault: TestVault, role: LedgerRole = .owner) async throws -> LedgerStore {
        let store = LedgerStore(vault: vault, transport: network)
        await network.queue("login", try .value(["token": Fixture.token]))
        await network.queue("ledger/summary", try .value(Fixture.book(role: role)))
        await store.login(Fixture.login)
        try check(store.book?.revision == 2)
        return store
    }

    @MainActor private static func rejectedRetry(_ code: Int, plan: Review, delayed: Recorder.Response) async throws {
        let network = Recorder()
        let vault = TestVault()
        let store = try await connected(network, vault: vault)
        await network.queue("ledger", .failure(.connection))
        await network.queue("operations/", .failure(.status(404)))
        try await refused(404) { _ = try await store.save(plan) }
        guard let original = store.pending?.marker else { throw Issue.malformed }
        await network.queue("operations/", .failure(.status(404)))
        await network.queue("ledger", .failure(.status(code)))
        await network.queue("operations/", .failure(.status(404)))
        if code == 409 { await network.queue("ledger/summary", try .value(Fixture.book())) }
        try await refused(404) { _ = try await store.resolvePending(retry: true) }
        try await eventually { !store.needsRefresh }
        try check(store.pending?.marker == original && store.confirmation == nil)
        try check(await vault.load()?.pending == original)
        do {
            _ = try await store.save(plan)
            throw CheckFailed(file: #fileID, line: #line)
        } catch is Issue {}

        await network.queue("operations/", delayed)
        await network.queue("ledger/summary", try .value(Fixture.book(count: 1)))
        let confirmation = try await store.resolvePending()
        try await eventually { !store.needsRefresh && store.book?.entries == 1 }
        try check(confirmation.id == original.id && store.pending == nil)
        let bodies = await network.submissions()
        try check(bodies.count == 2 && bodies[0] == bodies[1])
        try check(await vault.load()?.pending == nil)
        try await network.assertComplete()
    }

    @MainActor private static func changedAccess() async throws {
        for changeRole in [true, false] {
            let network = Recorder()
            let vault = TestVault()
            let store = try await connected(network, vault: vault, role: .editor)
            var next = Fixture.book(role: changeRole ? .viewer : .editor)
            next.paired = !changeRole
            // A newer field from the previous role must not hide this account change.
            next.postingMode = .approval
            next.workOpen = true
            next.objectWrites = true
            await network.queue("ledger/summary", try .value(next))
            store.setActive(true)
            try await eventually { store.book == nil && !store.signingOut }
            try check(store.loginIssue != nil && store.pending == nil)
            try check(await vault.load() == nil)
            try await network.assertComplete()
        }
    }

    @MainActor static func recovery() async throws {
        try await readOriginal()
        let plan = try EntryDraft(kind: .deposit, source: 0, weight: "1.5", date: Fixture.date,
                                  note: "合成测试").review(in: Fixture.book())
        let verified = Commit(revision: 3, balances: [3_500, 0], row: Fixture.entry())
        let response = try Recorder.Response.value(verified)
        for supported in [true, false] {
            let network = Recorder()
            let store = try await connected(network, vault: TestVault())
            var result = verified
            // A valid receipt can accompany a missing or mismatched page.
            result.summary = Fixture.book(count: supported ? 1 : 2)
            await network.queue("ledger", try .value(result))
            if !supported { await network.queue("ledger/summary", try .value(Fixture.book(count: 1))) }
            let confirmation = try await store.save(plan)
            try check(confirmation.commit.revision == 3 && confirmation.commit.summary == nil)
            try await eventually { store.book?.revision == 3 && !store.needsRefresh }
            if supported {
                await network.queue("revision", try .value(Fixture.book(count: 2)))
            } else {
                await network.queue("revision", try .value(["revision": 4]))
                await network.queue("ledger/summary", try .value(Fixture.book(count: 2)))
            }
            await store.check()
            try check(store.book == Fixture.book(count: 2))
            let requests = await network.requests
            try check(requests.first { $0.url?.path == "/api/ledger" }?
                .value(forHTTPHeaderField: "GoldLedger-Return") == "summary")
            try check(requests.first { $0.url?.path == "/api/revision" }?
                .value(forHTTPHeaderField: "GoldLedger-Revision") == "3")
            await network.queue("revision", try .value(["revision": 3]))
            await store.check()
            try check(store.book?.revision == 4 && store.disconnected)
            await network.queue("ledger/summary", try .value(Fixture.book(count: 2)))
            await store.check()
            try check(store.book?.revision == 4 && !store.disconnected)
            try await network.assertComplete()
        }
        print("通过 · 保存带回同版结存，异常附页和旧版本接口独立刷新，后退版本不覆盖已确认账本")
        try await changedAccess()
        try await offlineResume()
        try await delayedImage()
        try await delayedWrite(plan, result: verified)
        for code in [429, 400, 403, 409, 413, 422] {
            try await rejectedRetry(code, plan: plan, delayed: response)
        }
        print("通过 · 返回前台重核身份，重试被拒后保留原回执并识别迟到的原单")

        do {
            let network = Recorder()
            let vault = TestVault()
            let store = try await connected(network, vault: vault)
            await network.queue("ledger", .failure(.connection))
            await network.queue("operations/", .failure(.status(404)))
            try await refused(404) { _ = try await store.save(plan) }
            try check(store.canRetry && store.pending != nil)
            let saved = await vault.load()
            try check(saved?.pending == store.pending?.marker)
            try check(try JSONEncoder().encode(saved).count < 256)
            await network.queue("revision", try .value(["revision": 4]))
            await network.queue("ledger/summary", try .value(Fixture.book(count: 2)))
            await store.check()
            try check(store.book?.revision == 4 && store.pending != nil && !store.canRetry)
            await network.queue("operations/", response)
            let confirmed = try await store.resolvePending()
            try check(confirmed.commit.revision == 3 && store.book?.revision == 4 && store.pending == nil)
            try check(await vault.load()?.pending == nil)
            try check(await network.submissions().count == 1)
            try await network.assertComplete()
        }

        do {
            let network = Recorder()
            let vault = TestVault()
            let store = try await connected(network, vault: vault)
            await network.queue("ledger", .failure(.status(503)))
            await network.queue("operations/", .failure(.status(404)))
            try await refused(404) { _ = try await store.save(plan) }
            let restart = LedgerStore(vault: vault, transport: network)
            let gate = DelayedService()
            await network.queue("ledger/summary", .held(gate, .json(try JSONEncoder().encode(Fixture.book()))))
            let connecting = Task { await restart.restore() }
            try await gate.ready()
            await restart.cancelLogin()
            await gate.release()
            await connecting.value
            try check(restart.book == nil && !restart.connecting && restart.retainedAddress != nil)
            try check(restart.pending?.marker == store.pending?.marker && restart.pending != nil)
            try check(await vault.load()?.pending == restart.pending?.marker)
            await network.queue("ledger/summary", try .value(Fixture.book()))
            await network.queue("operations/", .failure(.status(404)))
            await restart.retryConnection()
            try check(restart.pending?.body == nil && restart.pendingStatus == .absent && !restart.canRetry)
            await network.queue("operations/", .failure(.connection))
            do { _ = try await restart.stopPending(); throw CheckFailed(file: #fileID, line: #line) } catch is Issue {}
            try check(restart.pending != nil)
            await network.queue("operations/", try .value(["state": "cancelled"]))
            await network.queue("ledger/summary", try .value(Fixture.book()))
            try check(try await restart.stopPending() == nil)
            try await eventually { restart.pending == nil && !restart.needsRefresh }
            try check(await network.submissions().count == 1)
            try await network.assertComplete()
        }

        do {
            let network = Recorder()
            let vault = TestVault()
            let store = try await connected(network, vault: vault)
            await network.queue("ledger", .failure(.connection))
            await network.queue("operations/", .failure(.status(404)))
            try await refused(404) { _ = try await store.save(plan) }
            await network.queue("operations/", .failure(.status(404)))
            await network.queue("ledger", response)
            await network.queue("ledger/summary", .failure(.connection))
            let confirmed = try await store.resolvePending(retry: true)
            try await eventually { store.disconnected }
            let bodies = await network.submissions()
            try check(bodies.count == 2 && bodies[0] == bodies[1])
            try check(store.confirmation?.id == confirmed.id && store.pending == nil && store.needsRefresh)
            do { _ = try await store.save(plan); throw CheckFailed(file: #fileID, line: #line) } catch is Issue {}
            await network.queue("ledger/summary", try .value(Fixture.book(count: 1)))
            await store.check()
            try check(store.book?.revision == 3 && !store.disconnected && !store.needsRefresh)
            try await network.assertComplete()
        }

        do {
            let network = Recorder()
            let vault = TestVault()
            let store = try await connected(network, vault: vault)
            await network.queue("ledger", .failure(.connection))
            await network.queue("operations/", .failure(.status(404)))
            try await refused(404) { _ = try await store.save(plan) }
            await vault.setWritable(false)
            await network.queue("logout", .failure(.connection))
            await store.logout()
            let message = store.loginIssue?.message ?? ""
            try check(store.book == nil && store.pending == nil && !store.signingOut)
            try check(message.contains("核对原单") && message.contains("未能清除") && message.contains("撤销本机"))
            try await network.assertComplete()
        }

        for availableAtLogin in [true, false] {
            let network = Recorder()
            let vault = TestVault(writable: availableAtLogin)
            let store = try await connected(network, vault: vault)
            try check(store.persistent == availableAtLogin)
            await vault.setWritable(false)
            do {
                _ = try await store.save(plan)
                throw CheckFailed(file: #fileID, line: #line)
            } catch let issue as Issue { try check(issue.message.contains("本次未提交")) }
            try check(!store.persistent && store.temporaryWarning != nil && store.pending == nil)
            try check(await network.submissions().isEmpty)
            await vault.setWritable(true)
            await network.queue("ledger", response)
            await network.queue("ledger/summary", try .value(Fixture.book(count: 1)))
            _ = try await store.save(plan)
            try await eventually { store.book?.revision == 3 }
            try check(store.persistent && store.temporaryWarning == nil)
            try check(await network.submissions().count == 1)
            try await network.assertComplete()
        }

        do {
            let network = Recorder()
            let vault = TestVault(Fixture.user)
            let store = LedgerStore(vault: vault, transport: network)
            var input = Fixture.login
            input.remember = false
            await network.queue("login", try .value(["token": Fixture.token]))
            await network.queue("ledger/summary", try .value(Fixture.book()))
            await store.login(input)
            try check(!store.persistent && store.temporaryWarning == nil)
            try check(await vault.load() == nil)
            await network.queue("ledger", .delayed(try JSONEncoder().encode(verified)))
            await network.queue("ledger/summary", try .value(Fixture.book(count: 1)))
            let first = Task { try await store.save(plan) }
            try await eventually { store.saving }
            do { _ = try await store.save(plan); throw CheckFailed(file: #fileID, line: #line) } catch is Issue {}
            _ = try await first.value
            try await eventually { store.book?.revision == 3 }
            try check(await network.submissions().count == 1)
            try check(await vault.load() == nil)
            await network.queue("revision", .failure(.status(401)))
            await store.check()
            try check(store.book == nil && store.confirmation == nil && store.loginIssue != nil)
            try await network.assertComplete()
        }

        do {
            let network = Recorder()
            let vault = TestVault()
            let store = LedgerStore(vault: vault, transport: network)
            await network.queue("login", .delayed(try JSONEncoder().encode(["token": Fixture.token])))
            await network.queue("logout", try .value(["ok": true]))
            let login = Task { await store.login(Fixture.login) }
            try await eventually { store.connecting }
            await store.cancelLogin()
            await login.value
            try check(store.book == nil && store.retainedAddress == nil)
            try check(await vault.load() == nil)
            try await network.assertComplete()
        }

        do {
            let network = Recorder()
            let vault = TestVault()
            let store = try await connected(network, vault: vault)
            await network.queue("ledger", .failure(.status(409)))
            await network.queue("ledger/summary", try .value(Fixture.book(count: 1)))
            try await refused(409) { _ = try await store.save(plan) }
            try await eventually { store.book?.revision == 3 }
            try check(store.pending == nil && store.confirmation == nil)
            await network.queue("ledger/summary", .delayed(try JSONEncoder().encode(Fixture.book(count: 2))))
            await network.queue("logout", .failure(.connection))
            let checkTask = Task { await store.check(force: true) }
            try await eventually { store.checking }
            await store.logout()
            await checkTask.value
            try check(store.book == nil && store.loginIssue != nil)
            try check(await vault.load() == nil)
            try await network.assertComplete()
        }

        do {
            let network = Recorder()
            let vault = TestVault()
            let store = try await connected(network, vault: vault)
            await network.queue("ledger", .failure(.connection))
            await network.queue("operations/", .failure(.status(410)))
            try await refused(410) { _ = try await store.save(plan) }
            try check(store.canResolveManually && !store.canRetry)
            await network.queue("operations/", .failure(.status(410)))
            try await store.finishManualCheck()
            try check(store.pending == nil)
            try await network.assertComplete()
        }
        print("通过 · 响应丢失、单次写入、过期核对、重启、撤销、迟到回调与同原文重试")
    }
}
