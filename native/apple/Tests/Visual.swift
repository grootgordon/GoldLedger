#if os(macOS) && GL_LOCAL_TEST
import AppKit
import SwiftUI
import ImageIO
import UniformTypeIdentifiers

struct LocalControlFrames: PreferenceKey {
    static var defaultValue: [String: CGRect] = [:]
    // During timing runs, attach geometry readers only to the controls we
    // actually observe. Ordinary app builds do not use this instrumentation.
    private static let timingPress = CommandLine.arguments.contains("--press")
    private static let timingUpdates = CommandLine.arguments.contains("--measure")

    static func tracks(_ id: String) -> Bool {
        if timingPress { return id == "entry.kind.\(BusinessKind.buy.rawValue)" || id == "pick.party" }
        if timingUpdates { return id.hasPrefix("entry.") }
        return true
    }

    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) {
        value.merge(nextValue()) { _, newest in newest }
    }
}

private actor ExampleBook: Transport {
    private var book: Ledger
    private var submitted = [Data]()
    private var offline = false
    private var lateReceipt: Commit?

    init(book: Ledger) { self.book = book }

    func writes() -> [Data] { submitted }
    func advance(to next: Ledger) { book = next }
    func disconnect() { offline = true }
    func completeDirectoryChange(_ next: Ledger) {
        book = next
        lateReceipt = Commit(revision: next.revision, balances: next.balances,
                             directory: next.directory, opening: next.opening)
    }

    func perform(_ request: URLRequest, limit: Int, expecting: ResponseMedia) async throws -> HTTPContent {
        try check(expecting == .json)
        return try .json(reply(request))
    }

    private func reply(_ request: URLRequest) throws -> Data {
        try check(request.url?.host == "ledger.example.org")
        if offline { throw ServiceFailure.connection }
        let encoder = JSONEncoder()
        if request.url?.path.hasPrefix("/api/operations/") == true, let commit = lateReceipt {
            return try encoder.encode(commit)
        }
        switch request.url?.path {
        case "/api/login", "/api/join": return try encoder.encode(["token": Fixture.token])
        case "/api/ledger/summary": return try encoder.encode(book)
        case "/api/workflow/open/0", "/api/workflow/history/0":
            try check(request.url?.path == (book.role == .owner ? "/api/workflow/open/0" : "/api/workflow/history/0"))
            let item: [String: Any] = ["number": 27, "mode": "approval", "state": "pending", "member": "经办甲",
                "submitted": "2026-01-02 12:30", "action": "create", "t": 5, "d": "2026-01-02",
                "w": 1500, "total": 120000, "price": 800, "afterDebit": -200, "voided": false, "direct": false,
                "names": ["本店库存", "本店库存", "甲料行"]]
            return try JSONSerialization.data(withJSONObject: ["mode": book.postingMode?.rawValue ?? "direct",
                "manager": book.role == .owner, "members": [], "items": [item], "next": NSNull()])
        case "/api/revision": return try encoder.encode(["revision": book.revision])
        case "/api/logout": return try encoder.encode(["ok": true])
        case "/api/ledger":
            guard let body = request.httpBody else { throw ServiceFailure.status(400) }
            submitted.append(body)
            guard let data = try JSONSerialization.jsonObject(with: body) as? [String: Any],
                  data["revision"] as? Int == book.revision, data["action"] as? String == "create",
                  data["t"] as? Int == 5, data["w"] as? Int == 1_005, data["total"] as? Int == 80_300,
                  let date = data["d"] as? String else { throw ServiceFailure.status(422) }
            let order = Entry(id: "XS-TEST", i: book.entries, t: .sell, a: 0, b: 0, d: date, w: 1_005, note: "",
                              price: 799, total: 80_300, buyer: 1, material: nil, direct: nil,
                              pays: [], files: [], logs: [], voided: nil)
            book = Ledger(revision: book.revision + 1, entries: book.entries + 1,
                          opening: book.opening, balances: [book.balances[0] - order.w, 0],
                          directory: Fixture.directory, before: 0, rows: book.rows + [order], username: Fixture.account,
                          receipts: true, role: .owner, paired: false, dueIn: 80_300, dueOut: 0)
            return try encoder.encode(Commit(revision: book.revision, balances: book.balances, row: order))
        default: throw ServiceFailure.status(404)
        }
    }
}

private extension Fixture {
    static func empty() -> Ledger {
        Ledger(revision: 0, entries: 0, opening: [], balances: [],
               directory: Directory(names: [], profiles: [], links: [], labels: [], archived: []),
               before: 0, rows: [], username: account, receipts: true, role: .owner,
               paired: false, dueIn: 0, dueOut: 0, unpriced: 0, overpaid: 0)
    }

    static func example() -> Ledger {
        let out = Payment(by: account, time: day + " 09:00", amount: 500_001, method: nil,
                          from: "甲行合成转出", to: "乙行合成收款", files: [])
        let incoming = Payment(by: account, time: day + " 13:45", amount: 50_000, method: nil, from: "甲料行", to: "现金", files: [])
        let items = [
            Entry(id: "CG260102-001", i: 0, t: .buy, a: 1, b: 1, d: day, w: 10_125, note: "",
                  price: Units.priceValue(7_361_250), total: 745_327, buyer: nil, material: "旧料", direct: nil,
                  pays: [out], files: [], logs: [[account, day + " 08:45", "登记采购"]], voided: nil),
            Entry(id: "ZC260102-002", i: 1, t: .transfer, a: 1, b: 0, d: day, w: 3_005, note: "",
                  price: nil, total: nil, buyer: nil, material: nil, direct: nil, pays: [], files: [], logs: [], voided: nil),
            Entry(id: "XS260102-003", i: 2, t: .sell, a: 0, b: 0, d: day, w: 1_005, note: "",
                  price: 799, total: 80_300, buyer: 1, material: nil, direct: nil, pays: [incoming], files: [],
                  logs: [[account, day + " 13:00", "登记销售"]], voided: nil),
            Entry(id: "ZY260102-004", i: 3, t: .use, a: 0, b: 0, d: day, w: 100, note: "样品用料",
                  price: nil, total: nil, buyer: nil, material: nil, direct: nil, pays: [], files: [], logs: [], voided: "模拟误记")
        ]
        return Ledger(revision: 9, entries: items.count, opening: [2_000, 0], balances: [4_000, 7_120],
                      directory: directory, before: 0, rows: items, username: account, receipts: true,
                      role: .owner, paired: false, dueIn: 30_300, dueOut: 245_326, unpriced: 0, overpaid: 0)
    }
}

/// Off-screen windows only. Mouse events are delivered directly to the test process's
/// hosting view. No screen capture, system event tap or other app's window is involved.
@MainActor
private final class HiddenWindow {
    final class Targets { var frames = [String: CGRect]() }
    private let window: NSWindow
    private let hosting: NSHostingView<AnyView>
    private let targets = Targets()
    private let output: URL

    init<V: View>(view: V, store: LedgerStore, navigation: Navigation, output: URL,
                  width: CGFloat, height: CGFloat, scale: CGFloat = 1, dark: Bool = false,
                  trackControls: Bool = true) async {
        self.output = output
        let rect = CGRect(x: 0, y: 0, width: width, height: height)
        window = NSWindow(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let targets = self.targets
        let root = view
            .environmentObject(store)
            .environmentObject(navigation)
            .environment(\.scenePhase, .active)
            .environment(\.readingScale, scale)
            .environment(\.colorScheme, dark ? .dark : .light)
            .ledgerEnvironment()
            .frame(width: width, height: height)
            .background(dark ? Color(hex: 0x121716) : Color(hex: 0xFAF9F6))
        let content = trackControls
            ? AnyView(root.onPreferenceChange(LocalControlFrames.self) { targets.frames = $0 })
            : AnyView(root)
        hosting = NSHostingView(rootView: content)
        window.contentView = hosting
        hosting.frame = rect
        await settle()
    }

    func close() { window.close() }

    func settle() async {
        hosting.layoutSubtreeIfNeeded()
        try? await Task.sleep(nanoseconds: 100_000_000)
        hosting.layoutSubtreeIfNeeded()
    }

    func save(_ name: String) async throws {
        await settle()
        for field in descendants(hosting).compactMap({ $0 as? NSSearchField }) {
            let fontSize = field.font?.pointSize ?? 18
            try check(field.bounds.height >= fontSize * 1.2)
        }
        let frame = hosting.bounds
        guard let bitmap = hosting.bitmapImageRepForCachingDisplay(in: frame) else { throw Issue.malformed }
        hosting.cacheDisplay(in: frame, to: bitmap)
        let file = output.appendingPathComponent(name + ".png")
        // Normalize to standard sRGB. Do not embed a display-specific profile or
        // the metadata AppKit supplies for the machine rendering the test.
        let data = NSMutableData()
        guard let image = bitmap.cgImage, let color = CGColorSpace(name: CGColorSpace.sRGB),
              let canvas = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
                                     bytesPerRow: 0, space: color, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              let writer = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)
        else { throw Issue.malformed }
        canvas.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        guard let normalized = canvas.makeImage() else { throw Issue.malformed }
        CGImageDestinationAddImage(writer, normalized, nil)
        try check(CGImageDestinationFinalize(writer))
        let png = data as Data
        var safe = Data(png.prefix(8))
        var i = 8
        while i + 12 <= png.count {
            let length = png[i ..< i + 4].reduce(0) { $0 * 256 + Int($1) }
            let end = i + 12 + length
            guard end <= png.count else { throw Issue.malformed }
            let key = String(decoding: png[i + 4 ..< i + 8], as: UTF8.self)
            if ["IHDR", "IDAT", "sRGB", "IEND"].contains(key) {
                safe.append(png[i ..< end])
            }
            i = end
        }
        try safe.write(to: file, options: .atomic)
        guard let stored = CGImageSourceCreateWithURL(file as CFURL, nil),
              let info = CGImageSourceCopyPropertiesAtIndex(stored, 0, nil) as? [CFString: Any] else {
            throw Issue.malformed
        }
        try check(info[kCGImagePropertyExifDictionary] == nil && info[kCGImagePropertyGPSDictionary] == nil)
    }

    private func descendants(_ view: NSView) -> [NSView] {
        [view] + view.subviews.flatMap { descendants($0) }
    }

    func contains(_ id: String) -> Bool { targets.frames[id] != nil }

    /// Render only our own view into memory. The measurement finishes after
    /// the target control is laid out and visible in the current viewport.
    @discardableResult func renderWhenVisible(_ id: String) async throws -> UInt64 {
        let limit = DispatchTime.now().uptimeNanoseconds + 5_000_000_000
        while DispatchTime.now().uptimeNanoseconds < limit {
            hosting.layoutSubtreeIfNeeded()
            if let region = targets.frames[id], !region.isEmpty, hosting.bounds.intersects(region) {
                let laidOut = DispatchTime.now().uptimeNanoseconds
                guard let bitmap = hosting.bitmapImageRepForCachingDisplay(in: hosting.bounds) else {
                    throw Issue.malformed
                }
                hosting.cacheDisplay(in: hosting.bounds, to: bitmap)
                return laidOut
            }
            try await Task.sleep(nanoseconds: 2_000_000)
        }
        throw CheckFailed(file: #fileID, line: #line)
    }

    func fixedControl(_ id: String, height: CGFloat) throws {
        guard let frame = targets.frames[id] else { throw Issue.malformed }
        try check(frame.height >= height && hosting.bounds.insetBy(dx: -1, dy: -1).contains(frame))
    }

    func reachable(_ id: String) async throws {
        let region = try await frame(id, fullyVisible: true)
        try check(region.height >= 44 && hosting.bounds.insetBy(dx: -1, dy: -1).contains(region))
    }

    private func frame(_ id: String, fullyVisible: Bool = false) async throws -> CGRect {
        for _ in 0..<8 {
            guard let region = targets.frames[id] else { await settle(); continue }
            let point = CGPoint(x: region.midX, y: region.midY)
            let main = descendants(hosting).compactMap { $0 as? NSScrollView }
                .max { $0.bounds.height < $1.bounds.height }
            if let scroller = main, let document = scroller.documentView {
                let clip = scroller.contentView
                let visible = hosting.bounds.intersection(clip.convert(clip.bounds, to: hosting))
                if fullyVisible ? visible.insetBy(dx: -1, dy: -1).contains(region) : visible.contains(point) {
                    return region
                }
                let origin = clip.bounds.origin
                NotificationCenter.default.post(name: NSScrollView.willStartLiveScrollNotification, object: scroller)
                let y = max(0, min(document.bounds.height - clip.bounds.height,
                                   origin.y + region.midY - visible.midY))
                clip.scroll(to: NSPoint(x: origin.x, y: y))
                scroller.reflectScrolledClipView(clip)
                NotificationCenter.default.post(name: NSScrollView.didLiveScrollNotification, object: scroller)
                NotificationCenter.default.post(name: NSScrollView.didEndLiveScrollNotification, object: scroller)
            } else if hosting.bounds.contains(point) { return region }
            await settle()
        }
        print("未找到可点击的控件", id)
        throw Issue.malformed
    }

    private func input(_ id: String) async throws -> NSTextField {
        if id == "search", let search = descendants(hosting).compactMap({ $0 as? NSSearchField }).first {
            return search
        }
        let region = try await frame(id)
        guard let field = descendants(hosting).compactMap({ $0 as? NSTextField }).first(where: {
            let local = $0.convert($0.bounds, to: hosting)
            return region.contains(CGPoint(x: local.midX, y: local.midY)) && $0.isEditable
        }) else { print("未找到输入框", id); throw Issue.malformed }
        return field
    }

    func value(_ id: String) async throws -> String { try await input(id).stringValue }

    func dateField(clock: Bool) throws -> NSDatePicker {
        let items = descendants(hosting).compactMap { $0 as? NSDatePicker }
        guard let picker = items.first(where: { $0.datePickerElements.contains(.hourMinute) == clock }),
              let size = picker.font?.pointSize else { throw Issue.malformed }
        try check(size >= 18 && picker.bounds.height > size)
        return picker
    }

    func setDate(_ value: Date, clock: Bool) async throws {
        let field = try dateField(clock: clock)
        guard let action = field.action, let target = field.target else { throw Issue.malformed }
        field.dateValue = value
        try check(field.sendAction(action, to: target))
        await settle()
    }

    func type(_ text: String, into id: String) async throws {
        let field = try await input(id)
        window.makeFirstResponder(field)
        field.stringValue = text
        if let editor = field.currentEditor() { editor.string = text }
        field.delegate?.controlTextDidChange?(Notification(name: NSControl.textDidChangeNotification, object: field))
        window.makeFirstResponder(nil)
        await settle()
    }

    private func activate(_ id: String) async throws -> UInt64 {
        let region = try await frame(id)
        try check(region.height >= 44)
        let middle = NSPoint(x: region.midX, y: region.midY)
        let point = hosting.convert(middle, to: nil)
        func click(_ type: NSEvent.EventType) -> NSEvent? {
            NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                               windowNumber: window.windowNumber, context: nil, eventNumber: 1, clickCount: 1, pressure: 1)
        }
        guard let down = click(.leftMouseDown), let up = click(.leftMouseUp) else { throw Issue.malformed }
        guard let target = hosting.hitTest(middle) else { print("控件不在可视区", region); throw Issue.malformed }
        let start = DispatchTime.now().uptimeNanoseconds
        NSApp.postEvent(up, atStart: true)
        target.mouseDown(with: down)
        target.mouseUp(with: up)
        return start
    }

    func timePress(_ id: String, showing next: String) async throws -> (action: UInt64, layout: UInt64, rendered: UInt64) {
        let start = try await activate(id)
        let activated = DispatchTime.now().uptimeNanoseconds
        let laidOut = try await renderWhenVisible(next)
        return (activated - start, laidOut - start, DispatchTime.now().uptimeNanoseconds - start)
    }

    func press(_ id: String) async throws {
        _ = try await activate(id)
        await settle()
    }

    func toggle(_ id: String) async throws {
        let region = try await frame(id)
        if let control = descendants(hosting).compactMap({ $0 as? NSSwitch }).first(where: {
            let local = $0.convert($0.bounds, to: hosting)
            return region.contains(CGPoint(x: local.midX, y: local.midY))
        }) {
            control.performClick(nil)
            await settle()
        } else { try await press(id) }
    }
}

private struct ObservedHome: View {
    @EnvironmentObject private var store: LedgerStore
    var body: some View {
        if let book = store.book { HomeScreen(book: book) }
    }
}

private struct SampleCalendar: View {
    @State private var stamp = Fixture.date
    var body: some View {
        AppPage {
            Surface { DateInput("合成业务时间", date: $stamp, time: true) }
            Text(BusinessClock.stamp(stamp)).ledgerIdentifier("date." + BusinessClock.stamp(stamp))
        }
    }
}

private struct Timings {
    private var ns = [UInt64]()
    mutating func record(_ interval: UInt64) { ns.append(interval) }
    var p95: Double { Double(ns.sorted()[(ns.count * 95 + 99) / 100 - 1]) / 1_000_000 }

    func report(_ name: String) {
        let values = ns.sorted()
        func ms(_ value: UInt64) -> String { String(format: "%.1f", Double(value) / 1_000_000) }
        let median = (values[(ns.count - 1) / 2] + values[ns.count / 2]) / 2
        print("测量 · \(name) · \(ns.count) 次 · 中位 \(ms(median)) 毫秒 · P95 \(String(format: "%.1f", p95)) 毫秒 · 最大 \(ms(values[ns.count - 1])) 毫秒")
    }
}

extension Checks {
    @MainActor private static func changedRole(_ output: URL) async throws {
        let service = ExampleBook(book: Fixture.example())
        let vault = TestVault()
        let store = LedgerStore(vault: vault, transport: service)
        let navigation = Navigation()
        await store.login(Fixture.login)
        navigation.area = .account
        let window = await HiddenWindow(view: AppRoot(), store: store, navigation: navigation,
                                        output: output, width: 980, height: 810)
        defer { window.close() }
        try await eventually { window.contains("account.exit") }
        await window.settle()
        await service.advance(to: Fixture.book(count: 8, revision: 10, role: .viewer))
        await store.check(force: true)
        try await eventually { window.contains("input.address") && navigation.area == .home }
        await window.settle()
        try check(!window.contains("account.exit") && store.book == nil)
        try check(await vault.load() == nil)
        await store.login(Fixture.login)
        try await eventually { window.contains("home.report") }
        await window.settle()
        try check(!window.contains("home.create") && store.book?.memberRole == .viewer)
        print("通过 · 角色变化后原生窗口清屏并回到登录，重新登录只读身份不显示记账入口")
    }

    @MainActor private static func longSummary(_ output: URL) async throws {
        let longName = String(repeating: "合成查账", count: 12)
        let sale = Entry(id: "XS260102-0000001002", i: 0, t: .sell, a: 0, b: 0, d: Fixture.day,
                         w: 12_345_678_987, note: "", price: nil, total: 98_765_432_109,
                         buyer: 1, material: nil, direct: nil, pays: [], files: [], logs: [], voided: nil)
        let sample = try Ledger(revision: 3, entries: 1, opening: [0,0], balances: [-sale.w,0],
                                directory: Fixture.directory, before: 0, rows: [sale], username: longName,
                                receipts: true, role: .owner, paired: false,
                                dueIn: sale.total, dueOut: 0, unpriced: 0, overpaid: 0).checked()
        let store = LedgerStore(vault: TestVault(), transport: ExampleBook(book: sample))
        await store.login(Fixture.login)
        let window = await HiddenWindow(view: HomeScreen(book: sample), store: store, navigation: Navigation(),
                                        output: output, width: 345, height: 800, scale: 2)
        defer { window.close() }
        try await window.reachable("home.refresh")
        try await window.save("long-name")
        try await window.reachable("home.net")
        try await window.save("long-amount")
        try await window.reachable("home.dueIn")
        try await window.reachable("home.create")
        try await window.reachable("home.allRows")
        try await window.reachable("entry.0")
        try await window.save("long-row")
        print("通过 · 345 点、200% 字号的 48 字名称、负结存、长金额与长单号可滚动核对")
    }

    @MainActor private static func calendarFields(_ output: URL) async throws {
        let model = LedgerStore(vault: TestVault(), transport: ExampleBook(book: Fixture.example()))
        let calendar = await HiddenWindow(view: SampleCalendar(), store: model, navigation: Navigation(),
                                          output: output, width: 480, height: 410, scale: 2, dark: true)
        defer { calendar.close() }
        try check(try calendar.dateField(clock: false).font?.pointSize == 36)
        try check(try calendar.dateField(clock: true).font?.pointSize == 36)
        let today = Fixture.date
        let yesterday = today.addingTimeInterval(-86_400)
        try await calendar.setDate(today.addingTimeInterval(10 * 3_600 + 30 * 60), clock: true)
        try check(calendar.contains("date.2026-01-02 10:30"))
        try await calendar.setDate(yesterday, clock: false)
        try check(calendar.contains("date.2026-01-01 10:30"))
        try await calendar.setDate(today.addingTimeInterval(6 * 3_600), clock: true)
        try check(calendar.contains("date.2026-01-01 06:00"))
        try await calendar.save("calendar-large")
        print("通过 · 原生日期与时间改动互不覆盖，暗色 200% 字号下均为 36 点")
    }

    @MainActor static func measurePress() async throws {
        let scratch = FileManager.default.temporaryDirectory
        var action = Timings(), layout = Timings(), press = Timings()
        let local = LedgerStore(vault: TestVault(), transport: ExampleBook(book: Fixture.example()))
        await local.login(Fixture.login)
        for _ in 0..<20 {
            let sheet = await HiddenWindow(view: EntryFlow(source: nil), store: local,
                                           navigation: Navigation(), output: scratch, width: 650, height: 780)
            defer { sheet.close() }
            let sample = try await sheet.timePress("entry.kind.\(BusinessKind.buy.rawValue)", showing: "pick.party")
            action.record(sample.action)
            layout.record(sample.layout)
            press.record(sample.rendered)
        }
        action.report("本机离屏点击采购到控件响应")
        layout.report("本机离屏点击采购到表单布局就绪")
        press.report("本机离屏点击采购到表单整窗绘制")
        try check(press.p95 <= 100)
    }

    /// Use the app's foreground heartbeat unchanged. Issue the next write
    /// immediately after the previous update so even near-full polling delays
    /// are represented. No screen capture or credentials written to disk.
    @MainActor static func measure(observer: LedgerStore, writer: LedgerAPI) async throws {
        let scratch = FileManager.default.temporaryDirectory
        var roundTrip = Timings(), confirm = Timings(), display = Timings()
        let home = await HiddenWindow(view: ObservedHome(), store: observer, navigation: Navigation(),
                                      output: scratch, width: 920, height: 940)
        defer { home.close() }
        guard let initial = observer.book else { throw Issue.malformed }
        var current = try await writer.summary()
        try check(current.revision == initial.revision)
        for index in 0..<20 {
            let draft = EntryDraft(kind: index.isMultiple(of: 2) ? .deposit : .withdraw,
                                   source: 0, weight: "0.001", date: Fixture.date)
            let command = try PendingWrite(review: draft.review(in: current))
            let probe = DispatchTime.now().uptimeNanoseconds
            try check(try await writer.revision() == current.revision)
            roundTrip.record(DispatchTime.now().uptimeNanoseconds - probe)
            let start = DispatchTime.now().uptimeNanoseconds
            let receipt = try await writer.submit(command, book: current)
            confirm.record(DispatchTime.now().uptimeNanoseconds - start)
            guard let row = receipt.row else { throw Issue.malformed }
            try await eventually { observer.book?.revision == receipt.revision }
            try await home.renderWhenVisible("entry.\(row.i)")
            display.record(DispatchTime.now().uptimeNanoseconds - start)
            try check(observer.book?.rows.last?.id == row.id && observer.book?.balances == receipt.balances)
            current = try await writer.summary(minimum: receipt.revision)
        }
        roundTrip.report("回环版本请求往返")
        confirm.report("回环提交到返回回执")
        display.report("回环提交前到只读会话首页离屏绘制新单")
        try check(current.entries == initial.entries + 20 && current.net == initial.net)
        try check(display.p95 <= 2_000)
        print("通过 · 本机双会话前台测量结束，20 次入账无失败，读端未编辑、未手动刷新")
    }

    @MainActor private static func interruptedAddition(_ output: URL) async throws {
        let book = Fixture.book()
        var remembered = Fixture.user
        remembered.pending = try ReceiptMarker.make(revision: book.revision)
        let service = ExampleBook(book: book)
        let store = LedgerStore(vault: TestVault(remembered), transport: service)
        await store.restore()
        try check(store.pendingStatus == .absent)
        let editor = await HiddenWindow(view: EntryEditor(book: book, kind: .sell, card: 0, back: {}),
                                         store: store, navigation: Navigation(), output: output, width: 640, height: 720)
        try await editor.type("1.005", into: "input.weight")
        try await editor.type("799", into: "input.price")
        try check(!editor.contains("review.start") && editor.contains("pending.lookup"))
        let command = try DirectoryDraft(name: "库存乙").review(in: book).command
        guard let directory = command.directory, let opening = command.opening else { throw Issue.malformed }
        await service.completeDirectoryChange(try Fixture.book(revision: 3, directory: directory, opening: opening).checked())
        try await editor.press("pending.lookup")
        try await eventually { store.pending == nil && store.book?.revision == 3 }
        await editor.settle()
        try check(editor.contains("draft.relatedResult") && editor.contains("review.start"))
        try check(try await editor.value("input.weight") == "1.005")
        try check(try await editor.value("input.price") == "799")
        try await editor.press("review.start")
        try check(editor.contains("review.confirm"))
        try check(await service.writes().isEmpty)
        editor.close()
    }

    @MainActor private static func interruptedAccount(_ output: URL) async throws {
        let book = Fixture.book()
        var remembered = Fixture.user
        remembered.pending = try ReceiptMarker.make(revision: book.revision)
        let service = ExampleBook(book: book)
        let store = LedgerStore(vault: TestVault(remembered), transport: service)
        let navigation = Navigation()
        await store.restore()
        await service.disconnect()
        await store.check(force: true)
        try check(store.pendingStatus == .absent && store.disconnected)
        let account = await HiddenWindow(view: AccountScreen(book: book), store: store, navigation: navigation,
                                          output: output, width: 480, height: 290, scale: 2)
        try await account.reachable("workspace.pending")
        try await account.save("offline")
        try await account.reachable("account.exit")
        try await account.save("offline-exit")
        try await account.press("workspace.pending")
        try check(navigation.sheet?.id == PrimarySheet.pending.id)
        account.close()
        navigation.reset()
        let home = await HiddenWindow(view: HomeScreen(book: book), store: store, navigation: navigation,
                                       output: output, width: 480, height: 290, scale: 2)
        try await home.reachable("home.refresh")
        home.close()
    }

    @MainActor private static func interruptedProfile(_ output: URL) async throws {
        let book = Fixture.book()
        let service = ExampleBook(book: book)
        let store = LedgerStore(vault: TestVault(), transport: service)
        let navigation = Navigation()
        await store.login(Fixture.login)
        let original = try DirectoryBaseline(0, book: book)
        let editor = await HiddenWindow(view: DirectoryEditor(book: book, stock: true, existing: original.draft),
                                         store: store, navigation: navigation, output: output, width: 630, height: 700)
        try await editor.type("仓库甲", into: "input.name")
        var directory = book.directory
        directory.archived = [0, 1]
        let paused = Fixture.book(revision: 3, directory: directory)
        await service.advance(to: paused)
        await store.check(force: true)
        await editor.settle()
        try await editor.press("draft.inspect")
        try check(editor.contains("draft.reopen") && !editor.contains("draft.rebase"))
        try await editor.save("profile-conflict")
        try await editor.press("draft.keep")
        try check(try await editor.value("input.name") == "仓库甲")
        try check(await service.writes().isEmpty)
        editor.close()
        let archived = await HiddenWindow(view: ProfileSheet(id: 0), store: store, navigation: navigation,
                                           output: output, width: 630, height: 690)
        try check(archived.contains("profile.archive"))
        try check(!archived.contains("profile.edit") && !archived.contains("profile.opening"))
        archived.close()
        let home = await HiddenWindow(view: HomeScreen(book: paused), store: store, navigation: navigation,
                                       output: output, width: 660, height: 740)
        try check(home.contains("home.allArchived"))
        try await home.save("all-archived")
        let previous = navigation.cardView
        try await home.press("home.viewArchived")
        try check(navigation.area == .cards && navigation.cardView != previous)
        home.close()
    }

    @MainActor private static func workScreens(_ output: URL) async throws {
        for manager in [true, false] {
            var book = Fixture.book(role: manager ? .owner : .editor)
            book.objectWrites = true
            book.postingMode = manager ? .direct : .approval
            book.workOpen = true
            let service = ExampleBook(book: book)
            let model = LedgerStore(vault: TestVault(Fixture.user), transport: service)
            await model.restore()
            let sheet = await HiddenWindow(view: WorkSheet(), store: model, navigation: Navigation(), output: output,
                                            width: 650, height: 770, scale: manager ? 1 : 2, dark: !manager)
            try await sheet.reachable("work.item.27")
            try sheet.fixedControl("sheet.close", height: manager ? 44 : 54)
            try await sheet.save(manager ? "work-list" : "work-large")
            try await sheet.press("work.item.27")
            try await sheet.reachable("work.back")
            try await sheet.reachable("work.effect")
            if manager {
                try check(!sheet.contains("work.withdraw"))
                try await sheet.reachable("work.approve")
                try await sheet.reachable("work.reject")
                try await sheet.save("work-detail")
                try await sheet.press("work.reject")
                try await sheet.type("请核对重量", into: "input.note")
                try check(try await sheet.value("input.note") == "请核对重量")
            } else {
                try check(!sheet.contains("work.approve") && !sheet.contains("work.reject"))
                try await sheet.reachable("work.withdraw")
                try await sheet.save("work-withdraw")
                try await sheet.press("work.back")
                try await sheet.reachable("work.item.27")
            }
            try check(await service.writes().isEmpty)
            sheet.close()
        }
        print("通过 · 管理者和提交人核对申请、处理权限、驳回输入与 200% 深色撤回入口")
    }

    @MainActor static func visual(_ directory: String) async throws {
        let output = URL(fileURLWithPath: directory, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        try await workScreens(output)
        let base = Fixture.book()
        let service = ExampleBook(book: base)
        let store = LedgerStore(vault: TestVault(), transport: service)
        let navigation = Navigation()
        let login = await HiddenWindow(view: LoginScreen(), store: store, navigation: navigation,
                                 output: output, width: 820, height: 760)
        try await login.save("login")
        try check(login.contains("account.size"))
        try await login.press("account.connect")
        try await eventually { store.loginIssue?.field == .address }
        try await login.type("ledger.example.org", into: "input.address")
        try await login.type("01234 56789", into: "input.code")
        try await login.type("second.example.org", into: "input.address")
        try check(login.contains("address.changed"))
        try check(try await login.value("input.code").isEmpty)
        try await login.type("ledger.example.org", into: "input.address")
        try await login.type("01234 56789", into: "input.code")
        try await login.press("account.connect")
        try await eventually { store.book != nil }
        login.close()
        try check(store.book == base)
        print("通过 · 离屏原生登录页、空地址纠错与分组加入码")

        let example = try Fixture.example().checked()
        let ledger = LedgerStore(vault: TestVault(), transport: ExampleBook(book: example))
        await ledger.login(Fixture.login)
        try check(ledger.book == example)
        let desktop = await HiddenWindow(view: HomeScreen(book: example), store: ledger, navigation: navigation,
                                   output: output, width: 960, height: 830)
        try await desktop.save("home")
        try await desktop.press("home.create")
        try check(navigation.sheet?.id == PrimarySheet.newEntry(nil).id)
        navigation.reset()
        try await desktop.press("home.dueIn")
        try check(navigation.area == .journal && navigation.filters.status == "dueIn")
        navigation.reset()
        try await desktop.press("home.dueOut")
        try check(navigation.area == .journal && navigation.filters.status == "dueOut")
        navigation.reset()
        desktop.close()

        let blank = LedgerStore(vault: TestVault(), transport: service)
        func render<V: View>(_ view: V, _ name: String, _ width: CGFloat, _ height: CGFloat,
                             scale: CGFloat = 1, dark: Bool = false, signedIn: Bool = true) async throws {
            let target = await HiddenWindow(view: view, store: signedIn ? ledger : blank, navigation: navigation, output: output,
                                            width: width, height: height, scale: scale, dark: dark, trackControls: false)
            defer { target.close() }
            try await target.save(name)
        }

        try await render(HomeScreen(book: example), "home-compact", 345, 800)
        try await render(HomeScreen(book: example), "home-large", 540, 790, scale: 2)
        try await render(HomeScreen(book: example), "home-dark", 760, 680, dark: true)
        try await render(Workspace(book: example), "workspace", 1_060, 760)
        try await render(Workspace(book: example), "workspace-large", 760, 540, scale: 2)
        try await render(JournalScreen(book: example), "journal", 810, 780)
        try await render(DirectoryScreen(book: example), "cards", 810, 780)
        let directory = await HiddenWindow(view: DirectoryScreen(book: example), store: ledger,
                                           navigation: navigation, output: output, width: 560, height: 780, scale: 2)
        try await directory.save("cards-large")
        try await directory.type("#2", into: "search")
        try check(try await directory.value("search") == "#2")
        try await directory.save("cards-search")
        directory.close()
        try await render(AccountScreen(book: example), "account", 810, 780)
        try await render(EntryFlow(source: nil), "choose", 650, 780)
        try await render(DirectoryEditor(book: example, stock: true), "add-card", 650, 780)
        try await render(PaymentEditor(book: example, row: example.rows[2]), "payment", 650, 780)
        try await render(EntryEditor(book: example, kind: .transfer, card: 1, back: {}), "transfer", 650, 780)
        try await render(LoginScreen(), "login-large", 535, 740, scale: 2, signedIn: false)
        try await render(LoginScreen(), "login-dark", 760, 750, dark: true, signedIn: false)
        print("通过 · 原生首页记一笔入口与明暗、小窗、200% 字号离屏渲染")

        for role in [LedgerRole.owner, .editor, .viewer] {
            var snapshot = example
            snapshot.role = role
            let member = LedgerStore(vault: TestVault(), transport: ExampleBook(book: snapshot))
            await member.login(Fixture.login)
            let detail = await HiddenWindow(view: DetailScreen(index: 0, reference: snapshot.rows[0].id),
                                            store: member, navigation: navigation, output: output, width: 650, height: 780)
            try await detail.save("detail-" + role.rawValue)
            try check(detail.contains("payment.transfer.0") == role.canAdjust)
            try check(detail.contains("detail.void") == role.canAdjust)
            try check(detail.contains("detail.payment") == role.canWrite)
            detail.close()
        }
        print("通过 · 管理、记账和只读的转账详情、作废与付款入口")

        let shipment = await HiddenWindow(view: EntryEditor(book: example, kind: .buy, card: 0, back: {}),
                                          store: ledger, navigation: navigation, output: output, width: 650, height: 780)
        try check(!shipment.contains("direct.notice"))
        try await shipment.toggle("entry.direct")
        try check(shipment.contains("direct.notice"))
        try await shipment.type("0.001", into: "input.weight")
        try await shipment.type("10", into: "input.price")
        try await shipment.save("direct")
        try await shipment.press("entry.options")
        try await shipment.type("合成备注", into: "input.note")
        try check(try await shipment.value("input.weight") == "0.001")
        try await shipment.press("review.start")
        try check(shipment.contains("review.confirm"))
        try await shipment.save("direct-review")
        try await shipment.press("review.revise")
        try check(try await shipment.value("input.note") == "合成备注")
        try check(shipment.contains("direct.notice"))
        try await shipment.save("direct-options")
        shipment.close()
        print("通过 · 原生开关明确选择直送采购并核对")

        let empty = try Fixture.empty().checked()
        let initial = await HiddenWindow(view: HomeScreen(book: empty), store: ledger, navigation: navigation,
                                         output: output, width: 660, height: 720)
        try await initial.save("empty")
        try await initial.press("home.create")
        try check(navigation.sheet?.id == PrimarySheet.newCard(stock: true).id)
        navigation.reset()
        initial.close()
        let viewer = await HiddenWindow(view: HomeScreen(book: Fixture.book(role: .viewer)), store: ledger,
                                        navigation: navigation, output: output, width: 660, height: 720)
        try check(!viewer.contains("home.create") && viewer.contains("home.report"))
        viewer.close()
        print("通过 · 空账首卡入口和只读首页无写入入口")
        try await changedRole(output)
        try await calendarFields(output)
        try await longSummary(output)
        try await interruptedProfile(output)
        try await interruptedAccount(output)
        try await interruptedAddition(output)
        print("通过 · 档案并发停用后不覆盖、停用卡入口与 200% 窄屏断网待确认时可滚动退出、刷新")
        print("通过 · 记账时可原地核对新增档案的迟到回执，原重量和单价保留且没有重发")

        let form = await HiddenWindow(view: EntryEditor(book: base, kind: .sell, card: 0, back: {}),
                                store: store, navigation: navigation, output: output, width: 650, height: 780)
        try await form.type("0.0001", into: "input.weight")
        try await form.press("review.start")
        try check(!form.contains("review.confirm") && form.contains("issue.weight"))
        try await form.type("1.005", into: "input.weight")
        try check(!form.contains("issue.weight"))
        try await form.type("799", into: "input.price")
        try await form.save("sale")
        try await form.press("review.start")
        try check(await service.writes().isEmpty)
        try await form.save("review")
        try await form.press("review.revise")
        try check(try await form.value("input.weight") == "1.005")
        try check(try await form.value("input.price") == "799")
        try await form.press("review.start")
        await service.advance(to: Fixture.book(count: 1))
        await store.check(force: true)
        await form.settle()
        try check(form.contains("draft.inspect") && !form.contains("review.confirm"))
        try await form.press("draft.inspect")
        try await form.save("changes")
        try await form.press("draft.rebase")
        try check(try await form.value("input.weight") == "1.005")
        try check(try await form.value("input.price") == "799")
        try await form.press("review.start")
        try check(await service.writes().isEmpty)
        try await form.press("review.confirm")
        try await eventually { store.book?.entries == 2 && store.confirmation != nil }
        try check(store.book?.balances == [2_495, 0])
        try check(await service.writes().count == 1)
        try await form.save("saved")
        form.close()
        print("通过 · 原生输入销售、超精度拦截、返回修改、冲突后保留输入、确认后仅入账一次")
    }
}
#endif
