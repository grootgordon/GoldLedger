import Foundation

enum InputField: Hashable {
    case address, code, username, password, nextPassword, confirmPassword
    case name, party, source, destination, weight, price, total, day, note, amount, method, by, from, to, images
}

/// Never show transport error text, URLs, form contents or response bodies in an error banner.
struct Issue: LocalizedError, Equatable {
    let message: String
    var field: InputField?
    var errorDescription: String? { message }

    init(_ message: String, _ field: InputField? = nil) {
        self.message = message
        self.field = field
    }

    static let malformed = Issue("账本数据不完整，请重新核对。")
    static let changed = Issue("账本有更新，请先核对变化。")
    static let tooLarge = Issue("数字超出账本范围，请检查单位和小数点。")
    static let denied = Issue("当前权限无法完成此操作，请联系管理账本的人。")
    static let offline = Issue("连接中断，请检查网络后再试。")
    static let incompatible = Issue("此服务不支持保存结果核对，请先升级联网服务。")
}

extension String {
    var cleaned: String { trimmingCharacters(in: .whitespacesAndNewlines) }
    var nameKey: String { cleaned.precomposedStringWithCompatibilityMapping.lowercased() }
    var halfWidth: String { applyingTransform(.fullwidthToHalfwidth, reverse: false) ?? self }
    var asciiDigits: Bool { !isEmpty && utf8.allSatisfy { (48...57).contains($0) } }

    func checked(_ field: InputField, label: String, limit: Int, required: Bool = true) throws -> String {
        let value = cleaned
        guard !required || !value.isEmpty else { throw Issue("请填写\(label)。", field) }
        guard value.utf16.count <= limit, !value.contains("\0") else {
            throw Issue("\(label)最多填写 \(limit) 个字。", field)
        }
        return value
    }
}

enum BusinessClock {
    static let zone = TimeZone(identifier: "Asia/Shanghai") ?? TimeZone(secondsFromGMT: 8 * 3600)!
    static let calendar: Calendar = {
        var value = Calendar(identifier: .gregorian)
        value.timeZone = zone
        return value
    }()
    static let first = calendar.date(from: DateComponents(year: 2000, month: 1, day: 1))!

    static func day(_ date: Date = Date()) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    static func date(_ day: String) -> Date? {
        guard day.utf8.count == 10 else { return nil }
        let fields = day.split(separator: "-").compactMap { Int($0) }
        guard fields.count == 3, (2000...9999).contains(fields[0]),
              (1...12).contains(fields[1]), (1...31).contains(fields[2]),
              let value = calendar.date(from: DateComponents(year: fields[0], month: fields[1], day: fields[2])),
              self.day(value) == day else { return nil }
        return value
    }

    static func time(_ date: Date) -> String {
        let c = calendar.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }

    static func stamp(_ date: Date) -> String { "\(day(date)) \(time(date))" }

    static func recent(_ date: Date, now: Date = Date()) -> String {
        day(date) == day(now) ? time(date) : stamp(date)
    }

    static func isoDate(_ value: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.date(from: value) ?? ISO8601DateFormatter().date(from: value)
    }
}

/// Weight is milligrams, money is cents and unit prices are ten-thousandths of a yuan.
/// The wire protocol uses yuan only for unit prices. Never convert typed amounts through Double.
enum Units {
    static let maxWeight = 99_999_999_000
    static let maxMoney = 99_999_999_900
    static let maxPrice = 9_999_990_000
    static let maxSafe = (1 << 53) - 1

    static func number(_ raw: String, digits: Int, max: Int, field: InputField,
                       label: String, zero: Bool = false, signed: Bool = false) throws -> Int {
        let normalized = raw.cleaned.halfWidth
        guard !normalized.isEmpty else { throw Issue("请填写\(label)。", field) }
        let negative = signed && normalized.hasPrefix("-")
        let text = negative ? String(normalized.dropFirst()) : normalized
        let parts = text.split(separator: ".", omittingEmptySubsequences: false)
        let integral = String(parts.first ?? "")
        let fractional = parts.count == 2 ? String(parts[1]) : ""
        guard parts.count <= 2, integral.asciiDigits || (integral.isEmpty && !fractional.isEmpty),
              fractional.isEmpty || fractional.asciiDigits, fractional.count <= digits else {
            throw Issue("\(label)请填数字，最多保留 \(digits) 位小数。", field)
        }
        let padding = String(repeating: "0", count: digits - fractional.count)
        guard let value = Int(integral + fractional + padding), value <= max else {
            throw Issue("\(label)超出范围，请检查单位和小数点。", field)
        }
        guard zero || value > 0 else { throw Issue("\(label)要大于 0。", field) }
        return negative ? -value : value
    }

    static func weight(_ text: String) throws -> Int {
        try number(text, digits: 3, max: maxWeight, field: .weight, label: "重量")
    }

    static func opening(_ text: String) throws -> Int {
        if text.cleaned.isEmpty { return 0 }
        return try number(text, digits: 3, max: maxWeight, field: .weight, label: "期初重量",
                          zero: true, signed: true)
    }

    static func money(_ text: String, field: InputField = .amount) throws -> Int {
        try number(text, digits: 2, max: maxMoney, field: field, label: field == .total ? "总额" : "金额")
    }

    static func price(_ text: String) throws -> Int {
        try number(text, digits: 4, max: maxPrice, field: .price, label: "单价")
    }

    static func estimatedTotal(weight: Int, price: Int) throws -> Int {
        guard (1...maxWeight).contains(weight), (1...maxPrice).contains(price) else { throw Issue.tooLarge }
        // Split before multiplying. The unreduced product can exceed 64 bits.
        let value = weight / 100_000 * price + (weight % 100_000 * price + 50_000) / 100_000
        guard (1...maxMoney).contains(value) else {
            throw Issue("自动计算的总额超出范围，请核对重量和单价，或按原单填写总额。", .price)
        }
        return value
    }

    static func add(_ lhs: Int, _ rhs: Int) throws -> Int {
        let result = lhs.addingReportingOverflow(rhs)
        guard !result.overflow && safe(result.partialValue) else { throw Issue.tooLarge }
        return result.partialValue
    }

    static func safe(_ number: Int) -> Bool { (-maxSafe...maxSafe).contains(number) }

    static func format(_ value: Int, digits: Int, grouped: Bool = false) -> String {
        let raw = String(value.magnitude)
        let padded = String(repeating: "0", count: Swift.max(0, digits + 1 - raw.count)) + raw
        var whole = String(padded.dropLast(digits))
        if grouped {
            var remaining = whole[...]
            var blocks = [String]()
            while !remaining.isEmpty {
                blocks.append(String(remaining.suffix(3)))
                remaining = remaining.dropLast(Swift.min(3, remaining.count))
            }
            whole = blocks.reversed().joined(separator: ",")
        }
        let fraction = digits > 0 ? "." + padded.suffix(digits) : ""
        return (value < 0 ? "-" : "") + whole + fraction
    }

    static func grams(_ value: Int) -> String { "\(format(value, digits: 3, grouped: true)) 克" }
    static func stock(_ value: Int) -> String {
        value < 0 ? "我方欠料 " + grams(Int(clamping: value.magnitude)) : grams(value)
    }
    static func yuan(_ value: Int) -> String { "\(format(value, digits: 2, grouped: true)) 元" }
    static func unitPrice(_ value: Int) -> String { "\(format(value, digits: 4, grouped: true)) 元/克" }
    static func priceValue(_ value: Int) -> Decimal { Decimal(value) / Decimal(10_000) }
}
