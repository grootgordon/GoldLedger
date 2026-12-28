import Foundation
import ImageIO
import UniformTypeIdentifiers
#if os(macOS)
import AppKit
#endif

extension HTTPContent {
    static func json(_ body: Data) -> HTTPContent {
        HTTPContent(mime: "application/json", length: Int64(body.count), body: body)
    }
}

struct CheckFailed: Error {
    let file: String
    let line: Int
}

func check(_ condition: Bool, file: String = #fileID, line: Int = #line) throws {
    guard condition else { throw CheckFailed(file: file, line: line) }
}

func rejected(_ operation: () throws -> Void, file: String = #fileID, line: Int = #line) throws {
    do { try operation() } catch { return }
    throw CheckFailed(file: file, line: line)
}

func refused(_ status: Int, _ operation: () async throws -> Void,
             file: String = #fileID, line: Int = #line) async throws {
    do { try await operation() } catch ServiceFailure.status(let received) where received == status { return }
    throw CheckFailed(file: file, line: line)
}

actor TestVault: SessionVault {
    var value: Credential?
    var writable = true

    init(_ initial: Credential? = nil, writable: Bool = true) {
        self.value = initial
        self.writable = writable
    }

    func load() -> Credential? { value }

    func setWritable(_ enabled: Bool) { writable = enabled }

    func save(_ credential: Credential?) throws {
        if !writable { throw Issue("Test vault unavailable") }
        value = credential
    }
}

enum Fixture {
    static let day = "2026-01-02"
    static var date: Date { BusinessClock.date(day)! }
    static let directory = Directory(names: ["本店库存", "甲料行"],
                                     profiles: [Profile(type: .shop, stock: true), Profile(type: .company, stock: true)],
                                     links: [[], []], labels: [], archived: [])
    static let account = "测试甲"
    static let origin = "https://ledger.example.org"
    static let token = String(repeating: "c", count: 64)
    static let user = Credential(origin: origin, token: token)

    static var login: LoginInput {
        LoginInput(mode: .password, address: origin, username: account, password: UUID().uuidString, remember: true)
    }

    static func entry(index: Int = 0, kind: BusinessKind = .deposit,
                      paid: [Payment] = [], voided: String? = nil) -> Entry {
        Entry(id: "CR260102-" + String(format: "%03d", index + 1), i: index, t: kind,
              a: kind == .buy || kind == .transfer ? 1 : 0, b: 0, d: day, w: 1_500, note: "合成测试",
              price: kind.isTrade ? 800 : nil, total: kind.isTrade ? 120_000 : nil, buyer: kind == .sell ? 1 : nil,
              material: nil, direct: nil, pays: paid, files: [], logs: [[account, day + " 12:00", "登记"]], voided: voided)
    }

    static func book(count: Int = 0, revision: Int? = nil, role: LedgerRole = .owner,
                     directory: Directory = Fixture.directory, opening: [Int] = [2_000, 0]) -> Ledger {
        let start = max(0, count - 50)
        let rows = (start..<count).map { entry(index: $0) }
        var balances = opening
        if !balances.isEmpty { balances[0] += count * 1_500 }
        return Ledger(revision: revision ?? count + 2, entries: count, opening: opening,
                      balances: balances, directory: directory, before: start,
                      rows: rows, username: account, receipts: true, role: role, paired: false,
                      dueIn: 0, dueOut: 0, unpriced: 0, overpaid: 0)
    }

    static func image(width: Int = 18, height: Int = 16, type: UTType = .png, noise: Bool = false) throws -> Data {
        guard let context = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { throw Issue("缺少合成测试图片环境。") }
        context.setFillColor(red: 0, green: 0.4, blue: 0.36, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        if noise, let storage = context.data {
            let bytes = width * height * 4
            arc4random_buf(storage, bytes)
            let pixels = storage.assumingMemoryBound(to: UInt8.self)
            for alpha in stride(from: 3, to: bytes, by: 4) { pixels[alpha] = 255 }
        }
        let data = NSMutableData()
        guard let image = context.makeImage(),
              let output = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil)
        else { throw Issue("无法生成合成图片。") }
        CGImageDestinationAddImage(output, image, nil)
        guard CGImageDestinationFinalize(output) else { throw Issue("无法生成合成图片。") }
        return data as Data
    }
}

@main
struct Checks {
    @MainActor static func main() {
        #if os(macOS) && GL_LOCAL_TEST
        if CommandLine.arguments.contains(where: { ["--render", "--measure", "--press"].contains($0) }) {
            _ = NSApplication.shared
            NSApp.setActivationPolicy(.prohibited)
            Task { await run(); exit(0) }
            NSApp.run()
            exit(1)
        }
        #endif
        Task { await run(); exit(0) }
        dispatchMain()
    }

    @MainActor static func run() async {
        do {
            #if os(macOS) && GL_LOCAL_TEST
            if CommandLine.arguments.contains("--press") {
                try await measurePress()
                return
            }
            if CommandLine.arguments.contains("--render") {
                guard CommandLine.arguments.count == 3 else { throw Issue.malformed }
                try await visual(CommandLine.arguments[2])
                return
            }
            #endif
            if CommandLine.arguments.contains("--cross-native") {
                try await crossNative()
                return
            }
            if CommandLine.arguments.contains("--postgres") {
                try await integration()
                return
            }
            if CommandLine.arguments.contains("--production") {
                try await production()
                return
            }
            try values()
            try ledger()
            try contracts()
            try photos()
            try await recovery()
            print("Apple 原生单元与会话测试通过")
        } catch let failure as CheckFailed {
            print("检查失败 \(failure.file) #\(failure.line)")
            exit(1)
        } catch let failure as ServiceFailure {
            print("服务检查失败 \(failure)")
            exit(1)
        } catch let failure as Issue {
            let reason = [Issue.malformed, .changed, .tooLarge, .denied, .offline, .incompatible]
                .first(where: { $0 == failure })?.message ?? "本地输入或返回值校验失败。"
            print(reason)
            exit(1)
        } catch {
            print("检查中止。未输出任何请求、凭据或业务数据。")
            exit(1)
        }
    }

    static func values() throws {
        try check(try Units.weight(" １２.３４５ ") == 12_345)
        try check(try Units.weight(".001") == 1)
        try check(try Units.opening("－0.100") == -100)
        try check(try Units.money("0.01") == 1)
        try check(try Units.price("736.1250") == 7_361_250)
        try check(try Units.estimatedTotal(weight: 10_125, price: 7_361_250) == 745_327)
        try check(try Units.estimatedTotal(weight: 1_005, price: 7_990_000) == 80_300)
        try check(try Units.estimatedTotal(weight: 1, price: 50_000) == 1)
        try rejected { _ = try Units.estimatedTotal(weight: Units.maxWeight, price: Units.maxPrice) }
        try rejected { _ = try Units.add(Units.maxSafe, 1) }
        try rejected { _ = try Units.add(Int.max, 10) }
        for input in ["", ".", "0", "-1", "1.0001", "1,0", "1e3", "+1", "1 2", "NaN", "2..2", "999999999"] {
            try rejected { _ = try Units.weight(input) }
        }
        try check(Units.grams(-5) == "-0.005 克")
        try check(Units.yuan(745_327) == "7,453.27 元")
        try check(BusinessClock.day(Fixture.date) == Fixture.day)
        try check(BusinessClock.date("2026-02-29") == nil)
        try check(BusinessClock.date("2024-02-29") != nil)
        try check(try Origin("LEDGER.example.org:443/").url.absoluteString == Fixture.origin)
        try check(try Origin("https://127.0.0.1:444").url.absoluteString == "https://127.0.0.1:444")
        for invalid in ["", "http://ledger.example.org", "example.org/a", "example.org#x", "example.org?x",
                        "127.1", "127.00.0.1", "127.256.0.1", "127.0.0.0x1", "0x7f000001", "ledger.1",
                        "example.org:0", "example.org:99999", "a@example.org", "a..b", "https://.example.org",
                        "https://example.org//", "example.org:/", "https://%65xample.org", "example.org:04"] {
            try rejected { _ = try Origin(invalid) }
        }
        let input = LoginInput(address: Fixture.origin, code: "０１２３４ ５６７８９")
        try check(try input.request().1["code"] == "0123456789")
        try rejected { _ = try LoginInput(address: Fixture.origin, code: "123").request() }
        try rejected { _ = try Credential(origin: Fixture.origin, token: "invalid").validated() }
        try check(try ReceiptMarker.make(revision: 1).valid)
        let later = Date(timeIntervalSince1970: Fixture.date.timeIntervalSince1970 + 86_400)
        try check(BusinessClock.recent(Fixture.date, now: later) == "2026-01-02 00:00")
        print("通过 · 单位、四舍五入、日期、来源与输入边界")
    }

    static func ledger() throws {
        let book = try Fixture.book().checked()
        _ = try Fixture.book(role: .legacy).checked()
        var grant = book
        grant.role = nil
        try rejected { _ = try grant.checked() }
        grant.role = .owner
        grant.paired = nil
        try rejected { _ = try grant.checked() }
        grant.paired = true
        for role in LedgerRole.allCases {
            grant.role = role
            if role == .editor || role == .viewer {
                _ = try grant.checked()
            } else {
                try check(!grant.canWrite)
                try rejected { _ = try grant.checked() }
            }
        }
        let purchase = EntryDraft(kind: .buy, party: 1, source: 1, weight: "10.125", price: "736.1250", date: Fixture.date)
        let plan = try purchase.review(in: book)
        try check(plan.command.total == 745_327)
        let operation = try PendingWrite(review: plan)
        let object = try JSONSerialization.jsonObject(with: operation.body!) as? [String: Any]
        try check(object?["w"] as? Int == 10_125)
        try check(object?["price"] as? Double == 736.125)
        try check(object?["buyer"] == nil)
        try check(object?["operationId"] as? String == operation.marker.id)
        try check(operation.marker != (try PendingWrite(review: plan)).marker)
        try check(PendingWrite(restoring: operation.marker).body == nil)
        var edited = purchase
        edited.manual = true
        edited.total = "1.23"
        edited.weight = "9"
        try check(try edited.review(in: book).command.total == 123)
        edited.price = ""
        edited.manual = false
        try check(try edited.review(in: book).command.total == nil)
        edited.kind = .sell
        try rejected { _ = try edited.review(in: book) }
        edited.kind = .use
        try rejected { _ = try edited.review(in: book) }
        edited.note = "样品用料"
        try check(try edited.review(in: book).warnings.contains { $0.contains("我方将欠料") })
        edited.kind = .transfer
        edited.destination = edited.source
        try rejected { _ = try edited.review(in: book) }
        edited.destination = 0
        try check(try edited.review(in: book).command.a == 1)
        try check(try edited.review(in: book).command.b == 0)
        edited.kind = .deposit
        edited.date = Date().addingTimeInterval(2 * 86_400)
        try rejected { _ = try edited.review(in: book) }
        try rejected { _ = try purchase.review(in: Fixture.book(role: .viewer)) }
        try rejected { _ = try DirectoryDraft(name: "甲料行 ").review(in: book) }
        try rejected { _ = try DirectoryDraft(name: "乙料行", opening: "1").review(in: Fixture.book(role: .editor)) }
        let original = try DirectoryBaseline(0, book: book)
        try rejected { _ = try DirectoryDraft.archive(original, book: Fixture.book(role: .editor)) }
        try rejected { _ = try DirectoryDraft.changeOpening(original, value: "3", book: Fixture.book(count: 1)) }
        let sale = Fixture.entry(kind: .sell)
        try rejected { _ = try PaymentDraft(amount: "1200.01", by: Fixture.account).review(row: sale, book: book) }
        try rejected { _ = try sale.voidReview(reason: "原因", book: Fixture.book(role: .editor)) }
        let buy = Fixture.entry(kind: .buy)
        let overpaid = try PaymentDraft(amount: "1200.01", by: Fixture.account).review(row: buy, book: book)
        try check(overpaid.warnings.first?.contains("0.01 元") == true)
        let older = try Fixture.book(count: 52).checked()
        let page = Page(revision: older.revision, before: 0,
                        rows: [Fixture.entry(), Fixture.entry(index: 1)], entries: older.entries)
        try check(try page.checked(in: older, before: 2, limit: 50, filtered: false).rows.count == 2)
        try rejected { _ = try page.checked(in: book, before: 2, limit: 50, filtered: false) }
        try rejected { _ = try page.checked(in: older, before: 3, limit: 50, filtered: false) }
        let mixed = Page(revision: older.revision, before: 0, rows: [Fixture.entry(), Fixture.entry()])
        try rejected { _ = try mixed.checked(in: older, before: 2, limit: 50, filtered: true) }
        print("通过 · 七类业务、手填金额、档案权限、支付边界与分页")
    }
}
