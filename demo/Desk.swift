// This executable is built separately. The distribution targets never compile these types.
import SwiftUI
import ImageIO

struct LoopbackAuthority {
    func credential(for space: URLProtectionSpace) -> URLCredential? { nil }
}

struct LocalControlFrames: PreferenceKey {
    static var defaultValue: [String: CGRect] = [:]
    static let testing = CommandLine.arguments.contains("--check-demo") || CommandLine.arguments.contains("--check-pair")
    static func tracks(_ name: String) -> Bool { testing }
    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) {
        value.merge(nextValue()) { _, newer in newer }
    }
}

private actor DemoVault: SessionVault {
    func load() -> Credential? { nil }
    func save(_ credential: Credential?) throws {
        guard credential == nil else { throw Issue.malformed }
    }
}

private struct Message: Decodable {
    let stage: Int?
    let origin: String?
    let passwords: [String]?
    let web: String?
}

@MainActor
private final class Demonstration: ObservableObject {
    static let names = ["门店管理", "外出记账", "柜台送审"]
    static let steps = ["正在准备演示…", "正在创建独立账本…", "正在检查记账规则…", "正在准备示例单据…", "正在核对三位成员的结存…"]
    @Published var step = 0
    @Published var selected = 0
    @Published var ready = false
    @Published var failed = false
    private(set) var stores = [LedgerStore]()
    private(set) var navigation = [Navigation]()
    private var server: Process?
    private var input: Pipe?
    private let pairedTest = CommandLine.arguments.contains("--check-pair")
    @Published var web = "closed"
    private weak var window: NSWindow?
    private var previousFrame: NSRect?
    var together: Bool { ["opening", "open", "posted", "verified"].contains(web) }

    func openBrowser() {
        guard ready, !together, let pipe = input?.fileHandleForWriting else { return }
        var bounds = [0, 0, 430, 800]
        if !pairedTest, let host = NSApp.keyWindow, let screen = host.screen, let main = NSScreen.screens.first {
            let visible = screen.visibleFrame
            let webWidth = min(520, max(430, visible.width - 840))
            let nativeWidth = max(810, visible.width - webWidth - 10)
            let origin = visible.maxX - webWidth
            bounds = [Int(origin), Int(main.frame.maxY - visible.maxY), Int(webWidth), Int(min(1900, visible.height))]
            window = host
            previousFrame = host.frame
            host.setFrame(NSRect(x: visible.minX, y: visible.minY, width: nativeWidth,
                                 height: visible.height), display: true, animate: true)
        }
        web = "opening"
        let line = "open " + bounds.map(String.init).joined(separator: " ") + "\n"
        do { try pipe.write(contentsOf: Data(line.utf8)) }
        catch { closeBrowser("unavailable") }
    }

    private func closeBrowser(_ status: String) {
        web = status
        if let original = previousFrame { window?.setFrame(original, display: true, animate: false) }
        previousFrame = nil
        window = nil
    }

    private var node: URL? {
        let files = FileManager.default
        let root = files.homeDirectoryForCurrentUser.appendingPathComponent(".nvm/versions/node")
        let names = (try? files.contentsOfDirectory(atPath: root.path)) ?? []
        let versions = names.filter { $0.hasPrefix("v24.") && $0.dropFirst().allSatisfy { $0.isNumber || $0 == "." } }
            .sorted { $0.compare($1, options: .numeric) == .orderedDescending }
        let options = versions.map { root.appendingPathComponent($0 + "/bin/node") } +
            ["/opt/homebrew/bin/node", "/opt/local/bin/node", "/usr/local/bin/node"].map { URL(fileURLWithPath: $0) }
        return options.first { files.isExecutableFile(atPath: $0.path) }
    }

    func start() async {
        guard server == nil else { return }
        failed = false
        step = 0
        do {
            let child = Process()
            guard let runtime = node else { throw Issue.offline }
            let directory = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent()
            let reply = Pipe()
            let control = Pipe()
            child.executableURL = runtime
            child.currentDirectoryURL = directory
            child.arguments = ["demo/local.cjs", pairedTest ? "--desk-check" : "--desk"]
            child.standardInput = control
            child.standardOutput = reply
            child.standardError = FileHandle.nullDevice
            child.environment = ["PATH": "/usr/bin:/bin", "LANG": "en_US.UTF-8"]
            try child.run()
            server = child
            input = control
            Task { await receive(reply.fileHandleForReading, from: child) }
        } catch {
            shutdown()
            failed = true
        }
    }

    private func receive(_ stream: FileHandle, from child: Process) async {
        do {
            for try await text in stream.bytes.lines {
                guard server === child else { return }
                guard text.utf8.count <= 512 else { throw Issue.malformed }
                let frame = try JSONDecoder().decode(Message.self, from: Data(text.utf8))
                if ready {
                    guard let status = frame.web else { throw Issue.malformed }
                    switch status {
                    case "open", "posted", "verified": web = status
                    case "closed", "unavailable": closeBrowser(status)
                    default: throw Issue.malformed
                    }
                    continue
                }
                if let number = frame.stage, number == step + 1, Self.steps.indices.contains(number) {
                    step = number
                    continue
                }
                guard step == 4, let origin = frame.origin, let endpoint = URL(string: origin),
                      endpoint.scheme == "http", endpoint.host == "127.0.0.1", endpoint.port != nil,
                      let passwords = frame.passwords, Set(passwords).count == 3, passwords.count == 3
                else { throw Issue.malformed }
                for (index, password) in passwords.enumerated() {
                    let store = LedgerStore(vault: DemoVault())
                    let login = LoginInput(mode: .password, address: origin, username: Self.names[index],
                                           password: password, remember: false)
                    await store.login(login)
                    guard server === child else { return }
                    guard let book = store.book, book.username == Self.names[index], !store.persistent,
                          book.net == 50_000, book.entries == 3, book.dueIn == 120_000, book.dueOut == 300_000,
                          book.postingMode == (index == 2 ? .approval : .direct),
                          book.memberRole == (index == 0 ? .owner : .editor)
                    else { throw Issue.malformed }
                    stores.append(store)
                    navigation.append(Navigation())
                }
                ready = true
            }
        } catch {}
        guard server === child else { return }
        shutdown()
        failed = true
    }

    func setActive(_ active: Bool) {
        for store in stores { store.setActive(active) }
    }

    func shutdown() {
        closeBrowser("closed")
        setActive(false)
        try? input?.fileHandleForWriting.close()
        input = nil
        server = nil
        ready = false
        stores.removeAll()
        navigation.removeAll()
        selected = 0
    }

    func runCheck() async throws {
        await start()
        for _ in 0..<1500 {
            if ready || failed { break }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        guard ready, let child = server else { throw Issue.offline }
        setActive(true)
        defer { shutdown() }
        let owner = stores[0], writer = stores[1], counter = stores[2]
        try await inspectScreens()
        let tasks = try await owner.authorized { try await $0.worklist() }
        guard tasks.manager, tasks.items.count == 1, let task = tasks.items.first,
              task.member == Self.names[2], task.w == 500, task.canApprove else { throw Issue.malformed }
        let decision = try WorkAction(.approve, number: task.number)
        try await owner.authorized { try await $0.decide(decision) }
        try await owner.authorized { try await $0.decide(decision) }
        try await waitForSync(50_500)
        let history = try await counter.authorized { try await $0.worklist(history: true) }
        guard history.items.first?.state == .approved, let book = writer.book else { throw Issue.malformed }
        if pairedTest {
            openBrowser()
            try await waitForBrowser("posted")
        } else {
            let review = try EntryDraft(kind: .deposit, source: 0, weight: "1").review(in: book)
            let confirmed = try await writer.save(review)
            guard confirmed.commit.row?.w == 1000 else { throw Issue.malformed }
        }
        try await waitForSync(51_500)
        if pairedTest {
            guard let current = owner.book else { throw Issue.malformed }
            let review = try EntryDraft(kind: .deposit, source: 0, weight: "0.125").review(in: current)
            _ = try await owner.save(review)
            try await waitForSync(51_625)
            try await waitForBrowser("verified")
            print("窄屏网页与原生窗口双向同步通过，同一账本结存 51.625 克。")
        }

        shutdown()
        for _ in 0..<200 where child.isRunning { try await Task.sleep(nanoseconds: 50_000_000) }
        guard !child.isRunning, child.terminationStatus == 0 else { throw Issue.offline }
    }

    private final class Positions { var frames = [String: CGRect]() }

    private func inspectScreens() async throws {
        for (index, size) in [CGSize(width: 1120, height: 800), CGSize(width: 810, height: 610),
                              CGSize(width: 830, height: 695)].enumerated() {
            selected = index
            let rect = CGRect(origin: .zero, size: size)
            let window = NSWindow(contentRect: rect, styleMask: .borderless, backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.appearance = NSAppearance(named: index == 2 ? .darkAqua : .aqua)
            defer { window.close() }
            let targets = Positions()
            let root = Showcase(model: self)
                .environment(\.scenePhase, .active)
                .environment(\.colorScheme, index == 2 ? .dark : .light)
                .frame(width: size.width, height: size.height)
                .onPreferenceChange(LocalControlFrames.self) { targets.frames = $0 }
            let host = NSHostingView(rootView: root)
            window.contentView = host
            host.frame = rect
            for _ in 0..<12 {
                host.layoutSubtreeIfNeeded()
                try await Task.sleep(nanoseconds: 100_000_000)
                if targets.frames["home.net"] != nil { break }
            }
            try await Task.sleep(nanoseconds: 200_000_000)
            host.layoutSubtreeIfNeeded()
            guard let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { throw Issue.malformed }
            host.cacheDisplay(in: host.bounds, to: bitmap)
            if ProcessInfo.processInfo.environment["GL_DEMO_INSPECT"] == "1", let image = bitmap.cgImage {
                let target = ProcessInfo.processInfo.environment["TMPDIR"] ?? ""
                guard target.hasPrefix("/tmp/"), target.count > 6 else { throw Issue.malformed }
                let url = URL(fileURLWithPath: target).appendingPathComponent("democheck-\(index).png")
                let out = NSMutableData()
                guard let canvas = CGContext(data: nil, width: image.width, height: image.height,
                    bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
                    let file = CGImageDestinationCreateWithData(out, "public.png" as CFString, 1, nil)
                else { throw Issue.malformed }
                canvas.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
                guard let rendered = canvas.makeImage() else { throw Issue.malformed }
                CGImageDestinationAddImage(file, rendered, nil)
                guard CGImageDestinationFinalize(file) else { throw Issue.malformed }
                let png = out as Data
                var safe = Data(png.prefix(8))
                var offset = 8
                while offset + 12 <= png.count {
                    let length = png[offset..<(offset + 4)].reduce(0) { $0 * 256 + Int($1) }
                    let end = offset + length + 12
                    guard end <= png.count else { throw Issue.malformed }
                    let key = String(decoding: png[(offset + 4)..<(offset + 8)], as: UTF8.self)
                    if ["IHDR", "IDAT", "sRGB", "IEND"].contains(key) { safe.append(png[offset..<end]) }
                    offset = end
                }
                try safe.write(to: url, options: .withoutOverwriting)
            }
            var previous: CGFloat = 0
            for name in ["demo.people", "demo.browse", "demo.guide"] {
                guard let frame = targets.frames[name], rect.insetBy(dx: -1, dy: -1).contains(frame),
                      frame.minX >= previous, frame.width >= 75, frame.height >= 28
                else { print("顶部操作检查未通过", index, name); throw Issue.malformed }
                previous = frame.maxX
            }
            guard let total = targets.frames["home.net"], rect.contains(total) else {
                print("首页结存未出现在可见范围", index)
                throw Issue.malformed
            }
        }
        selected = 0
    }

    private func waitForBrowser(_ status: String) async throws {
        for _ in 0..<800 {
            if web == status { return }
            if !together { throw Issue.offline }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw Issue.offline
    }

    private func waitForSync(_ net: Int) async throws {
        for _ in 0..<100 {
            if stores.allSatisfy({ $0.book?.net == net && !$0.disconnected }) { return }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        throw Issue.offline
    }
}

private struct Guide: View {
    @Environment(\.dismiss) var dismiss
    var style = Style()

    private func item(_ number: Int, _ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: 14) {
            Text(String(number)).font(style.title).foregroundColor(style.accent)
                .frame(width: 38, height: 38).background(style.accentSurface, in: Circle())
            VStack(alignment: .leading, spacing: 6) {
                Text(title).font(style.title)
                Text(detail).font(style.body).foregroundColor(style.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            Text("三个人，一本账").font(style.section)
            item(1, "门店管理 · 先核对，再入账", "首页结存 50 克。打开「查看待处理」，点开柜台的 0.5 克存入申请，核对后选「通过并入账」。结存变为 50.5 克。")
            item(2, "外出记账 · 直接存入", "点「双窗同步」打开同一本账的窄屏网页，也可以直接切到「外出记账」。点「记一笔」→「存入」，选择「门店库存」，填 1 克，核对后确认记账。")
            item(3, "柜台送审 · 查结果", "在首页看结存 51.5 克。点「我的提交」查看已通过的申请。新送审的单据要等门店通过才计入结存。")
            Divider()
            Text("请只填示例数据。退出再打开，即可从 50 克重新开始。")
                .font(style.small).foregroundColor(style.warning)
            ActionButton("开始演示") { dismiss() }.keyboardShortcut(.defaultAction)
        }
        .padding(28).frame(width: 584)
        .background(style.canvas)
    }
}

private struct MemberWorkspace: View {
    @ObservedObject var store: LedgerStore
    @ObservedObject var navigation: Navigation
    var style = Style()

    var body: some View {
        Group {
            if let book = store.book {
                Workspace(book: book).id(store.epoch)
            } else {
                Text("这个身份已退出。请切换到其他身份，或退出演示后重新打开。")
                    .font(style.body).padding()
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(style.canvas)
        .foregroundColor(style.primary)
        .font(style.body)
        .tint(style.accent)
        .ledgerEnvironment()
        .modifier(PrivacyCover())
        .environmentObject(store)
        .environmentObject(navigation)
        .onChange(of: store.epoch) { _ in navigation.reset() }
    }
}

private struct Showcase: View {
    @ObservedObject var model: Demonstration
    @Environment(\.scenePhase) private var phase
    @AppStorage("readingScale") private var scale = 1.0
    @State private var help = false
    var style = Style()

    private var bar: some View {
        HStack(spacing: 12) {
            Text("仅演示 · 退出清空").font(.system(size: 16, weight: .semibold)).foregroundColor(style.warning)
            Spacer(minLength: 0)
            Picker("切换演示身份", selection: $model.selected) {
                ForEach(0..<3, id: \.self) { index in
                    Text(Demonstration.names[index]).tag(index)
                }
            }
            .labelsHidden().pickerStyle(.segmented).controlSize(.large)
            .font(.system(size: 17, weight: .semibold)).frame(minWidth: 308, maxWidth: 408, minHeight: 44)
            .accessibilityLabel("切换演示身份").ledgerIdentifier("demo.people")
            Spacer(minLength: 0)
            Button { model.openBrowser() } label: {
                Label(model.web == "opening" ? "打开中…" : model.together ? "网页已开" : "双窗同步",
                      systemImage: "rectangle.on.rectangle").font(.system(size: 16, weight: .medium))
            }
            .controlSize(.large).disabled(model.together).help("打开同一本账的窄屏网页，用外出记账身份试记")
            .ledgerIdentifier("demo.browse")
            Button { help = true } label: {
                Label("演示步骤", systemImage: "questionmark.circle").font(.system(size: 16, weight: .medium))
            }.controlSize(.large).ledgerIdentifier("demo.guide")
        }
        .padding(.horizontal, 16).padding(.vertical, 6).background(style.surface)
    }

    private var loading: some View {
        VStack(spacing: 24) {
            BrandMark()
            Text("黄金账户").font(style.figure)
            if model.failed {
                Text("演示暂时没有打开").font(style.title)
                Text("请确认演示应用仍在项目的 dist 目录，且已装好本机运行工具。")
                    .font(style.body).foregroundColor(style.secondary)
                ActionButton("重新打开", symbol: "arrow.clockwise") { Task { await model.start() } }
                    .frame(width: 260)
            } else {
                VStack(alignment: .leading, spacing: 15) {
                    Text("共用一本账，各记各的单").font(style.section)
                    Label("门店管理核对 0.5 克申请，通过才入账。", systemImage: "checkmark.seal")
                    Label("外出记账存入 1 克，门店自动看到变化。", systemImage: "arrow.triangle.2.circlepath")
                    Label("柜台送审可以查看处理结果。", systemImage: "doc.text.magnifyingglass")
                }
                .font(style.body).padding(24)
                .background(style.surface, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(style.border))
                VStack(spacing: 12) {
                    ProgressView(value: Double(model.step + 1), total: 6).frame(width: 360)
                    Text(Demonstration.steps[model.step]).font(style.body)
                }
            }
            Text("仅本机演示 · 示例账本随退出清空").font(style.small).foregroundColor(style.warning)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity).background(style.canvas)
    }

    // Present only this synthetic account side by side with its own browser.
    // The standard application never compiles the demonstration host.
    private var presentation: ScenePhase { model.together ? .active : phase }

    var body: some View {
        Group {
            if model.ready {
                VStack(spacing: 0) {
                    bar
                    if model.web == "unavailable" {
                        Text("网页没有打开。请切到「外出记账」继续试记，账本仍在。")
                            .font(style.small).foregroundColor(style.warning).padding(8)
                    }
                    Divider()
                    MemberWorkspace(store: model.stores[model.selected], navigation: model.navigation[model.selected])
                        .environment(\.readingScale, CGFloat(min(2, max(1, scale))))
                        .environment(\.scenePhase, presentation)
                        .id(model.selected)
                }
                .onAppear { model.setActive(presentation == .active) }
                .onChange(of: presentation) { model.setActive($0 == .active) }
                .onChange(of: model.selected) { index in
                    guard model.ready, model.stores.indices.contains(index) else { return }
                    let current = model.stores[index]
                    Task { await current.check(force: true) }
                }
                .sheet(isPresented: $help) { Guide() }
            } else { loading }
        }
        .frame(minWidth: 810, idealWidth: 1120, minHeight: 610, idealHeight: 800)
        .tint(style.accent)
    }
}

private final class CloseOnLastWindow: NSObject, NSApplicationDelegate {
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

private struct DemoApp: App {
    @NSApplicationDelegateAdaptor(CloseOnLastWindow.self) var delegate
    @StateObject private var model = Demonstration()
    var body: some Scene {
        WindowGroup("黄金账户 · 本机演示") {
            Showcase(model: model)
                .task { if !model.ready { await model.start() } }
                .onReceive(NotificationCenter.default.publisher(for: NSApplication.willTerminateNotification)) { _ in
                    model.shutdown()
                }
        }
        .commands {
            CommandGroup(replacing: .newItem) {}
            SidebarCommands()
        }
    }
}

@main
enum Launch {
    @MainActor static func main() {
        guard LocalControlFrames.testing else { DemoApp.main(); return }
        let app = NSApplication.shared
        app.setActivationPolicy(.prohibited)
        Task { @MainActor in
            let demo = Demonstration()
            do {
                try await demo.runCheck()
                print("原生演示自检通过，三位成员均看到 50.000 → 50.500 → 51.500 克。")
                exit(0)
            } catch {
                print("原生演示自检未通过，步骤 \(demo.step)。")
                exit(1)
            }
        }
        app.run()
    }
}
