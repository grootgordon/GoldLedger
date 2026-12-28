import SwiftUI

struct DraftContext {
    let book: Ledger
    let row: Entry?
    let focus: FocusState<InputField?>.Binding
    let issue: Issue?
    let acceptNewCard: (Int) -> Void
    let edited: (InputField) -> Void
}

struct DraftSnapshot {
    let book: Ledger
    var row: Entry?

    func differences(from old: DraftSnapshot) -> [Fact] {
        var changes = [Fact]()
        if old.book.postingMode != book.postingMode, let mode = book.postingMode { changes.append(Fact("记账方式", mode.label)) }
        if let initial = old.row, let latest = row {
            if initial.voided != latest.voided { changes.append(Fact("原单", "已经作废，不能继续保存。")) }
            if initial.paid != latest.paid {
                changes.append(Fact("已" + initial.paymentTerm,
                                    "\(Units.yuan(initial.paid)) → \(Units.yuan(latest.paid))"))
                changes.append(Fact("结算状态", "\(initial.status) → \(latest.status)"))
            }
            if initial.evidenceCount != latest.evidenceCount {
                changes.append(Fact("凭证", "\(initial.evidenceCount) 张 → \(latest.evidenceCount) 张"))
            }
        }
        if old.book.entries != book.entries {
            changes.append(Fact("流水", "\(old.book.entries) 笔 → \(book.entries) 笔"))
        }
        let before = old.book.directory
        let after = book.directory
        for id in after.names.indices {
            let name = after.name(id)
            if !before.names.indices.contains(id) {
                changes.append(Fact("新增档案", name))
                continue
            }
            if before.names[id] != after.names[id] {
                changes.append(Fact("档案 #\(id + 1)", before.name(id) + " → " + name))
            }
            if let original = before.profiles[id], let fresh = after.profiles[id] {
                if original.type != fresh.type {
                    changes.append(Fact(name + "类型", "\(original.type.title) → \(fresh.type.title)"))
                }
                if original.stock != fresh.stock {
                    changes.append(Fact(name, fresh.stock ? "现在可以存料" : "不再存料"))
                }
            }
            if before.active(id) != after.active(id) {
                changes.append(Fact(name, after.active(id) ? "已恢复" : "已停用"))
            }
            if old.book.balance(id) != book.balance(id) {
                changes.append(Fact(name + "结存", "\(Units.stock(old.book.balance(id))) → \(Units.stock(book.balance(id)))"))
            }
        }
        if changes.isEmpty { changes.append(Fact("变化", "有其他记录更新，请用最新数据核对。")) }
        return changes
    }
}

struct PendingActions: View {
    enum ConfirmationKind: String, Identifiable {
        case retry, stop, manual
        var id: String { rawValue }
        var button: String {
            switch self {
            case .retry: return "原样重试"
            case .stop: return "核对并停止这次保存"
            case .manual: return "我已核对原单"
            }
        }
        var text: String {
            switch self {
            case .retry: return "只重试刚才的同一笔，不会另开新单。"
            case .stop: return "如果已经保存，会显示原结果，不会作废原单。未保存时，将停止这次提交。"
            case .manual: return "请核对流水、经办记录和时间。超过期限不代表没有保存。"
            }
        }
    }

    @EnvironmentObject private var store: LedgerStore
    @State private var busy = false
    @State private var feedback: String?
    @State private var confirmation: ConfirmationKind?
    let accepted: (Confirmation) -> Void
    let stopped: (String) -> Void
    var style = Style()

    @MainActor private func apply(_ choice: ConfirmationKind? = nil) async {
        guard !busy else { return }
        busy = true
        feedback = nil
        defer { busy = false }
        do {
            switch choice {
            case .manual:
                try await store.finishManualCheck()
                if let saved = store.confirmation { accepted(saved) }
                else { stopped("已结束人工核对。请勿重复记账。") }
            case .stop:
                if let saved = try await store.stopPending() { accepted(saved) }
                else { stopped("这次保存已停止，没有记账。") }
            default:
                accepted(try await store.resolvePending(retry: choice == .retry))
            }
        } catch is CancellationError {
            return
        } catch {
            if store.pending == nil { stopped(error.explanation.message) }
            else if (error as? ServiceFailure) == .status(404) {
                feedback = "还没查到保存结果。"
            } else { feedback = error.explanation.message }
        }
    }

    private func button(_ choice: ConfirmationKind) -> some View {
        ActionButton(choice.button, kind: .secondary) { confirmation = choice }
    }

    var body: some View {
        Surface {
            Text("结果待确认").font(style.title).accessibilityAddTraits(.isHeader)
            Notice(store.pendingStatus.help, tone: .caution)
            if !store.persistent {
                Notice("本次仅临时登录，退出后无法自动查这次回执。请保持应用打开并先核对原单。", tone: .caution)
            }
            if let feedback = feedback { Text(feedback).font(style.body) }
            if busy || store.saving { BusyLine("正在核对…") }
            else {
                ActionButton("核对结果", symbol: "checkmark.circle") { Task { await apply() } }
                    .ledgerIdentifier("pending.lookup")
                if store.canRetry { button(.retry) }
                if store.pendingStatus == .absent { button(.stop) }
                if store.canResolveManually { button(.manual) }
            }
        }
        .confirmationDialog("核对这次保存", isPresented: Binding(
            get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }
        ), titleVisibility: .visible, presenting: confirmation) { choice in
            Button(choice.button) { Task { await apply(choice) } }
            Button("取消", role: .cancel) {}
        } message: { choice in Text(choice.text) }
    }
}

struct PendingSheet: View {
    @EnvironmentObject private var store: LedgerStore
    @Environment(\.dismiss) private var dismiss
    @State private var result: String?

    var body: some View {
        NativeSheet("核对保存结果", locked: store.saving, cancel: { dismiss() }) {
            AppPage {
                if let result = result {
                    Notice(result, tone: .success)
                    SyncNotice(submitted: store.confirmation != nil)
                    ActionButton("返回账本") { dismiss() }
                } else {
                    PendingActions(accepted: { result = $0.message }, stopped: { result = $0 })
                }
            }
        }
    }
}

struct Editor<Fields: View>: View {
    @EnvironmentObject private var store: LedgerStore
    @EnvironmentObject private var navigation: Navigation
    @Environment(\.dismiss) private var dismiss
    @State private var baseline: DraftSnapshot
    @State private var updated: DraftSnapshot?
    @State private var review: Review?
    @State private var result: Confirmation?
    @State private var issue: Issue?
    @State private var working = false
    @State private var discard = false
    @State private var leavingPending = false
    @State private var awaiting = false
    @State private var newCardRevision: Int?
    @State private var relatedResult: String?
    @FocusState private var focus: InputField?

    var style = Style()
    let title: String
    let next: String
    let dirty: Bool
    let onBack: (() -> Void)?
    let onFinish: ((Confirmation) -> Void)?
    let entryDraft: EntryDraft?
    let canRebase: (Ledger) -> Bool
    let prepare: (DraftSnapshot) throws -> Review
    let fields: (DraftContext) -> Fields

    init(_ title: String, book: Ledger, row: Entry? = nil, dirty: Bool, next: String = "核对这一笔",
         onBack: (() -> Void)? = nil, onFinish: ((Confirmation) -> Void)? = nil,
         entryDraft: EntryDraft? = nil, canRebase: @escaping (Ledger) -> Bool = { _ in true },
         prepare: @escaping (DraftSnapshot) throws -> Review,
         @ViewBuilder fields: @escaping (DraftContext) -> Fields) {
        self.title = title
        self.next = next
        self.dirty = dirty
        self.onBack = onBack
        self.onFinish = onFinish
        self.entryDraft = entryDraft
        self.canRebase = canRebase
        self.prepare = prepare
        self.fields = fields
        _baseline = State(initialValue: DraftSnapshot(book: book, row: row))
    }

    private var changed: Bool {
        let old = baseline.book
        guard let fresh = store.book, !store.needsRefresh, fresh.memberRole == old.memberRole,
              fresh.username == old.username, fresh.postingMode == old.postingMode,
              fresh.objectWrites == old.objectWrites else { return true }
        guard fresh.revision != old.revision else { return false }
        guard old.objectWrites == true else { return true }
        if let draft = entryDraft {
            let selected = [draft.source, draft.kind == .transfer ? draft.destination : nil,
                            draft.kind.isTrade ? draft.party : nil]
            if selected.compactMap({ $0 }).contains(where: { fresh.partyChanged($0, since: old) }) { return true }
            if let source = draft.source, draft.kind == .transfer || !draft.kind.increases {
                return old.balance(source) != fresh.balance(source)
            }
            return false
        }
        guard let row = baseline.row else { return true }
        let parties = [row.a, row.b] + (row.buyer.map { [$0] } ?? [])
        if parties.contains(where: { fresh.partyChanged($0, since: old) }) { return true }
        guard let recent = fresh.rows.first(where: { $0.i == row.i }) else { return false }
        return recent.id != row.id || recent.logs.count != row.logs.count
    }
    private var pending: Bool { awaiting && store.pending != nil }
    private var relatedPending: Bool { !awaiting && store.pending != nil }
    private var blocked: Bool { working || store.saving }

    private func adoptCard(_ revision: Int) {
        guard let current = store.book, revision == baseline.book.revision + 1 else { return }
        // The nested card can finish before the post-save summary arrives.
        // Only absorb that exact write. Any intervening version still needs review.
        if current.revision < revision { newCardRevision = revision; return }
        newCardRevision = nil
        guard revision == current.revision,
              current.directory.names.count == baseline.book.directory.names.count + 1 else { return }
        baseline = DraftSnapshot(book: current, row: baseline.row)
        issue = nil
    }

    private func returnToParent() {
        if let back = onBack { back() } else { dismiss() }
    }

    private func finish() {
        if let result = result {
            onFinish?(result)
            if store.confirmation?.id == result.id { store.dismissConfirmation() }
        }
        dismiss()
    }

    private func close() {
        if blocked { return }
        if result != nil { finish(); return }
        if pending { leavingPending = true; return }
        if updated != nil { updated = nil; return }
        if review != nil { review = nil; issue = nil; return }
        if dirty { discard = true } else { returnToParent() }
    }

    private func makeReview(_ scroll: ScrollViewProxy) {
        guard !blocked, store.pending == nil else { return }
        focus = nil
        do {
            guard !changed else { throw Issue.changed }
            review = try prepare(baseline)
            relatedResult = nil
            issue = nil
            Voice.announce("请核对后再保存。")
        } catch {
            let problem = error.explanation
            issue = problem
            focus = problem.field
            if let field = problem.field { scroll.scrollTo(field, anchor: .center) }
            Voice.announce(problem.message)
        }
    }

    private func edited(_ field: InputField) {
        guard let problem = issue?.field else { return }
        let prices: Set<InputField> = [.weight, .price, .total]
        if problem == field || (prices.contains(problem) && prices.contains(field)) { issue = nil }
    }

    @MainActor private func inspectChanges() async {
        guard !blocked else { return }
        working = true
        focus = nil
        issue = nil
        defer { working = false }
        do {
            if store.needsRefresh || store.disconnected { await store.check(force: true) }
            guard !store.disconnected && !store.needsRefresh, let latest = store.book else { throw Issue.offline }
            var candidate = DraftSnapshot(book: latest)
            if let old = baseline.row {
                let fresh = try await store.authorized { try await $0.entry(old.i, in: latest) }
                guard fresh.id == old.id, store.book?.revision == latest.revision else { throw Issue.changed }
                candidate.row = fresh
            }
            updated = candidate
        } catch is CancellationError {
            return
        } catch { issue = error.explanation }
    }

    private func didSave(_ confirmation: Confirmation) {
        result = confirmation
        awaiting = false
        issue = nil
        Voice.announce(confirmation.message)
    }

    @MainActor private func save(_ review: Review) async {
        guard !blocked && !changed && !pending && result == nil else { return }
        working = true
        awaiting = true
        issue = nil
        Voice.announce("正在保存")
        defer { working = false }
        do {
            didSave(try await store.save(review))
        } catch is CancellationError {
            return
        } catch {
            if store.pending == nil {
                awaiting = false
                issue = error.explanation
                Voice.announce(error.explanation.message)
            } else { Voice.announce("结果待确认，请先核对。") }
        }
    }

    private var conflict: some View {
        VStack(alignment: .leading, spacing: 10) {
            Notice("这笔涉及的记录有变化。已填内容仍在，请核对。", tone: .caution)
            ActionButton("查看变化", symbol: "arrow.triangle.2.circlepath", kind: .secondary) {
                Task { await inspectChanges() }
            }
            .disabled(blocked)
            .ledgerIdentifier("draft.inspect")
        }
    }

    private func changes(_ proposal: DraftSnapshot) -> some View {
        AppPage {
            Text("与刚才相比").font(style.title).accessibilityAddTraits(.isHeader)
            Surface { Facts(proposal.differences(from: baseline)) }
            if proposal.book.revision != store.book?.revision {
                conflict
            } else if proposal.row?.voided != nil {
                Notice("原单已作废，不能再修改。", tone: .problem)
                ActionButton("返回原单") { dismiss() }
            } else if !canRebase(proposal.book) {
                Notice("档案或期初已在别处更新。请返回档案，核对后重新操作。", tone: .caution)
                ActionButton("返回档案") {
                    if dirty { discard = true } else { dismiss() }
                }
                .ledgerIdentifier("draft.reopen")
                ActionButton("返回查看原输入", kind: .secondary) { updated = nil }
                    .ledgerIdentifier("draft.keep")
            } else {
                ActionButton("按最新数据继续填写") {
                    baseline = proposal
                    updated = nil
                    review = nil
                    issue = nil
                }
                .ledgerIdentifier("draft.rebase")
                ActionButton("返回查看原输入", kind: .secondary) { updated = nil }
            }
        }
    }

    private func success(_ saved: Confirmation) -> some View {
        AppPage {
            Surface {
                Label(saved.title, systemImage: "checkmark.circle.fill")
                    .font(style.section).foregroundColor(style.accent).accessibilityAddTraits(.isHeader)
                if let row = saved.commit.row {
                    Facts([Fact("单号", row.id), Fact("业务", row.kindName), Fact("重量", Units.grams(row.w))])
                }
                if let ticket = saved.commit.ticket {
                    Text("申请 " + String(ticket.number)).font(style.strong)
                    if saved.commit.row == nil { Notice("结存和款项未变。请在「我的提交」里查看处理结果。") }
                } else if saved.commit.row == nil, let facts = review?.facts { Facts(facts) }
            }
            if saved.commit.ticket != nil {
                ActionButton("我的提交", symbol: "doc.text") {
                    navigation.replace(with: .workflow)
                    store.dismissConfirmation()
                }
            }
            SyncNotice(submitted: true)
            if review?.command.action == .create, let row = saved.commit.row {
                ActionButton("查看原单", symbol: "doc.text") {
                    navigation.replace(with: .detail(row.i, row.id))
                    store.dismissConfirmation()
                }
                .disabled(store.needsRefresh)
                ActionButton("再记一笔", symbol: "plus.circle", kind: .secondary) {
                    navigation.replace(with: .newEntry(nil))
                    store.dismissConfirmation()
                }
                .disabled(store.needsRefresh)
            }
            ActionButton("完成", kind: .secondary) { finish() }
        }
    }

    private func confirm(_ plan: Review) -> some View {
        AppPage {
            if changed && !pending && !blocked { conflict }
            if !changed && store.book?.revision != baseline.book.revision {
                Notice("其他人刚记了账。这笔可以继续，结存以保存结果为准。")
            }
            Group {
                if let issue = issue { Notice(issue.message, tone: .problem) }
                if let mode = plan.command.scope?.mode, mode != .direct { Notice(mode.help, tone: .caution) }
                if let similar = plan.similar { Notice(similar, tone: .caution) }
            }
            Surface { Facts(plan.facts) }
            ForEach(plan.notes, id: \.self) { Notice($0) }
            ForEach(plan.warnings, id: \.self) { Notice($0, tone: .caution) }
            if store.disconnected { SyncNotice() }
            if !changed && !blocked {
                ActionButton(plan.command.scope?.mode == .approval ? "提交审核" : plan.confirm, symbol: plan.command.action == .void ? "xmark.circle" : "checkmark.circle",
                             kind: plan.command.action == .void ? .destructive : .primary) {
                    Task { await save(plan) }
                }
                .disabled(store.disconnected || store.pending != nil)
                .ledgerIdentifier("review.confirm")
            }
            ActionButton("返回修改", kind: .secondary) { review = nil; issue = nil }
                .disabled(blocked)
                .ledgerIdentifier("review.revise")
        }
    }

    private var editable: some View {
        ScrollViewReader { scroll in
            AppPage {
                if relatedPending {
                    Notice("刚添加的档案还在核对，已填内容仍在。请先在下方核对档案结果。", tone: .caution)
                } else if changed && !blocked {
                    Notice("账本有更新，已保留填写内容。请在下方查看变化。", tone: .caution)
                }
                if store.disconnected { SyncNotice() }
                fields(DraftContext(book: baseline.book, row: baseline.row, focus: $focus, issue: issue,
                                    acceptNewCard: { adoptCard($0) }, edited: { edited($0) }))
                    .environment(\.fieldEdited, { edited($0) })
                if let issue = issue { Notice(issue.message, tone: .problem) }
                if let result = relatedResult {
                    Notice(result).ledgerIdentifier("draft.relatedResult")
                }
                if relatedPending {
                    // Leaving a nested directory form must not force the user to
                    // discard the entry draft in order to look up that receipt.
                    PendingActions(accepted: { saved in
                        if saved.commit.directory != nil {
                            adoptCard(saved.commit.revision)
                            relatedResult = "档案已保存。请在上方选择需要的档案，继续填写。"
                        } else { relatedResult = saved.message }
                    }, stopped: { relatedResult = $0 })
                } else if changed { conflict }
                else {
                    ActionButton(next, symbol: "checkmark.circle") { makeReview(scroll) }
                        .disabled(blocked || store.pending != nil)
                        .ledgerIdentifier("review.start")
                }
            }
            .keyboardDismissal($focus)
        }
    }

    private var sheetTitle: String {
        if result != nil { return "保存结果" }
        if pending { return "核对保存结果" }
        if updated != nil { return "账本有更新" }
        return review?.title ?? title
    }

    var body: some View {
        NativeSheet(sheetTitle, close: result != nil ? "完成" : review != nil || onBack != nil ? "返回" : "取消",
                    locked: blocked, requiresClose: dirty || pending || review != nil || result != nil, cancel: { close() }) {
            if let saved = result {
                success(saved)
            } else if working && awaiting {
                BusyLine("正在保存…")
            } else if working {
                BusyLine("正在核对变化…")
            } else if pending {
                AppPage {
                    PendingActions(accepted: { didSave($0) }, stopped: { message in
                        awaiting = false
                        review = nil
                        issue = Issue(message)
                    })
                }
            } else if let proposal = updated {
                changes(proposal)
            } else if let plan = review {
                confirm(plan)
            } else {
                editable
            }
        }
        .onChange(of: store.book?.revision) { _ in
            if let revision = newCardRevision { adoptCard(revision) }
        }
        .confirmationDialog("这笔还没保存", isPresented: $discard, titleVisibility: .visible) {
            Button("放弃这笔", role: .destructive) { returnToParent() }
            Button("继续填写", role: .cancel) {}
        } message: { Text("放弃后，刚填的内容会清空。") }
        .confirmationDialog("保存结果还没确认", isPresented: $leavingPending, titleVisibility: .visible) {
            Button("返回账本核对") { dismiss() }
            Button("留在这里", role: .cancel) {}
        } message: { Text("请先核对原单。结果确认前不能再记一笔。") }
    }
}
