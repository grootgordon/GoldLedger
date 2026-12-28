import SwiftUI

private enum EntryAction: Identifiable {
    case payment, void, attach(Int), photo(Evidence)

    var id: String {
        switch self {
        case .payment: return "payment"
        case .void: return "void"
        case .attach(let index): return "attach-\(index)"
        case .photo(let file): return file.asset
        }
    }
}

struct DetailScreen: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var store: LedgerStore
    @State private var row: Entry?
    @State private var version: Int?
    @State private var action: EntryAction?
    @State private var problem: Issue?
    @State private var read = UUID()
    var style = Style()
    let index: Int
    let reference: String

    @MainActor private func load() async {
        guard let current = store.book else { return }
        let request = UUID()
        read = request
        problem = nil
        do {
            let found = try await store.authorized { try await $0.entry(index, in: current) }
            guard request == read, current.revision == store.book?.revision else { return }
            guard found.id == reference else { throw Issue.malformed }
            row = found
            version = current.revision
        } catch is CancellationError {
            return
        } catch {
            guard request == read else { return }
            problem = error.explanation
            if (error as? ServiceFailure) == .status(409) { await store.check(force: true) }
        }
    }

    private func summary(_ item: Entry, _ book: Ledger) -> some View {
        var facts = [Fact("单号", item.id), Fact("业务日期", item.d), Fact("方向", item.route(book.directory))]
        if let material = item.material { facts.append(Fact("料型", material)) }
        if let price = item.price {
            let unit = NSDecimalNumber(decimal: price * 10_000).intValue
            facts.append(Fact("单价", Units.unitPrice(unit)))
        }
        if item.t.isTrade {
            facts.append(Fact(item.t == .buy ? "应付" : "应收", item.total.map(Units.yuan) ?? "未定价"))
            facts.append(Fact(item.t == .buy ? "实付" : "实收", Units.yuan(item.paid)))
        }
        if !item.note.isEmpty { facts.append(Fact(item.t == .use ? "用途" : "备注", item.note)) }
        return Surface {
            Label(item.kindName, systemImage: item.t.symbol).font(style.title).foregroundColor(style.accent)
            Text(Units.grams(item.w)).font(style.figure).monospacedDigit()
                .strikethrough(item.voided != nil).fixedSize(horizontal: false, vertical: true)
            if let reason = item.voided {
                Notice("已作废 · " + reason + "。原单和收付款已退出汇总。", tone: .caution)
            } else if item.t.isTrade || item.t == .transfer {
                Notice(item.status)
            }
            Facts(facts)
        }
    }

    @ViewBuilder private func evidence(_ files: [Evidence], index: Int, book: Ledger, item: Entry) -> some View {
        if !files.isEmpty {
            if book.memberRole.canWrite {
                ForEach(Array(files.enumerated()), id: \.element.asset) { offset, file in
                    ActionLine(title: "查看第 \(offset + 1) 张凭证", symbol: "photo",
                               hint: file.time + (file.note.map { $0.isEmpty ? "" : " · " + $0 } ?? "")) {
                        action = .photo(file)
                    }
                    .accessibilityHint(Text(item.attachmentTitle(at: index)))
                }
            } else {
                Text("已附 \(files.count) 张凭证").font(style.small).foregroundColor(style.secondary)
            }
        }
        if book.canWrite && item.voided == nil {
            ActionButton(index == -1 ? "补充业务凭证" : "补充这笔" + item.paymentTerm + "凭证",
                         symbol: "photo.on.rectangle", kind: .secondary) { action = .attach(index) }
                .disabled(store.pending != nil || store.saving || store.needsRefresh || version != book.revision)
                .accessibilityHint(Text(item.attachmentTitle(at: index)))
        }
    }

    private func payment(_ value: Payment, index: Int, book: Ledger, item: Entry) -> some View {
        Surface {
            Text("第 \(index + 1) 笔" + item.paymentTerm).font(style.title).accessibilityAddTraits(.isHeader)
            Facts([Fact("金额", Units.yuan(value.amount)),
                   Fact("方式", value.description(for: item.t)),
                   Fact("时间", value.time), Fact("经办人", value.by)])
            if let details = value.transferDetails(for: item.t, role: book.memberRole) {
                DisclosureGroup("转账信息") {
                    Facts(details).padding(.vertical, 10)
                }
                .font(style.body)
                .ledgerIdentifier("payment.transfer.\(index)")
            }
            evidence(value.files, index: index, book: book, item: item)
        }
    }

    private func history(_ item: Entry) -> some View {
        Surface {
            DisclosureGroup("经办记录（\(item.logs.count)）") {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(Array(item.logs.enumerated()), id: \.offset) { index, line in
                        if index > 0 { Divider() }
                        VStack(alignment: .leading, spacing: 4) {
                            Text(line[2]).font(style.body)
                            Text(line[0] + " · " + line[1]).font(style.small).foregroundColor(style.secondary)
                        }
                        .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.vertical, 12)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .font(style.strong)
        }
    }

    @ViewBuilder private func detail(_ item: Entry, book: Ledger) -> some View {
        if version != book.revision && problem == nil { BusyLine("正在核对原单…") }
        summary(item, book)
        if book.canWrite && item.canSettle {
            ActionButton("登记" + item.paymentTerm, symbol: "plus.circle.fill") { action = .payment }
                .disabled(store.pending != nil || store.saving || store.needsRefresh || version != book.revision)
                .ledgerIdentifier("detail.payment")
        }
        if !item.files.isEmpty || (item.voided == nil && book.canWrite) {
            Surface {
                Text("业务凭证").font(style.title).accessibilityAddTraits(.isHeader)
                evidence(item.files, index: -1, book: book, item: item)
            }
        }
        ForEach(Array(item.pays.enumerated()), id: \.offset) { index, value in
            payment(value, index: index, book: book, item: item)
        }
        if !item.logs.isEmpty { history(item) }
        if item.voided == nil && book.memberRole.canAdjust {
            ActionButton("作废这张单", symbol: "xmark.circle", kind: .destructive) { action = .void }
                .disabled(store.pending != nil || store.saving || store.needsRefresh || version != book.revision)
                .ledgerIdentifier("detail.void")
        }
    }

    var body: some View {
        NativeSheet("原单详情", cancel: { dismiss() }) {
            AppPage {
                SyncNotice()
                if let issue = problem {
                    Notice(issue.message, tone: .problem)
                    ActionButton("重新核对", kind: .secondary) { Task { await load() } }
                }
                if let order = row, let current = store.book {
                    detail(order, book: current)
                } else if problem == nil { BusyLine("正在读取原单…") }
            }
            .task(id: store.book?.revision) { await load() }
            .sheet(item: $action) { choice in
                if let order = row, let current = store.book {
                    switch choice {
                    case .payment:
                        PaymentEditor(book: current, row: order)
                    case .void:
                        VoidEditor(book: current, row: order)
                    case .attach(let index):
                        PhotoEditor(book: current, row: order, payment: index)
                    case .photo(let file):
                        PictureSheet(evidence: file)
                    }
                }
            }
        }
    }
}
