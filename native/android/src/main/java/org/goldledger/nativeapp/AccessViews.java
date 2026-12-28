package org.goldledger.nativeapp;

import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.EditText;

import com.google.android.material.textview.MaterialTextView;

import org.json.JSONObject;

import java.time.Instant;

import static org.goldledger.nativeapp.Page.Route.*;
import static org.goldledger.nativeapp.Values.*;

final class AccessViews {
    final Ui ui;
    final LedgerModel app;
    final Page page;
    final Book book;

    AccessViews(Ui ui) {
        this.ui = ui;
        app = ui.app;
        page = ui.page;
        book = app.book;
    }

    void show() {
        switch (page.route) {
            case BOOT: boot(); break;
            case LOGIN: login(); break;
            case ME: me(); break;
            case INVITE: invite(); break;
            case DEVICES: devices(); break;
            case CODE: code(); break;
            case PASSWORD: password(); break;
            default: throw new IllegalStateException();
        }
    }

    private void brand() {
        LinearLayout title = ui.add(ui.row(), ui.compact ? 14 : 24);
        title.addView(ui.icon(R.drawable.mark, 58, 0));
        LinearLayout label = ui.flex(title, ui.column(), 14);
        ui.text(label, "黄金账户", 27, R.color.ink, true, 0);
        ui.text(label, "联网记账", 16, R.color.primary, true, 0);
    }

    private void boot() {
        brand();
        if (page.message.isEmpty()) {
            ui.openingStatus = ui.text(ui.content, "正在连接账本…", 20, R.color.ink, true, 18);
            ui.openingStatus.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
            ui.openingCancel = ui.action("取消连接", 0, app::cancel);
            ui.openingCancel.setOnClickListener(button -> {
                if (ui.host.live(ui) && app.page() == page && app.cancellable()) app.cancel();
            });
            return;
        }
        if (app.session == null) return;
        ui.heading("上次使用的账本");
        ui.body(app.session.origin);
        if (app.pending()) ui.note("待核对的记录已保留。连接后会查原单，请勿重记。", true);
        ui.action("退出并更换账本", 0, this::leave);
        ui.primary("重新连接", R.drawable.ic_refresh, () -> app.refresh(true));
    }

    private void readingSize() {
        java.util.List<Integer> sizes = java.util.Arrays.asList(0, 125, 150, 200);
        java.util.List<String> labels = java.util.Arrays.asList("跟随系统", "较大 · 125%", "大字 · 150%", "特大 · 200%");
        int selected = sizes.indexOf(ui.host.readingSize);
        ui.action("文字大小", 0, () -> ui.prompts.choose("文字大小", labels, selected,
                choice -> ui.host.changeReadingSize(sizes.get(choice))))
                .setContentDescription("文字大小，当前" + labels.get(selected));
    }

    private void login() {
        brand();
        readingSize();
        boolean join = page.yes("join");
        ui.input("origin", "账本地址", page.get("origin"), "请按原设备上的地址填写", Ui.ADDRESS, value -> {
            page.with("origin", value);
            // Changing the destination must not forward previously entered credentials.
            boolean cleared = false;
            for (String key : new String[]{"password", "code"}) {
                if (page.get(key).isEmpty()) continue;
                page.with(key, "");
                View field = ui.fields.get(key);
                if (field instanceof EditText) ((EditText) field).setText("");
                cleared = true;
            }
            if (cleared) app.info("账本地址已修改，请重新输入密码或加入码");
        });
        ui.segment("用加入码", "用账号密码", !join, withPassword -> {
            ui.host.hideKeyboard();
            page.with("join", !withPassword).with("password", "").with("code", "");
            page.info("", false);
            app.render();
        });
        if (join) {
            ui.pageInput("code", "加入码", "10 位数字", Ui.CODE);
            ui.hint("由管理账本的人在「我的 → 添加设备」生成。5 分钟内有效，开头的 0 也要填。");
        } else {
            ui.pageInput("username", "用户名", "输入自己的名称", Ui.TEXT);
            ui.pageInput("password", "密码", "输入密码", Ui.PRIVATE);
        }
        ui.checkbox("在这台设备上保持登录", !page.yes("shared"), remember -> page.with("shared", !remember));
        ui.hint("个人设备最长 30 天。共用设备请关闭，离开前在「我的」里退出登录。");
        ui.primary(join ? "加入账本" : "登录", 0, () -> {
            ui.host.hideKeyboard();
            app.login(page);
        });
    }

    private void me() {
        LinearLayout identity = ui.panel();
        ui.text(identity, book.username, 24, R.color.ink, true, 0);
        ui.text(identity, Book.roleName(book.role) + (book.paired ? " · 用加入码登录" : ""),
                18, R.color.primary, true, 4);
        ui.pair(identity, "账本地址", app.session.origin);
        if (app.shared) ui.text(identity, "只在本次使用。请先核对保存结果，离开前退出登录。",
                17, R.color.secondary, false, 8);
        ui.clock = ui.text(identity, "", 16, R.color.secondary, false, 8);
        if (!book.receipts) ui.note("当前服务不支持核对结果，只能查看。请联系管理账本的人升级。", true);
        readingSize();
        if (book.owner) ui.link("添加设备", "生成一次有效的加入码", R.drawable.ic_add,
                () -> app.push(new Page(INVITE)));
        if (book.summary.has("role") && !"legacy".equals(book.role)) {
            ui.link("已登录设备", "核对登录时间，撤销不用的设备", R.drawable.ic_account, app.accounts::devices);
            if (!book.paired && !app.pending()) ui.link("修改密码", "使用这个账号的设备都要重新登录", 0,
                    () -> app.push(new Page(PASSWORD)));
        }
        if (!book.postingMode.isEmpty() && (book.owner || book.workOpen))
            ui.link(book.owner ? "审核与复核" : "我的提交", book.owner ? "处理申请、设置成员记账方式" : "查看申请和处理记录",
                    R.drawable.ic_check, () -> WorkViews.open(app, false));
        ui.link("进销存汇总", book.canManage ? "按日期核对克重和款项，可导出流水" : "按日期核对克重和款项",
                R.drawable.ic_ledger, app.reports::open);
        if (app.pending()) ui.action("核对保存结果", R.drawable.ic_check, app.submissions::check);
        ui.danger("退出登录", this::leave);
        ui.hint("共用设备请记得退出。断网退出时，请在其他设备核对登录列表。");
        ui.hint("黄金账户 · " + BuildConfig.VERSION_NAME + (BuildConfig.DEBUG ? " · 仅供测试" : ""));
        if (app.mayWrite() && book.hasCard()) ui.primary("记一笔", R.drawable.ic_add, () -> app.push(new Page(CHOOSE)));
    }

    private void leave() {
        String message = app.pending()
                ? "仍有一笔结果未确认。退出后将失去本机核对标识，请先核对结果，以免重复记账。"
                : "本机将清除登录和未保存输入。不会删除服务端账本。";
        if (book != null && book.paired) message += "\n重新登录需要新的加入码。";
        ui.prompts.confirm("退出当前账本？", message, "退出登录", "先不退出", true,
                () -> app.logout("已退出本机。若服务不可达，请在其他设备撤销会话。", true));
    }

    private void devices() {
        ui.hint("按登录时间从新到旧。请核对设备名称和登录时间。");
        if (page.devices == null) return;
        java.util.Map<String, Integer> seconds = new java.util.HashMap<>();
        for (int i = 0; i < page.devices.length(); i++) {
            String key = loginTime(string(page.devices.optJSONObject(i), "created"));
            seconds.merge(key, 1, Integer::sum);
        }
        for (int i = 0; i < page.devices.length(); i++) {
            JSONObject device = page.devices.optJSONObject(i);
            String name = string(device, "username");
            String created = loginTime(string(device, "created"));
            if (seconds.get(created) > 1) created += " · 编号 " + device.optLong("id");
            boolean mine = device.optBoolean("current");
            LinearLayout panel = ui.panel();
            ui.text(panel, name + (mine ? " · 本机" : ""), 20, R.color.ink, true, 0);
            ui.text(panel, string(device, "device") + " · " + Book.roleName(string(device, "role")),
                    17, R.color.secondary, false, 4);
            ui.text(panel, "登录  " + created, 17, R.color.ink, false, 10);
            ui.text(panel, "到期  " + stamp(string(device, "expires")), 17, R.color.secondary, false, 4);
            if (app.accounts.mayRevoke(device)) {
                String identity = name + " · " + string(device, "device") + "\n登录时间 " + created;
                ui.add(panel, ui.button("撤销这台设备", 0, false, true,
                        () -> ui.prompts.confirm("撤销这台设备？", identity +
                                        "\n撤销后不能再访问账本，已导出的文件无法收回。",
                                "确认撤销", true, () -> app.accounts.revoke(device))), 16)
                        .setContentDescription("撤销设备 " + identity);
            }
        }
        ui.primary("重新核对设备", R.drawable.ic_refresh, app.accounts::devices);
    }

    private void invite() {
        ui.pageInput("username", "给新设备起个名字", "以后能认出它的名称", Ui.TEXT);
        ui.heading("这台设备可以做什么？");
        ui.segment("只读", "记账", page.yes("editor"), editor -> {
            page.with("editor", editor);
            page.info("", false);
            app.render();
        });
        boolean editor = page.yes("editor");
        String role = editor ? "记账" : "只读";
        ui.note(editor ? "可以查账、记账、收付款、新建档案和补图。不能作废和管理其他设备。"
                : "只能查账。不能改账、看原图或导出。", false);
        ui.hint("一次有效，5 分钟内使用。请只向准备加入的设备展示。");
        if (!page.get("repeat").isEmpty()) {
            String previous = page.get("repeat");
            ui.danger("给「" + previous + "」重新授权", () -> {
                if (!trimmed(page.get("username")).equals(previous)
                        || !page.get("repeatRole").equals(editor ? "editor" : "viewer")) {
                    app.error("名称或权限已改变，请重新生成加入码");
                    return;
                }
                ui.prompts.confirm("重新授权？", previous + " · " + role
                        + "\n新设备加入后，原设备将退出。", "重新授权", true, () -> app.accounts.invite(page, true));
            });
        }
        ui.primary("生成加入码", 0, () -> {
            try {
                String username = account(page.get("username"));
                ui.prompts.confirm("核对新设备", username + " · " + role + "\n" + app.session.origin,
                        "生成加入码", false, () -> app.accounts.invite(page, false));
            } catch (Invalid problem) { app.invalid(problem); }
        });
    }

    private void code() {
        String value = page.get("code"), expires = page.get("expires");
        boolean expired = !value.matches("[0-9]{10}") || !Instant.parse(expires).isAfter(Instant.now());
        ui.heading("在另一台设备上选择「用加入码」");
        LinearLayout panel = ui.panel();
        ui.pair(panel, "账本地址", app.session.origin);
        ui.pair(panel, "设备与权限", page.get("username") + " · " + Book.roleName(page.get("role")));
        ui.text(panel, "加入码", 17, R.color.secondary, false, 16);
        if (!expired) {
            MaterialTextView number = ui.text(panel, value.substring(0, 5)
                    + (ui.stacked ? "\n" : " ") + value.substring(5), 31, R.color.primary, true, 8);
            number.setContentDescription("加入码 " + String.join(" ", value.split("")));
            number.setGravity(Gravity.CENTER_HORIZONTAL);
            Runnable expire = () -> {
                if (ui.host.live(ui) && app.page() == page) {
                    page.with("code", "").with("expires", Instant.EPOCH.toString());
                    app.render();
                }
            };
            number.addOnAttachStateChangeListener(new View.OnAttachStateChangeListener() {
                @Override public void onViewAttachedToWindow(View v) { }
                @Override public void onViewDetachedFromWindow(View v) { v.removeCallbacks(expire); }
            });
            number.postDelayed(expire, Math.max(1, Instant.parse(expires).toEpochMilli() - System.currentTimeMillis()));
            ui.text(panel, stamp(expires) + " 前有效", 16, R.color.secondary, false, 8);
            ui.note("只展示给准备加入的设备。离开此页不会自动撤销加入码。", true);
            ui.danger("取消这个加入码", () -> ui.prompts.confirm("取消这个加入码？",
                    "取消后，未使用的码将失效。", "确认取消", true, () -> app.accounts.cancelCode(page)));
        } else {
            page.with("code", "");
            ui.text(panel, "加入码已过期", 20, R.color.danger, true, 6);
        }
        ui.primary("完成", R.drawable.ic_check, app::pop);
    }

    private void password() {
        ui.pageInput("password", "原密码", "输入当前密码", Ui.PRIVATE);
        ui.pageInput("next", "新密码", "至少 12 个字符", Ui.PRIVATE);
        ui.pageInput("repeat", "再输一次新密码", "确认新密码", Ui.PRIVATE);
        ui.note("修改后，使用这个账号的设备都要重新登录，包括本机。用加入码添加的其他设备不会退出。", true);
        ui.primary("修改密码", 0, () -> ui.prompts.confirm("修改当前账号的密码？", book.username
                + "\n请确认记住了新密码。", "确认修改", true, () -> app.accounts.changePassword(page)));
    }
}
