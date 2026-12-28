import SwiftUI

struct JournalKey: Hashable {
    let revision: Int
    let search: Search
}

@MainActor
final class JournalList: ObservableObject {
    @Published private(set) var rows: [Entry] = []
    @Published private(set) var cursor = 0
    @Published private(set) var loading = false
    @Published private(set) var issue: Issue?
    @Published private(set) var loaded: JournalKey?
    private var request = UUID()

    /// Refill to the previously loaded boundary in one revision. A queue of stale page
    /// callbacks can never append onto a different filter or a newer summary.
    func load(book: Ledger, key: JournalKey, store: LedgerStore, older: Bool = false) async {
        guard book.revision == key.revision else { return }
        if older && (loading || key != loaded || cursor == 0) { return }
        let token = UUID()
        request = token
        let sameFilter = loaded?.search == key.search
        let keepBefore = sameFilter ? cursor : nil
        if !sameFilter { rows = []; cursor = 0; loaded = nil }
        issue = nil
        loading = true
        defer { if token == request { loading = false } }
        do {
            if !older && !sameFilter && key.search.q != nil {
                try await Task.sleep(nanoseconds: 300_000_000)
            }
            guard token == request else { return }
            var values = older ? rows : []
            var before: Int? = older ? cursor : nil
            repeat {
                try Task.checkCancellation()
                let batch: Page
                if !key.search.filtered && before == nil {
                    batch = Page(revision: book.revision, before: book.before, rows: book.rows, entries: book.entries)
                } else {
                    let position = before
                    batch = try await store.authorized {
                        try await $0.page(book, before: position, search: key.search, limit: 50)
                    }
                }
                guard token == request, store.book?.revision == book.revision else { return }
                values.append(contentsOf: batch.rows.reversed())
                before = batch.before
                if older || batch.before == 0 || batch.before <= (keepBefore ?? book.entries) { break }
            } while true
            guard token == request, store.book?.revision == book.revision else { return }
            rows = values
            cursor = before ?? 0
            loaded = key
        } catch is CancellationError {
            return
        } catch {
            guard token == request else { return }
            issue = error.explanation
            if (error as? ServiceFailure) == .status(409) { await store.check(force: true) }
        }
    }
}

struct JournalScreen: View {
    @EnvironmentObject private var navigation: Navigation
    @EnvironmentObject private var store: LedgerStore
    @StateObject private var list = JournalList()
    @State private var showFilters = false
    var style = Style()
    let book: Ledger

    private var key: JournalKey { JournalKey(revision: book.revision, search: navigation.currentSearch) }

    private var selected: String {
        let filters = navigation.filters
        var summary = [String]()
        if let kind = filters.t { summary.append(kind.title) }
        if let card = filters.card { summary.append(book.directory.name(card)) }
        if let status = filters.status { summary.append(Search.statusNames[status] ?? "") }
        if let first = filters.from, let last = filters.to { summary.append(first + " 至 " + last) }
        return summary.joined(separator: " · ")
    }

    private var filter: some View {
        Button { showFilters = true } label: {
            Label("筛选", systemImage: "line.3.horizontal.decrease.circle")
        }
        .buttonStyle(.bordered).controlSize(.large)
        .frame(minHeight: style.height)
    }

    @ViewBuilder private var summary: some View {
        if key.search.filtered {
            Button("清除条件") { navigation.journal() }
                .buttonStyle(.borderless).frame(minHeight: style.height)
        } else {
            Text("共 \(book.entries) 笔").foregroundColor(style.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var filterBar: some View {
        VStack(alignment: .leading, spacing: 10) {
            if style.large {
                filter
                summary
            } else {
                HStack { filter; Spacer(); summary }
            }
            if !selected.isEmpty { Text(selected).font(style.small).foregroundColor(style.secondary) }
        }
        .font(style.body)
        .padding(.vertical, 8)
    }

    private var footer: some View {
        Group {
            if list.loading {
                BusyLine(list.rows.isEmpty ? "正在查找流水…" : "正在核对流水…")
            } else if let error = list.issue {
                VStack {
                    Notice(error.message, tone: .problem)
                    Button("重新查找") { Task { await list.load(book: book, key: key, store: store) } }
                        .buttonStyle(.bordered).controlSize(.large)
                }
            } else if list.rows.isEmpty {
                Text(key.search.filtered ? "没有符合条件的流水" : "还没有流水")
                    .font(style.body).foregroundColor(style.secondary)
            } else if list.cursor > 0 {
                ActionButton("查看更早的流水", symbol: "arrow.down", kind: .secondary) {
                    Task { await list.load(book: book, key: key, store: store, older: true) }
                }
            } else {
                Text("已显示全部 \(list.rows.count) 笔").font(style.small).foregroundColor(style.secondary)
            }
        }
        .padding(.vertical, 10)
    }

    var body: some View {
        List {
            if store.showsStatus { WorkspaceStatus() }
            filterBar
            if list.loaded != nil && list.loaded != key {
                Notice("账本有更新，正在核对列表。", tone: .caution)
            }
            ForEach(list.rows) { row in
                EntryLine(row: row, directory: book.directory)
                    .disabled(list.loaded != key)
                    .padding(.vertical, 6)
                    #if os(macOS)
                    .overlay(Divider(), alignment: .bottom)
                    #endif
            }
            footer
        }
        .ledgerSearch(text: $navigation.query, prompt: "单号、名称或备注")
        .task(id: key) { await list.load(book: book, key: key, store: store) }
        .refreshable {
            await store.check(force: true)
            if store.book?.revision == key.revision { await list.load(book: book, key: key, store: store) }
        }
        .sheet(isPresented: $showFilters) {
            FilterSheet(book: book, filters: navigation.filters) { filters in navigation.filters = filters }
        }
    }
}

extension Search {
    static let statusKeys = ["", "valid", "dueIn", "dueOut", "overpaid", "unpriced", "void"]
    static let statusNames = [
        "": "全部状态", "valid": "有效", "dueIn": "待收", "dueOut": "待付",
        "overpaid": "采购多付", "unpriced": "未定价", "void": "已作废"
    ]
}

private struct FilterSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var kind: Int
    @State private var status: String
    @State private var card: Int?
    @State private var byDate: Bool
    @State private var from: Date
    @State private var to: Date
    @State private var selecting = false
    @State private var issue: Issue?
    let book: Ledger
    let apply: (Search) -> Void
    var style = Style()

    init(book: Ledger, filters: Search, apply: @escaping (Search) -> Void) {
        self.book = book
        self.apply = apply
        _kind = State(initialValue: filters.t?.rawValue ?? -1)
        _status = State(initialValue: filters.status ?? "")
        _card = State(initialValue: filters.card)
        _byDate = State(initialValue: filters.from != nil)
        _from = State(initialValue: filters.from.flatMap(BusinessClock.date) ?? Date())
        _to = State(initialValue: filters.to.flatMap(BusinessClock.date) ?? Date())
    }

    private func run() {
        var filters = Search(t: BusinessKind(rawValue: kind), card: card, status: status.isEmpty ? nil : status)
        if byDate {
            guard BusinessClock.day(from) <= BusinessClock.day(to) else {
                issue = Issue("结束日期不能早于开始日期。")
                return
            }
            filters.from = BusinessClock.day(from)
            filters.to = BusinessClock.day(to)
        }
        apply(filters)
        dismiss()
    }

    var body: some View {
        NativeSheet("筛选流水", close: "取消", cancel: { dismiss() }) {
            AppPage {
                Surface {
                    Selector("业务类型", selection: $kind, options: [-1] + BusinessKind.allCases.map(\.rawValue)) {
                        BusinessKind(rawValue: $0)?.title ?? "全部业务"
                    }
                    Selector("单据状态", selection: $status, options: Search.statusKeys) {
                        Search.statusNames[$0] ?? ""
                    }
                    ActionLine(title: "存料卡或往来方", symbol: "rectangle.stack",
                               hint: card.map(book.directory.name) ?? "全部档案") { selecting = true }
                    Toggle("按业务日期筛选", isOn: $byDate).font(style.body)
                    if byDate {
                        DateInput("开始日期", date: $from)
                        DateInput("结束日期", date: $to)
                    }
                }
                if let issue = issue { Notice(issue.message, tone: .problem) }
                ActionButton("查看流水", action: run)
                ActionButton("清除筛选", kind: .secondary) { apply(Search()); dismiss() }
            }
            .sheet(isPresented: $selecting) {
                NamePicker(title: "筛选档案", book: book, scope: .all, selected: card) { card = $0 }
            }
        }
    }
}
