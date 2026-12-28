import SwiftUI

enum NameScope: Equatable {
    case stock, parties, all

    var title: String {
        switch self {
        case .stock: return "存料卡"
        case .parties: return "往来方"
        case .all: return "档案"
        }
    }

    func ids(in directory: Directory) -> [Int] {
        switch self {
        case .stock: return directory.allCards
        case .parties: return directory.allParties
        case .all: return directory.names.indices.filter { directory.names[$0] != nil }
        }
    }
}

struct NameIndex {
    private let keys: [String]

    static func build(_ names: [String?]) async -> NameIndex {
        let worker = Task.detached(priority: .utility) { NameIndex(names) }
        return await withTaskCancellationHandler(operation: { await worker.value }, onCancel: { worker.cancel() })
    }

    init(_ names: [String?]) {
        keys = names.enumerated().map { index, item in
            guard let original = item, !Task.isCancelled else { return "" }
            let latin = original.applyingTransform(.mandarinToLatin, reverse: false) ?? ""
            let clean = latin.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "zh_CN"))
            let pieces = clean.split { $0.isWhitespace }
            let initials = String(pieces.compactMap(\.first))
            return "\(index + 1) \(original.nameKey) \(pieces.joined()) \(initials)"
        }
    }

    func matches(_ id: Int, query: String) -> Bool { keys.indices.contains(id) && keys[id].contains(query) }
}

private struct NameLine: View {
    var style = Style()
    let id: Int
    let book: Ledger
    var selected = false
    var selection = false

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 5) {
                Text(book.directory.name(id)).font(style.strong).foregroundColor(style.primary)
                    .fixedSize(horizontal: false, vertical: true)
                if let item = book.directory.profiles[id] {
                    Text("#\(id + 1) · \(item.type.title)" + (book.directory.active(id) ? "" : " · 已停用"))
                        .font(style.small).foregroundColor(style.secondary)
                    if item.stock {
                        let balance = book.balance(id)
                        let quantity = balance < 0 ? "我方欠料 " + Units.grams(-balance) : "结存 " + Units.grams(balance)
                        Text(quantity.readableQuantity)
                            .font(style.body).monospacedDigit().foregroundColor(balance < 0 ? style.danger : style.accent)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityLabel(Text(quantity))
                    }
                }
            }
            Spacer(minLength: 2)
            if selection {
                Image(systemName: selected ? "checkmark.circle.fill" : "circle")
                    .font(style.title).foregroundColor(selected ? style.accent : style.secondary)
                    .accessibilityHidden(true)
            } else {
                Image(systemName: "chevron.right").font(style.small).foregroundColor(style.secondary).accessibilityHidden(true)
            }
        }
        .frame(maxWidth: .infinity, minHeight: style.height, alignment: .leading)
        .padding(.vertical, 8)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}

private struct NamesList<Header: View>: View {
    @State private var query = ""
    @State private var index: NameIndex?
    @State private var indexedNames: [String?]?
    var style = Style()
    let book: Ledger
    let scope: NameScope
    var selection = false
    var selected: Int?
    var excluding: Int?
    let choose: (Int) -> Void
    @ViewBuilder let header: () -> Header

    private var groups: (active: [Int], archived: [Int]) {
        let directory = book.directory
        let search = query.nameKey
        let number = search.hasPrefix("#") ? Int(search.dropFirst()) : nil
        let hasIndex = directory.names == indexedNames
        let hidden = Set(directory.archived)
        var active = [Int]()
        var archived = [Int]()
        for id in scope.ids(in: directory) {
            if id == excluding { continue }
            let disabled = hidden.contains(id)
            if selection && scope != .all && disabled { continue }
            if !search.isEmpty && number != id + 1 {
                if hasIndex, let index = index {
                    guard index.matches(id, query: search) else { continue }
                } else if !directory.name(id).nameKey.contains(search) && String(id + 1) != search {
                    continue
                }
            }
            if disabled { archived.append(id) } else { active.append(id) }
        }
        return (active, archived)
    }

    private func item(_ id: Int) -> some View {
        Button { choose(id) } label: {
            NameLine(id: id, book: book, selected: selected == id, selection: selection)
        }
        .buttonStyle(.plain)
        .ledgerIdentifier("directory.\(id)")
        #if os(macOS)
        .overlay(Divider(), alignment: .bottom)
        #endif
    }

    var body: some View {
        let (active, archived) = groups
        return List {
            header()
            if active.isEmpty && archived.isEmpty {
                Text(query.cleaned.isEmpty ? "还没有可选的\(scope.title)" : "没有找到匹配的档案")
                    .font(style.body).foregroundColor(style.secondary).padding(.vertical, 12)
            }
            ForEach(active, id: \.self) { id in item(id) }
            if !archived.isEmpty {
                Section("已停用") {
                    ForEach(archived, id: \.self) { id in item(id) }
                }
            }
        }
        .ledgerSearch(text: $query, prompt: "名称、编号或拼音")
        .task(id: book.directory.names) {
            let names = book.directory.names
            if names == indexedNames { return }
            let result = await NameIndex.build(names)
            guard !Task.isCancelled else { return }
            index = result
            indexedNames = names
        }
    }
}

struct NamePicker: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var store: LedgerStore
    @State private var adding = false
    @State private var added: Confirmation?
    var style = Style()
    let title: String
    let book: Ledger
    let scope: NameScope
    var selected: Int?
    var excluding: Int?
    var accepted: ((Int) -> Void)?
    let choose: (Int?) -> Void

    var body: some View {
        NativeSheet(title, close: "取消", cancel: { dismiss() }) {
            NamesList(book: book, scope: scope, selection: true, selected: selected, excluding: excluding,
                      choose: { id in choose(id); dismiss() }) {
                if scope == .all {
                    Button("全部档案") { choose(nil); dismiss() }.font(style.strong)
                } else if store.pending != nil && !store.saving {
                    ActionButton("返回核对档案保存结果", symbol: "clock.arrow.circlepath", kind: .secondary) { dismiss() }
                        .padding(.vertical, 8)
                } else if book.canWrite {
                    ActionButton("添加" + scope.title, symbol: "plus.circle", kind: .secondary) { adding = true }
                        .disabled(store.pending != nil || store.saving)
                        .padding(.vertical, 8)
                }
            }
            .sheet(isPresented: $adding, onDismiss: {
                if let result = added, let count = result.commit.directory?.names.count, count > 0 {
                    accepted?(result.commit.revision)
                    choose(count - 1)
                    dismiss()
                }
            }) {
                DirectoryEditor(book: store.book ?? book, stock: scope == .stock, onFinish: { added = $0 })
            }
        }
    }
}

struct DirectoryScreen: View {
    @EnvironmentObject private var navigation: Navigation
    @EnvironmentObject private var store: LedgerStore
    @State private var stock = true
    var style = Style()
    let book: Ledger

    var body: some View {
        NamesList(book: book, scope: stock ? .stock : .parties, choose: { navigation.sheet = .profile($0) }) {
            VStack(alignment: .leading, spacing: 14) {
                if store.showsStatus { WorkspaceStatus() }
                if style.large {
                    Selector("查看", selection: $stock, options: [true, false]) { $0 ? "存料卡" : "往来方" }
                } else {
                    Picker("查看", selection: $stock) {
                        Text("存料卡").tag(true)
                        Text("往来方").tag(false)
                    }
                    .labelsHidden().pickerStyle(.segmented).controlSize(.large)
                }
                Text(stock ? "看料放在哪里、还剩多少。" : "和谁买卖。只买卖、不存料的也可以添加。")
                    .font(style.small).foregroundColor(style.secondary)
                if book.canWrite {
                    ActionButton(stock ? "添加存料卡" : "添加往来方", symbol: "plus.circle.fill") {
                        navigation.sheet = .newCard(stock: stock)
                    }
                    .disabled(store.pending != nil || store.saving)
                }
            }
            .padding(.vertical, 12)
        }
        .refreshable { await store.check(force: true) }
    }
}

private struct OpeningInput: View {
    @Binding var value: String
    let context: DraftContext
    var style = Style()

    private var amount: Binding<String> {
        Binding(get: { value.hasPrefix("-") ? String(value.dropFirst()) : value }, set: {
            let negative = value.hasPrefix("-")
            value = negative && !$0.hasPrefix("-") ? "-" + $0 : $0
        })
    }

    private var negative: Binding<Bool> {
        Binding(get: { value.hasPrefix("-") }, set: { selected in
            if selected && !value.hasPrefix("-") { value = "-" + value }
            if !selected && value.hasPrefix("-") { value.removeFirst() }
        })
    }

    var body: some View {
        Input("期初重量（克）", hint: "没有可留空", text: amount, field: .weight, focus: context.focus,
              mode: .decimal, problem: context.issue)
        Toggle("期初为我方欠料", isOn: negative).font(style.body)
        Notice("只填写开始用这本账之前已有的重量。记下第一笔流水后，期初不能再改。")
    }
}

struct DirectoryEditor: View {
    @State private var draft: DirectoryDraft
    var style = Style()
    let book: Ledger
    @State private var initial: DirectoryDraft
    let stockOnly: Bool
    let onFinish: ((Confirmation) -> Void)?

    init(book: Ledger, stock: Bool, existing: DirectoryDraft? = nil, onFinish: ((Confirmation) -> Void)? = nil) {
        self.book = book
        self.stockOnly = stock
        self.onFinish = onFinish
        let initial = existing ?? DirectoryDraft(type: stock ? .shop : .company, stock: stock)
        _initial = State(initialValue: initial)
        _draft = State(initialValue: initial)
    }

    private var options: [ProfileType] {
        if initial.id != nil && initial.type == .shop { return [.shop] }
        var list: [ProfileType] = [.company, .person]
        if initial.id == nil && stockOnly { list.insert(.shop, at: 0) }
        if initial.type == .unspecified { list.append(.unspecified) }
        return list
    }

    private var title: String { initial.id != nil ? "修改档案" : stockOnly ? "添加存料卡" : "添加往来方" }

    var body: some View {
        Editor(title, book: book, dirty: draft != initial, next: "核对档案", onFinish: onFinish,
               canRebase: { initial.original?.matches($0) ?? true },
               prepare: { try draft.review(in: $0.book) }) { context in
            Surface {
                if options.count > 1 {
                    Selector(stockOnly ? "料放在哪里" : "和谁买卖", selection: $draft.type, options: options,
                             label: { $0.title })
                }
                Text(draft.type == .shop ? "本店库存只管存放，不能当交易对方。" : "同一往来方可以向你卖料，也可以从你这里买料。")
                    .font(style.small).foregroundColor(style.secondary)
                Input(draft.type == .shop ? "存料卡名称" : "往来方名称", hint: draft.type == .shop ? "例如 本店库存" : "例如 甲料行",
                      text: $draft.name, field: .name, focus: context.focus, problem: context.issue)
                if !stockOnly && !initial.stock {
                    Toggle("也在这里存料", isOn: $draft.stock).font(style.body)
                }
                if draft.id == nil && draft.stock && context.book.canSetOpening {
                    OpeningInput(value: $draft.opening, context: context)
                } else if !draft.opening.isEmpty {
                    Notice("当前不能填期初。请先移除期初重量，再保存档案。", tone: .caution)
                    ActionButton("只移除期初重量", kind: .secondary) { draft.opening = "" }
                }
            }
        }
    }
}

private enum ProfileAction: Identifiable {
    case edit(DirectoryBaseline), opening(DirectoryBaseline), archive(DirectoryBaseline)
    var id: Int {
        switch self {
        case .edit: return 0
        case .opening: return 1
        case .archive: return 2
        }
    }
}

struct ProfileSheet: View {
    @EnvironmentObject private var navigation: Navigation
    @EnvironmentObject private var store: LedgerStore
    @Environment(\.dismiss) private var dismiss
    @State private var action: ProfileAction?
    @State private var opening = ""
    var style = Style()
    let id: Int

    private func profile(_ book: Ledger, _ target: DirectoryBaseline) -> some View {
        let active = target.active
        let draft = target.draft
        let current = book.balance(id)
        var basics = [Fact("名称", draft.name), Fact("编号", "#\(id + 1)"), Fact("类型", draft.type.title),
                      Fact("状态", active ? "正在使用" : "已停用")]
        if draft.stock {
            basics.append(Fact("期初", Units.stock(book.opening[id])))
            basics.append(Fact(current < 0 ? "我方欠料" : "当前结存", Units.grams(current.magnitudeAsInt)))
        }
        let labels = book.directory.links[id].compactMap { book.directory.labels[$0] }
        if !labels.isEmpty { basics.append(Fact("标签", labels.joined(separator: "、"))) }
        return AppPage {
            Surface { Facts(basics) }
            ActionButton("查看相关流水", symbol: "list.bullet.rectangle") { navigation.journal(Search(card: id)) }
            if draft.stock && active && book.canWrite {
                ActionButton("用这张卡记一笔", symbol: "plus", kind: .secondary) { navigation.replace(with: .newEntry(id)) }
                    .disabled(store.pending != nil || store.saving)
            }
            if book.memberRole.canAdjust {
                Surface {
                    if active {
                        ActionLine(title: "修改档案", symbol: "pencil") { action = .edit(target) }
                            .ledgerIdentifier("profile.edit")
                        if draft.stock && book.canSetOpening {
                            Divider()
                            ActionLine(title: "核对或修改期初", symbol: "scale.3d") {
                                opening = Units.format(target.opening, digits: 3)
                                action = .opening(target)
                            }
                            .ledgerIdentifier("profile.opening")
                        }
                        Divider()
                    }
                    ActionLine(title: active ? "停用档案" : "恢复档案", symbol: active ? "pause.circle" : "play.circle") {
                        action = .archive(target)
                    }
                    .ledgerIdentifier("profile.archive")
                }
                .disabled(store.pending != nil || store.saving)
            }
        }
        .sheet(item: $action) { choice in
            switch choice {
            case .edit(let original):
                DirectoryEditor(book: book, stock: original.profile.stock, existing: original.draft)
            case .opening(let original):
                Editor("修改期初", book: book, dirty: opening != Units.format(original.opening, digits: 3),
                       next: "核对期初",
                       canRebase: { original.matches($0, forOpening: true) },
                       prepare: { try DirectoryDraft.changeOpening(original, value: opening, book: $0.book) }) { context in
                    Surface {
                        Facts([Fact("存料卡", original.name)])
                        OpeningInput(value: $opening, context: context)
                    }
                }
            case .archive(let original):
                Editor(original.active ? "停用档案" : "恢复档案", book: book, dirty: false, next: "核对档案",
                       canRebase: { original.matches($0) },
                       prepare: { try DirectoryDraft.archive(original, book: $0.book) }) { _ in
                    Surface {
                        Facts([Fact("档案", original.name)])
                        Notice(original.active ? "停用后不能用它记新单，已有流水和结存保留。" : "恢复后可以继续记账。")
                    }
                }
            }
        }
    }

    var body: some View {
        NativeSheet("档案详情", cancel: { dismiss() }) {
            if let book = store.book, let target = try? DirectoryBaseline(id, book: book) {
                profile(book, target)
            } else { Notice("这份档案已经不可用。", tone: .caution) }
        }
    }
}

private extension Int {
    var magnitudeAsInt: Int { Int(clamping: magnitude) }
}
