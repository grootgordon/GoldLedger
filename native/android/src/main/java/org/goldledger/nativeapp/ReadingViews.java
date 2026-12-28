package org.goldledger.nativeapp;

import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.core.view.ViewCompat;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

import static org.goldledger.nativeapp.Book.*;
import static org.goldledger.nativeapp.Page.Route.*;
import static org.goldledger.nativeapp.Values.*;

final class ReadingViews {
    final Ui ui;
    final LedgerModel app;
    final Page page;
    final Book book;

    ReadingViews(Ui ui) {
        this.ui = ui;
        app = ui.app;
        page = ui.page;
        book = app.book;
    }

    void show() {
        switch (page.route) {
            case HOME: home(); break;
            case JOURNAL: journal(); break;
            case FILTER: filter(); break;
            case REPORT: report(); break;
            case CARDS: cards(); break;
            case CARD: card(); break;
            case DETAIL: detail(); break;
            case PHOTO: photo(); break;
            default: throw new IllegalStateException();
        }
    }

    private void recordAction() {
        if (app.pending()) return;
        if (!app.mayWrite()) {
            ui.primary("重新核对账本", R.drawable.ic_refresh, () -> app.refresh(true));
            return;
        }
        if (!book.hasCard()) {
            ui.primary(book.cards.isEmpty() ? "添加第一张存料卡" : "添加存料卡", R.drawable.ic_add,
                    () -> form(Draft.card(book, Draft.Kind.NEW_CARD, -1)));
        } else ui.primary("记一笔", R.drawable.ic_add, () -> app.push(new Page(CHOOSE)));
    }

    private void form(Draft draft) { app.push(new Page(FORM).with(draft)); }

    private void home() {
        LinearLayout identity = ui.add(ui.column(), 0);
        ui.text(identity, book.username + " · " + roleName(book.role), 18, R.color.ink, true, 0);
        ui.text(identity, app.session.origin, 16, R.color.secondary, false, 1);
        ui.clock = ui.text(identity, "", 16, R.color.secondary, false, 1);

        LinearLayout hero = ui.panel(ui.content, R.color.primary, 13, ui.compact ? 16 : 20);
        ui.text(hero, "全账净结存", 18, R.color.on_primary, false, 0);
        TextView net = ui.text(hero, grams(book.net), 33, R.color.on_primary, true, 3);
        ViewCompat.setAccessibilityHeading(net, true);
        net.setContentDescription(book.net < 0 ? "全账净结存，我方欠料 " + grams(-book.net) : "全账净结存 " + grams(book.net));
        if (book.net < 0) ui.text(hero, "我方欠料", 18, R.color.on_primary, true, 6);
        LinearLayout in = due("待收", "dueIn");
        LinearLayout out = due("待付", "dueOut");
        int available = Math.min(800, ui.host.getResources().getConfiguration().screenWidthDp) - 2 * ui.margin;
        float length = Math.max(book.due("dueIn").length(), book.due("dueOut").length());
        if (ui.font > 1.25f || (length * 13 * ui.font + 30) * 2 > available) {
            ui.add(in, 10);
            ui.add(out, 8);
        } else {
            LinearLayout monies = ui.add(ui.row(), 10);
            ui.flex(monies, in, 0);
            ui.flex(monies, out, 10);
        }
        if (book.summary.optLong("unpriced", 0) > 0)
            ui.action("未定价采购 " + book.summary.optLong("unpriced") + " 笔", 0,
                    () -> app.filter(Collections.singletonMap("status", "unpriced")));
        if (book.summary.optLong("overpaid", 0) > 0)
            ui.link("采购多付 " + book.due("overpaid"), "查看多付原单。多付金额与待付分开列示。",
                    R.drawable.ic_alert, () -> app.filter(Collections.singletonMap("status", "overpaid")));
        if (!book.receipts) ui.note("当前服务暂不支持核对保存结果，只能查看。", true);
        if (!book.postingMode.isEmpty() && book.workOpen)
            ui.link(book.owner ? "查看待处理" : "我的提交", book.owner ? "有单据等你核对" : WorkViews.modeText(book.postingMode),
                    R.drawable.ic_check, () -> WorkViews.open(app, false));
        boolean inactiveOnly = !book.cards.isEmpty() && !book.hasCard();
        if (inactiveOnly) {
            ui.heading("存料卡都已停用");
            ui.body("原来的结存和流水都保留。请先核对停用的卡，已有的业务不用再记。");
            ui.action("查看已停用的存料卡", R.drawable.ic_cards, () -> {
                Page cards = app.sections[2];
                cards.with("inactive", true).with("parties", false);
                cards.resetPosition = true;
                cards.listIndex = cards.scroll = 0;
                app.tab(2);
            });
        }
        if (book.cards.isEmpty() && book.entries == 0 && app.mayWrite()) {
            ui.heading("金料放在哪里？");
            ui.body("料放在自己这里，选本店库存。放在别人那里，选对方的存料卡。");
            if (book.canManage) ui.hint("记下第一笔流水后，期初不能再改。");
        } else if (book.entries == 0) {
            ui.heading("还没有流水");
            if (app.mayWrite() && !inactiveOnly) {
                ui.hint("采购选「买入」，销售选「卖出」，换地方存放选「转存」。");
                if (book.canManage) ui.note("请先核对期初，记下第一笔流水后，期初不能再改。", true);
            }
        } else {
            ui.heading("最近流水");
            for (int i = book.rows.length() - 1; i >= Math.max(0, book.rows.length() - 5); i--)
                ui.link(transaction(book.rows.optJSONObject(i)));
            ui.action("查看全部流水", R.drawable.ic_ledger, () -> {
                app.sections[1].journal = new Journal();
                app.tab(1);
            });
        }
        ui.link("进销存汇总", "按日期核对克重、应收付与实际收付", R.drawable.ic_date, app.reports::open);
        recordAction();
    }

    private LinearLayout due(String title, String key) {
        LinearLayout holder = ui.column();
        LinearLayout tile = ui.panel(holder, R.color.paper, 0, 13);
        ui.text(tile, title, 17, R.color.secondary, false, 0);
        ui.text(tile, book.due(key), 20, R.color.ink, true, 2);
        if (!book.summary.isNull(key) && book.summary.optLong(key) > 0) {
            View card = (View) tile.getParent();
            card.setContentDescription(title + " " + book.due(key) + "，查看相关原单");
            card.setFocusable(true);
            ui.click(card, () -> app.filter(Collections.singletonMap("status", key)));
        }
        return holder;
    }

    private Ui.Line transaction(JSONObject row) {
        String label = title(row) + " · " + string(row, "d");
        String state = settlement(row);
        String detail = book.route(row) + (state.isEmpty() ? "" : "\n" + state) + "\n" + string(row, "id");
        if (!row.isNull("voided")) label = "已作废 · " + label;
        return new Ui.Line(row.optInt("i"), label, detail, flow(row), !row.isNull("voided"), 0,
                () -> app.openRow(row));
    }

    private void journal() {
        Journal journal = page.journal;
        ui.action("查单号、名称或日期", R.drawable.ic_search, () -> {
            Page filters = new Page(FILTER);
            filters.inputs.putAll(journal.filters);
            app.push(filters);
        });
        if (journal.filtered()) {
            ui.note("筛选条件\n" + journal.label(book), false);
            ui.action("清除筛选", 0, () -> app.filter(Collections.emptyMap()));
        }
        if (journal.revision != book.revision) {
            ui.note("流水需要按最新账本重新核对。", true);
            ui.action("重新核对流水", R.drawable.ic_refresh, () -> app.fetchJournal(journal, Journal.TOP, false));
            return;
        }
        if (journal.rows.isEmpty()) ui.heading(journal.filtered() ? "没有符合条件的流水" : "还没有流水");
        else ui.hint("按登记顺序，最新在前。每笔显示业务日期。");
        if (!journal.trail.isEmpty())
            ui.action("查看较新的流水", 0, () -> app.fetchJournal(journal, journal.trail.peek(), false));
        for (JSONObject row : journal.rows) ui.items.add(transaction(row));
        LinearLayout footer = ui.listFooter();
        if (journal.before > 0)
            ui.add(footer, ui.button("查看更早的流水", 0, false, false,
                    () -> app.fetchJournal(journal, journal.before, false)), 0);
        else if (!journal.rows.isEmpty())
            ui.text(footer, "已到最后一笔", 16, R.color.secondary, false, 4).setGravity(Gravity.CENTER);
        recordAction();
    }

    private void filter() {
        ui.pageInput("q", "单号、名称或备注", "可只填一部分", Ui.TEXT);
        int t = page.id("t");
        ui.selector("t", "业务类型", t < 0 ? "全部类型" : TYPES[t], R.drawable.ic_down, () -> {
            List<String> choices = new ArrayList<>();
            choices.add("全部类型");
            for (String type : TYPES) choices.add(type);
            ui.prompts.choose("选择业务类型", choices, t + 1, i -> {
                page.with("t", i - 1);
                app.render();
            });
        });
        int slot = page.id("card");
        ui.selector("card", "存料卡或往来方", slot < 0 ? "全部档案" : book.label(slot, false), R.drawable.ic_down, () -> {
            List<String> choices = new ArrayList<>();
            choices.add("全部档案");
            for (int i : book.known) choices.add(book.label(i, false));
            ui.prompts.choose("选择档案", choices, book.known.indexOf(slot) + 1, i -> {
                page.with("card", i == 0 ? -1 : book.known.get(i - 1));
                app.render();
            });
        });
        int current = 0;
        for (int i = 0; i < Journal.STATUSES.length; i++)
            if (page.get("status").equals(Journal.STATUSES[i])) current = i;
        int selected = current;
        ui.selector("status", "原单状态", Journal.STATUS_LABELS[selected], R.drawable.ic_down,
                () -> ui.prompts.choose("选择原单状态", java.util.Arrays.asList(Journal.STATUS_LABELS), selected, i -> {
                    page.with("status", Journal.STATUSES[i]);
                    app.render();
                }));
        range();
        ui.action("重设全部条件", 0, () -> {
            page.inputs.clear();
            page.info("", false);
            app.render();
        });
        ui.primary("查找流水", R.drawable.ic_search, () -> {
            ui.host.hideKeyboard();
            app.filter(page.inputs);
        });
    }

    private void range() {
        for (String key : new String[]{"from", "to"}) {
            String label = key.equals("from") ? "开始日期" : "结束日期";
            ui.selector(key, label, page.get(key).isEmpty() ? "不限日期" : page.get(key), R.drawable.ic_date,
                    () -> ui.prompts.date(label, page.get(key), value -> {
                        page.with(key, value);
                        page.info("", false);
                        app.render();
                    }));
        }
    }

    private void report() {
        range();
        ui.action("选择常用期间", R.drawable.ic_down, () -> ui.prompts.choose("选择期间",
                java.util.Arrays.asList("今天", "本月", "上月", "今年", "全部期间"), -1, i -> {
            LocalDate now = today();
            LocalDate start = i == 0 ? now : i == 1 ? now.withDayOfMonth(1) : i == 2 ?
                    now.minusMonths(1).withDayOfMonth(1) : i == 3 ? now.withDayOfYear(1) : MIN_DATE;
            LocalDate end = i == 2 ? now.withDayOfMonth(1).minusDays(1) : now;
            page.with("from", start).with("to", end);
            app.render();
            app.reports.load(page);
        }));
        if (app.reports.current(page)) {
            JSONObject result = page.row;
            ui.heading("全账克重");
            LinearLayout stock = ui.panel();
            ui.pair(stock, "期初净结存", balance(result.optLong("openingMg")));
            ui.pair(stock, "期末净结存", balance(result.optLong("closingMg")));
            JSONArray weights = result.optJSONArray("weights"), counts = result.optJSONArray("counts");
            for (int type : TYPE_ORDER) {
                String direction = type == 1 ? "全账不变" : type < 3 ? "增加" : "减少";
                ui.pair(stock, TYPES[type] + " · " + counts.optLong(type) + " 笔",
                        grams(weights.optLong(type)) + "（" + direction + "）");
            }
            ui.heading("期间款项");
            LinearLayout money = ui.panel();
            ui.pair(money, "采购应付", yuan(result.optLong("purchaseTotal")));
            ui.pair(money, "销售应收", yuan(result.optLong("saleTotal")));
            ui.pair(money, "实际已付", yuan(result.optLong("paid")));
            ui.pair(money, "实际已收", yuan(result.optLong("received")));
            ui.hint("采购和销售看业务日期。实收、实付看收付款日期，可含以前的款项。");
            ui.note("未定价采购 " + result.optLong("unpriced") + " 笔，不计入应付。已排除 "
                    + result.optLong("voided") + " 笔作废单。", false);
            if (book.canManage) ui.action("导出本期流水", R.drawable.ic_ledger,
                    () -> ui.prompts.confirm("导出本期流水？", page.get("from") + " 至 " + page.get("to")
                                    + "\n按原单业务日期导出截至期末的累计收付款。文件未加密，请妥善保管。",
                            "继续导出", false, () -> app.reports.prepare(page)));
        } else if (page.row != null) ui.note("日期或账本已更新，请重新核对汇总。", true);
        ui.primary("核对汇总", R.drawable.ic_refresh, () -> app.reports.load(page));
    }

    private static String balance(long value) {
        return value < 0 ? grams(value) + " · 我方欠料 " + grams(-value) : grams(value);
    }

    private void cards() {
        boolean parties = page.yes("parties"), inactive = page.yes("inactive");
        ui.segment("存料卡", "往来方", parties, selection -> {
            page.with("parties", selection);
            page.resetPosition = true;
            page.listIndex = page.scroll = 0;
            app.render();
        });
        ui.hint(parties ? "和谁买卖。公司与个人均可买入或卖出。" : "料放在哪里。负结存表示我方欠料。");
        if (app.mayWrite())
            ui.action(parties ? "添加往来方" : "添加存料卡", R.drawable.ic_add,
                    () -> form(Draft.card(book, parties ? Draft.Kind.NEW_PARTY : Draft.Kind.NEW_CARD, -1)));
        if (book.archived.length() > 0)
            ui.checkbox("也看已停用的档案", inactive, value -> { page.with("inactive", value); app.render(); });
        List<Integer> visible = new ArrayList<>();
        for (int i : parties ? book.parties : book.cards) if (book.active(i) || inactive) visible.add(i);
        if (visible.size() > 7) ui.action("按名称查找", R.drawable.ic_search, () -> {
            List<String> values = new ArrayList<>();
            for (int slot : visible) values.add(book.label(slot, false));
            ui.prompts.choose("选择档案", values, -1, index -> app.push(new Page(CARD).withSlot(visible.get(index))));
        });
        if (visible.isEmpty()) {
            String category = parties ? "往来方" : "存料卡";
            if ((parties ? book.parties : book.cards).isEmpty()) ui.heading("还没有" + category);
            else ui.heading("当前没有启用的" + category);
        }
        for (int i : visible) {
            String name = book.label(i, false);
            String caption = book.type(i) + " · 编号 " + (i + 1);
            String amount = book.stock(i) ? balance(book.balance(i)) : "只买卖，不存料";
            ui.items.add(new Ui.Line(i, name, caption, amount, book.balance(i) < 0, 0,
                    () -> app.push(new Page(CARD).withSlot(i))));
        }
        ui.listFooter();
        if (book.hasCard()) recordAction();
    }

    private void card() {
        int slot = page.slot;
        if (book.name(slot).isEmpty()) { ui.note("原档案已不存在，请返回重新选择", true); return; }
        ui.heading(book.label(slot, false));
        ui.hint(book.type(slot) + " · 编号 " + (slot + 1));
        if (book.stock(slot)) {
            LinearLayout card = ui.panel();
            ui.pair(card, "当前结存", balance(book.balance(slot)));
            ui.pair(card, "期初存料", balance(book.opening.optLong(slot)));
        } else ui.body("只买卖，不在这里存料。");
        ui.action("查看相关流水", R.drawable.ic_ledger,
                () -> app.filter(Collections.singletonMap("card", String.valueOf(slot))));
        if (app.mayWrite() && book.canManage) {
            if (book.entries == 0 && book.stock(slot) && book.active(slot))
                ui.action("修改期初", 0, () -> form(Draft.card(book, Draft.Kind.OPENING, slot)));
            ui.action("修改档案", 0, () -> form(Draft.card(book, Draft.Kind.EDIT, slot)));
        }
        if (app.mayWrite() && book.active(slot) && book.stock(slot))
            ui.primary("用这张卡记一笔", R.drawable.ic_add, () -> app.push(new Page(CHOOSE).withSlot(slot)));
    }

    private void detail() {
        JSONObject row = page.row;
        if (page.revision != book.revision) {
            ui.note("原单需要重新核对，暂不能操作。", true);
            ui.primary("核对原单", R.drawable.ic_refresh, () -> app.fetchDetail(page));
            return;
        }
        boolean active = row.isNull("voided");
        int t = row.optInt("t");
        boolean incoming = t == 5;
        boolean writable = app.mayWrite() && active;
        ui.heading(title(row) + " · " + string(row, "d"));
        ui.hint("单号 " + string(row, "id"));
        if (!active) ui.note("已作废 · 原单和凭证保留，款项已退出汇总\n" + string(row, "voided"), true);
        LinearLayout main = ui.panel();
        ui.pair(main, book.route(row), flow(row));
        if (t == 1) ui.text(main, "两张卡一增一减，全账不变", 16, R.color.secondary, false, 6);
        if (!row.isNull("material")) ui.pair(main, "料型", string(row, "material"));
        if (!row.isNull("price")) ui.pair(main, "原单单价", priceOf(row.opt("price")));
        if (!row.isNull("total")) ui.pair(main, incoming ? "原单应收" : "原单应付", yuan(row.optLong("total")));
        if (!string(row, "note").isEmpty()) ui.pair(main, t == 6 ? "用途" : "备注", string(row, "note"));
        if (t == 0 || t == 5) {
            ui.pair(main, incoming ? "已收" : "已付", yuan(paid(row)));
            if (active) ui.text(main, settlement(row), 20, R.color.primary, true, 8);
            if (writable && (!incoming || paid(row) < row.optLong("total")))
                ui.primary(incoming ? "登记收款" : "登记付款", R.drawable.ic_add,
                        () -> form(Draft.forRow(book, Draft.Kind.PAYMENT, row, -1)));
        }
        ui.heading("原单凭证");
        attachments(row, -1, writable);
        JSONArray payments = row.optJSONArray("pays");
        if (payments.length() > 0) ui.heading(incoming ? "收款记录" : "付款记录");
        for (int i = 0; i < payments.length(); i++) {
            JSONObject pay = payments.optJSONObject(i);
            LinearLayout panel = ui.panel();
            ui.pair(panel, "第 " + (i + 1) + " 笔 · " + string(pay, "time"), yuan(pay.optLong("amount")));
            String method = incoming ? string(pay, "to") : pay.isNull("method") ? "银行转账" : string(pay, "method");
            ui.text(panel, method + " · 经办人 " + string(pay, "by"), 17, R.color.secondary, false, 6);
            if (!incoming && pay.isNull("method")) {
                if (book.canManage && !pay.isNull("from") && !pay.isNull("to")) {
                    ui.pair(panel, "付款账户说明", string(pay, "from"));
                    ui.pair(panel, "收款账户说明", string(pay, "to"));
                } else ui.text(panel, book.canManage ? "未提供转账标记" : "转账标记仅管理账本的人可查看",
                        16, R.color.secondary, false, 6);
            }
            attachments(pay, i, writable);
        }
        JSONArray logs = row.optJSONArray("logs");
        if (logs.length() > 0) {
            ui.heading("经办记录");
            for (int i = 0; i < logs.length(); i++) {
                JSONArray entry = logs.optJSONArray(i);
                if (entry != null) {
                    ui.body(entry.optString(0) + " · " + entry.optString(2));
                    ui.hint(entry.optString(1));
                }
            }
        }
        if (writable && book.canManage)
            ui.danger("作废这张单", () -> form(Draft.forRow(book, Draft.Kind.VOID, row, -1)));
    }

    private void attachments(JSONObject target, int payment, boolean writable) {
        JSONArray files = target.optJSONArray("files");
        int count = files == null ? 0 : files.length();
        if (!book.canWrite) {
            ui.hint(count + " 张 · 当前权限不显示原图");
            return;
        }
        if (count == 0) ui.hint("还没有凭证");
        String targetName = payment < 0 ? "原单" : "第 " + (payment + 1) + " 笔"
                + (page.row.optInt("t") == 5 ? "收款" : "付款");
        for (int i = 0; i < count; i++) {
            JSONObject file = files.optJSONObject(i);
            String asset = string(file, "asset");
            if (!asset.matches("[0-9a-f]{32}")
                    || !(file.opt("chars") instanceof Integer || file.opt("chars") instanceof Long)
                    || file.optLong("chars") < 24 || file.optLong("chars") > 14_000_000) {
                ui.note("第 " + (i + 1) + " 张原图信息不完整，请联系管理账本的人核对。", true);
                continue;
            }
            ui.link("查看原图 " + (i + 1), targetName + " · " + string(file, "who") + " · " + string(file, "time"),
                    R.drawable.ic_photo, () -> app.fetchOriginal(asset, file.optInt("chars")));
        }
        if (writable) {
            ui.action("给" + targetName + "补图", R.drawable.ic_photo,
                    () -> form(Draft.forRow(book, Draft.Kind.ATTACH, page.row, payment)));
        }
    }

    private void photo() {
        if (page.photo == null || !book.canWrite) { ui.note("凭证不可用，请核对权限", true); return; }
        if (page.verifyPhoto) {
            ui.note("回到原图前，需要确认这台设备仍有查看权限。", true);
            ui.primary("重新核对权限", R.drawable.ic_refresh, () -> app.verifyPhoto(page));
            return;
        }
        ZoomImage photo = new ZoomImage(ui.host);
        photo.show(page.photo.preview);
        int height = Math.max(200, ui.host.getResources().getConfiguration().screenHeightDp - 300);
        ui.content.addView(photo, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, ui.dp(height)));
        ui.hint(page.photo.caption() + " · 双指缩放，放大后可拖动");
        LinearLayout actions = ui.add(ui.row(), 12);
        ui.flex(actions, ui.button("放大", 0, false, false, () -> photo.zoom(1.5f)), 0);
        ui.flex(actions, ui.button("缩小", 0, false, false, () -> photo.zoom(1 / 1.5f)), 10);
        ui.primary("返回", R.drawable.ic_back, app::pop);
    }
}
