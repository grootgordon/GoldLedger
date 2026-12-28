import SwiftUI

/// Platform drawing of the three bars in the existing app icon.
struct BrandMark: View {
    var size: CGFloat = 58

    var body: some View {
        Canvas { context, bounds in
            let side = bounds.width
            let factor = side * 0.72 / 40
            context.translateBy(x: side * 0.14, y: side * 0.14)
            context.scaleBy(x: factor, y: factor)
            for (left, y, width) in [(15.0, 6.0, 10.0), (5.0, 21.0, 11.0), (24.0, 21.0, 11.0)] {
                var bar = Path()
                bar.addLines([CGPoint(x: left, y: y), CGPoint(x: left + width, y: y),
                              CGPoint(x: left + width + 4, y: y + 11), CGPoint(x: left - 4, y: y + 11)])
                bar.closeSubpath()
                context.fill(bar, with: .color(Color(hex: 0xECCB83)))
                var glint = Path()
                glint.addLines([CGPoint(x: left, y: y), CGPoint(x: left + 3, y: y + 4),
                                CGPoint(x: left + 12, y: y + 4)])
                context.stroke(glint, with: .color(Color(hex: 0xFFF3C2)), lineWidth: 1.6)
            }
        }
        .frame(width: size, height: size)
        .background(Color(hex: 0x173F33), in: RoundedRectangle(cornerRadius: size * 0.24, style: .continuous))
        .accessibilityHidden(true)
    }
}

struct LoginScreen: View {
    @EnvironmentObject private var store: LedgerStore
    @State private var input = LoginInput(address: Bundle.main.object(forInfoDictionaryKey: "GoldServiceOrigin") as? String ?? "")
    @State private var addressChanged = false
    @State private var leaving = false
    @AppStorage("readingScale") private var scale = 1.0
    @FocusState private var focused: InputField?
    var style = Style()

    private var heading: some View {
        HStack(spacing: 16) {
            BrandMark()
            VStack(alignment: .leading, spacing: 3) {
                Text("黄金账户").font(style.section).foregroundColor(style.primary)
                Text("联网账本").font(style.body).foregroundColor(style.secondary)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private var reading: some View {
        Menu {
            Picker("文字大小", selection: $scale) {
                ForEach(ReadingSize.choices, id: \.self) { value in
                    Text(ReadingSize.label(value)).tag(value)
                }
            }.pickerStyle(.inline)
        } label: {
            Text("文字大小").font(style.strong)
                .foregroundColor(style.accent)
                .padding(.horizontal, 10)
                .frame(minHeight: style.height)
                .background(style.accentSurface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        #if os(macOS)
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        #endif
        .accessibilityValue(Text(ReadingSize.label(scale)))
        .ledgerIdentifier("account.size")
    }

    private var mode: some View {
        Group {
            if style.large {
                Selector("登录方式", selection: $input.mode, options: LoginMode.allCases, label: { $0.title })
            } else {
                Picker("登录方式", selection: $input.mode) {
                    ForEach(LoginMode.allCases) { option in Text(option.title).tag(option) }
                }
                .labelsHidden()
                .pickerStyle(.segmented)
                .controlSize(.large)
                .frame(minHeight: style.height)
            }
        }
        .onChange(of: input.mode) { _ in
            input.code = ""
            input.password = ""
            focused = nil
            store.clearLoginIssue()
        }
    }

    @ViewBuilder private var credentials: some View {
        Input("账本地址", hint: "按原设备上的地址填写", text: Binding(
            get: { input.address },
            set: { address in
                if input.changeAddress(address) { addressChanged = true }
            }), field: .address, focus: $focused, mode: .address, problem: store.loginIssue)
        if addressChanged && input.code.isEmpty && input.password.isEmpty {
            Notice("账本地址已更改，已清空原登录信息。请确认新地址后重新填写。", tone: .caution)
                .ledgerIdentifier("address.changed")
        }
        mode
        if input.mode == .join {
            Input("加入码", hint: "10 位数字", text: $input.code, field: .code, focus: $focused,
                  mode: .joinCode, problem: store.loginIssue)
                .privacySensitive()
            Text("请管理账本的人在「我的 → 添加设备」里生成。5 分钟内有效，开头的 0 也要填。")
                .font(style.small).foregroundColor(style.secondary)
        } else {
            Input("账号", text: $input.username, field: .username, focus: $focused,
                  problem: store.loginIssue)
            Input("密码", text: $input.password, field: .password, focus: $focused,
                  mode: .password, problem: store.loginIssue)
        }
        Toggle("在这台设备上保持登录", isOn: $input.remember)
            .toggleStyle(.switch)
            .font(style.body).frame(minHeight: style.height)
        Text("共用设备请关闭。离开前，在「我的」里退出登录。")
            .font(style.small).foregroundColor(style.secondary)
    }

    @ViewBuilder private var actions: some View {
        if let issue = store.loginIssue, issue.field == nil || store.retainedAddress != nil {
            Notice(issue.message, tone: .problem)
        }
        if store.readingLogin {
            BusyLine("正在读取本机登录…")
        } else if store.connecting {
            BusyLine("正在连接账本…")
            ActionButton("取消连接", kind: .secondary) { Task { await store.cancelLogin() } }
        } else if store.signingOut {
            BusyLine("正在退出…")
        } else if store.retainedAddress != nil {
            ActionButton("重新连接", symbol: "arrow.clockwise") { Task { await store.retryConnection() } }
            ActionButton("退出并更换账本", kind: .secondary) { leaving = true }
                .confirmationDialog("退出当前账本？", isPresented: $leaving, titleVisibility: .visible) {
                    Button("确认退出", role: .destructive) { Task { await store.logout() } }
                    Button("先不退出", role: .cancel) {}
                } message: {
                    Text(store.pending != nil
                        ? "还有一笔结果没确认。退出会清除本机核对记录，请先重新连接，以免重复记账。"
                        : "本机将清除登录信息。用加入码登录的设备需要重新授权。")
                }
        } else {
            ActionButton(input.mode == .join ? "加入账本" : "登录", symbol: "arrow.right.circle.fill") {
                focused = nil
                let current = input
                Task { await store.login(current) }
            }
            .ledgerIdentifier("account.connect")
        }
    }

    var body: some View {
        ScrollViewReader { scroll in
            AppPage(width: 490) {
                if style.large {
                    heading
                    reading
                } else {
                    HStack(spacing: 6) {
                        heading
                        Spacer(minLength: 0)
                        reading.fixedSize(horizontal: true, vertical: false)
                    }
                }
                Surface(inset: 22) {
                    if let address = store.retainedAddress {
                        Facts([Fact("账本地址", address)])
                    } else {
                        Group { credentials }
                            .disabled(store.connecting || store.signingOut)
                            .environment(\.fieldEdited, { field in
                                if store.loginIssue?.field == field { store.clearLoginIssue() }
                            })
                    }
                    actions
                }
                Label("只查看保存成功的账。不会自动上传本机账本。", systemImage: "lock.shield")
                    .font(style.small).foregroundColor(style.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .onChange(of: store.loginIssue) { issue in
                if let issue = issue {
                    focused = issue.field
                    if let field = issue.field { scroll.scrollTo(field, anchor: .center) }
                    Voice.announce(issue.message)
                }
            }
            .onChange(of: store.retainedAddress) { address in
                if address != nil { input.code = ""; input.password = "" }
            }
            .keyboardDismissal($focused)
        }
    }
}
