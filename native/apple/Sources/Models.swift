import Foundation

enum LedgerRole: String, Codable, CaseIterable {
    case owner, editor, viewer, legacy

    var title: String {
        switch self {
        case .owner: return "管理账本"
        case .editor: return "记账"
        case .viewer: return "只读"
        case .legacy: return "原账本账号"
        }
    }

    var canWrite: Bool { self != .viewer }
    var canAdjust: Bool { self == .owner || self == .legacy }
    var canInvite: Bool { self == .owner }
}

enum BusinessKind: Int, Codable, CaseIterable, Identifiable {
    case buy, transfer, deposit, withdraw, exchange, sell, use
    var id: Int { rawValue }
    var isTrade: Bool { self == .buy || self == .sell }
    var increases: Bool { self == .buy || self == .deposit || self == .transfer }

    var title: String {
        switch self {
        case .buy: return "采购"
        case .transfer: return "转存"
        case .deposit: return "存入"
        case .withdraw: return "取出"
        case .exchange: return "兑换"
        case .sell: return "销售"
        case .use: return "自用"
        }
    }

    var label: String {
        switch self {
        case .buy: return "采购（买入）"
        case .sell: return "销售（卖出）"
        case .transfer: return "转存（换地方）"
        case .deposit: return "存入（账外转入）"
        case .withdraw: return "取出（转到账外）"
        case .exchange, .use: return title
        }
    }

    var help: String {
        switch self {
        case .buy: return "记下卖方、存放地和要付的钱。"
        case .sell: return "记下买方、扣料卡和要收的钱。"
        case .transfer: return "两张卡之间换地方，全账不变，只记一单。"
        case .deposit: return "增加全账，不登记采购款。"
        case .withdraw: return "减少全账。仍留在账内请用转存。"
        case .exchange: return "用料换物，扣除克重，工费另记。"
        case .use: return "扣除本次用料，需要填写用途。"
        }
    }

    var stockPrompt: String {
        switch self {
        case .buy: return "存到哪里"
        case .transfer: return "从哪里转出"
        case .deposit: return "存入哪张卡"
        case .withdraw: return "从哪张卡取出"
        case .sell, .exchange, .use: return "从哪张卡扣料"
        }
    }
}

enum ProfileType: String, Codable, CaseIterable {
    case shop = "本店", company = "公司", person = "个人", unspecified = "未分类"
    var title: String { self == .shop ? "本店库存" : rawValue }
}

struct Profile: Codable, Equatable {
    var type: ProfileType
    var stock: Bool
}

struct Directory: Codable, Equatable {
    var names: [String?]
    var profiles: [Profile?]
    var links: [[Int]]
    var labels: [String?]
    var archived: [Int]
    var cardOrder: [Int]?
    var legacyBuyers: [Int]?

    func name(_ id: Int) -> String {
        guard names.indices.contains(id), let name = names[id] else { return "档案不可用" }
        return name
    }

    func active(_ id: Int) -> Bool {
        profiles.indices.contains(id) && profiles[id] != nil && !archived.contains(id)
    }

    func isCard(_ id: Int) -> Bool { profiles.indices.contains(id) && profiles[id]?.stock == true }

    func isParty(_ id: Int) -> Bool {
        guard profiles.indices.contains(id), let item = profiles[id] else { return false }
        return item.type != .shop
    }

    var allCards: [Int] { cardOrder ?? profiles.indices.filter(isCard) }
    var allParties: [Int] { profiles.indices.filter(isParty) }
    private func current(_ ids: [Int]) -> [Int] {
        let hidden = Set(archived)
        return ids.filter { !hidden.contains($0) }
    }

    var cards: [Int] { current(allCards) }
    var parties: [Int] { current(allParties) }

    func validate(opening: [Int], balances: [Int]) throws {
        let size = names.count
        guard profiles.count == size, links.count == size, opening.count == size, balances.count == size,
              Set(archived).count == archived.count, opening.allSatisfy(Units.safe), balances.allSatisfy(Units.safe),
              archived.allSatisfy({ names.indices.contains($0) && names[$0] != nil }) else { throw Issue.malformed }
        if let order = cardOrder {
            let cards = profiles.indices.filter(isCard)
            guard order.count == cards.count, Set(order) == Set(cards) else { throw Issue.malformed }
        }
        for id in names.indices {
            guard (profiles[id] == nil) == (names[id] == nil),
                  isCard(id) || (profiles[id]?.type != .shop && opening[id] == 0 && balances[id] == 0),
                  links[id].allSatisfy({ labels.indices.contains($0) && labels[$0] != nil }) else {
                throw Issue.malformed
            }
        }
        _ = try balances.reduce(0, Units.add)
    }
}

struct Evidence: Codable, Identifiable, Equatable {
    let asset: String
    let who: String
    let time: String
    let type: String
    let src: String
    let note: String?
    let chars: Int
    var id: String { asset }

    var valid: Bool { asset.isHex(count: 32) && (1...14_000_000).contains(chars) }
}

struct Payment: Codable, Equatable {
    let by: String
    let time: String
    let amount: Int
    let method: String?
    let from: String?
    let to: String?
    let files: [Evidence]

    func description(for kind: BusinessKind) -> String {
        if kind == .sell {
            guard let destination = to, PaymentDraft.methods.contains(destination) else { return "方式未记录" }
            return destination
        }
        return method ?? "银行转账"
    }

    func transferDetails(for kind: BusinessKind, role: LedgerRole) -> [Fact]? {
        guard role.canAdjust, kind == .buy, method == nil,
              let source = from, let recipient = to, !source.isEmpty, !recipient.isEmpty else { return nil }
        return [Fact("转出", source), Fact("收款", recipient)]
    }
}

struct Entry: Codable, Identifiable, Equatable {
    let id: String
    let i: Int
    let t: BusinessKind
    let a: Int
    let b: Int
    let d: String
    let w: Int
    let note: String
    let price: Decimal?
    let total: Int?
    let buyer: Int?
    let material: String?
    let direct: Bool?
    let pays: [Payment]
    let files: [Evidence]
    let logs: [[String]]
    let voided: String?

    var kindName: String { direct == true ? "直送采购" : t.title }
    var paymentTerm: String { t == .buy ? "付款" : "收款" }
    var paid: Int { pays.reduce(0) { $0 + $1.amount } }
    var due: Int? { total.map { $0 - paid } }
    var party: Int? { t == .buy ? a : buyer }
    var canSettle: Bool { voided == nil && t.isTrade && (t == .buy || (due ?? 0) > 0) }
    var evidenceCount: Int { pays.reduce(files.count) { $0 + $1.files.count } }
    var status: String {
        if voided != nil { return "已作废" }
        guard t.isTrade else { return t == .transfer ? "全账不变" : (t.increases ? "增加" : "减少") }
        guard let gap = due else { return "未定价" }
        if gap == 0 { return "已结清" }
        if gap < 0 { return "多付 " + Units.yuan(-gap) }
        return (t == .buy ? "待付 " : "待收 ") + Units.yuan(gap)
    }

    func route(_ directory: Directory) -> String {
        switch t {
        case .buy:
            if direct == true { return "\(directory.name(a))直送\(directory.name(b))" }
            return "向\(directory.name(a))买，存入\(directory.name(b))"
        case .sell: return "卖给\(directory.name(buyer ?? -1))，从\(directory.name(b))扣料"
        case .transfer: return "从\(directory.name(a))转到\(directory.name(b))"
        case .deposit: return "存入\(directory.name(b))"
        case .withdraw, .exchange, .use: return "从\(directory.name(b))扣料"
        }
    }

    func validate(in directory: Directory) throws {
        guard !id.isEmpty, id.utf16.count <= 64, i >= 0, BusinessClock.date(d) != nil,
              directory.isCard(b), (1...Units.maxWeight).contains(w),
              t == .buy ? directory.isParty(a) : t == .transfer ? directory.isCard(a) && a != b : a == b,
              t == .sell ? directory.isParty(buyer ?? -1) && total != nil : buyer == nil,
              direct != true || (t == .buy && a != b),
              t.isTrade || (total == nil && price == nil && pays.isEmpty),
              files.allSatisfy(\.valid), logs.allSatisfy({ $0.count == 3 }) else { throw Issue.malformed }
        if let amount = total, !(1...Units.maxMoney).contains(amount) { throw Issue.malformed }
        if let value = price, !(value > 0 && value <= 999_999) { throw Issue.malformed }
        var sum = 0
        for payment in pays {
            guard (1...Units.maxMoney).contains(payment.amount), payment.files.allSatisfy(\.valid) else {
                throw Issue.malformed
            }
            sum = try Units.add(sum, payment.amount)
        }
        if t == .sell && sum > (total ?? 0) { throw Issue.malformed }
    }
}

struct Ledger: Codable, Equatable {
    let revision: Int
    let entries: Int
    let opening: [Int]
    let balances: [Int]
    let directory: Directory
    let before: Int
    let rows: [Entry]
    let username: String
    let receipts: Bool
    var role: LedgerRole?
    var paired: Bool?
    var dueIn: Int?
    var dueOut: Int?
    var unpriced: Int?
    var overpaid: Int?
    var objectWrites: Bool?
    var postingMode: PostingMode?
    var workOpen: Bool?

    var workHeader: String? {
        guard let mode = postingMode, let open = workOpen else { return nil }
        return mode.rawValue + (open ? ".1" : ".0")
    }

    func partyChanged(_ id: Int, since old: Ledger) -> Bool {
        directory.name(id) != old.directory.name(id) || directory.active(id) != old.directory.active(id)
            || directory.isCard(id) != old.directory.isCard(id)
    }

    private var knownAccess: Bool {
        guard let source = paired, let grant = role else { return false }
        return !source || grant == .viewer || grant == .editor
    }
    var memberRole: LedgerRole { knownAccess ? (role ?? .viewer) : .viewer }
    var net: Int { balances.reduce(0, +) }
    var canWrite: Bool { memberRole.canWrite && receipts }
    var canSetOpening: Bool { memberRole.canAdjust && entries == 0 && receipts }

    func balance(_ id: Int) -> Int {
        balances.indices.contains(id) ? balances[id] : 0
    }

    func checked(minimum: Int = 0, expected: Ledger? = nil) throws -> Ledger {
        if let current = expected,
           current.username != username || current.role != role || current.paired != paired {
            throw ServiceFailure.status(401)
        }
        if postingMode == nil && workOpen != nil { throw Issue.malformed }
        if let mode = postingMode {
            guard workOpen != nil, objectWrites == true, memberRole == .editor || (memberRole == .owner && mode == .direct)
            else { throw Issue.malformed }
        }
        guard minimum >= 0, revision >= minimum, revision <= Int(Int32.max), (0...revision).contains(entries),
              before == max(0, entries - 50), rows.count == entries - before,
              !username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, receipts, knownAccess,
              [dueIn, dueOut, unpriced, overpaid].compactMap({ $0 }).allSatisfy({ Units.safe($0) && $0 >= 0 }) else {
            throw receipts ? Issue.malformed : Issue.incompatible
        }
        try directory.validate(opening: opening, balances: balances)
        try validatePage(rows, start: before)
        return self
    }

    func validatePage(_ rows: [Entry], start: Int) throws {
        var references = Set<String>()
        for (offset, row) in rows.enumerated() {
            guard row.i == start + offset, references.insert(row.id).inserted else { throw Issue.malformed }
            try row.validate(in: directory)
        }
    }
}

struct Page: Codable {
    let revision: Int
    let before: Int
    let rows: [Entry]
    var entries: Int?

    func checked(in book: Ledger, before end: Int, limit: Int, filtered: Bool) throws -> Page {
        guard revision == book.revision, end <= book.entries, end >= 0,
              (0...1000).contains(limit), rows.count <= limit, before >= 0 else { throw Issue.malformed }
        if filtered {
            var next = end
            for row in rows.reversed() {
                guard row.i < next else { throw Issue.malformed }
                try row.validate(in: book.directory)
                next = row.i
            }
            guard before == 0 || (before == rows.first?.i && before < end) else { throw Issue.malformed }
        } else {
            guard entries == book.entries, before == max(0, end - limit), rows.count == end - before else {
                throw Issue.malformed
            }
            try book.validatePage(rows, start: before)
        }
        return self
    }
}

struct Search: Codable, Equatable, Hashable {
    var q: String?
    var t: BusinessKind?
    var card: Int?
    var from: String?
    var to: String?
    var status: String?

    var filtered: Bool { self != Search() }
}

struct Device: Codable, Identifiable {
    let id: Int
    let username: String
    let role: LedgerRole
    let device: String
    let current: Bool
    let created: String
    let expires: String
}

struct Invitation: Codable {
    let code: String
    let expires: String
}

extension String {
    func isHex(count: Int) -> Bool {
        utf8.count == count && utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }
}
