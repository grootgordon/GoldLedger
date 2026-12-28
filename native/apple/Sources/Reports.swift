import Foundation

struct Period: Encodable, Hashable {
    var revision: Int
    var from: String
    var to: String
    var before: Int?

    init(book: Ledger, from: Date, to: Date) throws {
        self.revision = book.revision
        self.from = BusinessClock.day(from)
        self.to = BusinessClock.day(to)
        guard self.from >= "2000-01-01", self.to <= BusinessClock.day(), self.from <= self.to else {
            throw Issue("请核对起止日期，结束日期不能早于开始日期或晚于今天。", .day)
        }
    }
}

struct Report: Codable {
    let revision: Int
    let from: String
    let to: String
    let openingMg: Int
    let closingMg: Int
    let weights: [Int]
    let counts: [Int]
    let purchaseTotal: Int
    let saleTotal: Int
    let received: Int
    let paid: Int
    let unpriced: Int
    let voided: Int

    func checked(_ period: Period) throws -> Report {
        guard revision == period.revision && from == period.from && to == period.to,
              weights.count == BusinessKind.allCases.count, counts.count == weights.count,
              Units.safe(openingMg) && Units.safe(closingMg) else { throw Issue.malformed }
        let money = [purchaseTotal, saleTotal, received, paid, unpriced, voided]
        guard (money + weights + counts).allSatisfy({ Units.safe($0) && $0 >= 0 }) else { throw Issue.malformed }
        var closing = Decimal(openingMg)
        for type in BusinessKind.allCases where type != .transfer {
            let weight = weights[type.rawValue]
            closing += Decimal(type.increases ? weight : -weight)
        }
        guard closing == Decimal(closingMg) else { throw Issue("期初和本期变化与期末不符，请停止导出，联系管理人核对。") }
        return self
    }
}

struct ExportPage: Codable {
    let revision: Int
    let csv: String
    let before: Int
}

/// Retain only complete, version-bound pages. The file exporter is presented after completion.
struct ExportBuffer {
    private(set) var data = Data()
    private(set) var next: Int?
    let revision: Int
    let entries: Int

    init(book: Ledger) throws {
        guard book.memberRole.canAdjust else { throw Issue.denied }
        revision = book.revision
        entries = book.entries
    }

    mutating func append(_ page: ExportPage) throws {
        guard page.revision == revision, next != 0, page.before >= 0,
              page.before == 0 || page.before < (next ?? entries),
              !page.csv.isEmpty else { throw Issue.malformed }
        // Some Foundation versions strip a leading BOM while decoding the JSON string.
        // Validate the header and restore exactly one BOM on page one.
        let hasBOM = page.csv.hasPrefix("\u{FEFF}")
        let text = hasBOM ? page.csv.dropFirst() : page.csv[...]
        if next == nil {
            guard text.hasPrefix("业务日期,单号,") else { throw Issue.malformed }
            data.append(contentsOf: [0xEF, 0xBB, 0xBF])
        } else if hasBOM || text.hasPrefix("业务日期,单号,") {
            throw Issue.malformed
        }
        guard page.csv.utf8.count <= 64 * 1_024 * 1_024 - data.count else {
            throw Issue("所选期间的文件超过 64 MiB，请缩短日期范围，分次导出。")
        }
        data.append(contentsOf: text.utf8)
        next = page.before
    }
}
