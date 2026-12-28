package org.goldledger.nativeapp;

import android.text.InputType;
import android.widget.LinearLayout;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Arrays;

import static org.goldledger.nativeapp.Book.*;
import static org.goldledger.nativeapp.LedgerModel.Mode.*;
import static org.goldledger.nativeapp.Page.Route.*;
import static org.goldledger.nativeapp.Values.*;

/** The work list is independent of the journal. No action edits a submitted order. */
final class WorkViews {
    private static final String[] MODES = {"direct", "review", "approval"};
    private static final String[] LABELS = {"直接记账", "事后复核", "审核后记账"};
    private final Ui ui;
    private final LedgerModel app;
    private final Page page;

    WorkViews(Ui ui) {
        this.ui = ui;
        app = ui.app;
        page = ui.page;
    }

    static String modeText(String mode) {
        switch (mode) {
            case "review": return "先入账，后复核";
            case "approval": return "审核通过后入账";
            default: return "直接记账";
        }
    }

    static String status(String state) {
        switch (state) {
            case "pending": return "已送审，尚未入账";
            case "reviewing": return "已入账，待复核";
            case "approved": return "已通过并入账";
            case "reviewed": return "已复核";
            case "rejected": return "已驳回，未入账";
            case "withdrawn": return "已撤回，未入账";
            default: return "结果待核对";
        }
    }

    static void open(LedgerModel app, boolean history) {
        if (app.pending()) { app.submissions.pendingPage(); return; }
        load(app, history || !app.book.owner ? "history" : "open", 0, false, "");
    }

    private static String heading(JSONObject item) {
        int kind = number(item.opt("t"));
        if ("payment".equals(string(item, "action")))
            return (kind == 5 ? "收款　" : "付款　") + yuan(integer(item.opt("amount")));
        return (item.optBoolean("direct") ? "直送采购" : TYPES[kind]) + "　" + grams(integer(item.opt("w")));
    }

    private static String route(JSONObject item) {
        JSONArray names = item.optJSONArray("names");
        String a = names.optString(0), b = names.optString(1);
        if ("payment".equals(string(item, "action")))
            return (item.optInt("t") == 5 ? "向 " + names.optString(2) + " 收款" : "付给 " + a) + "，克重不变";
        switch (item.optInt("t")) {
            case 0: return "向 " + a + " 采购，存入 " + b;
            case 1: return "从 " + a + " 转到 " + b + "，全账克重不变";
            case 2: return "存入 " + b;
            case 5: return "卖给 " + names.optString(2) + "，从 " + b + " 扣料";
            default: return "从 " + b + " 扣料";
        }
    }

    private static String effect(JSONObject item) {
        switch (string(item, "blocked")) {
            case "member": return "提交人已不能记账，暂不能通过。";
            case "party": return "涉及的档案已变化，请核对后重新提交。";
            case "voided": return "原单已作废，不能再入账。";
            case "changed": return "原单已变化，请核对后重新提交。";
            case "weight": return "扣料卡的结存已变化，请核对后重新提交。";
            case "remaining": return "收款超过余款。当前还可收 " + yuan(integer(item.opt("remaining"))) + "。";
            case "": break;
            default: throw new IllegalArgumentException("无法核对处理条件");
        }
        if (item.optBoolean("voided")) return "原单已作废。";
        int kind = item.optInt("t");
        if (!item.isNull("afterDebit")) {
            long left = integer(item.opt("afterDebit"));
            String card = item.optJSONArray("names").optString(kind == 1 ? 0 : 1);
            return "通过后，" + card + (left < 0 ? " 我方欠料 " + grams(-left) : " 余料 " + grams(left)) + "。";
        }
        if (!item.isNull("afterDue")) {
            long left = integer(item.opt("afterDue"));
            String amount = left == 0 ? (kind == 5 ? "已收齐" : "已付清")
                    : left < 0 ? "多付 " + yuan(-left) : (kind == 5 ? "待收 " : "待付 ") + yuan(left);
            return "通过后" + amount + "。";
        }
        return "";
    }

    private static void validateImpact(JSONObject item) {
        boolean payment = "payment".equals(string(item, "action"));
        int kind = item.optInt("t");
        if (payment) check((kind == 0 || kind == 5) && !string(item, "reference").isEmpty());
        else check(item.isNull("amount"));
        boolean pending = "pending".equals(string(item, "state"));
        if (!item.isNull("blocked")) {
            check(pending && !string(item, "blocked").isEmpty());
            effect(item);
        }
        if ("remaining".equals(string(item, "blocked"))) {
            long remaining = integer(item.opt("remaining"));
            check(payment && kind == 5 && remaining >= 0 && remaining < integer(item.opt("amount")));
        } else check(item.isNull("remaining"));
        if (!item.isNull("afterDebit") || !item.isNull("afterDue"))
            check(pending && item.isNull("blocked") && !item.optBoolean("voided"));
        if (!item.isNull("afterDebit")) {
            check(!payment && (kind == 1 || kind >= 3));
            integer(item.opt("afterDebit"));
        }
        if (!item.isNull("afterDue")) {
            long left = integer(item.opt("afterDue"));
            check(payment && (kind != 5 || left >= 0) && left <= integer(item.opt("total")) - integer(item.opt("amount")));
        }
    }

    private static void validate(JSONObject data, boolean owner) {
        check(Boolean.valueOf(owner).equals(data.opt("manager")));
        JSONArray items = data.optJSONArray("items"), members = data.optJSONArray("members");
        check(items != null && items.length() <= 40 && members != null && (owner || members.length() == 0));
        if (!data.isNull("next")) check(number(data.opt("next")) > 0);
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            check(item != null && number(item.opt("number")) > 0 && number(item.opt("t")) < TYPES.length
                    && item.optJSONArray("names") != null && integer(item.opt("w")) > 0
                    && !string(item, "member").isEmpty() && !status(string(item, "state")).equals("结果待核对")
                    && item.opt("voided") instanceof Boolean);
            JSONArray names = item.optJSONArray("names");
            check(names.length() == (item.optInt("t") == 5 ? 3 : 2));
            for (int k = 0; k < names.length(); k++) check(names.opt(k) instanceof String && !names.optString(k).isEmpty());
            check("create".equals(string(item, "action")) ||
                    "payment".equals(string(item, "action")) && integer(item.opt("amount")) > 0);
            if (!item.isNull("total")) check(integer(item.opt("total")) > 0);
            if (!item.isNull("price")) priceOf(item.opt("price"));
            validateImpact(item);
        }
        for (int i = 0; i < members.length(); i++) {
            JSONObject member = members.optJSONObject(i);
            check(member != null && number(member.opt("id")) > 0 && !string(member, "username").isEmpty()
                    && Arrays.asList(MODES).contains(string(member, "mode")));
        }
    }

    private static void load(LedgerModel app, String view, int before, boolean replace, String message) {
        if (app.busy() || app.pending() || app.book == null) return;
        Api.Session who = app.session;
        Page origin = app.page();
        boolean owner = app.book.owner;
        String path = "/api/workflow/" + ("history".equals(view) ? "history" : "open") + "/" + before;
        app.work(READ, "正在读取单据…", call -> {
            JSONObject data = call.get(who, path);
            validate(data, owner);
            return data;
        }, data -> {
            if (origin != app.page() || app.session != who) return;
            Page screen = new Page(WORK).with("view", view).with("before", before);
            screen.row = data;
            screen.info(message, false);
            if (replace && origin.route == WORK) app.stack.pop();
            app.push(screen);
        }, app::readError);
    }

    void show() {
        if (page.route == WORK) list();
        else if (page.route == WORK_ITEM) detail();
        else decline();
    }

    private void list() {
        String view = page.get("view");
        boolean history = "history".equals(view);
        if (app.book.owner) ui.action("members".equals(view) ? "返回待处理" : "成员记账方式", R.drawable.ic_account,
                () -> load(app, "members".equals(view) ? "open" : "members", 0, true, ""));
        if ("members".equals(view)) {
            ui.heading("成员记账方式");
            ui.hint("只影响之后的记账和收付款。已提交的申请仍按原方式处理。");
            JSONArray members = page.row.optJSONArray("members");
            if (members.length() == 0) ui.body("还没有可设置的记账成员。");
            for (int i = 0; i < members.length(); i++) member(members.optJSONObject(i));
            return;
        }
        ui.segment("待处理", "处理记录", history, selected -> load(app, selected ? "history" : "open", 0, true, ""));
        if (!app.book.owner) ui.hint("当前方式为" + modeText(string(page.row, "mode")) + "。");
        else ui.hint("待审核的单据还没入账。复核只核对已经入账的单据。");
        JSONArray items = page.row.optJSONArray("items");
        if (items.length() == 0) ui.heading(history ? "还没有处理记录" : "没有待处理的单据");
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            ui.link(heading(item), string(item, "member") + " · 申请 " + item.optInt("number") + "\n"
                    + (item.optBoolean("voided") ? "原单已作废" : status(string(item, "state"))), R.drawable.ic_ledger, () -> {
                Page details = new Page(WORK_ITEM).with("history", history);
                details.row = item;
                app.push(details);
            });
        }
        if (!page.row.isNull("next")) ui.action("下一页", 0,
                () -> load(app, view, page.row.optInt("next"), false, ""));
        ui.primary("刷新列表", R.drawable.ic_refresh, () -> load(app, view, page.id("before"), true, ""));
    }

    private void member(JSONObject member) {
        String name = string(member, "username"), original = string(member, "mode");
        int index = Arrays.asList(MODES).indexOf(original);
        ui.link(name, LABELS[index], R.drawable.ic_account, () ->
            ui.prompts.choose("选择记账方式", Arrays.asList(LABELS), index, selected -> {
                if (selected == index || !ui.active()) return;
                String mode = MODES[selected];
                String explanation = selected == 2 ? "审核通过后才改变结存和款项。" :
                        selected == 1 ? "确认后立即入账，管理者之后核对。" : "确认后立即入账。";
                ui.prompts.confirm("调整记账方式", name + " 改为" + LABELS[selected] + "。\n" + explanation
                        + "\n只影响之后的新单。", "确认调整", false,
                        () -> decide(obj("action", "policy", "member", member.optInt("id"),
                                "mode", mode, "previous", original), "记账方式已更新"));
            }));
    }

    private void detail() {
        JSONObject item = page.row;
        String state = string(item, "state");
        ui.heading(heading(item));
        ui.note(status(state), state.equals("pending"));
        String impact = effect(item);
        if (!impact.isEmpty()) ui.note(impact, item.optBoolean("voided") || !item.isNull("blocked")
                || item.optLong("afterDebit") < 0 || item.optLong("afterDue") < 0);
        LinearLayout fields = ui.panel();
        ui.pair(fields, "申请", String.valueOf(item.optInt("number")));
        ui.pair(fields, "提交人", string(item, "member"));
        ui.pair(fields, "提交时间", string(item, "submitted"));
        ui.pair(fields, "业务时间", string(item, "d"));
        ui.pair(fields, "业务方向", route(item));
        String[][] text = {{"reference","原单号"},{"material","料型"},{"method","收付方式"},{"handledBy","经办人"},
                {"from","从"},{"to","到"},{"note","备注"},{"by","处理人"},{"decided","处理时间"},{"reason","驳回原因"}};
        if (!item.isNull("amount")) ui.pair(fields, "原单重量", grams(integer(item.opt("w"))));
        if (!item.isNull("price")) ui.pair(fields, "单价", priceOf(item.opt("price")));
        if (!item.isNull("total")) ui.pair(fields, item.isNull("amount") ? "本单金额" : "原单金额", yuan(integer(item.opt("total"))));
        for (String[] field : text) if (!string(item, field[0]).isEmpty()) ui.pair(fields, field[1], string(item, field[0]));
        if (page.yes("history") && app.book.owner) return;
        if (state.equals("pending")) {
            if (app.book.owner) {
                ui.danger("驳回申请", () -> {
                    Page decline = new Page(DECLINE);
                    decline.row = item;
                    app.push(decline);
                });
                if (!item.optBoolean("voided") && item.isNull("blocked")) ui.primary("通过并入账", R.drawable.ic_check,
                        () -> confirm("approve", "通过并入账", "立即记入正式账本。", "已通过并入账"));
            } else ui.danger("撤回申请", () -> confirm("withdraw", "撤回申请", "本次申请不会入账。", "已撤回，未入账"));
        } else if (state.equals("reviewing") && app.book.owner && !item.optBoolean("voided"))
            ui.primary("确认已复核", R.drawable.ic_check,
                    () -> confirm("review", "确认复核", "不会重复入账。", "复核完成"));
    }

    private void decline() {
        ui.heading(heading(page.row));
        ui.pageInput("reason", "驳回原因", "例如　请核对存料卡", InputType.TYPE_CLASS_TEXT);
        ui.primary("驳回申请", 0, true, () -> {
            String reason = page.get("reason").trim();
            if (reason.isEmpty() || reason.length() > 200) { app.error("请填写 1 至 200 字的驳回原因"); return; }
            confirm("reject", "驳回申请", "本单不会入账，提交人能看到原因。", "已驳回，未入账");
        });
    }

    private void confirm(String action, String label, String effect, String message) {
        JSONObject item = page.row;
        String amount = item.isNull("amount") && !item.isNull("total") ? "\n金额 " + yuan(integer(item.opt("total"))) : "";
        String reference = item.isNull("amount") ? "" : "\n原单号 " + string(item, "reference");
        String impact = action.equals("approve") && !effect(item).isEmpty() ? effect(item) + "\n" : "";
        String summary = string(item, "member") + " · 申请 " + item.optInt("number") + "\n" + heading(item)
                + amount + reference + "\n" + route(item) + "\n" + impact + effect;
        ui.prompts.confirm(label, summary, "确认" + label.replace("确认", ""),
                action.equals("withdraw") || action.equals("reject"), () -> {
            JSONObject command = obj("action", action, "number", item.optInt("number"));
            if (action.equals("reject")) put(command, "reason", page.get("reason").trim());
            decide(command, message);
        });
    }

    private void decide(JSONObject command, String message) {
        if (!ui.active() || app.busy() || app.pending()) return;
        if (!app.mayWrite() || app.offline || app.book.postingMode.isEmpty()) {
            app.error("请先重新连接并核对记账权限，本次没有提交。");
            return;
        }
        Api.Session who = app.session;
        put(command, "operationId", Api.operationId());
        app.work(ACCOUNT, "正在核对处理结果…", call -> {
            JSONObject answer = call.post(who, "/api/workflow", command);
            check(Boolean.TRUE.equals(answer.opt("ok")));
            return answer;
        }, result -> {
            if (app.page() != page || app.session != who) return;
            boolean settings = "policy".equals(string(command, "action"));
            while (app.stack.size() > 1 && (app.page().route != WORK || app.page().id("before") > 0)) app.stack.pop();
            app.page().info(message, false);
            app.render();
            load(app, settings ? "members" : "open", 0, true, message);
        }, error -> {
            if (LedgerModel.code(error) == 409) app.error(((Api.Failure) error).advice);
            else if (LedgerModel.code(error) == 403) app.error("没有处理这张单的权限，请返回核对。");
            else app.error("结果还未确认，请返回刷新处理记录后再操作。");
        });
    }
}
