import SwiftUI

enum PostingMode: String, Codable, CaseIterable {
    case direct, review, approval
    var label: String {
        switch self {
        case .direct: return "直接记账"
        case .review: return "事后复核"
        case .approval: return "审核后记账"
        }
    }
    var help: String {
        switch self {
        case .direct: return "提交就入账，无需审核。"
        case .review: return "提交就入账，管理人稍后核对。"
        case .approval: return "提交后先交给管理人，审核通过才会入账。"
        }
    }
}

enum SubmissionState: String, Codable {
    case pending, approved, rejected, withdrawn, reviewing, reviewed
    var label: String {
        switch self {
        case .pending: return "已送审，尚未入账"
        case .approved: return "已通过并入账"
        case .rejected: return "已驳回，未入账"
        case .withdrawn: return "已撤回，未入账"
        case .reviewing: return "已入账，待复核"
        case .reviewed: return "已复核"
        }
    }
}

struct SubmissionTicket: Codable {
    let number: Int
    let mode: PostingMode
    let state: SubmissionState
}

struct WorkMember: Decodable, Identifiable {
    let id: Int
    let username: String
    let mode: PostingMode
}

struct WorkItem: Decodable, Identifiable {
    var id: Int { number }
    let number: Int
    let mode: PostingMode
    let state: SubmissionState
    let member, submitted, action, d: String
    let reference, decided, by, reason, note, material: String?
    let handledBy, method, from, to: String?
    let names: [String]
    let t: BusinessKind
    let voided, direct: Bool
    let w: Int
    let amount, total: Int?
    let price: Decimal?
    let afterDebit, afterDue, remaining: Int?
    let blocked: String?

    var heading: String {
        if let amount = amount { return (t == .sell ? "收款　" : "付款　") + Units.yuan(amount) }
        return (direct ? "直送采购" : t.title) + "　" + Units.grams(w)
    }

    var route: String {
        if amount != nil { return (t == .sell ? "向 \(names[2]) 收款" : "付给 \(names[0])") + "，克重不变" }
        switch t {
        case .buy: return "向 \(names[0]) 采购，存入 \(names[1])"
        case .transfer: return "从 \(names[0]) 转到 \(names[1])，全账克重不变"
        case .deposit: return "存入 \(names[1])"
        case .sell: return "卖给 \(names[2])，从 \(names[1]) 扣料"
        default: return "从 \(names[1]) 扣料"
        }
    }

    var canApprove: Bool { state == .pending && blocked == nil && !voided }
    var warning: Bool { blocked != nil || voided || (afterDebit ?? 0) < 0 || (afterDue ?? 0) < 0 }
    var effect: String? {
        switch blocked {
        case "member": return "提交人已不能记账，暂不能通过。"
        case "party": return "涉及的档案已变化，请核对后重新提交。"
        case "voided": return "原单已作废，不能再入账。"
        case "changed": return "原单已变化，请核对后重新提交。"
        case "weight": return "扣料卡的结存已变化，请核对后重新提交。"
        case "remaining":
            guard let left = remaining else { return nil }
            return "收款超过余款。当前还可收 " + Units.yuan(left) + "。"
        default: break
        }
        if voided { return "原单已作废。" }
        if let left = afterDebit {
            let card = names[t == .transfer ? 0 : 1]
            return "通过后，" + card + (left < 0 ? " 我方欠料 " + Units.grams(-left) : " 余料 " + Units.grams(left)) + "。"
        }
        if let left = afterDue {
            if left == 0 { return t == .sell ? "通过后已收齐。" : "通过后已付清。" }
            if left < 0 { return "通过后多付 " + Units.yuan(-left) + "。" }
            return (t == .sell ? "通过后待收 " : "通过后待付 ") + Units.yuan(left) + "。"
        }
        return nil
    }

    func summary(approve: Bool) -> String {
        let sum = amount == nil ? (total.map { "\n金额 " + Units.yuan($0) } ?? "") : ""
        let original = amount == nil ? "" : (reference.map { "\n原单号 " + $0 } ?? "")
        let impact = approve ? (effect.map { $0 + "\n" } ?? "") : ""
        return "\(member) · 申请 \(number)\n\(heading)\(sum)\(original)\n\(route)\n" + impact
    }

    var facts: [Fact] {
        var list = [Fact("申请", String(number)), Fact("提交人", member), Fact("提交时间", submitted),
                    Fact("业务时间", d), Fact("业务方向", route)]
        if amount != nil { list.append(Fact("原单重量", Units.grams(w))) }
        if let price = price { list.append(Fact("单价", "\(price) 元/克")) }
        if let total = total { list.append(Fact(amount == nil ? "本单金额" : "原单金额", Units.yuan(total))) }
        let info: [(String, String?)] = [("原单号", reference), ("料型", material), ("收付方式", method),
            ("经办人", handledBy), ("从", from), ("到", to), ("备注", note), ("处理人", by),
            ("处理时间", decided), ("驳回原因", reason)]
        for (name, value) in info {
            if let value = value, !value.isEmpty { list.append(Fact(name, value)) }
        }
        return list
    }

    func valid(manager: Bool) -> Bool {
        guard number > 0, !member.isEmpty, w > 0, Units.safe(w),
              names.count == (t == .sell ? 3 : 2), names.allSatisfy({ !$0.isEmpty }) else { return false }
        if action == "payment" {
            guard t.isTrade, let amount = amount, amount > 0, Units.safe(amount), reference?.isEmpty == false else { return false }
        } else if action != "create" || amount != nil { return false }
        if let total = total, total <= 0 || !Units.safe(total) { return false }
        if let blocked = blocked {
            guard state == .pending, ["member", "party", "voided", "changed", "weight", "remaining"].contains(blocked) else { return false }
        }
        if blocked == "remaining" {
            guard t == .sell, let left = remaining, let amount = amount, left >= 0, left < amount else { return false }
        } else if remaining != nil { return false }
        if let left = afterDebit {
            guard canApprove, amount == nil, t != .buy, t != .deposit, Units.safe(left) else { return false }
        }
        if let left = afterDue {
            guard canApprove, let amount = amount, let total = total, Units.safe(left),
                  left <= total - amount, t != .sell || left >= 0 else { return false }
        }
        if !manager && (from != nil || to != nil) { return false }
        switch mode {
        case .direct: return false
        case .approval:
            if state == .reviewing || state == .reviewed { return false }
        case .review:
            if state != .reviewing && state != .reviewed { return false }
        }
        if state == .pending || state == .reviewing { return by == nil && decided == nil }
        return by != nil && decided != nil
    }
}

struct WorkList: Decodable {
    let mode: PostingMode
    let manager: Bool
    let members: [WorkMember]
    let items: [WorkItem]
    let next: Int?

    func checked() throws -> WorkList {
        guard manager || members.isEmpty, items.count <= 40,
              Set(members.map(\.id)).count == members.count,
              members.allSatisfy({ $0.id > 0 && !$0.username.isEmpty }),
              items.allSatisfy({ $0.valid(manager: manager) }),
              zip(items, items.dropFirst()).allSatisfy({ $0.number > $1.number }),
              next == nil || (items.count == 40 && next == items.last?.number) else { throw Issue.malformed }
        return self
    }
}

struct WorkAction: Encodable {
    enum Verb: String, Encodable {
        case approve, reject, withdraw, review, policy
        var title: String {
            switch self {
            case .approve: return "通过并入账"
            case .reject: return "驳回申请"
            case .withdraw: return "撤回申请"
            case .review: return "确认复核"
            case .policy: return "调整记账方式"
            }
        }
        var success: String {
            switch self {
            case .approve: return "已通过并入账"
            case .reject: return "已驳回，未入账"
            case .withdraw: return "已撤回，未入账"
            case .review: return "复核完成，结存不变"
            case .policy: return "记账方式已调整"
            }
        }
    }
    let operationId: String
    let action: Verb
    var number: Int?
    var reason: String?
    var member: Int?
    var mode, previous: PostingMode?

    init(_ action: Verb, number: Int, reason: String? = nil) throws {
        operationId = try ReceiptMarker.make(revision: 0).id
        self.action = action
        self.number = number
        self.reason = reason
    }

    init(member: WorkMember, mode: PostingMode) throws {
        operationId = try ReceiptMarker.make(revision: 0).id
        action = .policy
        self.member = member.id
        previous = member.mode
        self.mode = mode
    }
}

private struct WorkPrompt {
    let command: WorkAction
    let summary: String
}

struct WorkSheet: View {
    @EnvironmentObject private var store: LedgerStore
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focus: InputField?
    @State private var data: WorkList?
    @State private var busy = false
    @State private var issue: Issue?
    @State private var notice: String?
    @State private var prompt: WorkPrompt?
    @State private var selected: WorkItem?
    @State private var rejecting = false
    @State private var leave: Leave?
    private enum Leave { case back, dismiss }
    @State private var reason = ""
    @State private var history = false
    @State private var cursors = [0]
    @State private var showMembers = false
    var style = Style()

    @MainActor private func load(_ past: Bool, _ pages: [Int] = [0], submitting: WorkAction? = nil) async {
        guard !busy else { return }
        busy = true
        notice = nil
        issue = nil
        defer { busy = false }
        do {
            if let command = submitting {
                try await store.authorized { try await $0.decide(command) }
                notice = command.action.success
                selected = nil
                rejecting = false
                reason = ""
                data = nil
                await store.check(force: true)
            }
            let result = try await store.authorized { try await $0.worklist(history: past, before: pages.last ?? 0) }
            guard result.manager == (store.book?.memberRole == .owner) else { throw Issue.malformed }
            history = past
            cursors = pages
            data = result
        } catch is CancellationError {
            return
        } catch {
            issue = error.explanation
            if submitting != nil && notice == nil && issue == .offline {
                issue = Issue("结果还未确认。请先查看处理记录，核对后再操作。")
            }
        }
    }

    private func propose(_ action: WorkAction.Verb, _ item: WorkItem) {
        focus = nil
        let note = action == .reject ? reason.cleaned : nil
        if let note = note, note.isEmpty || note.utf16.count > 200 || note.rangeOfCharacter(from: .controlCharacters) != nil {
            issue = Issue("请填写 1 至 200 字的驳回原因。", .note)
            focus = .note
            return
        }
        do {
            let command = try WorkAction(action, number: item.number, reason: note)
            guard action != .approve || item.canApprove else { throw Issue.malformed }
            let effect = action == .approve ? "确认后立即记入正式账本。" :
                action == .review ? "已经入账，这次只做复核。" : "本次申请不会入账。"
            prompt = WorkPrompt(command: command, summary: item.summary(approve: action == .approve) + effect + (note.map { "\n" + $0 } ?? ""))
        } catch { issue = error.explanation }
    }

    private func member(_ user: WorkMember) -> some View {
        Surface {
            Text(user.username).font(style.title)
            Selector("记账方式", selection: Binding(get: { user.mode }, set: { mode in
                guard mode != user.mode else { return }
                do {
                    let command = try WorkAction(member: user, mode: mode)
                    prompt = WorkPrompt(command: command, summary: "\(user.username)\n从\(user.mode.label)改为\(mode.label)。\n" + mode.help + "已提交的申请仍按原方式处理。")
                } catch { issue = error.explanation }
            }), options: PostingMode.allCases, label: { $0.label })
            Text(user.mode.help).font(style.small).foregroundColor(style.secondary)
        }
    }

    private func end(_ target: Leave, discard: Bool = false) {
        focus = nil
        if !discard && !reason.cleaned.isEmpty {
            leave = target
            return
        }
        selected = nil
        reason = ""
        rejecting = false
        issue = nil
        if target == .dismiss { dismiss() }
    }

    @ViewBuilder private func detail(_ item: WorkItem, manager: Bool) -> some View {
        ActionButton("返回列表", symbol: "chevron.backward", kind: .secondary) { end(.back) }
            .ledgerIdentifier("work.back")
        Surface {
            Text(item.heading).font(style.title).accessibilityAddTraits(.isHeader)
            Text(item.state.label).font(style.strong)
            if let impact = item.effect {
                Notice(impact, tone: item.warning ? .caution : .information).ledgerIdentifier("work.effect")
            }
            Facts(item.facts)
        }
        if (!history || !manager) && item.state == .pending {
            if !manager {
                ActionButton("撤回申请", symbol: "arrow.uturn.backward", kind: .destructive) { propose(.withdraw, item) }
                    .ledgerIdentifier("work.withdraw")
            } else if rejecting {
                Surface {
                    Input("驳回原因", hint: "提交人能看到原因", text: $reason, field: .note, focus: $focus, problem: issue)
                    ActionButton("驳回申请", symbol: "xmark.circle", kind: .destructive) { propose(.reject, item) }
                    ActionButton("取消驳回", symbol: "arrow.uturn.backward", kind: .secondary) {
                        focus = nil
                        rejecting = false
                        issue = nil
                    }
                }
            } else {
                if item.canApprove {
                    ActionButton("通过并入账", symbol: "checkmark.circle") { propose(.approve, item) }
                        .ledgerIdentifier("work.approve")
                }
                ActionButton("驳回申请", symbol: "xmark.circle", kind: .destructive) { rejecting = true }
                    .ledgerIdentifier("work.reject")
            }
        } else if !history && item.state == .reviewing && manager && !item.voided {
            ActionButton("确认已复核", symbol: "checkmark.circle") { propose(.review, item) }
        }
    }

    @ViewBuilder private func list(_ result: WorkList) -> some View {
        if result.manager {
            ActionButton(showMembers ? "返回待处理" : "成员记账方式", symbol: "person.2", kind: .secondary) {
                showMembers.toggle()
                Task { await load(false) }
            }
        }
        if showMembers && result.manager {
            if result.members.isEmpty { Text("还没有可设置的记账成员。") }
            ForEach(result.members) { user in member(user) }
        } else {
            Surface {
                if !result.manager { Text("当前方式为" + result.mode.label + "。").font(style.strong) }
                Selector("查看", selection: Binding(get: { history }, set: { past in
                    if past != history { Task { await load(past) } }
                }), options: [false, true], label: { $0 ? "处理记录" : "待处理" })
                if result.items.isEmpty { Text(history ? "还没有处理记录" : "没有待处理的单据") }
                ForEach(result.items) { item in
                    Divider()
                    ActionLine(title: item.heading, symbol: "doc.text",
                               hint: "\(item.member) · 申请 \(item.number)\n" + (item.voided ? "原单已作废" : item.state.label)) {
                        selected = item
                        issue = nil
                        notice = nil
                    }
                    .ledgerIdentifier("work.item." + String(item.number))
                }
            }
            if let next = result.next {
                ActionButton("下一页", symbol: "chevron.forward", kind: .secondary) {
                    Task { await load(history, cursors + [next]) }
                }
            }
            if cursors.count > 1 {
                ActionButton("上一页", symbol: "chevron.backward", kind: .secondary) {
                    Task { await load(history, Array(cursors.dropLast())) }
                }
            }
        }
    }

    private var content: some View {
        AppPage {
                if let notice = notice { Notice(notice, tone: .success) }
                if let issue = issue { Notice(issue.message, tone: .problem) }
                if busy { BusyLine("正在核对单据…") }
                if let item = selected {
                    detail(item, manager: data?.manager == true)
                } else {
                    ActionButton("刷新列表", symbol: "arrow.clockwise", kind: .secondary) { Task { await load(history) } }
                    if let result = data { list(result) }
                }
        }
    }

    private var pageKey: Int {
        if let item = selected { return item.number }
        return 0 - (cursors.last ?? 0)
    }

    private func confirm(_ question: WorkPrompt) -> some View {
        let verb = question.command.action
        let role: ButtonRole? = verb == .reject || verb == .withdraw ? .destructive : nil
        return Button(verb.title, role: role) {
            Task { await load(false, submitting: question.command) }
        }
    }

    var body: some View {
        let title = store.book?.memberRole == .owner ? "审核与复核" : "我的提交"
        let caption = (prompt?.command.action.title ?? "核对申请") + "？"
        let visible = Binding<Bool>(get: { prompt != nil }, set: { if !$0 { prompt = nil } })
        return NativeSheet(title, locked: busy, requiresClose: !reason.cleaned.isEmpty, cancel: { end(.dismiss) }) {
            content.id(pageKey).disabled(busy)
                .confirmationDialog("驳回原因还没提交", isPresented: Binding(
                    get: { leave != nil }, set: { if !$0 { leave = nil } }
                ), titleVisibility: .visible, presenting: leave) { target in
                    Button("放弃填写", role: .destructive) { end(target, discard: true) }
                    Button("继续填写", role: .cancel) {}
                } message: { _ in Text("离开会清除刚填写的原因，申请仍然待审核。") }
                .confirmationDialog(caption, isPresented: visible, titleVisibility: .visible, presenting: prompt) { question in
                    confirm(question)
                    Button("取消", role: .cancel) {}
                } message: { question in Text(question.summary) }
        }
        .task { await load(store.book?.memberRole == .editor) }
    }
}
