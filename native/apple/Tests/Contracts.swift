import Foundation
import UniformTypeIdentifiers

extension Checks {
    static func directoryConcurrency() throws {
        let original = try DirectoryBaseline(1, book: Fixture.book())
        var edit = original.draft
        edit.name = "乙料行"
        let inactive = try DirectoryDraft.archive(original, book: Fixture.book()).command.directory
        guard let paused = inactive else { throw Issue.malformed }
        let current = Fixture.book(revision: 3, directory: paused)
        try check(!paused.active(1))
        let restore = try DirectoryBaseline(1, book: current)
        try rejected { _ = try DirectoryDraft.archive(original, book: current) }
        try rejected { _ = try DirectoryDraft.archive(restore, book: Fixture.book()) }
        try check(try DirectoryDraft.archive(restore, book: current).command.directory == Fixture.directory)
        try rejected { _ = try DirectoryDraft.changeOpening(restore, value: "1", book: current) }
        try rejected { _ = try edit.review(in: current) }
        for field in 0...2 {
            var changed = Fixture.directory
            switch field {
            case 0: changed.names[1] = "丙料行"
            case 1: changed.profiles[1]?.type = .person
            default: changed.profiles[1]?.stock = false
            }
            let updated = Fixture.book(revision: 3, directory: changed)
            try rejected { _ = try edit.review(in: updated) }
            try rejected { _ = try DirectoryDraft.archive(original, book: updated) }
            try rejected { _ = try DirectoryDraft.changeOpening(original, value: "1", book: updated) }
        }
        let updated = Fixture.book(revision: 3, opening: [2_000, 100])
        try rejected { _ = try DirectoryDraft.changeOpening(original, value: "1", book: updated) }
        try check(try edit.review(in: updated).command.opening == updated.opening)
        var unrelated = Fixture.directory
        unrelated.names[0] = "库存甲"
        let changed = Fixture.book(revision: 3, directory: unrelated, opening: [1_800, 0])
        try check(try edit.review(in: changed).command.directory?.names == ["库存甲", "乙料行"])
        try check(try DirectoryDraft.changeOpening(original, value: "1", book: changed).command.opening == [1_800, 1_000])
    }

    static func approvalPreview() throws {
        var data: [String: Any] = ["number": 1, "member": "模拟经办", "mode": "approval", "state": "pending",
            "submitted": "2026-01-02 10:00", "voided": false, "action": "payment", "t": 5, "direct": false,
            "names": ["本店库存", "本店库存", "甲料行"], "d": "2026-01-02 09:00", "w": 400,
            "reference": "测试原单", "total": 5000, "amount": 4000, "afterDue": 1000]
        func decode() throws -> WorkItem {
            try JSONDecoder().decode(WorkItem.self, from: JSONSerialization.data(withJSONObject: data))
        }
        let payment = try decode()
        try check(payment.valid(manager: true) && payment.canApprove && payment.route == "向 甲料行 收款，克重不变")
        try check(payment.summary(approve: true).contains("原单号 测试原单"))
        try check(payment.effect == "通过后待收 10.00 元。")
        for amount in [-1, 1001, 9_007_199_254_740_992] {
            data["afterDue"] = amount
            try check(try !decode().valid(manager: true))
        }
        data.removeValue(forKey: "afterDue")
        try check(try decode().effect == nil)
        data["blocked"] = "remaining"
        try check(try !decode().valid(manager: false))
        data["remaining"] = 200
        let stale = try decode()
        try check(stale.valid(manager: true) && !stale.canApprove && stale.warning)
        try check(stale.effect == "收款超过余款。当前还可收 2.00 元。")
        for field in ["blocked", "remaining", "reference", "amount"] { data.removeValue(forKey: field) }
        data["action"] = "create"
        data["afterDebit"] = -200
        let sale = try decode()
        try check(sale.valid(manager: true) && sale.canApprove && sale.warning)
        try check(sale.summary(approve: true).contains("本店库存 我方欠料 0.200 克"))
    }

    static func contracts() throws {
        try approvalPreview()
        try directoryConcurrency()
        // An independent decimal oracle covers both sides of the integer split and half-cent ties.
        let weights = [1, 2, 99, 499, 500, 999, 1_000, 1_005, 10_125, 99_999, 100_000, 100_001,
                       999_999, 99_999_999, Units.maxWeight - 1, Units.maxWeight]
        let prices = [1, 999, 49_999, 50_000, 50_001, 100_000, 7_361_250, 7_990_000,
                      10_000_000, 99_999_999, Units.maxPrice - 1, Units.maxPrice]
        for weight in weights {
            for price in prices {
                var exact = Decimal(weight) * Decimal(price) / 100_000
                var nearest = Decimal()
                NSDecimalRound(&nearest, &exact, 0, .plain)
                if nearest > 0 && nearest <= Decimal(Units.maxMoney) {
                    let total = try Units.estimatedTotal(weight: weight, price: price)
                    try check(Decimal(total) == nearest)
                } else {
                    try rejected { _ = try Units.estimatedTotal(weight: weight, price: price) }
                }
            }
        }
        try check(BusinessClock.date("2000-01-01") != nil)
        let excessiveYear = String(repeating: "9", count: 18) + "-01-01"
        for invalid in ["2026-2-20", "2026-02-30", excessiveYear, "1999-12-31"] {
            try check(BusinessClock.date(invalid) == nil)
        }
        let book = Fixture.book()
        var login = Fixture.login
        try check(!login.changeAddress(Fixture.origin) && !login.password.isEmpty)
        try check(login.changeAddress("https://second.example.org"))
        try check(login.code.isEmpty && login.password.isEmpty && login.username.isEmpty)
        let deposit = try EntryDraft(kind: .deposit, source: 0, weight: "1.5", date: Fixture.date,
                                     note: "合成测试").review(in: book)
        try check(deposit.similar == nil)
        let previous = Fixture.book(count: 55)
        var repeatEntry = EntryDraft(kind: .deposit, source: 0, weight: "1.500", date: Fixture.date)
        try check(try repeatEntry.review(in: previous).similar?.contains(Fixture.entry(index: 54).id) == true)
        repeatEntry.source = 1
        try check(try repeatEntry.review(in: previous).similar == nil)
        repeatEntry.source = 0
        repeatEntry.weight = "1.501"
        try check(try repeatEntry.review(in: previous).similar == nil)
        let part = Payment(by: Fixture.account, time: Fixture.day + " 16:42", amount: 850,
                           method: "现金", from: nil, to: nil, files: [])
        let previousBill = Fixture.entry(kind: .buy, paid: [part])
        var repeatPay = PaymentDraft(amount: "8.50", method: "微信", by: Fixture.account, date: Fixture.date)
        try check(try repeatPay.review(row: previousBill, book: book).similar?.contains("同额付款") == true)
        repeatPay.amount = "8.51"
        try check(try repeatPay.review(row: previousBill, book: book).similar == nil)
        repeatPay.amount = "8.5"
        repeatPay.date = Fixture.date.addingTimeInterval(86_400)
        try check(try repeatPay.review(row: previousBill, book: book).similar == nil)
        let operation = try PendingWrite(review: deposit)
        let receipt = Commit(revision: 3, balances: [3_500, 0], row: Fixture.entry())
        _ = try receipt.checked(for: operation, book: book)
        let incorrect = [
            Commit(revision: 3, balances: [3_501, 0], row: Fixture.entry()),
            Commit(revision: 3, balances: [3_500, 0], row: Fixture.entry(index: 1)),
            Commit(revision: 4, balances: [3_500, 0], row: Fixture.entry()),
            Commit(revision: 3, balances: [3_500, 0], row: Fixture.entry(kind: .withdraw))
        ]
        for bad in incorrect { try rejected { _ = try bad.checked(for: operation, book: book) } }
        for kind in BusinessKind.allCases {
            let draft = EntryDraft(kind: kind, party: kind.isTrade ? 1 : nil, source: 0,
                                   destination: kind == .transfer ? 1 : nil, weight: "1.000",
                                   price: kind.isTrade ? "8" : "", date: Fixture.date, note: "合成测试")
            let command = try draft.review(in: book).command
            try check(command.action == .create && command.w == 1_000 && command.t == kind)
            try check(command.a == (kind == .buy ? 1 : 0))
            try check(command.b == (kind == .transfer ? 1 : 0))
            try check(command.total == (kind.isTrade ? 800 : nil))
            try check(command.buyer == (kind == .sell ? 1 : nil))
            try rejected { _ = try draft.review(in: Fixture.book(role: .viewer)) }
        }
        var direct = EntryDraft(kind: .buy, party: 1, source: 0, weight: "0.001", price: "10", date: Fixture.date)
        let ordinary = try JSONEncoder().encode(direct.review(in: book).command)
        try check((try JSONSerialization.jsonObject(with: ordinary) as? [String: Any])?["direct"] == nil)
        direct.direct = true
        let review = try direct.review(in: book)
        try check(review.command.direct == true && review.command.a == 1 && review.command.b == 0)
        try check(review.notes.contains { $0.contains("无需另记转存") })
        direct.source = 1
        try rejected { _ = try direct.review(in: book) }
        direct.kind = .sell
        direct.source = 0
        try rejected { _ = try direct.review(in: book) }
        let account = Fixture.book(role: .editor)
        try check(try DirectoryDraft(name: "乙料行", type: .company).review(in: account).command.opening == [2_000, 0, 0])
        var edit = try DirectoryBaseline(0, book: account).draft
        edit.name = "其他库存"
        try rejected { _ = try edit.review(in: account) }
        try check(!account.memberRole.canAdjust && !account.memberRole.canInvite)
        let viewer = Fixture.book(role: .viewer)
        let visible = Payment(by: Fixture.account, time: Fixture.day + " 09:00", amount: 10,
                              method: nil, from: "甲行转出", to: "乙行收款", files: [])
        let hidden = Payment(by: Fixture.account, time: Fixture.day + " 09:00", amount: 10,
                             method: nil, from: nil, to: nil, files: [])
        let redacted = try JSONDecoder().decode(Payment.self, from: JSONEncoder().encode(hidden))
        try check(redacted.description(for: .buy) == "银行转账")
        try check(visible.description(for: .sell) == "方式未记录")
        for role in LedgerRole.allCases {
            try check((visible.transferDetails(for: .buy, role: role) != nil) == role.canAdjust)
            try check(redacted.transferDetails(for: .buy, role: role) == nil)
            try check(visible.transferDetails(for: .sell, role: role) == nil)
        }
        try rejected { _ = try PaymentDraft(amount: "1", by: Fixture.account).review(row: Fixture.entry(kind: .buy), book: viewer) }
        try rejected { _ = try Fixture.entry().attachmentReview(images: [], payment: -1, book: viewer) }
        try rejected { _ = try ExportBuffer(book: viewer) }
        try rejected { _ = try ExportBuffer(book: account) }

        let period = try Period(book: book, from: Fixture.date, to: Fixture.date)
        let report = Report(revision: book.revision, from: Fixture.day, to: Fixture.day,
                            openingMg: 2_000, closingMg: 11_120, weights: [10_125, 3_005, 0, 0, 0, 1_005, 0],
                            counts: [1, 1, 0, 0, 0, 1, 0], purchaseTotal: 745_327, saleTotal: 80_300,
                            received: 50_000, paid: 500_001, unpriced: 0, voided: 1)
        _ = try report.checked(period)
        var changed = period
        changed.revision += 1
        try rejected { _ = try report.checked(changed) }

        let history = Fixture.book(count: 3)
        var export = try ExportBuffer(book: history)
        let header = "业务日期,单号,业务\r\n"
        let row = "2026-01-02,CD000001,存入\r\n"
        let first = ExportPage(revision: history.revision, csv: "\u{FEFF}" + header + row, before: 2)
        try export.append(first)
        let partial = export.data
        try rejected { try export.append(first) }
        try rejected { try export.append(ExportPage(revision: history.revision, csv: header + row, before: 1)) }
        try rejected { try export.append(ExportPage(revision: history.revision + 1, csv: row, before: 0)) }
        try check(partial == export.data && export.next == 2)
        let last = ExportPage(revision: history.revision, csv: row + row, before: 0)
        try export.append(last)
        try check(export.next == 0 && export.data == Data(("\u{FEFF}" + header + row + row + row).utf8))
        try rejected { try export.append(last) }

        let marker = try ReceiptMarker.make(revision: 42)
        let credential = Credential(origin: Fixture.origin, token: Fixture.token, pending: marker)
        let payload = try JSONEncoder().encode(credential)
        let record = try JSONSerialization.jsonObject(with: payload) as? [String: Any]
        let pending = record?["pending"] as? [String: Any]
        try check(record?.keys.sorted() == ["origin", "pending", "token"])
        try check(pending?.keys.sorted() == ["id", "revision"])
        try check(try JSONDecoder().decode(Credential.self, from: payload).validated() == credential)
        try check(!ReceiptMarker(id: marker.id, revision: -1).valid)
        try check(!ReceiptMarker(id: marker.id, revision: Int.max).valid)
        print("通过 · 192 组金额对照、七类方向、只读和记账权限、回执字段与同版导出")
    }

    static func photos() throws {
        let png = try Fixture.image()
        let jpeg = try Fixture.image(type: .jpeg)
        let photo = try Photo.selected(png, source: "文件")
        let camera = try Photo.selected(jpeg, source: "拍照")
        try check(photo.original == "data:image/png;base64," + png.base64EncodedString())
        try check(camera.original == "data:image/jpeg;base64," + jpeg.base64EncodedString())
        try check(try photo.selectedPreview().width == 18)
        try check(try camera.selectedPreview().height == 16)
        try Photo.ensureRoom(Array(repeating: photo, count: 9))
        try rejected { try Photo.ensureRoom(Array(repeating: photo, count: 10)) }
        try rejected { _ = try Photo.selected(Data("测试".utf8), source: "照片") }
        let excessive = try Fixture.image(width: 8_193, height: 1)
        try rejected { _ = try Photo.selected(excessive, source: "文件") }
        try check(try Photo.readable(excessive).width <= 3_072)
        let tooBig = Data(repeating: 0, count: Photo.maxBytes + 1)
        try rejected { _ = try Photo.selected(tooBig, source: "照片") }

        let directory = URL(fileURLWithPath: NSTemporaryDirectory(), isDirectory: true)
            .appendingPathComponent("gl-synthetic-" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: directory) }
        try rejected { _ = try Photo.read(directory) }
        let file = directory.appendingPathComponent("synthetic.png")
        try png.write(to: file)
        try check(try Photo.read(file) == png)
        try tooBig.write(to: file)
        try rejected { _ = try Photo.read(file) }
        print("通过 · 合成 PNG、JPEG、按字节回读、尺寸、容量与张数限制")
    }
}
