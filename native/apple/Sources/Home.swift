import SwiftUI

struct EntryLine: View {
    @EnvironmentObject private var navigation: Navigation
    var style = Style()
    let row: Entry
    let directory: Directory

    private var weight: String {
        let direction = row.t == .transfer ? "转存 " : row.t.increases ? "增加 " : "减少 "
        return direction + Units.grams(row.w)
    }

    private var symbol: some View {
        Image(systemName: row.voided == nil ? row.t.symbol : "xmark.circle.fill")
            .font(style.strong)
            .foregroundColor(row.voided == nil ? style.accent : style.danger)
            .frame(width: 42, height: 42)
            .background(row.voided == nil ? style.accentSurface : style.dangerSurface, in: Circle())
            .accessibilityHidden(true)
    }

    private var amount: some View {
        Text(weight.readableQuantity)
            .font(style.strong).monospacedDigit()
            .strikethrough(row.voided != nil)
            .foregroundColor(row.voided == nil ? style.primary : style.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var settlement: some View {
        if row.voided != nil || row.t.isTrade {
            Text(row.status.readableQuantity)
                .font(style.small).monospacedDigit()
                .foregroundColor(row.voided != nil ? style.danger : row.due == 0 ? style.secondary : style.warning)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var subtitle: some View {
        Text("\(row.d) · \(row.id)").font(style.small).monospacedDigit()
            .foregroundColor(style.secondary).fixedSize(horizontal: false, vertical: true)
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(row.kindName).font(style.strong).foregroundColor(style.primary)
                if !style.large && row.kindName.count <= 2 && weight.count <= 13 {
                    Spacer(minLength: 2)
                    amount
                }
            }
            if style.large || row.kindName.count > 2 || weight.count > 13 { amount }
            Text(row.route(directory)).font(style.body).foregroundColor(style.primary)
                .fixedSize(horizontal: false, vertical: true)
            settlement
            subtitle
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    var body: some View {
        Button {
            navigation.details(row)
        } label: {
            HStack(alignment: .top, spacing: 12) {
                if !style.large { symbol }
                content
                Image(systemName: "chevron.right").font(style.small)
                    .foregroundColor(style.secondary).accessibilityHidden(true)
            }
            .padding(.vertical, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text("\(row.d)，\(row.kindName)，\(row.route(directory))，\(weight)，\(row.status)，单号 \(row.id)"))
        .accessibilityHint("查看原单")
        .ledgerIdentifier("entry.\(row.i)")
    }
}

private struct AmountLink: View {
    var style = Style()
    let label: String
    let amount: Int
    var inline = false
    let action: () -> Void

    private var title: some View {
        HStack(spacing: 6) {
            Text(label).font(style.body)
            Image(systemName: "chevron.right").font(style.small).accessibilityHidden(true)
        }
        .foregroundColor(style.secondary)
    }

    private var total: some View {
        Text(Units.yuan(amount).readableQuantity).font(style.title).monospacedDigit()
            .foregroundColor(style.primary).fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel(Text(Units.yuan(amount)))
    }

    var body: some View {
        Button(action: action) {
            Group {
                if inline {
                    HStack(spacing: 8) {
                        title
                        Spacer(minLength: 2)
                        total.multilineTextAlignment(.trailing)
                    }
                } else {
                    VStack(alignment: .leading, spacing: 5) {
                        title
                        total
                    }
                }
            }
            .frame(maxWidth: .infinity, minHeight: style.height, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityHint("查看相关单据")
        .ledgerIdentifier(label == "待收" ? "home.dueIn" : "home.dueOut")
    }
}

struct HomeScreen: View {
    @EnvironmentObject private var store: LedgerStore
    @EnvironmentObject private var navigation: Navigation
    var style = Style()
    let book: Ledger

    private var accountLocation: String {
        #if os(macOS) && GL_LOCAL_TEST && GL_DEMO
        if store.retainedAddress?.hasPrefix("http://127.0.0.1:") == true { return "本机示例账本" }
        #endif
        return store.retainedAddress ?? ""
    }

    private func account(width: CGFloat) -> some View {
        HStack(spacing: 12) {
            if !style.large && width >= 420 { BrandMark(size: 46) }
            VStack(alignment: .leading, spacing: 5) {
                Text("\(book.username) · \(book.memberRole.title)").font(style.strong)
                    .fixedSize(horizontal: false, vertical: true)
                Text(accountLocation).font(style.small).foregroundColor(style.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                CheckedAt(freshness: store.freshness)
            }
            Spacer(minLength: 0)
            if !style.large || width >= 520 {
                Button {
                    Task { await store.check(force: true) }
                } label: {
                    Label(store.checking ? "核对中" : "刷新", systemImage: "arrow.clockwise")
                        .font(style.strong)
                        .frame(minHeight: style.height)
                        .padding(.horizontal, 12)
                        .foregroundColor(style.accent)
                        .background(style.accentSurface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(store.checking || store.saving)
                .ledgerIdentifier("home.refresh")
            }
        }
    }

    private func net(width: CGFloat) -> some View {
        let number = Units.grams(book.net)
        let narrow = CGFloat(number.count) * style.size * 1.13 > width
        return VStack(alignment: .leading, spacing: 5) {
            Text("净结存").font(style.body).accessibilityAddTraits(.isHeader)
            Text(number.readableQuantity)
                .font(narrow ? style.title : style.figure).monospacedDigit()
                .foregroundColor(book.net < 0 ? style.danger : style.accent)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityLabel(Text(number))
            if book.net < 0 {
                Text("我方欠料").font(style.strong).foregroundColor(style.danger)
            }
        }
        .accessibilityElement(children: .combine)
        .ledgerIdentifier("home.net")
    }

    @ViewBuilder private func amounts(_ dueIn: Int, _ dueOut: Int, inline: Bool) -> some View {
        AmountLink(label: "待收", amount: dueIn, inline: inline) { navigation.journal(Search(status: "dueIn")) }
        AmountLink(label: "待付", amount: dueOut, inline: inline) { navigation.journal(Search(status: "dueOut")) }
    }

    private func summary(width: CGFloat, wide: Bool) -> some View {
        Surface(inset: 20) {
            if let dueIn = book.dueIn, let dueOut = book.dueOut {
                let columns = max(Units.yuan(dueIn).count, Units.yuan(dueOut).count)
                let pairWidth = max(290, CGFloat(columns + 1) * 1.56 * style.size)
                let heroWidth = max(220, CGFloat(Units.grams(book.net).count + 1) * 1.27 * style.size)
                if wide && width - 130 >= pairWidth + heroWidth {
                    HStack(spacing: 22) {
                        net(width: heroWidth).frame(width: max(heroWidth, (width - 150) * 0.40), alignment: .leading)
                        Divider()
                        amounts(dueIn, dueOut, inline: false)
                    }
                } else {
                    net(width: width - 88)
                    Divider()
                    if width - 98 >= pairWidth && !style.large {
                        HStack(alignment: .top, spacing: 14) {
                            amounts(dueIn, dueOut, inline: false)
                        }
                    } else {
                        amounts(dueIn, dueOut, inline: !style.large && width - 165 >= pairWidth / 2)
                    }
                }
            } else { net(width: width - 88) }
            if let unpriced = book.unpriced, unpriced > 0 {
                ActionLine(title: "未定价 \(unpriced) 笔", symbol: "questionmark.circle", hint: "未计入待付") {
                    navigation.journal(Search(status: "unpriced"))
                }
            }
            if let overpaid = book.overpaid, overpaid > 0 {
                ActionLine(title: "采购多付 " + Units.yuan(overpaid), symbol: "exclamationmark.circle",
                           hint: "单独列出，不抵减其他待付") {
                    navigation.journal(Search(status: "overpaid"))
                }
            }
        }
    }

    @ViewBuilder private var primary: some View {
        if book.canWrite {
            let label = book.directory.allCards.isEmpty ? "添加第一张存料卡" :
                        book.directory.cards.isEmpty ? "添加存料卡" : "记一笔"
            ActionButton(label, symbol: "plus.circle.fill") {
                navigation.newEntry(book)
            }
            .disabled(store.pending != nil || store.saving)
            .ledgerIdentifier("home.create")
        }
        ActionButton("进销存汇总", symbol: "chart.bar.fill", kind: .secondary) { navigation.sheet = .report }
            .ledgerIdentifier("home.report")
    }

    private var recentTitle: some View {
        Text("最近流水").font(style.title).accessibilityAddTraits(.isHeader)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var seeAll: some View {
        Button("查看全部") { navigation.journal() }
            .buttonStyle(.borderless).font(style.strong).foregroundColor(style.accent)
            .frame(minHeight: style.height)
            .ledgerIdentifier("home.allRows")
    }

    private var recent: some View {
        Surface {
            if style.large {
                recentTitle
                seeAll
            } else {
                HStack {
                    recentTitle
                    Spacer()
                    seeAll
                }
            }
            if book.rows.isEmpty {
                Text("还没有流水").font(style.body).foregroundColor(style.secondary)
                if book.canSetOpening {
                    Notice("记下第一笔流水后，期初不能再改。")
                }
            } else {
                ForEach(Array(book.rows.suffix(5).reversed())) { row in
                    Divider()
                    EntryLine(row: row, directory: book.directory)
                }
            }
        }
    }

    var body: some View {
        GeometryReader { geometry in
            let width = min(948, geometry.size.width)
            let wide = width >= 650 && !style.large
            AppPage {
                if store.showsStatus { WorkspaceStatus() }
                account(width: width)
                if style.large && width < 520 {
                    ActionButton(store.checking ? "正在核对…" : "刷新账本", symbol: "arrow.clockwise", kind: .secondary) {
                        Task { await store.check(force: true) }
                    }
                    .disabled(store.checking || store.saving)
                    .ledgerIdentifier("home.refresh")
                }
                if let warning = store.temporaryWarning { Notice(warning, tone: .caution) }
                summary(width: width, wide: wide)
                if let mode = book.postingMode, book.workOpen == true {
                    Surface {
                        ActionLine(title: book.memberRole == .owner ? "查看待处理" : "我的提交", symbol: "checkmark.circle",
                                   hint: book.memberRole == .owner ? "有单据等你核对" : mode.label) { navigation.sheet = .workflow }
                            .disabled(store.pending != nil || store.saving)
                    }
                }
                if !book.directory.allCards.isEmpty && book.directory.cards.isEmpty {
                    Notice("存料卡都已停用，结存和流水仍在。到「存料卡」查看已停用的卡。", tone: .caution)
                        .ledgerIdentifier("home.allArchived")
                    ActionButton("查看已停用的卡", symbol: "tray.full", kind: .secondary) { navigation.showStockCards() }
                        .ledgerIdentifier("home.viewArchived")
                } else if book.canWrite && book.directory.allCards.isEmpty {
                    Text("料放在自己这里，选本店库存。放在别人那里，选对方的存料卡。")
                        .font(style.body).fixedSize(horizontal: false, vertical: true)
                }
                if wide {
                    HStack(spacing: 14) { primary }
                } else { primary }
                recent
            }
            .refreshable { await store.check(force: true) }
        }
    }
}
