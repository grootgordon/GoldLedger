package org.goldledger.nativeapp;

import org.json.JSONObject;

import java.util.ArrayDeque;
import java.util.Collections;

import static org.goldledger.nativeapp.LedgerModel.Mode.*;
import static org.goldledger.nativeapp.Page.Route.*;
import static org.goldledger.nativeapp.Values.*;

/** Submission and receipt recovery have separate outcomes from subsequent summary refreshes. */
final class Submissions {
    private static final class NotSent extends Exception {}
    private static final class Saved {
        final JSONObject result;
        final Book page;

        Saved(JSONObject result, Book visible) {
            this.result = result;
            page = Receipts.savedPage(result, visible);
        }
    }
    final LedgerModel app;
    private final ArrayDeque<Page> editing = new ArrayDeque<>();
    private int originSection;
    private Api.Payload original;
    private Draft.Review review;
    boolean notFound;
    String pendingMessage = "";

    Submissions(LedgerModel app) { this.app = app; }

    void clear() {
        editing.clear();
        original = null;
        review = null;
        notFound = false;
        pendingMessage = "";
    }

    boolean mayRetry() { return original != null && app.pending() && notFound; }

    void next(Draft form) {
        if (app.busy() || app.page().draft != form) return;
        if (!ready(form)) return;
        try {
            Page review = new Page(REVIEW).with(form);
            review.review = form.review();
            app.page().info("", false);
            app.push(review);
        } catch (Invalid invalid) { app.invalid(invalid); }
    }

    private boolean ready(Draft draft) {
        if (app.pending()) {
            pendingPage();
            return false;
        }
        if (app.offline || app.behind()) {
            app.error("暂时无法核对，输入仍在。请先重新连接。");
            app.refresh(true);
            return false;
        }
        if (app.temporary) {
            app.error("暂时不能记账，请检查系统安全存储并重新登录");
            return false;
        }
        if (app.book != null && !app.book.receipts) {
            app.error("服务暂不支持核对结果，已暂停记账。本次输入仍在。");
            return false;
        }
        if (!app.mayWrite()) {
            app.error("当前没有记账权限，请联系管理账本的人");
            return false;
        }
        if (draft.requiresCheck(app.book)) {
            inspect(draft);
            return false;
        }
        return true;
    }

    void inspect(Draft form) {
        if (app.busy() || form == null || app.book == null) return;
        Book snapshot = app.book;
        Api.Session who = app.session;
        Page changed = new Page(REBASE).with(form);
        changed.revision = snapshot.revision;
        if (form.row == null) displayChanges(changed);
        else app.work(READ, "正在核对原单…", call -> {
            JSONObject fresh = LedgerModel.row(call, who, snapshot, form.row.optInt("i"));
            Book.check(string(fresh, "id").equals(string(form.row, "id"))
                    && fresh.optInt("t") == form.type && form.payment < fresh.optJSONArray("pays").length());
            return fresh;
        }, fresh -> {
            changed.row = fresh;
            displayChanges(changed);
        }, app::readError);
    }

    private void displayChanges(Page changed) {
        if (app.page().route == REBASE) app.stack.pop();
        app.push(changed);
    }

    void acceptChanges(Page page) {
        if (app.busy() || app.page() != page || page.route != REBASE || !app.mayWrite()) return;
        Draft draft = page.draft;
        if (page.revision != app.book.revision) { inspect(draft); return; }
        if (page.row != null && !page.row.isNull("voided")) {
            app.error("原单已作废，请返回查看原单");
            return;
        }
        if (draft.kind == Draft.Kind.EDIT && app.book.name(draft.slot).isEmpty()) {
            app.error("该档案已不存在，请重新选择");
            return;
        }
        draft.rebase(app.book, page.row);
        app.stack.pop();
        if (app.page().route == REVIEW) app.stack.pop();
        app.page().info("已载入最新账本，请重新核对输入", false);
        app.render();
    }

    void submit(Draft.Review confirmed) {
        if (app.busy() || app.page().review != confirmed || !ready(confirmed.draft)) return;
        String operation = Api.operationId();
        JSONObject command = copy(confirmed.command);
        put(command, "operationId", operation);
        try {
            Draft form = confirmed.draft;
            original = new Api.Payload(command,
                    form.kind == Draft.Kind.ATTACH ? form.images : Collections.emptyList(), form.assetTitle());
        } catch (Invalid problem) { app.invalid(problem); return; }
        review = confirmed;
        originSection = app.section;
        editing.clear();
        editing.addAll(app.stack);
        app.session = app.session.pending(operation, confirmed.draft.base.revision);
        post(false);
    }

    void retry() {
        if (app.busy() || !mayRetry()) return;
        post(true);
    }

    private void post(boolean retry) {
        Api.Session who = app.session;
        Book visible = app.book;
        Draft.Review submitted = review;
        Api.Payload payload = original;
        notFound = false;
        app.work(SAVE, "正在保存…", call -> {
            if (!retry) {
                boolean ready;
                try { ready = app.persist(who); }
                catch (Exception failure) { throw new NotSent(); }
                if (!ready) throw new NotSent();
            }
            app.sending(call);
            JSONObject result = call.send(who.origin, who.token, "/api/ledger", payload,
                    n -> app.progress(call, n));
            Receipts.verify(result, who, visible, submitted);
            return new Saved(result, visible);
        }, saved -> confirmed(saved.result, saved.page), failure -> {
            if (failure instanceof NotSent) {
                rejected("本机无法记录核对标识，本次未提交。请检查安全存储后再试。", false);
                return;
            }
            if (!retry) {
                switch (LedgerModel.code(failure)) {
                    case 400: case 422: rejected("未保存。请检查日期、金额、权限和所选档案。", false); return;
                    case 403: rejected("没有这项权限，请联系管理账本的人", true); return;
                    case 409: rejected(((Api.Failure) failure).advice, true); return;
                    case 413: rejected("本次图片过大，请分批补图", false); return;
                    case 429: rejected("提交过于频繁，请稍后再试", false); return;
                    default: break;
                }
            }
            pendingMessage = "没有收到保存结果，正在核对原操作";
            pendingPage();
            check();
        });
    }

    void pendingPage() {
        if (!app.pending()) return;
        if (app.page().route != PENDING) app.push(new Page(PENDING));
        else app.render();
    }

    void check() {
        if (app.busy() || !app.pending()) return;
        pendingPage();
        Api.Session who = app.session;
        Book visible = app.book;
        Draft.Review submitted = review;
        notFound = false;
        app.work(CHECK, "正在核对结果…", call -> {
            JSONObject result = call.get(who, "/api/operations/" + who.operation);
            Receipts.verify(result, who, visible, submitted);
            return result;
        }, this::confirmed, failure -> {
            switch (LedgerModel.code(failure)) {
                case 409: rejected("这次保存已经停止，没有记账", true); return;
                case 404:
                    notFound = true;
                    pendingMessage = "暂时没有查到结果，操作可能仍在处理中。可以再核对，或停止这次保存。";
                    break;
                case 410:
                    pendingMessage = "结果已过查询期限，不代表记账失败。请管理账本的人按原单和时间核对。";
                    break;
                default:
                    pendingMessage = "暂时无法核对。请检查网络，再点「核对结果」。";
            }
            app.render();
        });
    }

    void resolve() {
        if (app.busy() || !app.pending() || !notFound) return;
        Api.Session who = app.session;
        Book visible = app.book;
        Draft.Review submitted = review;
        app.work(CHECK, "正在核对并停止…", call -> {
            JSONObject resolution = call.post(who, "/api/operations/" + who.operation + "/resolve",
                    obj("revision", who.previous));
            String state = string(resolution, "state");
            if (state.equals("cancelled")) return null;
            Book.check(state.equals("confirmed"));
            JSONObject result = resolution.optJSONObject("result");
            Receipts.verify(result, who, visible, submitted);
            return result;
        }, result -> {
            if (result == null) rejected("这次保存已经停止，没有记账", true);
            else confirmed(result);
        }, failure -> {
            pendingMessage = "未能确认是否已经停止。保留待核对状态，请再点「核对结果」。";
            notFound = false;
            app.render();
        });
    }

    private void restoreEditing() {
        if (!editing.isEmpty()) {
            app.section = originSection;
            app.stack.clear();
            app.stack.addAll(editing);
        } else if (app.page().route == PENDING) app.stack.pop();
    }

    private void rejected(String message, boolean refresh) {
        app.markComplete();
        restoreEditing();
        if (app.page().route == REVIEW) app.stack.pop();
        clear();
        app.page().info(message, true);
        app.showPage();
        if (refresh) app.refresh(true);
    }

    private void confirmed(JSONObject result) {
        confirmed(result, null);
    }

    private void confirmed(JSONObject result, Book summary) {
        int version = result.optInt("revision");
        app.minimumRevision = Math.max(app.minimumRevision, version);
        app.markComplete();
        restoreEditing();
        if (app.page().route == REVIEW) app.stack.pop();
        if (app.page().route == FORM) app.stack.pop();
        Page stored = new Page(RESULT);
        stored.revision = version;
        stored.row = result.optJSONObject("row");
        JSONObject ticket = result.optJSONObject("ticket");
        if (ticket != null) stored.with("ticket", ticket.optInt("number")).with("state", string(ticket, "state"));
        if (review != null) {
            Draft draft = review.draft;
            stored.with("kind", draft.kind.name()).with("type", draft.type);
            if (!draft.returnField.isEmpty()) {
                stored.with("returnField", draft.returnField);
                stored.slot = draft.base.names.length();
            }
            if (draft.kind == Draft.Kind.CREATE && app.page().route == CHOOSE) app.stack.pop();
        }
        clear();
        app.push(stored);
        if (summary == null || summary.revision < app.minimumRevision) app.refresh(true);
        else app.receive(summary);
    }

    void returnToForm(Page stored) {
        if (app.busy() || app.page() != stored || app.behind()) return;
        app.stack.pop();
        Draft parent = app.page().draft;
        if (parent != null && app.book.active(stored.slot)) {
            if (stored.revision == app.book.revision && parent.base.revision + 1 == stored.revision)
                parent.base = app.book;
            boolean cleared = parent.change(stored.get("returnField"), stored.slot);
            app.page().info("已选择 " + app.book.name(stored.slot) + (cleared
                    ? "。已清空原先自动填入的重量，请重新核对。" : "，请核对"), cleared);
        }
        app.showPage();
    }
}
