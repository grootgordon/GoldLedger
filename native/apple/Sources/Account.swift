import SwiftUI

enum ReadingSize {
    static let choices: [Double] = [1, 1.25, 1.5, 1.75, 2]
    static func label(_ value: Double) -> String {
        switch value {
        case 1.25: return "较大 · 125%"
        case 1.5: return "大字 · 150%"
        case 1.75: return "更大 · 175%"
        case 2: return "特大 · 200%"
        default: return "标准 · 100%"
        }
    }
}

struct AccountScreen: View {
    @EnvironmentObject private var store: LedgerStore
    @EnvironmentObject private var navigation: Navigation
    @AppStorage("readingScale") private var scale = 1.0
    @State private var leaving = false
    var style = Style()
    let book: Ledger

    private var loginStatus: String {
        store.temporaryWarning ?? (store.persistent ? "本机安全存储，最长 30 天" : "本次仅临时登录")
    }

    private var exitMessage: String {
        if store.pending != nil {
            return "还有一笔结果没确认。退出会清空本机输入，重新登录后要先查原单和经办记录。"
        }
        if book.paired == true {
            return "退出后，本机无法再访问账本。下次需要管理账本的人重新授权。"
        }
        return "退出会清除本机的登录和未保存输入。已经保存的账不会删除。"
    }

    var body: some View {
        AppPage(width: 730) {
            if store.showsStatus { WorkspaceStatus() }
            Surface {
                Text("这台设备").font(style.title).accessibilityAddTraits(.isHeader)
                Facts([Fact("账本地址", store.retainedAddress ?? ""), Fact("当前名称", book.username),
                       Fact("权限", book.memberRole.title), Fact("登录状态", loginStatus)])
                CheckedAt(freshness: store.freshness)
            }
            Surface {
                if book.memberRole.canInvite {
                    ActionLine(title: "添加设备", symbol: "person.badge.plus", hint: "生成一次有效的加入码") {
                        navigation.sheet = .invitation
                    }
                    Divider()
                }
                if book.postingMode != nil && (book.memberRole == .owner || book.workOpen == true) {
                    ActionLine(title: book.memberRole == .owner ? "审核与复核" : "我的提交", symbol: "checkmark.circle",
                               hint: book.memberRole == .owner ? "处理申请、设置成员记账方式" : "查看申请和处理记录") {
                        navigation.sheet = .workflow
                    }
                    .disabled(store.pending != nil || store.saving)
                    Divider()
                }
                ActionLine(title: "已登录设备", symbol: "desktopcomputer", hint: "核对设备，撤销不用的登录") {
                    navigation.sheet = .devices
                }
                if book.paired != true {
                    Divider()
                    ActionLine(title: "修改密码", symbol: "lock", hint: "修改后所有设备都要重新登录") {
                        navigation.sheet = .password
                    }
                    .disabled(store.pending != nil || store.saving)
                }
            }
            Surface {
                Selector("文字大小", selection: $scale, options: ReadingSize.choices, label: ReadingSize.label)
                Text("在系统字号基础上放大，数字和按钮也会一起变大。").font(style.small).foregroundColor(style.secondary)
                Divider()
                Text("黄金账户联网版 1.0.0-rc.2").font(style.small).foregroundColor(style.secondary)
            }
            ActionButton("退出登录", symbol: "rectangle.portrait.and.arrow.right", kind: .destructive) { leaving = true }
                .disabled(store.saving)
                .ledgerIdentifier("account.exit")
                .confirmationDialog("退出这台设备？", isPresented: $leaving, titleVisibility: .visible) {
                    Button("确认退出", role: .destructive) { Task { await store.logout() } }
                    Button("取消", role: .cancel) {}
                } message: { Text(exitMessage) }
        }
    }
}

struct DevicesSheet: View {
    @EnvironmentObject private var store: LedgerStore
    @Environment(\.dismiss) private var dismiss
    @State private var sessions = [Device]()
    @State private var selected: Device?
    @State private var busy = false
    @State private var issue: Issue?
    @State private var notice: String?
    var style = Style()

    private func stamp(_ value: String) -> String {
        BusinessClock.isoDate(value).map(BusinessClock.stamp) ?? "时间未记录"
    }

    private func allowed(_ item: Device) -> Bool {
        guard !item.current, let book = store.book else { return false }
        return item.username == book.username || (book.memberRole == .owner && item.role != .owner)
    }

    @MainActor private func refresh(revoking: Device? = nil) async {
        guard !busy else { return }
        busy = true
        issue = nil
        notice = nil
        defer { busy = false }
        do {
            if let item = revoking {
                guard allowed(item) else { throw Issue.denied }
                try await store.authorized { try await $0.revoke(item) }
                sessions.removeAll { $0.id == item.id }
                notice = "已撤销这台设备。"
            }
            sessions = try await store.authorized { try await $0.devices() }
        } catch is CancellationError {
            return
        } catch ServiceFailure.status(404) {
            issue = Issue("没有找到这台设备，请核对已登录设备。")
        } catch { issue = error.explanation }
    }

    private func card(_ item: Device) -> some View {
        Surface {
            Text(item.username + (item.current ? " · 本机" : "")).font(style.title)
                .fixedSize(horizontal: false, vertical: true)
            Facts([Fact("系统", item.device), Fact("权限", item.role.title),
                   Fact("登录时间", stamp(item.created)), Fact("最长有效至", stamp(item.expires))])
            if allowed(item) {
                ActionButton("撤销这台设备", symbol: "person.crop.circle.badge.minus", kind: .destructive) {
                    selected = item
                }
                .disabled(busy)
                .accessibilityHint(Text(item.username + " " + item.device))
            }
        }
    }

    var body: some View {
        NativeSheet("已登录设备", locked: busy && !sessions.isEmpty, cancel: { dismiss() }) {
            AppPage {
                if let notice = notice { Notice(notice, tone: .success) }
                if let issue = issue { Notice(issue.message, tone: .problem) }
                if busy { BusyLine("正在核对设备…") }
                else {
                    ActionButton("刷新设备列表", symbol: "arrow.clockwise", kind: .secondary) { Task { await refresh() } }
                }
                ForEach(sessions.filter(\.current)) { item in card(item) }
                ForEach(sessions.filter { !$0.current }) { item in card(item) }
            }
            .task { await refresh() }
            .confirmationDialog("撤销这台设备？", isPresented: Binding(
                get: { selected != nil }, set: { if !$0 { selected = nil } }
            ), titleVisibility: .visible, presenting: selected) { device in
                Button("确认撤销", role: .destructive) { Task { await refresh(revoking: device) } }
                Button("取消", role: .cancel) {}
            } message: { device in
                Text("\(device.username) · \(device.device)\n登录于 \(stamp(device.created))。撤销后不能继续访问，已经导出的文件无法收回。")
            }
        }
    }
}

private struct CodeCard: View {
    let ticket: Invitation
    let address: String
    var style = Style()

    var body: some View {
        Surface {
            Facts([Fact("账本地址", address)])
            Divider()
            if let expires = BusinessClock.isoDate(ticket.expires) {
                TimelineView(.periodic(from: Date(), by: 1)) { tick in
                    let remaining = max(0, Int(ceil(expires.timeIntervalSince(tick.date))))
                    if remaining > 0 {
                        VStack(alignment: .leading, spacing: 12) {
                            Text("加入码").font(style.strong)
                            let first = String(ticket.code.prefix(5))
                            let last = String(ticket.code.suffix(5))
                            Text(first + (style.large ? "\n" : "  ") + last)
                                .font(style.figure).monospacedDigit().foregroundColor(style.accent)
                                .fixedSize(horizontal: false, vertical: true)
                                .privacySensitive()
                                .accessibilityLabel(Text(ticket.code.map(String.init).joined(separator: " ")))
                            Text(String(format: "还剩 %d 分 %02d 秒", remaining / 60, remaining % 60))
                                .font(style.body).monospacedDigit()
                                .accessibilityLabel(Text("有效至 " + BusinessClock.stamp(expires)))
                        }
                    } else {
                        Notice("加入码已过期。需要时请重新授权。", tone: .caution)
                    }
                }
            }
        }
    }
}

struct InvitationSheet: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var store: LedgerStore
    @State private var name = ""
    @State private var role = LedgerRole.viewer
    @State private var ticket: Invitation?
    @State private var issue: Issue?
    @State private var busy = false
    @State private var renew = false
    @State private var codeCancelled = false
    @State private var review = false
    @State private var confirmRenew = false
    @FocusState private var focus: InputField?
    var style = Style()

    @MainActor private func create(renewing: Bool) async {
        guard !busy && ticket == nil && !store.resuming, let book = store.book else { return }
        let epoch = store.epoch
        busy = true
        issue = nil
        defer { busy = false }
        do {
            let created = try await store.authorized { try await $0.invite(name: name, role: role, renew: renewing) }
            guard store.epoch == epoch else { return }
            let revision = try await store.authorized { try await $0.revision() }
            guard revision >= book.revision else { throw Issue.malformed }
            guard store.epoch == epoch else { return }
            ticket = created
        } catch is CancellationError {
            return
        } catch ServiceFailure.status(409) {
            renew = !renewing
            issue = Issue(renewing ? "无法重新授权。请核对名称、原权限和启用状态。" : "名称已使用。新设备请换名称，换机时可按原权限重新授权。")
        } catch { issue = error.explanation }
    }

    @MainActor private func cancel(_ code: Invitation) async {
        guard !busy else { return }
        busy = true
        issue = nil
        defer { busy = false }
        do {
            try await store.authorized { try await $0.cancel(code) }
            ticket = nil
            codeCancelled = true
        } catch is CancellationError {
            return
        } catch ServiceFailure.status(404) {
            ticket = nil
            codeCancelled = true
            issue = Issue("加入码已经使用或失效。请到「已登录设备」核对。")
        } catch { issue = error.explanation }
    }

    private var explanation: String {
        role == .viewer
            ? "只读可以查账，不能看原图、记账或导出。"
            : "记账可以开新单、登记收付款、查看和补充凭证、添加新档案。不能改期初、作废、导出或添加设备。"
    }

    private var setup: some View {
        Group {
            Surface {
                Input("给新设备起个名称", hint: "例如 柜台平板", text: $name, field: .username, focus: $focus)
                Selector("允许做什么", selection: $role, options: [.viewer, .editor], label: { $0.title })
                Text(explanation).font(style.body).foregroundColor(style.secondary)
            }
            ActionButton("核对权限") {
                do {
                    name = try LoginInput.memberName(name, label: "设备名称")
                    issue = nil
                    focus = nil
                    review = true
                } catch {
                    issue = error.explanation
                    focus = .username
                }
            }
        }
    }

    private var verify: some View {
        Group {
            Surface {
                Facts([Fact("名称", name), Fact("权限", role.title)])
                Notice(explanation)
            }
            if busy { BusyLine("正在生成加入码…") }
            else {
                if renew {
                    ActionButton("重新授权", kind: .destructive) { confirmRenew = true }
                } else {
                    ActionButton("生成加入码") { Task { await create(renewing: false) } }
                }
                ActionButton("返回修改", kind: .secondary) { review = false; issue = nil; renew = false }
            }
        }
    }

    private func issued(_ invitation: Invitation) -> some View {
        Group {
            Facts([Fact("名称", name), Fact("权限", role.title)])
            CodeCard(ticket: invitation, address: store.retainedAddress ?? "")
            Notice("仅向要加入的设备展示。请在新设备上填账本地址，选「用加入码」。一次有效，关闭后不能再查看。", tone: .caution)
            if busy { BusyLine("正在取消…") }
            else {
                ActionButton("完成") { dismiss() }
                ActionButton("取消这次加入码", kind: .secondary) { Task { await cancel(invitation) } }
            }
        }
    }

    var body: some View {
        NativeSheet("添加设备", locked: busy, requiresClose: ticket != nil, cancel: { dismiss() }) {
            AppPage {
                if let issue = issue { Notice(issue.message, tone: .problem) }
                if codeCancelled {
                    if issue == nil { Notice("加入码已取消。", tone: .success) }
                    ActionButton("完成") { dismiss() }
                } else if let code = ticket { issued(code) }
                else if review { verify }
                else { setup }
            }
            .keyboardDismissal($focus)
            .confirmationDialog("重新授权？", isPresented: $confirmRenew, titleVisibility: .visible) {
                Button("确认重新授权", role: .destructive) { Task { await create(renewing: true) } }
                Button("取消", role: .cancel) {}
            } message: {
                Text("\(name) · \(role.title)。新设备加入后，原设备将退出。请先核对名称与原权限。")
            }
        }
    }
}

struct PasswordSheet: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var store: LedgerStore
    @State private var current = ""
    @State private var next = ""
    @State private var repeatNext = ""
    @State private var confirming = false
    @State private var busy = false
    @State private var issue: Issue?
    @FocusState private var focus: InputField?

    private func validate() {
        do {
            try LoginInput.checkPassword(current)
            try LoginInput.checkPassword(next, field: .nextPassword)
            guard next == repeatNext else { throw Issue("两次填写的新密码不一样。", .confirmPassword) }
            guard next != current else { throw Issue("新密码要和原密码不同。", .nextPassword) }
            focus = nil
            issue = nil
            confirming = true
        } catch {
            issue = error.explanation
            focus = issue?.field
        }
    }

    @MainActor private func change() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            try await store.authorized { try await $0.updatePassword(current: current, next: next) }
            current = ""
            next = ""
            repeatNext = ""
            await store.passwordChanged()
        } catch is CancellationError {
            return
        } catch ServiceFailure.status(403) {
            issue = Issue("请核对当前密码，或向管理账本的人确认登录方式。", .password)
            focus = .password
        } catch { issue = error.explanation }
    }

    var body: some View {
        NativeSheet("修改密码", close: "取消", locked: busy, cancel: { dismiss() }) {
            AppPage {
                Surface {
                    Input("当前密码", text: $current, field: .password, focus: $focus, mode: .password, problem: issue)
                    Input("新密码", hint: "12 至 256 个字符", text: $next, field: .nextPassword,
                          focus: $focus, mode: .newPassword, problem: issue)
                    Input("再填一次新密码", text: $repeatNext, field: .confirmPassword,
                          focus: $focus, mode: .newPassword, problem: issue)
                }
                .environment(\.fieldEdited, { _ in issue = nil })
                .disabled(busy)
                Notice("修改成功后，这个账号在所有设备上都需要用新密码登录。", tone: .caution)
                if let issue = issue, issue.field == nil { Notice(issue.message, tone: .problem) }
                if busy { BusyLine("正在修改密码…") }
                else { ActionButton("修改密码") { validate() } }
            }
            .keyboardDismissal($focus)
            .confirmationDialog("确认修改密码？", isPresented: $confirming, titleVisibility: .visible) {
                Button("确认修改") { Task { await change() } }
                Button("取消", role: .cancel) {}
            } message: { Text("所有已登录设备都将退出。") }
        }
    }
}
