import SwiftUI

enum Area: Int, CaseIterable, Identifiable {
    case home, journal, cards, account
    var id: Int { rawValue }
    var title: String {
        switch self {
        case .home: return "首页"
        case .journal: return "流水"
        case .cards: return "存料卡"
        case .account: return "我的"
        }
    }
    var symbol: String {
        switch self {
        case .home: return "house.fill"
        case .journal: return "list.bullet.rectangle"
        case .cards: return "rectangle.stack.fill"
        case .account: return "person.crop.circle"
        }
    }
}

enum PrimarySheet: Identifiable {
    case newEntry(Int?)
    case newCard(stock: Bool)
    case profile(Int)
    case detail(Int, String)
    case report, devices, invitation, password, pending, workflow

    var id: String {
        switch self {
        case .newEntry(let source): return "entry-\(source ?? -1)"
        case .newCard(let stock): return stock ? "stock" : "party"
        case .profile(let index): return "profile-\(index)"
        case .detail(let index, _): return "detail-\(index)"
        case .workflow: return "workflow"
        case .report: return "report"
        case .devices: return "devices"
        case .invitation: return "invitation"
        case .password: return "password"
        case .pending: return "pending"
        }
    }
}

@MainActor
final class Navigation: ObservableObject {
    @Published var area = Area.home
    @Published var sheet: PrimarySheet?
    @Published var filters = Search()
    @Published var query = ""
    @Published private(set) var cardView = UUID()
    private var nextSheet: PrimarySheet?

    var currentSearch: Search {
        var search = filters
        search.q = query.cleaned.isEmpty ? nil : query.cleaned
        return search
    }

    func newEntry(_ book: Ledger, card: Int? = nil) {
        guard book.canWrite, sheet == nil else { return }
        sheet = book.directory.cards.isEmpty ? .newCard(stock: true) : .newEntry(card)
    }

    func details(_ row: Entry) {
        guard sheet == nil else { return }
        sheet = .detail(row.i, row.id)
    }

    func showStockCards() {
        // A direct link from Home must clear a previous party tab or name filter.
        cardView = UUID()
        area = .cards
    }

    /// SwiftUI only presents the next modal after the current one has finished dismissing.
    func replace(with sheet: PrimarySheet) {
        nextSheet = sheet
        self.sheet = nil
    }

    func dismissed() {
        guard let next = nextSheet else { return }
        nextSheet = nil
        sheet = next
    }

    func journal(_ search: Search = Search()) {
        filters = search
        query = search.q ?? ""
        area = .journal
        sheet = nil
    }

    func reset() {
        nextSheet = nil
        sheet = nil
        area = .home
        filters = Search()
        query = ""
    }
}

struct CheckedAt: View {
    @ObservedObject var freshness: Freshness
    var style = Style()

    var body: some View {
        if let date = freshness.checkedAt {
            Text("上次核对 " + BusinessClock.recent(date))
                .font(style.small).monospacedDigit().foregroundColor(style.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

struct SyncNotice: View {
    @EnvironmentObject private var store: LedgerStore
    var style = Style()
    var submitted = false

    var body: some View {
        if store.disconnected {
            VStack(alignment: .leading, spacing: 10) {
                Notice(submitted ? "操作已确认，最新账本暂未取到。请不要重复提交。" : "连接中断。已显示的数字可能不是最新的。", tone: .caution)
                CheckedAt(freshness: store.freshness)
                ActionButton(store.checking ? "正在核对…" : "重新连接", symbol: "arrow.clockwise", kind: .secondary) {
                    Task { await store.check(force: true) }
                }
                .disabled(store.checking)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        } else if store.needsRefresh {
            BusyLine("正在核对最新结存…")
        }
    }
}
