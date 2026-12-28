package org.goldledger.nativeapp;

import android.view.View;
import android.view.ViewConfiguration;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

import static org.goldledger.nativeapp.Book.*;
import static org.goldledger.nativeapp.Page.Route.*;
import static org.goldledger.nativeapp.Values.*;

final class WritingViews {
    private final Ui ui;
    private final LedgerModel app;
    private final Page page;
    private final Draft form;

    WritingViews(Ui ui) {
        this.ui = ui;
        app = ui.app;
        page = ui.page;
        form = page.draft;
    }

    void show() {
        switch (page.route) {
            case CHOOSE: choose(); break;
            case FORM: form(); break;
            case REVIEW: review(); break;
            case REBASE: changes(); break;
            case PENDING: pending(); break;
            case RESULT: result(); break;
            default: throw new IllegalStateException();
        }
    }

    private void choose() {
        if (!app.mayWrite()) { ui.note("请先核对账本和记账权限", true); return; }
        if (page.slot >= 0) ui.note("已选 " + app.book.label(page.slot, true) + "，填写时仍可更换", false);
        for (int t : TYPE_ORDER) {
            int icon = t == 0 ? R.drawable.ic_buy : t == 5 ? R.drawable.ic_sell : t == 1 ? R.drawable.ic_move : 0;
            if (t == 2) ui.heading("其他业务");
            ui.link(TYPE_NAMES[t], TYPE_HELP[t], icon, () ->
                    app.push(new Page(FORM).with(Draft.create(app.book, t, page.slot))));
        }
    }

    private void form() {
        switch (form.kind) {
            case CREATE: entry(); break;
            case NEW_PARTY: case NEW_CARD: case EDIT: directory(); break;
            case OPENING: opening(); break;
            case PAYMENT: payment(); break;
            case ATTACH: attachment(); break;
            case VOID: cancelEntry(); break;
        }
        if (form.kind != Draft.Kind.ATTACH || !form.images.isEmpty())
            ui.primary("核对这一笔", R.drawable.ic_check, () -> {
                ui.host.hideKeyboard();
                app.submissions.next(form);
            });
    }

    private void selection(String key, Object value) {
        ui.host.hideKeyboard();
        boolean cleared = form.change(key, value);
        page.info(cleared ? (form.type == 1 ? "转出卡" : "扣料卡")
                + "已更换，已清空原先自动填入的重量，请重新核对。" : "", cleared);
        app.render();
    }

    private void selectProfile(String key, String label, boolean party) {
        Book base = form.base;
        List<Integer> ids = new ArrayList<>();
        List<String> choices = new ArrayList<>();
        for (int i : party ? base.parties : base.cards) {
            if (!base.active(i)) continue;
            if (form.type == 1 && form.id(key.equals("a") ? "b" : "a") == i) continue;
            ids.add(i);
            choices.add(party ? base.name(i) + " · " + base.type(i) : base.label(i, true));
        }
        int current = form.id(key);
        String create = party ? "添加往来方" : "添加存料卡";
        Runnable add = () -> {
            if (form.base.revision != app.book.revision) { app.submissions.inspect(form); return; }
            Draft draft = Draft.card(app.book, party ? Draft.Kind.NEW_PARTY : Draft.Kind.NEW_CARD, -1);
            draft.returnField = key;
            app.push(new Page(FORM).with(draft));
        };
        if (ids.isEmpty()) {
            ui.body(label);
            ui.hint(party ? "请先添加交易对方，原来的输入会保留。" : "请先添加存料卡，原来的输入会保留。");
            ui.fields.put(key, ui.action(create, R.drawable.ic_add, add));
            return;
        }
        ui.selector(key, label, current < 0 ? "" : base.label(current, !party), R.drawable.ic_down, () ->
                ui.prompts.choose(label, choices, ids.indexOf(current),
                        index -> selection(key, ids.get(index)), create, add));
        if (current >= 0 && ids.size() == 1 && !party && form.type != 1)
            ui.hint("已选唯一可用的存料卡，请核对。");
        if (form.type == 1 && ids.size() == 1 && form.id("a") < 0 && key.equals("b")) {
            ui.hint("转存需要两张不同的卡。");
            ui.action("再添加一张存料卡", R.drawable.ic_add, add);
        }
    }

    private void day(String label) {
        ui.selector("d", label, form.get("d"), R.drawable.ic_date,
                () -> ui.prompts.date(label, form.get("d"), value -> selection("d", value)));
    }

    private void entry() {
        int type = form.type;
        boolean priced = type == 0 || type == 5;
        ui.hint(TYPE_HELP[type]);
        if (priced) selectProfile("party", type == 0 ? "向谁买" : "卖给谁", true);
        if (type == 1) {
            selectProfile("a", "转出卡", false);
            selectProfile("b", "转入卡", false);
            if (form.id("a") >= 0 && form.id("b") >= 0 && form.id("a") != form.id("b")) {
                ui.action("交换转出卡和转入卡", R.drawable.ic_move, () -> {
                    int b = form.id("b");
                    form.change("b", form.id("a"));
                    selection("a", b);
                });
            }
        } else selectProfile("b", type == 0 || type == 2 ? "存入哪张卡" :
                type == 3 ? "从哪张卡取出" : "从哪张卡扣料", false);

        TextView estimate = ui.text("", 18, R.color.primary, true);
        android.widget.EditText weight = ui.input("w", "重量（克）", form.get("w"), "最多 3 位小数", Ui.DECIMAL, value -> {
            form.change("w", value);
            if (priced) estimate(estimate);
        });
        int source = form.id(type == 1 ? "a" : "b");
        if ((type == 1 || type >= 3) && form.base.active(source) && form.base.balance(source) > 0
                && form.base.balance(source) <= MAX_WEIGHT)
            ui.action("填入当前结存 " + grams(form.base.balance(source)), 0, () -> {
                ui.host.hideKeyboard();
                form.fillBalance();
                weight.setText(form.get("w"));
                weight.setSelection(weight.length());
            });
        if (priced) {
            ui.input("price", "单价（元/克）", form.get("price"), "最多 4 位小数", Ui.DECIMAL, value -> {
                form.change("price", value);
                estimate(estimate);
            });
            ui.add(estimate, 10);
            estimate(estimate);
            ui.checkbox("按单据手填总额", form.yes("manual"), checked -> selection("manual", checked));
            if (form.yes("manual"))
                ui.formInput("total", type == 0 ? "手填应付总额（元）" : "手填应收总额（元）", "最多 2 位小数", Ui.DECIMAL);
        }
        day("业务日期");
        if (priced) {
            ui.selector("material", "料型（选填）", form.get("material"), R.drawable.ic_down,
                    () -> ui.prompts.choose("选择料型", MATERIALS, form.get("material"), value -> selection("material", value)));
            if (type == 0)
                ui.checkbox("直送采购，卖方直接交给收料方", form.yes("direct"), selected -> selection("direct", selected));
        }
        ui.formInput("note", type == 6 ? "自用用途（必填）" : type == 4 ? "兑换说明（选填）" : "备注（选填）",
                "最多 120 个字", Ui.MULTILINE);
    }

    private void estimate(TextView view) {
        boolean manual = form.yes("manual");
        String value;
        boolean issue = false;
        if (trimmed(form.get("price")).isEmpty()) {
            value = manual ? "将按手填总额记账" : form.type == 0 ? "不填单价和总额时，记为未定价采购" :
                    "销售要填单价，也可以手填总额";
        } else if (trimmed(form.get("w")).isEmpty()) value = "填写重量后可试算";
        else {
            try {
                long cents = autoTotal(weight(form.get("w")), price(form.get("price")));
                value = (manual ? "按单价试算 " : form.type == 0 ? "应付合计 " : "应收合计 ") + yuan(cents);
                if (manual) value += "\n将以手填总额为准";
            } catch (Invalid invalid) { value = invalid.getMessage(); issue = true; }
        }
        view.setText(value);
        view.setTextColor(ui.color(issue ? R.color.danger : R.color.primary));
    }

    private void directory() {
        boolean editing = form.kind == Draft.Kind.EDIT;
        boolean card = form.kind == Draft.Kind.NEW_CARD;
        if (card) {
            ui.heading("料放在哪里？");
            ui.segment("本店库存", "对方存料", !form.get("profile").equals("本店"),
                    other -> selection("profile", other ? "公司" : "本店"));
            ui.hint(form.get("profile").equals("本店") ? "本店库存只管存放，不能当交易对方。"
                    : "这个往来方也可以作为交易对方。");
        }
        ui.formInput("name", card ? "存料卡名称" : "档案名称", "输入名称", Ui.TEXT);
        if (!form.get("profile").equals("本店")) {
            ui.selector("profile", "往来方类型", form.get("profile"), R.drawable.ic_down, () ->
                    ui.prompts.choose("选择类型", new String[]{"公司", "个人", "未分类"},
                            form.get("profile"), value -> selection("profile", value)));
            if (!card && (!editing || !form.base.stock(form.slot)))
                ui.checkbox("也在这里存料，开通存料卡", form.yes("stock"), enabled -> selection("stock", enabled));
        }
        if (editing) {
            if (form.base.stock(form.slot)) ui.hint("已有存料卡，编号和结存保留。");
            ui.checkbox("停用这个档案", form.yes("inactive"), inactive -> selection("inactive", inactive));
            ui.hint("停用后保留原单和结存，可在档案列表中恢复。");
        } else if (form.yes("stock")) {
            if (form.base.entries == 0 && form.base.canManage) {
                ui.formInput("opening", "期初存料（克）", "没有可留空", Ui.SIGNED);
                ui.hint("期初是开始记账前的存料。负数表示我方欠料。");
                ui.note("记下第一笔流水后，期初不能再改。", true);
            } else ui.hint("新卡从 0 克开始。");
        } else if (!form.get("opening").isEmpty())
            ui.note("这里不存料，之前填写的期初不会记入。重新开通存料卡可以继续修改。", true);
    }

    private void opening() {
        ui.heading(form.base.name(form.slot));
        ui.formInput("opening", "期初存料（克）", "最多 3 位小数", Ui.SIGNED);
        ui.hint("负数表示我方欠料。");
        ui.note("记下第一笔流水后，期初不能再改。", true);
    }

    private void payment() {
        boolean incoming = form.type == 5;
        LinearLayout panel = ui.panel();
        ui.pair(panel, string(form.row, "id"), form.base.route(form.row));
        if (!form.row.isNull("total"))
            ui.pair(panel, incoming ? "应收总额" : "应付总额", yuan(form.row.optLong("total")));
        ui.pair(panel, incoming ? "已经收到" : "已经付出", yuan(paid(form.row)));
        ui.text(panel, settlement(form.row), 20, R.color.primary, true, 8);
        android.widget.EditText amount = ui.formInput("amount", incoming ? "本次实收（元）" : "本次实付（元）",
                "填写本次实际金额", Ui.DECIMAL);
        if (form.remaining() > 0)
            ui.action("填入剩余 " + yuan(form.remaining()), 0, () -> {
                ui.host.hideKeyboard();
                form.fillRemaining();
                amount.setText(form.get("amount"));
                amount.setSelection(amount.length());
            });
        ui.selector("method", incoming ? "收款方式" : "付款方式", form.get("method"), R.drawable.ic_down, () ->
                ui.prompts.choose("选择方式", METHODS, form.get("method"), value -> selection("method", value)));
        if (!incoming && form.get("method").equals("银行转账")) {
            ui.formInput("from", "付款账户说明", "至少 5 个字", Ui.TEXT);
            ui.formInput("to", "收款账户说明", "至少 5 个字", Ui.TEXT);
            ui.hint("只填便于核对的标记，请勿填完整银行账号。");
            if (!form.base.canManage) ui.hint("登记后，仅管理账本的人可查看转账标记。");
        }
        ui.formInput("by", "经办人", "填写实际经办人", Ui.TEXT);
        day(incoming ? "收款日期" : "付款日期");
        ui.selector("time", "时间", form.get("time"), R.drawable.ic_clock,
                () -> ui.prompts.time(form.get("time"), value -> selection("time", value)));
    }

    private void cancelEntry() {
        ui.heading(title(form.row) + " · " + grams(form.row.optLong("w")));
        ui.body(form.base.route(form.row));
        ui.hint("单号 " + string(form.row, "id"));
        ui.note("作废会撤回本单对结存和款项的影响，原单与凭证保留。此操作不能撤回。", true);
        ui.formInput("reason", "作废原因（必填）", "最多 200 个字", Ui.MULTILINE);
    }

    private void attachment() {
        ui.heading(form.assetTitle());
        if (form.payment >= 0) {
            JSONObject pay = form.row.optJSONArray("pays").optJSONObject(form.payment);
            ui.body(yuan(pay.optLong("amount")) + " · " + string(pay, "time"));
        }
        ui.body(string(form.row, "id") + "\n" + form.base.route(form.row));
        ui.hint("请确认原图属于这张单。系统只会提供你选中的照片。");
        for (int i = 0; i < form.images.size(); i++) {
            int index = i;
            Photos.File image = form.images.get(i);
            LinearLayout panel = ui.panel();
            ui.text(panel, "第 " + (index + 1) + " 张  ·  " + image.caption(), 17, R.color.secondary, false, 0);
            ImageView preview = new ImageView(ui.host);
            preview.setImageBitmap(image.preview);
            preview.setAdjustViewBounds(true);
            preview.setMaxHeight(ui.dp(180));
            preview.setContentDescription("查看第 " + (index + 1) + " 张照片");
            preview.setFocusable(true);
            ui.click(preview, () -> app.preview(image));
            ui.add(panel, preview, 8);
            ui.add(panel, ui.button("移除第 " + (index + 1) + " 张", 0, false, false, () -> {
                form.images.remove(index);
                page.info("", false);
                app.render();
            }), 10);
        }
        if (form.images.size() < Photos.MAX_COUNT)
            ui.action(form.images.isEmpty() ? "选择凭证照片" : "再选照片", R.drawable.ic_photo, ui.host::pick);
        ui.hint("可选 JPEG、PNG 或静态 WebP。每张不超过 10 MB，每次最多 9 张。内容过大时请分批补图。");
    }

    private void review() {
        Draft.Review value = page.review;
        ui.heading(form.title());
        if (value.similar != null) ui.note(value.similar, true);
        if (form.mode().equals("approval")) ui.note("提交后尚未入账。管理者通过后才改变结存和款项。", true);
        if (form.mode().equals("review")) ui.note("确认后立即入账，管理者会再复核。", false);
        LinearLayout block = ui.panel();
        for (String line : value.lines) {
            int split = line.indexOf('\n');
            ui.pair(block, line.substring(0, split), line.substring(split + 1));
        }
        if (form.kind == Draft.Kind.ATTACH) {
            for (int i = 0; i < form.images.size(); i++) {
                Photos.File photo = form.images.get(i);
                ui.link("核对第 " + (i + 1) + " 张", photo.caption(), R.drawable.ic_photo, () -> app.preview(photo));
            }
        }
        for (String warning : value.warnings) ui.note(warning, true);
        ui.action("返回修改", R.drawable.ic_back, app::pop);
        boolean danger = form.kind == Draft.Kind.VOID || (form.kind == Draft.Kind.EDIT && form.yes("inactive"));
        ui.primary(form.confirmText(), danger ? 0 : R.drawable.ic_check, danger, () -> app.submissions.submit(value));
        // A double tap on “核对这一笔” must not also confirm the next screen.
        ui.primary.setEnabled(false);
        ui.primary.postDelayed(() -> ui.primary.setEnabled(true), ViewConfiguration.getDoubleTapTimeout());
    }

    private void changes() {
        ui.heading("核对这笔的变化");
        if (!form.base.postingMode.equals(app.book.postingMode))
            ui.note("记账方式已调整为" + WorkViews.modeText(app.book.postingMode) + "。", true);
        for (String difference : form.changes(app.book, page.row)) ui.note(difference, false);
        if (page.row != null && !page.row.isNull("voided")) {
            ui.note("原单已经作废，无法继续修改。", true);
            ui.primary("返回", R.drawable.ic_back, app::pop);
            return;
        }
        if (form.kind == Draft.Kind.OPENING && app.book.entries > 0) {
            ui.note("首笔流水已记入，不能再改期初。", true);
            ui.primary("返回", R.drawable.ic_back, app::pop);
            return;
        }
        if (form.kind == Draft.Kind.OPENING && !app.book.active(form.slot)) {
            ui.note("这张卡已停用，暂时不能修改期初。", true);
            ui.primary("返回", R.drawable.ic_back, app::pop);
            return;
        }
        if (form.kind == Draft.Kind.EDIT)
            ui.note("未改动的项目会按最新档案填写，你修改的内容会保留。请重新核对。", true);
        if (!form.get("opening").isEmpty() && app.book.entries > 0)
            ui.note("期初已锁定，继续填写时将清除原先输入的期初。", true);
        ui.hint("继续填写不会自动记账。修改完还需要再次核对。");
        ui.primary("按最新账本继续填写", 0, () -> app.submissions.acceptChanges(page));
    }

    private void pending() {
        ui.heading("请先核对，别再记一笔");
        ui.note(app.submissions.pendingMessage.isEmpty() ?
                "正在核对上次保存是否成功。请勿重复登记。" : app.submissions.pendingMessage, true);
        ui.action("先查看流水", R.drawable.ic_ledger, () -> app.tab(1));
        if (app.submissions.notFound) {
            if (app.submissions.mayRetry())
                ui.action("原样重试本次保存", 0, () -> ui.prompts.confirm("原样重试？",
                        "将使用本次的原始内容和同一个核对标识。如果已经保存，会显示之前的结果。",
                        "原样重试", false, app.submissions::retry));
            ui.danger("核对并停止这次保存", () -> ui.prompts.confirm("核对并停止这次保存？",
                    "若已经保存，将显示原单，不会作废。若尚未保存，将停止这次提交。",
                    "核对并停止", true, app.submissions::resolve));
        }
        ui.primary("核对结果", R.drawable.ic_check, app.submissions::check);
    }

    private void result() {
        String kind = page.get("kind");
        String headline;
        switch (kind) {
            case "CREATE": headline = "已记账"; break;
            case "PAYMENT": headline = page.id("type") == 5 ? "已登记收款" : "已登记付款"; break;
            case "VOID": headline = "已作废"; break;
            case "ATTACH": headline = "凭证已保存"; break;
            case "NEW_CARD": headline = "存料卡已添加"; break;
            case "NEW_PARTY": headline = "往来方已添加"; break;
            default: headline = "已保存";
        }
        LinearLayout result = ui.panel(ui.content, R.color.tinted, 10, 18);
        if (page.id("ticket") > 0) headline = WorkViews.status(page.get("state"));
        TextView title = ui.text(result, headline, 26, R.color.on_tinted, true, 0);
        title.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        if (page.row != null) ui.text(result, "单号 " + string(page.row, "id"), 18, R.color.on_tinted, true, 8);
        if (page.id("ticket") > 0) {
            ui.text(result, "申请 " + page.id("ticket") + (page.row == null ? " · 结存和款项未变" : ""),
                    17, R.color.on_tinted, false, 6);
            ui.action("我的提交", R.drawable.ic_ledger, () -> WorkViews.open(app, true));
        }
        ui.text(result, "服务端已确认，不要重复登记。", 17, R.color.on_tinted, false, 6);
        if (app.behind()) {
            ui.hint("正在核对最新结存…");
            ui.primary("重新核对结存", R.drawable.ic_refresh, () -> app.refresh(true));
            return;
        }
        if (!page.get("returnField").isEmpty()) {
            ui.primary("返回原来的记账单", R.drawable.ic_back, () -> app.submissions.returnToForm(page));
            return;
        }
        ui.pair(ui.panel(), "当前全账净结存", grams(app.book.net));
        if (page.row != null) {
            JSONObject fresh = app.book.recent(page.row.optInt("i"));
            if (fresh != null) {
                ui.body(app.book.route(fresh) + "\n" + flow(fresh));
                if (!settlement(fresh).isEmpty()) ui.note(settlement(fresh), false);
            }
            ui.action("查看原单", R.drawable.ic_ledger, () -> {
                Page detail = new Page(DETAIL);
                detail.row = page.row;
                detail.revision = page.revision;
                app.push(detail);
            });
            if ("CREATE".equals(kind) && fresh != null && fresh.isNull("voided") && app.mayWrite()) {
                int type = fresh.optInt("t");
                if (type == 0 || type == 5 && paid(fresh) < fresh.optLong("total"))
                    ui.action(type == 5 ? "登记收款" : "登记付款", 0,
                            () -> app.push(new Page(FORM).with(Draft.forRow(app.book, Draft.Kind.PAYMENT, fresh, -1))));
                ui.action("给原单补图", R.drawable.ic_photo,
                        () -> app.push(new Page(FORM).with(Draft.forRow(app.book, Draft.Kind.ATTACH, fresh, -1))));
            }
        }
        if (app.mayWrite() && app.book.hasCard())
            ui.action("再记一笔", R.drawable.ic_add, () -> { app.tab(0); app.push(new Page(CHOOSE)); });
        ui.primary("回到首页", R.drawable.ic_home, () -> app.tab(0));
    }
}
