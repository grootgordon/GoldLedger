import SwiftUI

struct EntryFlow: View {
    @EnvironmentObject private var store: LedgerStore
    @Environment(\.dismiss) private var dismiss
    @State private var selected: BusinessKind?
    var style = Style()
    let source: Int?

    private func choice(_ kind: BusinessKind) -> some View {
        Button { selected = kind } label: {
            HStack(alignment: .center, spacing: 12) {
                if !style.large {
                    Image(systemName: kind.symbol).font(style.title).foregroundColor(style.accent)
                        .frame(width: 46, height: 46)
                        .background(style.accentSurface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 5) {
                    Text(kind.label).font(style.strong).foregroundColor(style.primary)
                    Text(kind.help).font(style.small).foregroundColor(style.secondary)
                }
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 2)
                Image(systemName: "chevron.right").foregroundColor(style.secondary).accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, minHeight: style.height, alignment: .leading)
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .ledgerIdentifier("entry.kind.\(kind.rawValue)")
    }

    var body: some View {
        if let book = store.book {
            if let kind = selected {
                EntryEditor(book: book, kind: kind, card: source, back: { selected = nil })
            } else {
                NativeSheet("记一笔", close: "取消", cancel: { dismiss() }) {
                    AppPage {
                        Text("要记什么？").font(style.section).accessibilityAddTraits(.isHeader)
                        if let card = source { Notice("已选存料卡 · " + book.directory.name(card)) }
                        Surface {
                            choice(.buy)
                            Divider()
                            choice(.sell)
                            Divider()
                            choice(.transfer)
                        }
                        Surface {
                            choice(.deposit)
                            Divider()
                            choice(.withdraw)
                            Divider()
                            choice(.exchange)
                            Divider()
                            choice(.use)
                        }
                    }
                }
            }
        }
    }
}

private enum EntryChoice: Int, Identifiable {
    case party, source, destination
    var id: Int { rawValue }
    var field: InputField {
        switch self {
        case .party: return .party
        case .source: return .source
        case .destination: return .destination
        }
    }
}

struct EntryEditor: View {
    @State private var draft: EntryDraft
    @State private var choosing: EntryChoice?
    @State private var picked = Set<InputField>()
    @State private var editingDetails = false
    var style = Style()
    let book: Ledger
    @State private var initial: EntryDraft
    let back: () -> Void

    init(book: Ledger, kind: BusinessKind, card: Int?, back: @escaping () -> Void) {
        self.book = book
        self.back = back
        let cards = book.directory.cards
        let parties = book.directory.parties
        let source = card ?? (cards.count == 1 ? cards.first : nil)
        let party = kind.isTrade && parties.count == 1 ? parties.first : nil
        let draft = EntryDraft(kind: kind, party: party, source: source)
        _initial = State(initialValue: draft)
        _draft = State(initialValue: draft)
    }

    private func question(_ choice: EntryChoice) -> String {
        switch choice {
        case .party: return draft.partyLabel
        case .source: return draft.direct ? "实际收料卡" : draft.kind.stockPrompt
        case .destination: return "转到哪里"
        }
    }

    private func value(_ choice: EntryChoice) -> Int? {
        switch choice {
        case .party: return draft.party
        case .source: return draft.source
        case .destination: return draft.destination
        }
    }

    private func select(_ choice: EntryChoice, _ id: Int?) {
        guard let id = id else { return }
        switch choice {
        case .party: draft.party = id
        case .source: draft.source = id
        case .destination: draft.destination = id
        }
        picked.insert(choice.field)
    }

    private func field(_ choice: EntryChoice, in context: DraftContext) -> some View {
        let dir = context.book.directory
        let current = value(choice)
        let trading = choice == .party
        let label = question(choice)
        var subtitle: String
        if let id = current {
            subtitle = (picked.contains(choice.field) ? "已选 · " : "已预选 · ") + dir.name(id)
            if !dir.active(id) { subtitle += "\n档案不可用，请重新选择。" }
            else if !trading {
                let value = context.book.balance(id)
                subtitle += value < 0 ? "\n我方欠料 " + Units.grams(-value) : "\n结存 " + Units.grams(value)
            }
        } else {
            subtitle = trading ? "选择或添加往来方" : "选择或添加存料卡"
        }
        return VStack(alignment: .leading, spacing: 8) {
            ActionLine(title: label, symbol: trading ? "person.crop.circle" : "rectangle.stack", hint: subtitle) {
                context.focus.wrappedValue = nil
                choosing = choice
            }
            .ledgerIdentifier("pick.\(choice.field)")
            if context.issue?.field == choice.field {
                Text(context.issue?.message ?? "").font(style.small).foregroundColor(style.danger)
            }
        }
        .id(choice.field)
    }

    private func parties(in context: DraftContext) -> some View {
        Surface {
            if draft.kind.isTrade {
                field(.party, in: context)
                Divider()
            }
            if draft.kind == .buy {
                Toggle("直送采购，卖方直接交给收料方", isOn: $draft.direct)
                    .toggleStyle(.switch)
                    .font(style.body).frame(minHeight: style.height)
                    .fixedSize(horizontal: false, vertical: true)
                    .ledgerIdentifier("entry.direct")
                    .onChange(of: draft.direct) { _ in context.edited(.source) }
                if draft.direct {
                    if let seller = draft.party, seller == draft.source {
                        Notice("卖方和收料卡相同。请另选收料卡，或关闭直送采购。", tone: .caution)
                    } else {
                        Notice("只增加收料卡的结存，卖方卡不动。无需另记转存。")
                            .ledgerIdentifier("direct.notice")
                    }
                }
                Divider()
            }
            field(.source, in: context)
            if draft.kind == .transfer {
                Divider()
                field(.destination, in: context)
                if draft.source != nil && draft.destination != nil {
                    Button("交换转出卡和转入卡") {
                        let first = draft.source
                        draft.source = draft.destination
                        draft.destination = first
                        picked.formUnion([.source, .destination])
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.large)
                }
            }
        }
        .sheet(item: $choosing) { choice in
            let exclude = choice == .destination ? draft.source : choice == .source && draft.direct ? draft.party : nil
            NamePicker(title: question(choice), book: context.book, scope: choice == .party ? .parties : .stock,
                       selected: value(choice), excluding: exclude,
                       accepted: context.acceptNewCard, choose: { id in
                           select(choice, id)
                           context.edited(choice.field)
                           if draft.direct { context.edited(.source) }
                       })
        }
    }

    @ViewBuilder private func amounts(in context: DraftContext) -> some View {
        Input("重量（克）", hint: "最多 3 位小数", text: $draft.weight, field: .weight,
              focus: context.focus, mode: .decimal, problem: context.issue)
        if draft.kind == .transfer || !draft.kind.increases, let source = draft.source {
            let balance = context.book.balance(source)
            if balance > 0 {
                Button("填入全部结存 " + Units.grams(balance)) {
                    draft.weight = Units.format(balance, digits: 3)
                }
                .font(style.small).buttonStyle(.borderless)
                .frame(minHeight: style.height)
            }
            if let weight = try? Units.weight(draft.weight), weight > balance,
               let after = try? Units.add(balance, -weight) {
                Notice("记账后，在这张卡上我方将欠料 " + Units.grams(-after) + "。", tone: .caution)
            }
        }
        if draft.kind.isTrade {
            Input("单价（元/克）", hint: "最多 4 位小数", text: $draft.price, field: .price,
                  focus: context.focus, mode: .decimal, problem: context.issue)
            if let estimate = draft.estimate {
                Facts([Fact("自动计算的总额", Units.yuan(estimate))])
            } else if draft.kind == .buy && draft.price.cleaned.isEmpty && !draft.manual {
                Text("没有填单价或总额时，记为未定价。")
                    .font(style.small).foregroundColor(style.secondary)
            }
            Toggle("按原单填写总额", isOn: $draft.manual)
                .toggleStyle(.switch)
                .font(style.body).frame(minHeight: style.height)
                .onChange(of: draft.manual) { _ in context.edited(.total) }
            if draft.manual {
                Input("原单总额（元）", hint: "最多 2 位小数", text: $draft.total, field: .total,
                      focus: context.focus, mode: .decimal, problem: context.issue)
                Text("改重量或单价不会改变手填总额。").font(style.small).foregroundColor(style.secondary)
            }
        }
    }

    private func notes(in context: DraftContext) -> some View {
        let label = draft.kind == .use ? "用途（必填）" : draft.kind == .exchange ? "换了什么（选填）" : "备注（选填）"
        return Surface {
            DateInput("业务日期", date: $draft.date)
            if draft.kind.isTrade {
                Selector("料型（选填）", selection: $draft.material, options: ["", "板料", "旧料", "散料"]) {
                    $0.isEmpty ? "不区分" : $0
                }
            }
            Input(label, hint: draft.kind == .use ? "例如 样品用料" : "最多 120 个字",
                  text: $draft.note, field: .note, focus: context.focus, problem: context.issue)
        }
    }

    @ViewBuilder private func details(in context: DraftContext) -> some View {
        if draft.kind.isTrade && !editingDetails {
            let day = BusinessClock.day(draft.date)
            let label = day == BusinessClock.day() ? "今天 " + day : day
            Surface {
                ActionLine(title: "业务日期 · " + label, symbol: "calendar",
                           hint: "更改日期、选择料型或补充备注", expands: true) {
                    context.focus.wrappedValue = nil
                    editingDetails = true
                }
                .ledgerIdentifier("entry.options")
            }
            .id(InputField.day)
        } else {
            notes(in: context)
        }
    }

    var body: some View {
        Editor(draft.kind.label, book: book, dirty: draft != initial, onBack: back, entryDraft: draft,
               prepare: { try draft.review(in: $0.book) }) { context in
            parties(in: context)
            Surface { amounts(in: context) }
            details(in: context)
        }
    }
}

struct PaymentEditor: View {
    @State private var draft: PaymentDraft
    var style = Style()
    let book: Ledger
    let row: Entry
    @State private var initial: PaymentDraft

    init(book: Ledger, row: Entry) {
        self.book = book
        self.row = row
        let draft = PaymentDraft(by: book.username.utf16.count <= 20 ? book.username : "")
        _initial = State(initialValue: draft)
        _draft = State(initialValue: draft)
    }

    var body: some View {
        Editor("登记" + row.paymentTerm, book: book, row: row, dirty: draft != initial, next: "核对" + row.paymentTerm,
               prepare: { snapshot in
                   guard let latest = snapshot.row else { throw Issue.changed }
                   return try draft.review(row: latest, book: snapshot.book)
               }) { context in
            if let order = context.row {
                let buy = order.t == .buy
                Surface {
                    Facts([Fact("原单", order.id),
                           Fact(buy ? "付给" : "收自", context.book.directory.name(order.party ?? -1)),
                           Fact(buy ? "应付" : "应收", order.total.map { Units.yuan($0) } ?? "未定价"),
                           Fact(buy ? "已经付了" : "已经收到", Units.yuan(order.paid)),
                           Fact("当前状态", order.status)])
                }
                Surface {
                    Input(buy ? "本次实付（元）" : "本次实收（元）", hint: "最多 2 位小数", text: $draft.amount,
                          field: .amount, focus: context.focus, mode: .decimal, problem: context.issue)
                    if let remainder = order.due, remainder > 0 {
                        Button("填入剩余 " + Units.yuan(remainder)) {
                            draft.amount = Units.format(remainder, digits: 2)
                        }
                        .buttonStyle(.borderless)
                        .frame(minHeight: style.height)
                    }
                    Selector(order.paymentTerm + "方式", selection: $draft.method, options: PaymentDraft.methods, label: { $0 })
                    if order.t == .buy && draft.method == "银行转账" {
                        Text("只填能核对的银行简称和尾号，不填完整账号。").font(style.small).foregroundColor(style.secondary)
                        Input("转出信息", hint: "银行简称与尾号", text: $draft.from, field: .from,
                              focus: context.focus, problem: context.issue)
                        Input("收款信息", hint: "银行简称与尾号", text: $draft.to, field: .to,
                              focus: context.focus, problem: context.issue)
                    }
                    Input("经办人", text: $draft.by, field: .by, focus: context.focus, problem: context.issue)
                    DateInput(order.paymentTerm + "时间", date: $draft.date, time: true)
                }
            }
        }
    }
}

struct VoidEditor: View {
    @State private var reason = ""
    let book: Ledger
    let row: Entry

    var body: some View {
        Editor("作废这张单", book: book, row: row, dirty: !reason.isEmpty, next: "核对作废影响",
               prepare: { snapshot in
                   guard let latest = snapshot.row else { throw Issue.changed }
                   return try latest.voidReview(reason: reason, book: snapshot.book)
               }) { context in
            if let latest = context.row {
                Surface {
                    Facts([Fact("原单", latest.id), Fact("业务", latest.kindName), Fact("重量", Units.grams(latest.w)),
                           Fact("方向", latest.route(context.book.directory))])
                    Notice("原单和凭证保留，相关款项退出汇总。作废不会退回实际款项。", tone: .caution)
                    Input("作废原因", hint: "请说明为什么要作废", text: $reason, field: .note,
                          focus: context.focus, problem: context.issue)
                }
            }
        }
    }
}
