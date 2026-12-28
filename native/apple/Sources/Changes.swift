import Foundation

/// A directory command replaces the complete directory. Preserve unrelated edits
/// from the latest ledger but keep the target and the user's original action fixed.
struct DirectoryBaseline: Equatable {
    let id: Int
    let name: String
    let profile: Profile
    let active: Bool
    let opening: Int

    init(_ id: Int, book: Ledger) throws {
        let directory = book.directory
        guard directory.profiles.indices.contains(id), let profile = directory.profiles[id],
              directory.names.indices.contains(id), let name = directory.names[id],
              book.opening.indices.contains(id) else { throw Issue.changed }
        self.id = id
        self.name = name
        self.profile = profile
        self.active = directory.active(id)
        self.opening = book.opening[id]
    }

    func matches(_ book: Ledger, forOpening: Bool = false) -> Bool {
        guard let latest = try? DirectoryBaseline(id, book: book),
              latest.name == name, latest.profile == profile, latest.active == active else { return false }
        return !forOpening || (active && profile.stock && book.canSetOpening && latest.opening == opening)
    }

    var draft: DirectoryDraft {
        DirectoryDraft(original: self, name: name, type: profile.type, stock: profile.stock)
    }
}

struct DirectoryDraft: Equatable {
    var original: DirectoryBaseline?
    var id: Int? { original?.id }
    var name = ""
    var type: ProfileType = .shop
    var stock = true
    var opening = ""

    func review(in book: Ledger) throws -> Review {
        guard book.canWrite, id == nil || book.memberRole.canAdjust else { throw Issue.denied }
        if let original = original {
            guard original.active && original.matches(book) else { throw Issue.changed }
        }
        var dir = book.directory
        let value = try name.checked(.name, label: "名称", limit: 48)
        if dir.names.indices.contains(where: { $0 != id && dir.names[$0]?.nameKey == value.nameKey }) {
            throw Issue("已有同名档案，请换一个名称，或从已有档案中选择。", .name)
        }
        let profile = Profile(type: type, stock: type == .shop || stock)
        var initial = book.opening
        var facts = [Fact("名称", value), Fact("类型", type.title)]
        var notes = [String]()
        if type != .shop { facts.append(Fact("同时存料", stock ? "是" : "否")) }
        if let id = id {
            guard dir.profiles.indices.contains(id), let previous = dir.profiles[id],
                  (previous.type == .shop) == (type == .shop),
                  !previous.stock || profile.stock else { throw Issue.changed }
            if dir.names[id] == value && profile == previous { throw Issue("没有需要保存的改动。", .name) }
            facts.insert(Fact("原名称", dir.name(id)), at: 0)
            facts.insert(Fact("编号", "#\(id + 1)"), at: 0)
            if !previous.stock && profile.stock { dir.cardOrder?.append(id) }
            dir.names[id] = value
            dir.profiles[id] = profile
            notes.append("原编号和历史流水保留。改名后，按档案显示的名称也会更新。")
        } else {
            let mg = try Units.opening(opening)
            guard mg == 0 || (profile.stock && book.canSetOpening) else {
                throw Issue("当前不能填写期初，请核对首笔流水和你的权限。", .weight)
            }
            if profile.stock {
                dir.cardOrder?.append(dir.names.count)
                facts.append(Fact("期初重量", Units.stock(mg)))
                if book.canSetOpening { notes.append("记下第一笔流水后，期初不能再改。") }
            }
            dir.names.append(value)
            dir.profiles.append(profile)
            dir.links.append([])
            initial.append(mg)
            _ = try Units.add(book.net, mg)
        }
        let action = id == nil ? (profile.stock ? "添加存料卡" : "添加往来方") : "修改档案"
        return Review(title: "核对档案", confirm: "确认" + action, success: "档案已保存", facts: facts,
                      notes: notes, command: Command(action: .directory, directory: dir, opening: initial),
                      revision: book.revision)
    }

    static func archive(_ target: DirectoryBaseline, book: Ledger) throws -> Review {
        guard book.memberRole.canAdjust, book.canWrite else { throw Issue.denied }
        guard target.matches(book) else { throw Issue.changed }
        var dir = book.directory
        let id = target.id
        let pause = target.active
        let action = pause ? "停用" : "恢复"
        if pause { dir.archived.append(id) } else { dir.archived.removeAll { $0 == id } }
        var facts = [Fact("档案", "#\(id + 1)  \(dir.name(id))")]
        if dir.isCard(id) { facts.append(Fact("当前结存", Units.stock(book.balance(id)))) }
        return Review(title: action + "档案", confirm: "确认" + action, success: "档案已" + action,
                      facts: facts,
                      notes: [pause ? "停用后，不再用于新单。原编号、历史流水和结存保留。" : "恢复后，可用于新单。"],
                      command: Command(action: .directory, directory: dir, opening: book.opening),
                      revision: book.revision)
    }

    static func changeOpening(_ target: DirectoryBaseline, value: String, book: Ledger) throws -> Review {
        guard target.active && target.profile.stock else {
            throw Issue("只能修改使用中的存料卡。请先核对档案状态。")
        }
        guard book.canSetOpening else {
            throw Issue("已有流水或权限不足，不能再改期初。")
        }
        guard target.matches(book, forOpening: true) else { throw Issue.changed }
        let id = target.id
        let mg = try Units.opening(value)
        var opening = book.opening
        guard opening[id] != mg else { throw Issue("期初没有变动。", .weight) }
        let previous = opening[id]
        opening[id] = mg
        _ = try opening.reduce(0, Units.add)
        return Review(title: "核对期初", confirm: "确认修改期初", success: "期初已更新",
                      facts: [Fact("存料卡", book.directory.name(id)), Fact("原期初", Units.stock(previous)),
                              Fact("新期初", Units.stock(mg))],
                      notes: ["记下第一笔流水后，期初不能再改。"],
                      command: Command(action: .opening, opening: opening), revision: book.revision)
    }
}

struct PaymentDraft: Equatable {
    static let methods = ["现金", "微信", "支付宝", "银行转账", "其他"]
    var amount = ""
    var method = "现金"
    var from = ""
    var to = ""
    var by = ""
    var date = Date()

    func review(row: Entry, book: Ledger) throws -> Review {
        guard book.canWrite else { throw Issue.denied }
        guard row.canSettle else { throw Issue("原单已作废、已收齐或无需收付款。请返回原单核对。") }
        let buy = row.t == .buy
        let value = try Units.money(amount)
        let paid = try Units.add(row.paid, value)
        if !buy && paid > (row.total ?? 0) { throw Issue("本次实收超过剩余金额，请核对。", .amount) }
        guard Self.methods.contains(method) else { throw Issue("请选择收付款方式。", .method) }
        let user = try by.checked(.by, label: "经办人", limit: 20)
        let time = BusinessClock.stamp(date)
        guard time >= "2000-01-01", BusinessClock.day(date) <= BusinessClock.day(),
              buy || time >= row.d else {
            throw Issue(buy ? "付款日期不能晚于今天。" : "收款日期须在销售当天到今天之间。", .day)
        }
        var payment = Settlement(by: user, time: time, amount: value)
        if buy && method == "银行转账" {
            let origin = try from.checked(.from, label: "转出信息", limit: 70)
            let target = try to.checked(.to, label: "收款信息", limit: 70)
            guard origin.utf16.count >= 5 else { throw Issue("转出信息至少填 5 个字。", .from) }
            guard target.utf16.count >= 5 else { throw Issue("收款信息至少填 5 个字。", .to) }
            payment.from = origin
            payment.to = target
        } else if buy {
            payment.method = method
        } else {
            payment.to = method
        }
        var facts = [
            Fact("原单", row.id),
            Fact(buy ? "付给" : "收自", book.directory.name(row.party ?? -1)),
            Fact(buy ? "本次实付" : "本次实收", Units.yuan(value)),
            Fact("方式", method)
        ]
        if let from = payment.from, let to = payment.to {
            facts.append(Fact("转出信息", from))
            facts.append(Fact("收款信息", to))
        }
        let prefix = buy ? "付" : "收"
        facts.append(Fact("原已" + prefix, Units.yuan(row.paid)))
        facts.append(Fact("累计已" + prefix, Units.yuan(paid)))
        var warnings = [String]()
        if let total = row.total {
            let gap = total - paid
            if gap < 0 {
                warnings.append("这张采购单将多付 \(Units.yuan(-gap))，请按实际付款核对。")
            } else {
                facts.append(Fact("之后待" + prefix, Units.yuan(gap)))
            }
        } else {
            warnings.append("这张采购单尚未定价，无法计算剩余待付金额。")
        }
        facts.append(Fact("经办人", user))
        facts.append(Fact("时间", time))
        let day = BusinessClock.day(date) + " "
        let similar = row.pays.contains { $0.amount == value && $0.time.hasPrefix(day) }
            ? "这张单当天已有一笔同额" + row.paymentTerm + "。请核对，确实是另一笔再确认。" : nil
        return Review(title: "核对" + row.paymentTerm, confirm: "确认登记" + row.paymentTerm,
                      success: "已登记" + row.paymentTerm, facts: facts,
                      notes: ["只登记实际款项，不改克重。"], warnings: warnings, similar: similar,
                      command: Command(action: .payment, reference: row.id, payment: .settlement(payment), scope: row.scope(in: book, settlement: true)),
                      revision: book.revision)
    }
}

extension Entry {
    func voidReview(reason: String, book: Ledger) throws -> Review {
        guard book.memberRole.canAdjust && book.canWrite else { throw Issue.denied }
        guard voided == nil else { throw Issue("这张单已作废，请返回核对。") }
        let explanation = try reason.checked(.note, label: "作废原因", limit: 200)
        var facts = [Fact("原单", id), Fact("业务", kindName + " · " + Units.grams(w)),
                     Fact("方向", route(book.directory))]
        if t == .transfer {
            let first = try Units.add(book.balance(a), w)
            facts.append(Fact("转出卡退回后", book.directory.name(a) + " " + Units.stock(first)))
        }
        let next = try Units.add(book.balance(b), t.increases ? -w : w)
        facts.append(Fact("作废后结存", book.directory.name(b) + " " + Units.stock(next)))
        if t.isTrade {
            facts.append(Fact("退出汇总", status))
            facts.append(Fact("原单已" + (t == .buy ? "付" : "收"), Units.yuan(paid)))
        }
        facts.append(Fact("作废原因", explanation))
        return Review(title: "核对作废影响", confirm: "确认作废这张单", success: "原单已作废",
                      facts: facts, notes: ["原单、原因、经办记录和凭证都会保留。"],
                      warnings: ["这张单和它的收付款会退出汇总。作废不会退回实际款项，也不能撤销。"],
                      command: Command(action: .void, reference: id, reason: explanation, scope: scope(in: book)), revision: book.revision)
    }

    func attachmentTitle(at index: Int) -> String {
        index == -1 ? kindName + "单" : "第 \(index + 1) 笔" + paymentTerm
    }

    func attachmentReview(images: [NewImage], payment index: Int, book: Ledger) throws -> Review {
        guard book.canWrite else { throw Issue.denied }
        guard voided == nil, index == -1 || pays.indices.contains(index) else { throw Issue.changed }
        guard (1...9).contains(images.count) else { throw Issue("请选择 1 至 9 张图片。", .images) }
        var facts = [Fact("原单", id), Fact("方向", route(book.directory)),
                     Fact("凭证归属", attachmentTitle(at: index))]
        if index >= 0 {
            facts.append(Fact("对应金额", Units.yuan(pays[index].amount)))
            facts.append(Fact("收付时间", pays[index].time))
        }
        facts.append(Fact("本次补图", "\(images.count) 张"))
        return Review(title: "核对凭证", confirm: "确认补图", success: "凭证已保存", facts: facts,
                      notes: ["保存后，凭证会和这份记录一起保留。"],
                      command: Command(action: .attach, reference: id, payment: .index(index), files: images, scope: scope(in: book)),
                      revision: book.revision)
    }
}
