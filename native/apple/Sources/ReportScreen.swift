import SwiftUI
import UniformTypeIdentifiers

private struct JournalDocument: FileDocument {
    static var readableContentTypes: [UTType] { [.commaSeparatedText] }
    let data: Data

    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw Issue.malformed }
        self.data = data
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}

private enum ReportRange: String, CaseIterable {
    case today = "今天", month = "本月", custom = "自选日期"
}

struct ReportScreen: View {
    @EnvironmentObject private var store: LedgerStore
    @Environment(\.dismiss) private var dismiss
    @State private var range = ReportRange.month
    @State private var from = BusinessClock.calendar.dateInterval(of: .month, for: Date())?.start ?? Date()
    @State private var to = Date()
    @State private var report: Report?
    @State private var request = UUID()
    @State private var issue: Issue?
    @State private var exporting: Task<Void, Never>?
    @State private var page = 0
    @State private var document: JournalDocument?
    @State private var destination = false
    @State private var confirm = false
    @State private var notice: String?
    @State private var exportIssue: Issue?
    var style = Style()

    private var key: String {
        "\(store.book?.revision ?? -1)-\(BusinessClock.day(from))-\(BusinessClock.day(to))"
    }

    @MainActor private func reload() async {
        guard let book = store.book else { return }
        let id = UUID()
        request = id
        issue = nil
        report = nil
        notice = nil
        if exporting != nil {
            exporting?.cancel()
            exportIssue = Issue("账本有更新，已取消尚未完成的导出。请核对后重新导出。")
        } else { exportIssue = nil }
        do {
            let window = try Period(book: book, from: from, to: to)
            let refreshed = try await store.authorized { try await $0.report(window) }
            guard request == id && store.book?.revision == book.revision else { return }
            report = refreshed
        } catch is CancellationError {
            return
        } catch {
            guard request == id else { return }
            issue = error.explanation
            if (error as? ServiceFailure) == .status(409) { await store.check(force: true) }
        }
    }

    @MainActor private func startExport() {
        guard exporting == nil, let book = store.book, let loaded = report, book.memberRole.canAdjust else { return }
        let currentKey = key
        let epoch = store.epoch
        let view = store.presentation
        notice = nil
        exportIssue = nil
        page = 0
        exporting = Task { @MainActor in
            do {
                var buffer = try ExportBuffer(book: book)
                var period = try Period(book: book, from: from, to: to)
                guard loaded.revision == period.revision && loaded.from == period.from && loaded.to == period.to else {
                    throw Issue.changed
                }
                repeat {
                    try Task.checkCancellation()
                    guard store.epoch == epoch && store.presentation == view && !store.resuming else { throw CancellationError() }
                    let query = period
                    let result = try await store.authorized { try await $0.exportPage(query) }
                    guard key == currentKey && store.book?.revision == book.revision else { throw Issue.changed }
                    try buffer.append(result)
                    page += 1
                    period.before = buffer.next
                } while buffer.next != 0
                try Task.checkCancellation()
                guard store.epoch == epoch && store.presentation == view && !store.resuming else { throw CancellationError() }
                let version = try await store.authorized { try await $0.revision() }
                guard store.epoch == epoch && store.presentation == view && !store.resuming else { throw CancellationError() }
                guard store.book?.memberRole.canAdjust == true && key == currentKey && version == book.revision else { throw Issue.changed }
                document = JournalDocument(data: buffer.data)
                destination = true
            } catch is CancellationError {
                document = nil
            } catch {
                document = nil
                exportIssue = error.explanation
                if (error as? ServiceFailure) == .status(409) { await store.check(force: true) }
            }
            exporting = nil
        }
    }

    private func selected(_ choice: ReportRange) {
        if choice == .custom { return }
        let now = Date()
        from = choice == .today ? now : (BusinessClock.calendar.dateInterval(of: .month, for: now)?.start ?? now)
        to = now
    }

    private var dates: some View {
        Surface {
            Selector("统计期间", selection: $range, options: ReportRange.allCases, label: { $0.rawValue })
                .onChange(of: range) { selected($0) }
            if range == .custom {
                DateInput("开始日期", date: $from)
                DateInput("结束日期", date: $to)
            } else {
                Text(BusinessClock.day(from) + " 至 " + BusinessClock.day(to))
                    .font(style.body).monospacedDigit().foregroundColor(style.primary)
            }
        }
        .disabled(exporting != nil)
    }

    private func net(_ value: Int) -> String {
        value < 0 ? "我方欠料 " + Units.grams(-value) : Units.grams(value)
    }

    private func figures(_ values: Report) -> some View {
        let weights = BusinessKind.allCases.map { type -> Fact in
            let index = type.rawValue
            return Fact("\(type.title) · \(values.counts[index]) 笔", Units.grams(values.weights[index]))
        }
        return Group {
            Surface {
                Text("全账结存").font(style.title).accessibilityAddTraits(.isHeader)
                Facts([Fact("期初", net(values.openingMg)), Fact("期末", net(values.closingMg))])
            }
            Surface {
                Text("本期业务").font(style.title).accessibilityAddTraits(.isHeader)
                Facts(weights)
                Text("按业务日期统计。转存只记一单，不改变全账。已排除 \(values.voided) 张作废单。")
                    .font(style.small).foregroundColor(style.secondary)
            }
            Surface {
                Text("货款与实收付").font(style.title).accessibilityAddTraits(.isHeader)
                Facts([Fact("采购应付", Units.yuan(values.purchaseTotal)),
                       Fact("销售应收", Units.yuan(values.saleTotal)),
                       Fact("本期实付", Units.yuan(values.paid)),
                       Fact("本期实收", Units.yuan(values.received))])
                if values.unpriced > 0 { Notice("未定价 \(values.unpriced) 笔，未计入采购应付。", tone: .caution) }
                Text("应收应付看原单日期，实收实付看款项发生日期，可以包含往期单据。")
                    .font(style.small).foregroundColor(style.secondary)
            }
        }
    }

    @ViewBuilder private var exportControls: some View {
        if let issue = exportIssue { Notice(issue.message, tone: .problem) }
        if let notice = notice { Notice(notice, tone: .success) }
        if exporting != nil {
            BusyLine("正在整理流水，已核对 \(page) 页…")
            ActionButton("取消导出", kind: .secondary) { exporting?.cancel() }
        } else {
            ActionButton("导出本期流水", symbol: "square.and.arrow.up") { confirm = true }
                .disabled(store.disconnected || store.needsRefresh)
                .confirmationDialog("文件未加密，请妥善保管", isPresented: $confirm, titleVisibility: .visible) {
                    Button("继续导出 CSV") { startExport() }
                    Button("取消", role: .cancel) {}
                } message: {
                    Text("按业务日期导出本期原单和截至期末的累计收付款，不含原图。请确认保存位置。")
                }
        }
    }

    var body: some View {
        NativeSheet("进销存汇总", cancel: { exporting?.cancel(); dismiss() }) {
            AppPage {
                SyncNotice()
                dates
                if let problem = issue {
                    Notice(problem.message, tone: .problem)
                    ActionButton("重新核对", kind: .secondary) { Task { await reload() } }
                } else if let result = report {
                    figures(result)
                    if store.book?.memberRole.canAdjust == true { exportControls }
                } else { BusyLine("正在核对全账…") }
            }
            .task(id: key) { await reload() }
            .onDisappear { exporting?.cancel() }
            .fileExporter(isPresented: $destination, document: document, contentType: .commaSeparatedText,
                          defaultFilename: "流水-" + BusinessClock.day(from) + "-" + BusinessClock.day(to)) { result in
                document = nil
                switch result {
                case .success: notice = "已保存文件，请妥善保管。"
                case .failure(let failure):
                    if (failure as? CocoaError)?.code != .userCancelled {
                        exportIssue = Issue("没有完成保存，请检查位置和可用空间。")
                    }
                }
            }
        }
    }
}
