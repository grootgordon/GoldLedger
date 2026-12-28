import SwiftUI

struct WorkspaceStatus: View {
    @EnvironmentObject private var store: LedgerStore
    @EnvironmentObject private var navigation: Navigation
    var style = Style()

    @ViewBuilder private func confirmation(_ saved: Confirmation) -> some View {
        if let row = saved.commit.row {
            Button { navigation.details(row) } label: { Notice(saved.message, tone: .success) }
                .buttonStyle(.plain)
                .accessibilityHint("查看原单")
        } else {
            Notice(saved.message, tone: .success)
        }
        ActionButton("知道了", kind: .secondary) { store.dismissConfirmation() }
            .frame(width: style.large ? nil : 112)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if store.pending != nil && !store.saving {
                ActionButton("结果待确认 · 核对结果", symbol: "clock.arrow.circlepath", kind: .secondary) {
                    navigation.sheet = .pending
                }
                .ledgerIdentifier("workspace.pending")
            } else if let saved = store.confirmation {
                if style.large { confirmation(saved) }
                else { HStack { confirmation(saved) } }
            }
            if store.needsRefresh || store.disconnected {
                SyncNotice(submitted: store.confirmation != nil)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct Workspace: View {
    @EnvironmentObject private var store: LedgerStore
    @EnvironmentObject private var navigation: Navigation
    var style = Style()
    let book: Ledger

    @ViewBuilder private func content(_ area: Area) -> some View {
        switch area {
        case .home: HomeScreen(book: book)
        case .journal: JournalScreen(book: book)
        case .cards: DirectoryScreen(book: book).id(navigation.cardView)
        case .account: AccountScreen(book: book)
        }
    }

    private var canEnter: Bool {
        book.canWrite && store.pending == nil && !store.saving && !store.resuming
    }

    @ViewBuilder private func page(_ area: Area) -> some View {
        content(area)
        .navigationTitle(area.title)
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                if book.canWrite && area != .account && area != .home {
                    Button { navigation.newEntry(book) } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "plus.circle.fill").accessibilityHidden(true)
                            Text(book.directory.cards.isEmpty ? "添加存料卡" : "记一笔")
                        }
                    }
                    .disabled(!canEnter)
                }
            }
        }
    }

    @ViewBuilder private var primary: some View {
        #if os(macOS)
        NavigationView {
            List(selection: Binding<Area?>(get: { navigation.area },
                                           set: { if let area = $0 { navigation.area = area } })) {
                ForEach(Area.allCases) { area in
                    Group {
                        if style.large { Text(area.title) }
                        else {
                            HStack(spacing: 10) {
                                Image(systemName: area.symbol)
                                    .renderingMode(.template)
                                    .frame(width: 24)
                                    .foregroundColor(style.dark ? style.primary : style.accent)
                                    .accessibilityHidden(true)
                                Text(area.title)
                            }
                            .accessibilityElement(children: .combine)
                        }
                    }
                        .font(style.strong)
                        .frame(maxWidth: .infinity, minHeight: style.height, alignment: .leading)
                        .tag(area)
                }
            }
            .listStyle(.sidebar)
            .frame(minWidth: style.large ? 190 : 175, idealWidth: style.large ? 220 : 205, maxWidth: 330)
            .toolbar {
                ToolbarItem {
                    Button {
                        NSApp.sendAction(#selector(NSSplitViewController.toggleSidebar(_:)), to: nil, from: nil)
                    } label: { Label("显示或隐藏侧栏", systemImage: "sidebar.left") }
                }
            }
            page(navigation.area)
        }
        #else
        TabView(selection: $navigation.area) {
            ForEach(Area.allCases) { area in
                NavigationView { page(area).navigationBarTitleDisplayMode(.inline) }
                    .navigationViewStyle(.stack)
                    .tabItem { Label(area.title, systemImage: area.symbol) }
                    .tag(area)
            }
        }
        #endif
    }

    @ViewBuilder private func modal(_ sheet: PrimarySheet) -> some View {
        switch sheet {
        case .newEntry(let source): EntryFlow(source: source)
        case .newCard(let stock): DirectoryEditor(book: book, stock: stock)
        case .profile(let id): ProfileSheet(id: id)
        case .detail(let index, let reference): DetailScreen(index: index, reference: reference)
        case .report: ReportScreen()
        case .devices: DevicesSheet()
        case .workflow: WorkSheet()
        case .invitation: InvitationSheet()
        case .password: PasswordSheet()
        case .pending: PendingSheet()
        }
    }

    var body: some View {
        primary
            .sheet(item: $navigation.sheet, onDismiss: { navigation.dismissed() }) { sheet in
                modal(sheet)
            }
    }
}

struct PrivacyCover: ViewModifier {
    @Environment(\.scenePhase) private var phase
    @EnvironmentObject private var store: LedgerStore
    @State private var leaving = false
    var style = Style()

    private var obscured: Bool { phase != .active || store.resuming }

    private var locked: some View {
        ScrollView {
            VStack(spacing: 16) {
                BrandMark()
                Text("账本已遮挡").font(style.title).accessibilityAddTraits(.isHeader)
                Text("暂时无法核对登录。填写的内容还在这里，请连网后再试。")
                    .font(style.body).fixedSize(horizontal: false, vertical: true)
                ActionButton(store.checking ? "正在核对登录…" : "重新核对") {
                    Task { await store.check(force: true) }
                }
                .disabled(store.checking || store.saving)
                ActionButton("退出这台设备", kind: .secondary) { leaving = true }
                    .confirmationDialog("退出会清除草稿。正在保存的单据可能已经记账，请登录后先查流水。",
                                        isPresented: $leaving, titleVisibility: .visible) {
                        Button("清除并退出", role: .destructive) { Task { await store.logout() } }
                        Button("继续保留", role: .cancel) {}
                    }
            }
            .frame(maxWidth: 460)
            .padding(24)
            .frame(maxWidth: .infinity)
        }
    }

    func body(content: Content) -> some View {
        content
            .disabled(obscured)
            .allowsHitTesting(!obscured)
            .accessibilityHidden(obscured)
            .opacity(obscured ? 0 : 1)
            .overlay {
                if obscured {
                    ZStack {
                        style.canvas.ignoresSafeArea()
                        if phase == .active && store.resuming && store.disconnected {
                            locked
                        } else {
                            VStack(spacing: 16) {
                                BrandMark()
                                if phase == .active { BusyLine("正在核对登录…") }
                            }
                        }
                    }
                }
            }
            .onChange(of: phase) { _ in leaving = false }
            .onChange(of: store.resuming) { _ in leaving = false }
    }
}

struct AppRoot: View {
    @Environment(\.scenePhase) private var phase
    @EnvironmentObject private var store: LedgerStore
    @EnvironmentObject private var navigation: Navigation
    @State private var starting = true
    var style = Style()

    var body: some View {
        Group {
            if let book = store.book {
                Workspace(book: book).id(store.epoch)
            } else if starting && !store.connecting {
                BusyLine("正在准备账本…")
            } else {
                LoginScreen()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        #if os(macOS)
        .frame(minWidth: 760, idealWidth: 1_080, minHeight: 530, idealHeight: 810)
        #endif
        .background(style.canvas)
        .foregroundColor(style.primary)
        .font(style.body)
        .tint(style.accent)
        .ledgerEnvironment()
        .modifier(PrivacyCover())
        .task {
            store.setActive(phase == .active)
            await store.restore()
            starting = false
        }
        .onChange(of: phase) { store.setActive($0 == .active) }
        .onChange(of: store.epoch) { _ in navigation.reset() }
    }
}

#if !GL_LOCAL_TEST
@main
@MainActor
struct GoldLedgerOnline: App {
    @StateObject private var store = LedgerStore()
    @StateObject private var navigation = Navigation()
    @AppStorage("readingScale") private var scale = 1.0

    var body: some Scene {
        WindowGroup("黄金账户 · 联网") {
            AppRoot()
                .environmentObject(store)
                .environmentObject(navigation)
                .environment(\.readingScale, CGFloat(min(2, max(1, scale))))
        }
        #if os(macOS)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("记一笔") {
                    if let book = store.book { navigation.newEntry(book) }
                }
                .keyboardShortcut("n", modifiers: .command)
                .disabled(store.book?.canWrite != true || navigation.sheet != nil || store.saving ||
                          store.pending != nil || store.resuming)
            }
            CommandMenu("账本") {
                ForEach(Area.allCases) { area in
                    Button(area.title) { navigation.area = area }
                        .keyboardShortcut(KeyEquivalent(Character(String(area.rawValue + 1))), modifiers: .command)
                        .disabled(store.book == nil || navigation.sheet != nil)
                }
                Divider()
                Button("核对最新账本") { Task { await store.check(force: true) } }
                    .keyboardShortcut("r", modifiers: .command)
                    .disabled(store.book == nil || store.checking || store.saving)
                Button("进销存汇总") { navigation.sheet = .report }
                    .disabled(store.book == nil || navigation.sheet != nil)
                Divider()
                Button("放大文字") { scale = min(2, scale + 0.25) }
                    .keyboardShortcut("=", modifiers: .command)
                Button("缩小文字") { scale = max(1, scale - 0.25) }
                    .keyboardShortcut("-", modifiers: .command)
                Button("恢复标准文字") { scale = 1 }
                    .keyboardShortcut("0", modifiers: .command)
            }
            SidebarCommands()
        }
        #endif
    }
}
#endif
