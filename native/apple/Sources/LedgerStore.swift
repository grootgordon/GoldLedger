import Foundation
import Combine

/// Keep the fast heartbeat separate from the rest of the UI. No field, list or sheet
/// should be recreated because a version check returned the same revision.
@MainActor
final class Freshness: ObservableObject {
    @Published private(set) var checkedAt: Date?

    func record(_ now: Date = Date()) {
        if let last = checkedAt, BusinessClock.stamp(last) == BusinessClock.stamp(now) { return }
        checkedAt = now
    }

    func clear() { checkedAt = nil }
}

struct Confirmation: Identifiable {
    let id: String
    let title: String
    let commit: Commit

    var message: String {
        if let row = commit.row { return "\(title) · \(row.id)" }
        if let ticket = commit.ticket { return "\(title) · 申请 \(ticket.number)" }
        return title
    }
}

enum PendingStatus: Equatable {
    case unknown, absent, expired

    var help: String {
        switch self {
        case .unknown: return "还没有取到保存结果，请先核对，别再记一笔。"
        case .absent: return "还没有找到结果，上一笔可能仍在保存。请核对原单和经办记录。"
        case .expired: return "已过核对期限。请在流水里查原单和经办记录，切勿重复记账。"
        }
    }
}

@MainActor
final class LedgerStore: ObservableObject {
    @Published private(set) var book: Ledger?
    @Published private(set) var connecting = false
    @Published private(set) var readingLogin = false
    @Published private(set) var signingOut = false
    @Published private(set) var loginIssue: Issue?
    @Published private(set) var retainedAddress: String?
    @Published private(set) var persistent = false
    @Published private(set) var temporaryWarning: String?
    // The user's choice must survive a storage error during a save.
    private var rememberLogin = false
    @Published private(set) var disconnected = false
    @Published private(set) var checking = false
    @Published private(set) var needsRefresh = false
    @Published private(set) var resuming = false
    @Published private(set) var saving = false
    @Published private(set) var pending: PendingWrite?
    @Published private(set) var pendingStatus: PendingStatus = .unknown
    @Published private(set) var confirmation: Confirmation?
    @Published private(set) var epoch = UUID()
    private(set) var presentation = UUID()

    private let vault: SessionVault
    private let transport: Transport
    private var restored = false
    private var api: LedgerAPI?
    private var readID: UUID?
    private var failures = 0
    private var active = false
    private var minimumRevision = 0
    private var monitor: Task<Void, Never>?
    let freshness = Freshness()

    var showsStatus: Bool {
        (!saving && pending != nil) || confirmation != nil || needsRefresh || disconnected
    }

    var canRetry: Bool {
        pendingStatus == .absent && pending?.body != nil &&
            (pending?.review?.command.scope != nil || pending?.marker.revision == book?.revision) &&
            !disconnected && !needsRefresh && !saving
    }

    var canResolveManually: Bool {
        pending != nil && pendingStatus == .expired && !saving && !disconnected && !needsRefresh
    }

    init(vault: SessionVault = KeychainVault(), transport: Transport = HTTPTransport()) {
        self.vault = vault
        self.transport = transport
    }

    deinit { monitor?.cancel() }

    func clearLoginIssue() { loginIssue = nil }

    func restore() async {
        guard !restored, !connecting, api == nil else { return }
        restored = true
        connecting = true
        let attempt = epoch
        readingLogin = true
        do {
            let saved = try await vault.load()
            readingLogin = false
            guard epoch == attempt else { return }
            guard let saved = saved else { connecting = false; return }
            let client = try LedgerAPI(saved, transport: transport)
            api = client
            rememberLogin = true
            persistent = true
            retainedAddress = client.origin.label
            pending = saved.pending.map(PendingWrite.init(restoring:))
            await fetchFirst(attempt: attempt)
        } catch {
            guard epoch == attempt else { return }
            connecting = false
            readingLogin = false
            loginIssue = Issue("无法读取或清除本机登录。请从其他设备核对登录状态和上次原单，再重新登录。")
        }
    }

    func login(_ input: LoginInput) async {
        guard !connecting, !signingOut, api == nil else { return }
        restored = true
        loginIssue = nil
        connecting = true
        let attempt = UUID()
        epoch = attempt
        do {
            let client = try await LedgerAPI.login(input, transport: transport)
            guard epoch == attempt else {
                // Cancelling an in-flight invitation can still leave an issued session.
                try? await client.logout()
                return
            }
            api = client
            retainedAddress = client.origin.label
            rememberLogin = input.remember
            await persist(attempt, signingIn: true)
            guard epoch == attempt else { return }
            await fetchFirst(attempt: attempt)
        } catch {
            guard epoch == attempt else { return }
            loginIssue = error.explanation
            connecting = false
        }
    }

    func retryConnection() async {
        guard !connecting, !signingOut, api != nil, book == nil else { return }
        connecting = true
        loginIssue = nil
        await fetchFirst(attempt: epoch)
    }

    /// Switch the visible login UI immediately. Any late session is invalidated by its own task.
    func cancelLogin() async {
        guard connecting, !readingLogin, book == nil else { return }
        if pending != nil {
            // Reject the in-flight summary without deleting the protected receipt marker.
            epoch = UUID()
            connecting = false
            loginIssue = Issue("已暂停连接。上次保存的结果还没核对，请重新连接。")
        } else if api != nil {
            await logout()
        } else {
            epoch = UUID()
            connecting = false
            loginIssue = Issue("已取消连接，请核对地址后再试。")
        }
    }

    private func fetchFirst(attempt: UUID) async {
        guard let client = api, epoch == attempt else { return }
        do {
            let latest = try await client.summary(minimum: pending?.marker.revision ?? 0)
            guard epoch == attempt else { return }
            adopt(latest)
            connecting = false
            if pending != nil { _ = try? await resolvePending() }
            if epoch == attempt && active { restartMonitoring() }
        } catch ServiceFailure.status(401) {
            if epoch == attempt { await expire() }
        } catch {
            guard epoch == attempt else { return }
            loginIssue = error.explanation
            connecting = false
        }
    }

    func logout() async {
        guard !signingOut else { return }
        let old = api
        let unconfirmed = pending != nil
        let warning = await clearSession()
        let attempt = epoch
        let note = (unconfirmed ? "上次保存结果未确认。请重新登录后先核对原单和经办记录。" : "") + warning
        if !note.isEmpty { loginIssue = Issue(note) }
        if let previous = old {
            do { try await previous.logout() }
            catch {
                guard attempt == epoch else { return }
                loginIssue = Issue(note + "未能确认服务端退出。请在其他设备的「已登录设备」中撤销本机。")
            }
        }
    }

    private func clearSession() async -> String {
        epoch = UUID()
        signingOut = true
        monitor?.cancel()
        monitor = nil
        readID = nil
        api = nil
        retainedAddress = nil
        book = nil
        pending = nil
        pendingStatus = .unknown
        confirmation = nil
        minimumRevision = 0
        failures = 0
        disconnected = false
        needsRefresh = false
        resuming = false
        checking = false
        saving = false
        rememberLogin = false
        persistent = false
        temporaryWarning = nil
        readingLogin = false
        connecting = false
        loginIssue = nil
        freshness.clear()
        defer { signingOut = false }
        do { try await vault.save(nil); return "" }
        catch { return "自动登录已关闭，未能清除系统凭据。请在其他设备上核对本机登录。" }
    }

    private func expire() async {
        let check = pending == nil ? "" : "上次保存结果未确认，请先核对原单和经办记录。"
        let warning = await clearSession()
        loginIssue = Issue("登录已失效，请重新登录。" + check + warning)
    }

    func passwordChanged() async {
        let warning = await clearSession()
        loginIssue = Issue("密码已修改。请在每台设备上用新密码重新登录。" + warning)
    }

    @discardableResult
    private func persist(_ attempt: UUID, signingIn: Bool = false) async -> Bool {
        guard attempt == epoch, let client = api else { return false }
        if !rememberLogin && !signingIn && temporaryWarning == nil { return true }
        var state = client.credential
        state.pending = pending?.marker
        do {
            try await vault.save(rememberLogin ? state : nil)
            guard attempt == epoch else { return false }
            persistent = rememberLogin
            temporaryWarning = nil
            return true
        } catch {
            guard attempt == epoch else { return false }
            persistent = false
            temporaryWarning = rememberLogin
                ? "请检查本机安全存储。保存前会再检查，未通过不会提交。"
                : "未能清除旧登录。请在其他设备核对并撤销旧登录。"
            return false
        }
    }

    /// Check both caller cancellation and account identity before delivering images, search pages or devices.
    func authorized<T>(_ operation: (LedgerAPI) async throws -> T) async throws -> T {
        guard let client = api, book != nil else { throw CancellationError() }
        let attempt = epoch
        do {
            let value = try await operation(client)
            guard attempt == epoch else { throw CancellationError() }
            try Task.checkCancellation()
            return value
        } catch ServiceFailure.status(401) {
            if attempt == epoch { await expire() }
            throw CancellationError()
        } catch {
            guard attempt == epoch else { throw CancellationError() }
            throw error
        }
    }

    func setActive(_ foreground: Bool) {
        guard foreground != active else { return }
        presentation = UUID()
        active = foreground
        // Keep every sheet covered through each foreground check, even if the
        // previous request finishes while the device is offline or suspended.
        resuming = book != nil
        if foreground {
            restartMonitoring()
        }
        else {
            monitor?.cancel()
            monitor = nil
            readID = nil
            checking = false
        }
    }

    private func restartMonitoring() {
        monitor?.cancel()
        guard active, book != nil else { return }
        let attempt = epoch
        monitor = Task { [weak self] in
            while !Task.isCancelled {
                guard self?.epoch == attempt, self?.active == true else { return }
                let started = ProcessInfo.processInfo.systemUptime
                await self?.check()
                guard self?.epoch == attempt else { return }
                let elapsed = ProcessInfo.processInfo.systemUptime - started
                let wait = Self.interval(failures: self?.failures ?? 0, elapsed: elapsed)
                do { try await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000)) }
                catch { return }
            }
        }
    }

    static func interval(failures: Int, elapsed: TimeInterval = 0) -> TimeInterval {
        if failures == 0 { return max(0.45, Double.random(in: 1.05...1.28) - elapsed) }
        return min(30, pow(2.0, Double(min(failures, 5))) * Double.random(in: 0.8...1.15))
    }

    func check(force: Bool = false) async {
        guard let current = book, let client = api, readID == nil, !saving else { return }
        let id = UUID()
        readID = id
        if force { checking = true }
        defer {
            if readID == id {
                readID = nil
                if checking { checking = false }
            }
        }
        do {
            var page: Ledger?
            if !force && !resuming && !needsRefresh && !disconnected {
                let head = try await client.changes(since: current.revision, work: current.workHeader, expected: current)
                guard id == readID, !Task.isCancelled else { return }
                if head.revision == current.revision && head.page == nil {
                    markConnected()
                    return
                }
                minimumRevision = max(minimumRevision, head.revision)
                page = head.page
                needsRefresh = true
            }
            let latest: Ledger
            if let page = page, page.revision >= minimumRevision { latest = page }
            else { latest = try await client.summary(minimum: max(minimumRevision, current.revision), expected: current) }
            guard id == readID, !Task.isCancelled else { return }
            guard latest.username == current.username, latest.role == current.role, latest.paired == current.paired else {
                await expire()
                return
            }
            adopt(latest)
            if active && resuming { resuming = false }
        } catch ServiceFailure.status(401) {
            if readID == id { await expire() }
        } catch {
            guard id == readID, !Task.isCancelled else { return }
            failures = min(failures + 1, 5)
            if !disconnected { disconnected = true }
        }
    }

    private func markConnected() {
        failures = 0
        if disconnected { disconnected = false }
        freshness.record()
    }

    private func adopt(_ latest: Ledger) {
        markConnected()
        minimumRevision = latest.revision
        if needsRefresh { needsRefresh = false }
        if book != latest { book = latest }
    }

    func dismissConfirmation() { confirmation = nil }

    private func beginWrite() {
        readID = nil
        checking = false
        confirmation = nil
        saving = true
    }

    private func finishWrite(_ attempt: UUID) {
        guard attempt == epoch else { return }
        saving = false
        if needsRefresh || (active && resuming) {
            Task { [weak self] in
                guard self?.epoch == attempt else { return }
                await self?.check(force: true)
            }
        }
    }

    func save(_ review: Review) async throws -> Confirmation {
        guard !resuming else { throw Issue.offline }
        guard !saving && pending == nil else { throw Issue("上一笔还在核对，请勿重复保存。") }
        guard let current = book, let client = api, current.canWrite else { throw Issue.denied }
        guard !disconnected else { throw Issue.offline }
        guard !needsRefresh, current.revision >= review.revision,
              current.revision == review.revision || (review.command.scope != nil && current.objectWrites == true)
        else { throw Issue.changed }
        let attempt = epoch
        beginWrite()
        defer { finishWrite(attempt) }
        let operation = try await Task.detached(priority: .userInitiated) { try PendingWrite(review: review) }.value
        guard attempt == epoch else { throw CancellationError() }
        pending = operation
        pendingStatus = .unknown
        let protected = await persist(attempt)
        guard attempt == epoch else { throw CancellationError() }
        guard protected else {
            // No request has left the device. Preserve the form so it can be reviewed again.
            pending = nil
            pendingStatus = .unknown
            throw Issue("本次未提交。请检查本机安全存储，再核对保存。")
        }
        return try await send(operation, using: client, current: current, attempt: attempt)
    }

    private func send(_ operation: PendingWrite, using client: LedgerAPI,
                      current: Ledger, attempt: UUID, retrying: Bool = false) async throws -> Confirmation {
        do {
            let receipt = try await client.submit(operation, book: current)
            return try await accept(receipt, operation: operation, attempt: attempt)
        } catch {
            guard attempt == epoch else { throw CancellationError() }
            if let refusal = error as? ServiceFailure, refusal.refused {
                if refusal == .status(401) { await expire(); throw CancellationError() }
                if refusal == .status(410) {
                    pendingStatus = .expired
                    throw refusal
                }
                if refusal.changed { needsRefresh = true }
                // A rejection of the retry says nothing about the original request,
                // which can still be in flight. Only the receipt can confirm it.
                if retrying {
                    return try await lookup(operation, using: client, current: current, attempt: attempt)
                }
                pending = nil
                await persist(attempt)
                throw refusal
            }
            // The command may have committed even if the HTTP response was lost or malformed.
            return try await lookup(operation, using: client, current: current, attempt: attempt)
        }
    }

    func resolvePending(retry: Bool = false) async throws -> Confirmation {
        guard !saving, let current = book, let client = api, let operation = pending else {
            throw Issue("没有可以核对的保存结果。")
        }
        let mayRetry = retry && canRetry
        let attempt = epoch
        beginWrite()
        defer { finishWrite(attempt) }
        do { return try await lookup(operation, using: client, current: current, attempt: attempt) }
        catch ServiceFailure.status(404) where mayRetry {
            guard attempt == epoch, operation.body != nil else { throw CancellationError() }
            // Only an explicit button action may retry the exact same bytes and operation ID.
            return try await send(operation, using: client, current: current, attempt: attempt, retrying: true)
        }
    }

    private func lookup(_ operation: PendingWrite, using client: LedgerAPI,
                        current: Ledger, attempt: UUID) async throws -> Confirmation {
        do {
            let receipt = try await client.receipt(operation, book: current)
            return try await accept(receipt, operation: operation, attempt: attempt)
        } catch {
            guard attempt == epoch else { throw CancellationError() }
            switch error as? ServiceFailure {
            case .status(401): await expire(); throw CancellationError()
            case .status(404): pendingStatus = .absent
            case .status(409):
                pending = nil
                pendingStatus = .unknown
                await persist(attempt)
                throw Issue("这次保存已停止，没有记账。可以返回修改。")
            case .status(410): pendingStatus = .expired
            default: pendingStatus = .unknown
            }
            throw error
        }
    }

    func stopPending() async throws -> Confirmation? {
        guard pendingStatus == .absent, !saving, let operation = pending,
              let current = book, let client = api else { throw Issue("请先核对结果。") }
        let attempt = epoch
        beginWrite()
        defer { finishWrite(attempt) }
        do {
            if let commit = try await client.stop(operation, book: current) {
                return try await accept(commit, operation: operation, attempt: attempt)
            }
            guard attempt == epoch else { throw CancellationError() }
            pending = nil
            pendingStatus = .unknown
            needsRefresh = true
            await persist(attempt)
            return nil
        } catch {
            guard attempt == epoch else { throw CancellationError() }
            if (error as? ServiceFailure) == .status(401) { await expire(); throw CancellationError() }
            if (error as? ServiceFailure) == .status(410) { pendingStatus = .expired }
            throw Issue("还未确认停止，仍会保留这次保存。请稍后核对结果。")
        }
    }

    /// An expired receipt has no replayable result. A person must check the original journal.
    func finishManualCheck() async throws {
        guard canResolveManually else { throw Issue("请先重新核对结果。") }
        let mark = pending?.marker
        do {
            _ = try await resolvePending()
            return
        } catch {
            guard mark == pending?.marker && canResolveManually else { throw error }
        }
        pending = nil
        pendingStatus = .unknown
        await persist(epoch)
    }

    private func accept(_ commit: Commit, operation: PendingWrite, attempt: UUID) async throws -> Confirmation {
        guard epoch == attempt, pending?.marker == operation.marker else { throw CancellationError() }
        var receipt = commit
        receipt.summary = nil
        let saved = Confirmation(id: operation.marker.id, title: receipt.ticket?.state.label ?? operation.review?.success ?? "保存已确认", commit: receipt)
        pending = nil
        pendingStatus = .unknown
        confirmation = saved
        minimumRevision = max(minimumRevision, commit.revision)
        if let current = book, current.revision <= commit.revision,
           let page = commit.summary, page.revision == commit.revision, page.balances == commit.balances,
           page.username == current.username, page.role == current.role, page.paired == current.paired,
           let verified = try? page.checked(minimum: minimumRevision) {
            adopt(verified)
        } else if (book?.revision ?? -1) < minimumRevision { needsRefresh = true }
        await persist(attempt)
        guard epoch == attempt else { throw CancellationError() }
        return saved
    }
}
