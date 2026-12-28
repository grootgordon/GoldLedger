import Foundation
import Security

enum Action: String, Codable {
    case directory, opening, create, payment, attach, void
}

struct Settlement: Codable, Equatable {
    let by: String
    let time: String
    let amount: Int
    var method: String?
    var from: String?
    var to: String?
}

struct NewImage: Codable, Equatable {
    let type: String
    let src: String
    let note: String
    let bytes: String
}

/// A payment index in an attachment command is a number. In a settlement command it is an object.
enum PaymentTarget: Encodable {
    case index(Int)
    case settlement(Settlement)
    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .index(let index): try container.encode(index)
        case .settlement(let payment): try container.encode(payment)
        }
    }
}

struct PostingScope: Encodable {
    let names: [String]
    var debit: Int?
    var changes: Int?
    var mode: PostingMode?
}

extension Entry {
    func scope(in book: Ledger, settlement: Bool = false) -> PostingScope? {
        guard book.objectWrites == true else { return nil }
        let ids = [a, b] + (buyer.map { [$0] } ?? [])
        return PostingScope(names: ids.map(book.directory.name), changes: logs.count,
                            mode: settlement ? book.postingMode : nil)
    }
}

struct Command: Encodable {
    let action: Action
    var directory: Directory?
    var opening: [Int]?
    var t: BusinessKind?
    var a, b, w: Int?
    var d, note: String?
    var price: Decimal?
    var total, buyer: Int?
    var material: String?
    var manual: Bool?
    var direct: Bool?
    var reference, reason: String?
    var payment: PaymentTarget?
    var files: [NewImage]?
    var revision: Int?
    var operationId: String?
    var scope: PostingScope?
}

struct Fact: Equatable, Identifiable {
    var id: String { title }
    let title: String
    let value: String
    init(_ title: String, _ value: String) {
        self.title = title
        self.value = value
    }
}

/// The confirmation screen and the exact command are built together from the same snapshot.
struct Review {
    let title: String
    let confirm: String
    let success: String
    var facts: [Fact]
    var notes = [String]()
    var warnings = [String]()
    var similar: String?
    let command: Command
    let revision: Int
}

struct ReceiptMarker: Codable, Equatable {
    let id: String
    let revision: Int

    static func make(revision: Int) throws -> ReceiptMarker {
        var bytes = [UInt8](repeating: 0, count: 16)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            throw Issue("无法准备本次保存，请重新核对后再试。")
        }
        return ReceiptMarker(id: bytes.map { String(format: "%02x", $0) }.joined(), revision: revision)
    }

    var valid: Bool { id.isHex(count: 32) && (0..<Int(Int32.max)).contains(revision) }
}

/// Store the minimal marker alongside an existing secure session. The request stays in memory.
struct PendingWrite {
    let marker: ReceiptMarker
    var body: Data?
    var review: Review?

    init(restoring marker: ReceiptMarker) {
        self.marker = marker
    }

    init(review: Review) throws {
        let marker = try ReceiptMarker.make(revision: review.revision)
        var command = review.command
        command.operationId = marker.id
        command.revision = command.scope == nil ? marker.revision : nil
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes, .sortedKeys]
        let body = try encoder.encode(command)
        guard body.count <= 32 * 1024 * 1024 else { throw Issue("本次内容超过 32 MiB，请分批补图。", .images) }
        self.marker = marker
        self.body = body
        self.review = review
    }
}

struct BeforePosting: Codable {
    let revision: Int
    let entries: Int
    let balances: [Int]
}

struct Commit: Codable {
    let revision: Int
    let balances: [Int]
    var row: Entry?
    var directory: Directory?
    var opening: [Int]?
    var summary: Ledger?
    var operationId: String?
    var before: BeforePosting?
    var ticket: SubmissionTicket?

    func checked(for pending: PendingWrite, book: Ledger) throws -> Commit {
        guard pending.marker.valid, book.revision >= pending.marker.revision,
              revision >= pending.marker.revision, revision <= Int(Int32.max),
              balances.allSatisfy(Units.safe) else { throw Issue.malformed }
        _ = try balances.reduce(0, Units.add)
        if let ticket = ticket {
            guard operationId == pending.marker.id, ticket.number > 0,
                  pending.review == nil || pending.review?.command.scope?.mode == ticket.mode else { throw Issue.malformed }
            if ticket.mode == .approval && ticket.state != .approved {
                guard [.pending, .rejected, .withdrawn].contains(ticket.state), balances.isEmpty,
                      row == nil, directory == nil, opening == nil, summary == nil, before == nil else { throw Issue.malformed }
                return self
            }
            guard (ticket.mode == .approval && ticket.state == .approved) ||
                (ticket.mode == .review && ticket.state == .reviewing) else { throw Issue.malformed }
        } else if let mode = pending.review?.command.scope?.mode, mode != .direct { throw Issue.malformed }
        guard revision > pending.marker.revision else { throw Issue.malformed }
        let scoped = before != nil || operationId != nil
        if let request = pending.review?.command, scoped != (request.scope != nil) { throw Issue.malformed }
        if scoped {
            guard let prior = before, operationId == pending.marker.id, row != nil,
                  prior.revision == revision - 1, (0...prior.revision).contains(prior.entries),
                  prior.balances.count == balances.count, prior.balances.allSatisfy(Units.safe) else {
                throw Issue.malformed
            }
            if prior.revision == book.revision {
                guard prior.entries == book.entries, prior.balances == book.balances else { throw Issue.malformed }
            } else if prior.revision > book.revision {
                guard prior.entries >= book.entries, prior.balances.count >= book.balances.count else { throw Issue.malformed }
            }
            if book.revision == revision && book.balances != balances { throw Issue.malformed }
        } else if revision != pending.marker.revision + 1 { throw Issue.malformed }
        let original = book.revision == pending.marker.revision
        if let row = row {
            guard directory == nil && opening == nil else { throw Issue.malformed }
            try row.validate(in: book.directory)
            let count = before?.entries ?? book.entries
            guard (original || scoped) ? row.i <= count : row.i < count,
                  balances.indices.contains(row.b), balances.indices.contains(row.a),
                  row.buyer.map({ balances.indices.contains($0) }) ?? true else { throw Issue.malformed }
            if let command = pending.review?.command {
                try validate(row, for: command, role: book.memberRole)
                if let debit = command.scope?.debit {
                    guard before?.balances[row.t == .transfer ? row.a : row.b] == debit else { throw Issue.malformed }
                }
                if let changes = command.scope?.changes, row.logs.count != changes + 1 { throw Issue.malformed }
            }
            if scoped || (original && pending.review != nil) {
                let creating = pending.review.map { $0.command.action == .create } ?? (row.logs.count == 1)
                guard creating ? row.i == count : row.i < count else { throw Issue.malformed }
                if scoped && (row.logs.isEmpty || creating != (row.logs.count == 1)) { throw Issue.malformed }
                let direction = creating ? 1 : row.voided == nil ? 0 : -1
                var expected = before?.balances ?? book.balances
                guard expected.count == balances.count else { throw Issue.malformed }
                if row.t == .transfer { expected[row.a] = try Units.add(expected[row.a], -direction * row.w) }
                let change = direction * (row.t.increases ? row.w : -row.w)
                expected[row.b] = try Units.add(expected[row.b], change)
                guard balances == expected else { throw Issue.malformed }
            }
        } else {
            guard let dir = directory, let initial = opening else { throw Issue.malformed }
            try dir.validate(opening: initial, balances: balances)
            if let command = pending.review?.command {
                guard command.opening == initial else { throw Issue.malformed }
                if command.action == .directory, let submitted = command.directory {
                    guard submitted.names == dir.names, submitted.profiles == dir.profiles,
                          submitted.labels == dir.labels, submitted.links == dir.links,
                          submitted.archived == dir.archived, submitted.cardOrder == dir.cardOrder else {
                        throw Issue.malformed
                    }
                    if original {
                        let expected = book.balances + initial.dropFirst(book.balances.count)
                        guard balances == expected else { throw Issue.malformed }
                    }
                } else if command.action == .opening {
                    guard initial == balances else { throw Issue.malformed }
                } else { throw Issue.malformed }
            }
        }
        return self
    }

    private func validate(_ row: Entry, for command: Command, role: LedgerRole) throws {
        if command.action == .create {
            guard command.t == row.t, command.w == row.w, command.a == row.a, command.b == row.b,
                  command.d == row.d, command.buyer == row.buyer, command.total == row.total,
                  command.material == row.material, command.price == row.price,
                  (command.note ?? "") == row.note, command.direct == row.direct, row.voided == nil,
                  row.pays.isEmpty, row.files.isEmpty else { throw Issue.malformed }
            return
        }
        guard command.reference == row.id else { throw Issue.malformed }
        switch command.action {
        case .payment:
            guard row.voided == nil, case .settlement(let input)? = command.payment, let result = row.pays.last,
                  input.by == result.by, input.time == result.time, input.amount == result.amount,
                  input.method == result.method, result.files.isEmpty else { throw Issue.malformed }
            let redacted = !role.canAdjust && row.t == .buy && input.method == nil &&
                result.from == nil && result.to == nil
            if !redacted {
                guard input.from == nil || input.from == result.from,
                      input.to == nil || input.to == result.to else { throw Issue.malformed }
            }
        case .attach:
            guard row.voided == nil, case .index(let target)? = command.payment, let files = command.files,
                  target == -1 || row.pays.indices.contains(target), !files.isEmpty else { throw Issue.malformed }
            let saved = (target == -1 ? row.files : row.pays[target].files).suffix(files.count)
            guard saved.count == files.count else { throw Issue.malformed }
            for (request, result) in zip(files, saved) {
                guard request.src == result.src, request.type == result.type, request.note == (result.note ?? ""),
                      request.bytes.utf8.count == result.chars else { throw Issue.malformed }
            }
        case .void:
            guard command.reason != nil, command.reason == row.voided else { throw Issue.malformed }
        default: throw Issue.malformed
        }
    }
}

struct EntryDraft: Equatable {
    var kind: BusinessKind
    var party: Int?
    var source: Int?
    var destination: Int?
    var weight = ""
    var price = ""
    var total = ""
    var manual = false
    var date = Date()
    var note = ""
    var material = ""
    var direct = false

    var estimate: Int? {
        guard kind.isTrade, let grams = try? Units.weight(weight), let unit = try? Units.price(price) else { return nil }
        return try? Units.estimatedTotal(weight: grams, price: unit)
    }

    var partyLabel: String { kind == .buy ? "向谁买" : "卖给谁" }

    func review(in book: Ledger) throws -> Review {
        guard book.canWrite else { throw Issue.denied }
        let dir = book.directory
        guard !direct || kind == .buy else { throw Issue.malformed }
        var facts = [Fact("业务", direct ? "直送采购" : kind.label)]
        var notes = [String]()
        var warnings = [String]()
        var partyID: Int?
        if kind.isTrade {
            guard let id = party, dir.active(id), dir.isParty(id) else {
                throw Issue("请先选择\(partyLabel)。", .party)
            }
            partyID = id
            facts.append(Fact(partyLabel, dir.name(id)))
        }
        guard let source = source, dir.active(source), dir.isCard(source) else {
            throw Issue("请先选择\(kind == .transfer ? "转出卡" : "存料卡")。", .source)
        }
        let a = kind == .buy ? partyID : source
        let b: Int
        if kind == .transfer {
            guard let target = destination, dir.active(target), dir.isCard(target), target != source else {
                throw Issue("请选择不同的转入卡。", .destination)
            }
            b = target
        } else {
            b = source
        }
        let mass = try Units.weight(weight)
        facts.append(Fact("本次重量", Units.grams(mass)))
        var command = Command(action: .create, t: kind, a: a, b: b, w: mass)
        if direct {
            guard a != b else { throw Issue("直送采购的卖方和收料卡不能相同。请另选收料卡，或关闭直送采购。", .source) }
            command.direct = true
            notes.append("只增加收料卡的结存，卖方卡不动。无需另记转存。")
        }

        func effect(_ id: Int, delta: Int, title: String) throws {
            let previous = book.balance(id)
            let next = try Units.add(previous, delta)
            let change = delta > 0 ? "增加" : "减少"
            facts.append(Fact(title, "\(dir.name(id))\n\(change) \(Units.grams(mass))"))
            facts.append(Fact(title + "结存", "\(Units.stock(previous)) → \(Units.stock(next))"))
            if next < 0 && delta < 0 {
                warnings.append("在「\(dir.name(id))」这张卡上，我方将欠料 \(Units.grams(-next))，请核对重量。")
            }
        }

        if kind == .transfer {
            try effect(source, delta: -mass, title: "转出卡")
            try effect(b, delta: mass, title: "转入卡")
            notes.append("全账不变，只记一单。")
        } else {
            let delta = kind.increases ? mass : -mass
            try effect(b, delta: delta, title: direct ? "收料卡" : kind.increases ? "存入卡" : "扣料卡")
            _ = try Units.add(book.net, delta)
        }
        if kind.isTrade {
            if kind == .sell { command.buyer = partyID }
            if !price.cleaned.isEmpty {
                let scaled = try Units.price(price)
                command.price = Units.priceValue(scaled)
                facts.append(Fact("单价", Units.unitPrice(scaled)))
                if !manual { command.total = try Units.estimatedTotal(weight: mass, price: scaled) }
            }
            if manual {
                command.total = try Units.money(total, field: .total)
                command.manual = true
                if let estimate = estimate, estimate != command.total {
                    warnings.append("按原单总额记账。自动计算为 \(Units.yuan(estimate))，两者不同，请再次核对。")
                }
            }
            if let total = command.total {
                facts.append(Fact(kind == .buy ? "应付" : "应收", Units.yuan(total) + (manual ? "（手填）" : "")))
                notes.append("实际\(kind == .buy ? "付款" : "收款")在原单下单独登记。")
            } else if kind == .sell {
                throw Issue("销售必须有总额。请填单价或按原单填写总额。", .price)
            } else {
                facts.append(Fact("应付", "未定价"))
                warnings.append("这张采购单不计入待付金额。请确认确实还没有定价。")
            }
            if !material.isEmpty {
                guard ["板料", "旧料", "散料"].contains(material) else { throw Issue.malformed }
                command.material = material
                facts.append(Fact("料型", material))
            }
        }

        let day = BusinessClock.day(date)
        guard day >= "2000-01-01", day <= BusinessClock.day() else { throw Issue("业务日期不能晚于今天。", .day) }
        command.d = day
        facts.append(Fact("业务日期", day))
        let label = kind == .use || kind == .exchange ? "用途" : "备注"
        let memo = try note.checked(.note, label: label, limit: 120, required: kind == .use)
        command.note = memo
        if !memo.isEmpty { facts.append(Fact(label, memo)) }
        if !kind.isTrade && kind != .transfer { notes.append(kind.help) }
        if book.entries == 0 { warnings.append("记下第一笔流水后，期初不能再改。") }
        let other = book.rows.last { row in
            row.voided == nil && row.t == kind && row.d == day && row.a == a && row.b == b &&
                (kind != .sell || row.buyer == partyID) && (row.direct ?? false) == direct &&
                row.w == mass && row.total == command.total
        }
        let similar = other.map { "可能已记过。相似单号 \($0.id)。请核对原单，确实是另一笔再确认。" }
        if book.objectWrites == true, let sender = a {
            let parties = [sender, b] + (command.buyer.map { [$0] } ?? [])
            let debit = kind == .transfer || !kind.increases ? book.balance(source) : nil
            command.scope = PostingScope(names: parties.map(dir.name), debit: debit, mode: book.postingMode)
        }
        return Review(title: "核对这一笔", confirm: "确认记账", success: "已记账", facts: facts,
                      notes: notes, warnings: warnings, similar: similar, command: command, revision: book.revision)
    }
}
