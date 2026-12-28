import Foundation
import UniformTypeIdentifiers

private struct Bootstrap: Decodable {
    let origin: String
    let username: String
    let password: String
}

/// Input comes only from a short-lived test server on loopback. Nothing is written to the keychain.
extension Checks {
    @MainActor private static func liveSessions(owner: LedgerAPI, editor: LedgerAPI, viewer: LedgerAPI,
                                                device: Device) async throws {
        let viewerVault = TestVault(viewer.credential)
        let reader = LedgerStore(vault: viewerVault, transport: HTTPTransport())
        let manager = LedgerStore(vault: TestVault(owner.credential), transport: HTTPTransport())
        await reader.restore()
        await manager.restore()
        guard let original = manager.book, original.revision == reader.book?.revision else { throw Issue.malformed }
        reader.setActive(true)
        defer { reader.setActive(false) }
        try await eventually { !reader.resuming && !reader.disconnected }
        let oldDraft = EntryDraft(kind: .withdraw, source: 0, weight: "0.003", date: Fixture.date)
        let oldReview = try oldDraft.review(in: original)
        let increase = EntryDraft(kind: .deposit, source: 0, weight: "0.003", date: Fixture.date)
        let editorBook = try await editor.summary()
        let first = try await editor.submit(PendingWrite(review: increase.review(in: editorBook)), book: editorBook)
        let start = DispatchTime.now().uptimeNanoseconds
        try await eventually { reader.book?.revision == first.revision }
        let elapsed = (DispatchTime.now().uptimeNanoseconds - start) / 1_000_000
        try check(reader.book?.entries == original.entries + 1 && reader.book?.net == original.net + 3)
        if original.objectWrites == true {
            do {
                _ = try await manager.save(oldReview)
                throw Issue.malformed
            } catch ServiceFailure.business("weight", _) { }
        } else { try await refused(409) { _ = try await manager.save(oldReview) } }
        try await eventually { manager.book?.revision == first.revision && !manager.needsRefresh }
        try check(manager.pending == nil && manager.confirmation == nil)
        guard let fresh = manager.book else { throw Issue.malformed }
        try check(fresh.entries == original.entries + 1)
        reader.setActive(false)
        let second = try await manager.save(oldDraft.review(in: fresh))
        try await eventually { manager.book?.revision == second.commit.revision }
        try check(manager.book?.net == original.net && manager.book?.entries == original.entries + 2)
        try await Task.sleep(nanoseconds: 1_650_000_000)
        try check(reader.book?.revision == first.revision)
        reader.setActive(true)
        try check(reader.resuming)
        try await eventually { !reader.resuming && reader.book?.revision == second.commit.revision }
        try check(reader.book?.net == original.net)
        if original.objectWrites == true {
            let delayed = try PendingWrite(review: increase.review(in: original))
            let accepted = try await editor.submit(delayed, book: original)
            try check(accepted.before?.revision == second.commit.revision && accepted.balances[0] == original.balance(0) + 3)
            try check(try await editor.stop(delayed, book: original)?.row == accepted.row)
            let unsafe = try PendingWrite(review: increase.review(in: original))
            try rejected { _ = try accepted.checked(for: unsafe, book: original) }
            try await eventually { reader.book?.revision == accepted.revision }
        }
        if CommandLine.arguments.contains("--measure") {
            try await measure(observer: reader, writer: editor)
        }
        if original.postingMode != nil { try await postingFlow(owner: owner, editor: editor) }
        try await owner.revoke(device)
        try await eventually { reader.book == nil && !reader.signingOut }
        try check(await viewerVault.load() == nil)
        try check(reader.confirmation == nil && reader.retainedAddress == nil)
        print("通过 · 三会话前台更新约 \(elapsed) 毫秒，扣料变化保护、独立提交、原操作核对、后台暂停、恢复与在线撤销清屏")
    }

    private static func postingFlow(owner: LedgerAPI, editor: LedgerAPI) async throws {
        let original = try await editor.summary()
        guard original.postingMode == .direct else { throw Issue.malformed }
        func set(_ mode: PostingMode) async throws {
            let list = try await owner.worklist()
            guard let member = list.members.first(where: { $0.username == original.username }) else { throw Issue.malformed }
            let change = try WorkAction(member: member, mode: mode)
            try await owner.decide(change)
            try await owner.decide(change)
        }
        try await set(.approval)
        let change = try await editor.changes(since: original.revision, work: original.workHeader)
        guard let book = change.page, book.postingMode == .approval, change.revision == original.revision else {
            throw Issue.malformed
        }
        let draft = EntryDraft(kind: .deposit, source: 0, weight: "0.007", date: Fixture.date)
        func request(_ current: Ledger) throws -> PendingWrite { try PendingWrite(review: draft.review(in: current)) }
        let first = try request(book)
        let pending = try await editor.submit(first, book: book)
        guard let ticket = pending.ticket else { throw Issue.malformed }
        try check(ticket.state == .pending && pending.revision == original.revision && pending.row == nil && pending.balances.isEmpty)
        try check(try await editor.stop(first, book: book)?.ticket?.number == ticket.number)
        try check(try await owner.summary().net == original.net)
        let queue = try await owner.worklist()
        try check(queue.items.first?.number == ticket.number && queue.items.first?.w == 7)
        let decision = try WorkAction(.approve, number: ticket.number)
        try await owner.decide(decision)
        try await owner.decide(decision)
        let receipt = try await editor.receipt(first, book: book)
        try check(receipt.ticket?.state == .approved && receipt.row?.w == 7 && receipt.revision == original.revision + 1)
        let approved = try await editor.summary()
        try check(approved.net == original.net + 7)
        for action in [WorkAction.Verb.reject, .withdraw] {
            let next = try request(approved)
            let sent = try await editor.submit(next, book: approved)
            guard let number = sent.ticket?.number else { throw Issue.malformed }
            let reason = action == .reject ? "请核对重量" : nil
            let command = try WorkAction(action, number: number, reason: reason)
            try await (action == .reject ? owner : editor).decide(command)
            let closed = try await editor.receipt(next, book: approved)
            try check(closed.ticket?.state == (action == .reject ? .rejected : .withdrawn))
            let history = try await editor.worklist(history: true)
            try check(history.items.first?.reason == reason && history.items.first?.number == number)
        }
        try await set(.review)
        let review = try await editor.summary()
        try check(review.net == approved.net && review.revision == approved.revision)
        let posted = try await editor.submit(request(review), book: review)
        guard let next = posted.ticket, next.state == .reviewing else { throw Issue.malformed }
        try check(try await owner.summary().net == approved.net + 7)
        try await owner.decide(WorkAction(.review, number: next.number))
        try check(try await owner.summary().revision == posted.revision)
        try check(try await editor.worklist(history: true).items.first?.state == .reviewed)
        try check(try await owner.worklist().items.isEmpty)
        try await set(.direct)
        print("通过 · 同步记账方式、审批前结存不变、重复通过、驳回、撤回、事后复核")
    }

    private static func restrictedPayments(owner: LedgerAPI, editor: LedgerAPI, viewer: LedgerAPI) async throws {
        func hidden(_ row: Entry?) throws {
            guard let bank = row?.pays.last else { throw Issue.malformed }
            try check(bank.method == nil && bank.from == nil && bank.to == nil && bank.amount == 1)
            try check(bank.description(for: .buy) == "银行转账")
        }

        // Exercise an old order outside the summary and a new order inside it.
        var editorBook = try await editor.summary()
        let purchase = EntryDraft(kind: .buy, party: 1, source: 0, weight: "0.001",
                                  price: "10", date: Fixture.date, direct: true)
        let new = try await editor.submit(PendingWrite(review: purchase.review(in: editorBook)), book: editorBook)
        guard let recent = new.row else { throw Issue.malformed }
        try check(recent.direct == true && recent.kindName == "直送采购")
        try check(new.balances == [4_001, 7_120] && recent.i == editorBook.entries)
        let afterDelivery = try await owner.summary(minimum: new.revision)
        try check(afterDelivery.entries == editorBook.entries + 1 && afterDelivery.net == 11_121)
        print("通过 · 直送采购只增加收料卡，卖方卡不动且仅新增一单")
        let draft = PaymentDraft(amount: "0.01", method: "银行转账", from: "甲行测试转出", to: "乙行测试收款",
                                 by: Fixture.account, date: Fixture.date)
        for index in [0, recent.i] {
            editorBook = try await editor.summary()
            let row = try await editor.entry(index, in: editorBook)
            let operation = try PendingWrite(review: draft.review(row: row, book: editorBook))
            let posted = try await editor.submit(operation, book: editorBook)
            try hidden(posted.row)
            try hidden(try await editor.receipt(operation, book: editorBook).row)
            try hidden(try await editor.stop(operation, book: editorBook)?.row)
            let management = try await owner.summary()
            let details = try await owner.entry(index, in: management)
            try check(details.pays.last?.from == draft.from && details.pays.last?.to == draft.to)
            for client in [editor, viewer] {
                let snapshot = try await client.summary()
                if index == recent.i { try hidden(snapshot.rows.last) }
                else { try hidden(try await client.page(snapshot, before: snapshot.before).rows.first) }
                try hidden(try await client.entry(index, in: snapshot))
                let match = try await client.page(snapshot, before: nil, search: Search(q: row.id))
                try hidden(match.rows.first)
                let sales = try await client.entry(2, in: snapshot)
                try check(sales.pays.first?.description(for: .sell) == "现金")
            }
        }
        print("通过 · 采购转账仅管理账本身份可核对原文，受限端摘要、分页、按单、搜索、提交与两种回执均无原文")
        var proofs = [Data]()
        for part in 0...1 {
            let latest = try await editor.summary()
            let first = try await editor.entry(0, in: latest)
            try check(first.pays.count == 2 && first.pays[part].files.isEmpty)
            let data = try Fixture.image(width: 30 + part, type: part == 0 ? .png : .jpeg)
            proofs.append(data)
            let photo = try Photo.selected(data, source: "文件")
            let picture = NewImage(type: first.attachmentTitle(at: part), src: photo.source, note: "", bytes: photo.original)
            let submit = try first.attachmentReview(images: [picture], payment: part, book: latest)
            let saved = try await editor.submit(PendingWrite(review: submit), book: latest)
            try check(saved.row?.pays[part].files.count == 1)
        }
        let source = try await owner.summary()
        let original = try await owner.entry(0, in: source)
        try check(original.files.isEmpty && original.pays.count == 2)
        for (index, pay) in original.pays.enumerated() {
            guard pay.files.count == 1, let picture = pay.files.first else { throw Issue.malformed }
            try check(picture.type == original.attachmentTitle(at: index))
            try check(try await owner.original(picture) == proofs[index])
        }
        print("通过 · 同单两次付款分别补图，凭证逐张归属与原字节一致")
    }

    static func crossNative() async throws {
        struct Code: Decodable { let origin: String; let code: String }
        let input = try JSONDecoder().decode(Code.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let origin = try Origin(input.origin)
        try check(origin.url.host == "127.0.0.1" && origin.url.scheme == "http")
        let client = try await LedgerAPI.login(LoginInput(address: input.origin, code: input.code),
                                               transport: HTTPTransport())
        var book = try await client.summary()
        try check(book.paired == true && book.memberRole == .editor)
        func receive(_ revision: Int) async throws {
            let started = DispatchTime.now().uptimeNanoseconds
            while book.revision < revision {
                try check(DispatchTime.now().uptimeNanoseconds - started < 120_000_000_000)
                try await Task.sleep(nanoseconds: 350_000_000)
                let next = try await client.changes(since: book.revision)
                if let page = next.page { book = page }
            }
            try check(book.revision == revision)
        }
        try await receive(5)
        try check(book.entries == 2 && book.balances == [5_005, 7_120] && book.dueOut == 245_326)
        let base = book
        let sale = EntryDraft(kind: .sell, party: 1, source: 0, weight: "1.005", price: "799")
        let order = try PendingWrite(review: sale.review(in: base))
        let saved = try await client.submit(order, book: base)
        try check(saved.revision == 6 && saved.row?.total == 80_300)
        try await receive(7)
        let replay = try await client.submit(order, book: base)
        let receipt = try await client.receipt(order, book: base)
        try check(replay.revision == saved.revision && receipt.revision == 6)
        try check(replay.row == saved.row && receipt.row == saved.row)
        try check(try await client.summary() == book)
        try check(book.entries == 3 && book.balances == [4_000, 7_120] && book.net == 11_120)
        try check(book.dueIn == 30_300 && book.dueOut == 245_326)
        let started = DispatchTime.now().uptimeNanoseconds
        while book.postingMode != .review {
            try check(DispatchTime.now().uptimeNanoseconds - started < 90_000_000_000)
            try await Task.sleep(nanoseconds: 350_000_000)
            let next = try await client.changes(since: book.revision, work: book.workHeader)
            if let page = next.page { book = page }
        }
        try check(book.revision == 7 && book.workOpen == true && book.dueOut == 245_326)
        let collection = PaymentDraft(amount: "3.00", by: book.username)
        let prepared = try PendingWrite(review: collection.review(row: book.rows[2], book: book))
        let settled = try await client.submit(prepared, book: book)
        try check(settled.revision == 8 && settled.ticket?.state == .reviewing && settled.row?.pays.count == 2)
        try await receive(9)
        let history = try await client.worklist(history: true)
        try check(history.items.count == 1 && history.items.first?.number == settled.ticket?.number &&
            history.items.first?.amount == 300 && history.items.first?.state == .reviewed)
        let recovered = try await client.receipt(prepared, book: book)
        try check(recovered.revision == 8 && recovered.row == settled.row)
        try check(book.entries == 3 && book.net == 11_120 && book.dueIn == 30_000 && book.dueOut == 240_000)
        print("Swift cross-native passed")
    }

    static func integration() async throws {
        let input = try JSONDecoder().decode(Bootstrap.self, from: FileHandle.standardInput.readDataToEndOfFile())
        let origin = try Origin(input.origin)
        try check(origin.url.host == "127.0.0.1" && origin.url.scheme == "http")
        let network = HTTPTransport()
        let login = LoginInput(mode: .password, address: input.origin, username: input.username,
                               password: input.password, remember: false)
        let owner = try await LedgerAPI.login(login, transport: network)
        var book = try await owner.summary()
        try check(book.revision == 0 && book.directory.names.isEmpty && book.entries == 0 && book.memberRole == .owner)
        let code = try await owner.invite(name: "测试移动端", role: .editor, renew: false)
        let editor = try await LedgerAPI.login(LoginInput(address: input.origin, code: code.code), transport: network)
        let joined = try await editor.summary()
        try check(joined.memberRole == .editor && joined.paired == true)
        let readCode = try await owner.invite(name: "测试只读端", role: .viewer, renew: false)
        let viewer = try await LedgerAPI.login(LoginInput(address: input.origin, code: readCode.code), transport: network)
        try check(try await viewer.summary().memberRole == .viewer)
        let devices = try await owner.devices()
        try check(devices.count == 3 && devices.filter(\.current).count == 1)
        let unused = try await owner.invite(name: "测试取消", role: .viewer, renew: false)
        try await owner.cancel(unused)
        do {
            _ = try await LedgerAPI.login(LoginInput(address: input.origin, code: unused.code), transport: network)
            throw CheckFailed(file: #fileID, line: #line)
        } catch is Issue {}
        print("通过 · 登录、加入、设备权限、取消未使用的加入码")

        func apply(_ review: Review, by client: LedgerAPI) async throws -> Commit {
            let operation = try PendingWrite(review: review)
            let result = try await client.submit(operation, book: book)
            let original = try await client.receipt(operation, book: book)
            try check(original.row == result.row && original.revision == result.revision)
            let checkPage = try await client.summary()
            try check(original.summary == nil && result.summary == checkPage)
            let update = try await client.changes(since: book.revision)
            try check(update.revision == result.revision && update.page == result.summary)
            let fresh = try await client.changes(since: result.revision)
            try check(fresh.revision == result.revision && fresh.page == nil)
            try check(try await client.revision() == result.revision)
            book = try await owner.summary(minimum: result.revision)
            try check(book.balances == result.balances && book.revision == result.revision)
            return result
        }

        let first = try DirectoryDraft(name: "本店库存", opening: "2").review(in: book)
        let stopped = try PendingWrite(review: first)
        try await refused(404) { _ = try await owner.receipt(stopped, book: book) }
        try check(try await owner.stop(stopped, book: book) == nil)
        try await refused(409) { _ = try await owner.submit(stopped, book: book) }
        _ = try await apply(first, by: owner)
        let second = try DirectoryDraft(name: "甲料行", type: .company).review(in: book)
        let secondOperation = try PendingWrite(review: second)
        _ = try await editor.submit(secondOperation, book: book)
        try check(try await editor.stop(secondOperation, book: book)?.revision == 2)
        book = try await owner.summary()
        try check(book.balances == [2_000, 0])

        let originalCard = try DirectoryBaseline(0, book: book)
        let opening = try DirectoryDraft.changeOpening(originalCard, value: "2.001", book: book)
        try await refused(403) { _ = try await editor.submit(PendingWrite(review: opening), book: book) }
        _ = try await apply(opening, by: owner)
        try rejected { _ = try DirectoryDraft.changeOpening(originalCard, value: "2.003", book: book) }
        let changedCard = try DirectoryBaseline(0, book: book)
        _ = try await apply(DirectoryDraft.changeOpening(changedCard, value: "2", book: book), by: owner)
        let old = book
        let pause = try DirectoryDraft.archive(originalCard, book: book)
        _ = try await apply(pause, by: owner)
        try await refused(409) { _ = try await owner.submit(PendingWrite(review: pause), book: old) }
        try rejected { _ = try DirectoryDraft.archive(originalCard, book: book) }
        var edited = originalCard.draft
        edited.name = "库存甲"
        try rejected { _ = try edited.review(in: book) }
        let paused = try DirectoryBaseline(0, book: book)
        _ = try await apply(DirectoryDraft.archive(paused, book: book), by: owner)
        _ = try await apply(edited.review(in: book), by: owner)
        try rejected { _ = try DirectoryDraft.archive(originalCard, book: book) }
        var renamed = try DirectoryBaseline(0, book: book).draft
        renamed.name = originalCard.name
        _ = try await apply(renamed.review(in: book), by: owner)
        try check(book.balances == [2_000, 0] && book.opening == book.balances && book.directory.active(0))
        print("通过 · 期初调整、档案停用恢复与更名、过期动作不反转")

        let purchase = EntryDraft(kind: .buy, party: 1, source: 1, weight: "10.125",
                                  price: "736.1250", date: Fixture.date)
        let order = try PendingWrite(review: purchase.review(in: book))
        try await refused(403) { _ = try await viewer.submit(order, book: book) }
        let buy = try await owner.submit(order, book: book)
        let replay = try await owner.submit(order, book: book)
        try check(buy.row?.id == replay.row?.id && buy.row?.total == 745_327 && buy.row?.direct == nil)
        book = try await editor.summary(minimum: buy.revision)
        try check(book.entries == 1 && book.net == 12_125)
        let payment = PaymentDraft(amount: "5000.01", by: Fixture.account, date: Fixture.date)
        _ = try await apply(payment.review(row: book.rows[0], book: book), by: editor)
        try check(book.rows[0].due == 245_326 && book.net == 12_125)
        let transfer = EntryDraft(kind: .transfer, source: 1, destination: 0, weight: "3.005", date: Fixture.date)
        _ = try await apply(transfer.review(in: book), by: owner)
        try check(book.balances == [5_005, 7_120] && book.net == 12_125 && book.entries == 2)

        let sale = EntryDraft(kind: .sell, party: 1, source: 0, weight: "1.005", price: "799", date: Fixture.date)
        _ = try await apply(sale.review(in: book), by: editor)
        try check(book.rows[2].total == 80_300 && book.net == 11_120)
        let paid = PaymentDraft(amount: "500", by: Fixture.account, date: Fixture.date)
        _ = try await apply(paid.review(row: book.rows[2], book: book), by: owner)
        try check(book.rows[2].due == 30_300)
        try rejected {
            _ = try PaymentDraft(amount: "303.01", by: Fixture.account, date: Fixture.date)
                .review(row: book.rows[2], book: book)
        }
        print("通过 · L1–L6 建卡、回执终止、原样重放、采购、分次付款、转存守恒、销售与超收拒绝")

        let use = EntryDraft(kind: .use, source: 0, weight: "0.100", date: Fixture.date, note: "样品用料")
        _ = try await apply(use.review(in: book), by: editor)
        let data = try Fixture.image()
        let image = NewImage(type: "自用单", src: "文件", note: "", bytes: "data:image/png;base64," + data.base64EncodedString())
        let attachment = try book.rows[3].attachmentReview(images: [image], payment: -1, book: book)
        _ = try await apply(attachment, by: editor)
        let file = book.rows[3].files[0]
        try check(try await owner.original(file) == data)
        try await refused(403) { _ = try await viewer.original(file) }
        let remove = try book.rows[3].voidReview(reason: "模拟误记", book: book)
        try await refused(403) { _ = try await editor.submit(PendingWrite(review: remove), book: book) }
        _ = try await apply(remove, by: owner)
        let actual = try await editor.summary()
        try check(actual.net == 11_120 && actual.balances == [4_000, 7_120] && actual.rows.count == 4)
        try check(try await editor.original(actual.rows[3].files[0]) == data)
        print("通过 · L7–L9 自用、凭证字节一致、作废权限、跨设备重新取账")
        let window = try Period(book: actual, from: Fixture.date, to: Fixture.date)
        let totals = try await viewer.report(window)
        try check(totals.openingMg == 2_000 && totals.closingMg == 11_120 && totals.voided == 1)
        try check(totals.purchaseTotal == 745_327 && totals.saleTotal == 80_300)
        try check(totals.received == 50_000 && totals.paid == 500_001 && totals.weights[1] == 3_005)
        print("通过 · 按业务日汇总、转存与支付口径")
        try await refused(403) { _ = try await editor.exportPage(window) }
        try await refused(403) { _ = try await viewer.exportPage(window) }
        var export = try ExportBuffer(book: book)
        try export.append(try await owner.exportPage(window))
        try check(export.next == 0 && String(data: export.data, encoding: .utf8)?.contains("甲料行") == true)
        print("通过 · 同版 CSV 与角色限制")

        let renewal = try await owner.invite(name: "测试移动端", role: .editor, renew: true)
        _ = try await editor.summary()
        let replacement = try await LedgerAPI.login(LoginInput(address: input.origin, code: renewal.code), transport: network)
        try await refused(401) { _ = try await editor.summary() }
        print("通过 · 同名同权限换机授权和旧设备撤销")

        for index in 0..<50 {
            let kind: BusinessKind = index % 2 == 0 ? .deposit : .withdraw
            let item = EntryDraft(kind: kind, source: 0, weight: "0.001", date: Fixture.date)
            let pending = try PendingWrite(review: item.review(in: book))
            let receipt = try await owner.submit(pending, book: book)
            book = try await owner.summary(minimum: receipt.revision)
        }
        try check(book.before == 4 && book.entries == 54 && book.rows.count == 50 && book.net == 11_120)
        let page = try await owner.page(book, before: book.before)
        try check(page.rows.map(\.i) == [0, 1, 2, 3] && page.before == 0)
        print("通过 · L10 同一版本的两页流水连续、无重漏")
        try check(book.dueIn == 30_300 && book.dueOut == 245_326)
        let detail = try await owner.entry(0, in: book)
        try check(detail.id == buy.row?.id)
        let filtered = try await owner.page(book, before: nil, search: Search(q: "甲料行", status: "dueIn"))
        try check(filtered.rows.map(\.i) == [2])
        let results = try await owner.page(book, before: nil, search: Search(status: "valid"), limit: 25)
        try check(results.rows.count == 25 && results.before == 29)
        let older = try await owner.page(book, before: results.before, search: Search(status: "valid"), limit: 25)
        try check(older.rows.last?.i == 28 && older.rows.count == 25 && older.before == 4)
        try await refused(409) { _ = try await owner.report(window) }
        print("通过 · 全账待收待付、按序号查询、跨页搜索、报表与导出权限")
        try await restrictedPayments(owner: owner, editor: replacement, viewer: viewer)
        book = try await owner.summary()
        let exchange = EntryDraft(kind: .exchange, source: 0, weight: "4.002", date: Fixture.date, note: "合成兑换")
        let deduct = try exchange.review(in: book)
        try check(deduct.warnings.contains { $0.contains("我方将欠料 0.001 克") })
        _ = try await apply(deduct, by: replacement)
        try check(book.balances == [-1, 7_120] && book.net == 7_119)
        let unpriced = EntryDraft(kind: .buy, party: 1, source: 0, weight: "0.001", date: Fixture.date)
        let beforeUnpriced = book.dueOut
        _ = try await apply(unpriced.review(in: book), by: owner)
        try check(book.unpriced == 1 && book.dueOut == beforeUnpriced)
        try check(try await viewer.page(book, before: nil, search: Search(status: "unpriced")).rows.count == 1)
        let handmade = EntryDraft(kind: .buy, party: 1, source: 0, weight: "0.500", price: "0.01",
                                  total: "0.02", manual: true, date: Fixture.date, material: "旧料")
        let priced = try handmade.review(in: book)
        try check(handmade.estimate == 1 && priced.command.total == 2 && !priced.warnings.isEmpty)
        let actualPurchase = try await apply(priced, by: owner)
        guard let row = actualPurchase.row else { throw Issue.malformed }
        let additional = PaymentDraft(amount: "0.03", by: Fixture.account, date: Fixture.date)
        let overpay = try await apply(additional.review(row: row, book: book), by: replacement)
        try check(book.overpaid == 1 && book.dueOut == beforeUnpriced)
        try check(try await viewer.page(book, before: nil, search: Search(status: "overpaid")).rows.first?.id == row.id)
        guard let overpaid = overpay.row else { throw Issue.malformed }
        let jpeg = try Fixture.image(type: .jpeg)
        let receipt = NewImage(type: overpaid.attachmentTitle(at: 0), src: "文件", note: "测试凭证",
                               bytes: "data:image/jpeg;base64," + jpeg.base64EncodedString())
        let attached = try await apply(overpaid.attachmentReview(images: [receipt], payment: 0, book: book), by: owner)
        guard let proof = attached.row?.pays.first?.files.first else { throw Issue.malformed }
        try check(try await replacement.original(proof) == jpeg)
        let full = try await viewer.report(Period(book: book, from: Fixture.date, to: Fixture.date))
        try check(full.weights[BusinessKind.exchange.rawValue] == 4_002 && full.unpriced == 1)
        try check(full.closingMg == book.net && book.balances == [500, 7_120])
        print("通过 · 兑换与我方欠料、半分进位、手填金额、未定价和多付筛选、付款凭证原字节")
        guard let other = devices.first(where: { $0.role == .viewer }) else {
            throw CheckFailed(file: #fileID, line: #line)
        }
        try await liveSessions(owner: owner, editor: replacement, viewer: viewer, device: other)
        try await replacement.logout()
        try await refused(401) { _ = try await viewer.summary() }
        print("通过 · 撤销只读设备")
        try await owner.updatePassword(current: input.password, next: UUID().uuidString)
        try await refused(401) { _ = try await owner.summary() }
        print("Apple 原生 HTTP 与隔离 PostgreSQL 联调通过")
    }
}
