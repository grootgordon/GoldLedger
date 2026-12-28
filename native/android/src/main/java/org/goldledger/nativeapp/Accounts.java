package org.goldledger.nativeapp;

import org.json.JSONArray;
import org.json.JSONObject;

import java.time.Instant;

import static org.goldledger.nativeapp.LedgerModel.Mode.*;
import static org.goldledger.nativeapp.Page.Route.*;
import static org.goldledger.nativeapp.Values.*;

final class Accounts {
    private final LedgerModel app;
    Accounts(LedgerModel app) { this.app = app; }

    private static boolean acknowledgement(JSONObject reply) {
        Book.check(reply != null && Boolean.TRUE.equals(reply.opt("ok")));
        return true;
    }

    static String password(String value, String key) {
        require(value.length() >= 12 && value.length() <= 256 && !trimmed(value).isEmpty(), key,
                "密码需 12 到 256 个字符");
        return value;
    }

    void devices() {
        if (app.busy() || app.session == null) return;
        Api.Session who = app.session;
        app.work(READ, "正在读取设备…", call -> {
            JSONArray list = call.get(who, "/api/devices").optJSONArray("devices");
            Book.check(list != null);
            for (int i = 0; i < list.length(); i++) {
                JSONObject one = list.optJSONObject(i);
                Book.check(one != null && integer(one.opt("id")) > 0 && one.opt("current") instanceof Boolean
                        && !string(one, "username").isEmpty() && !string(one, "device").isEmpty()
                        && string(one, "role").matches("owner|editor|viewer|legacy"));
                Instant.parse(string(one, "created"));
                Instant.parse(string(one, "expires"));
            }
            return list;
        }, list -> {
            Page page = app.page();
            if (page.route == DEVICES) {
                page.devices = list;
                app.render();
            } else {
                Page devices = new Page(DEVICES);
                devices.devices = list;
                app.push(devices);
            }
        }, app::readError);
    }

    boolean mayRevoke(JSONObject target) {
        return app.book != null && !target.optBoolean("current") &&
                (app.book.username.equals(string(target, "username"))
                        || (app.book.owner && !string(target, "role").equals("owner")));
    }

    void revoke(JSONObject target) {
        if (app.busy() || !mayRevoke(target)) return;
        Api.Session who = app.session;
        app.work(ACCOUNT, "正在撤销这台设备…", call ->
                acknowledgement(call.post(who, "/api/devices/revoke", obj("id", target.optLong("id")))), result -> {
            app.info("已撤销这台设备");
            devices();
        }, failure -> {
            if (LedgerModel.code(failure) == 404) {
                app.info("这台设备已退出");
                devices();
            } else accountError(failure);
        });
    }

    void invite(Page form, boolean renew) {
        if (app.busy() || app.page() != form || app.book == null || !app.book.owner) return;
        try {
            String username = account(form.get("username"));
            String role = form.yes("editor") ? "editor" : "viewer";
            Api.Session who = app.session;
            app.work(ACCOUNT, "正在生成加入码…", call -> {
                JSONObject result = call.post(who, "/api/invitations",
                        obj("username", username, "role", role, "renew", renew));
                Book.check(string(result, "code").matches("[0-9]{10}"));
                Instant.parse(string(result, "expires"));
                return result;
            }, answer -> {
                app.stack.pop();
                app.push(new Page(CODE).with("code", string(answer, "code"))
                        .with("expires", string(answer, "expires")).with("username", username).with("role", role));
            }, failure -> {
                if (LedgerModel.code(failure) == 409) {
                    form.with("repeat", renew ? "" : username);
                    form.with("repeatRole", role);
                    form.info(renew ? "名称已存在，无法重新授权。请核对名称和权限。"
                            : "名称已存在。只有原先用加入码授权、且权限相同的设备才可重新授权。", true);
                    app.render();
                } else accountError(failure);
            });
        } catch (Invalid issue) { app.invalid(issue); }
    }

    void cancelCode(Page page) {
        if (app.busy() || app.page() != page || page.route != CODE || !app.book.owner) return;
        Api.Session who = app.session;
        String code = page.get("code");
        app.work(ACCOUNT, "正在取消加入码…", call ->
                acknowledgement(call.post(who, "/api/invitations/cancel", obj("code", code))), success -> {
            app.pop();
            app.info("已取消这个加入码");
        }, failure -> {
            if (LedgerModel.code(failure) == 404) {
                app.pop();
                app.error("加入码已用过或已过期，请核对已登录设备");
            } else accountError(failure);
        });
    }

    void changePassword(Page page) {
        if (app.busy() || app.page() != page || app.book == null || app.book.paired || app.pending()) return;
        try {
            String current = password(page.get("password"), "password");
            String next = password(page.get("next"), "next");
            require(!current.equals(next), "next", "新密码和原密码不能相同");
            require(next.equals(page.get("repeat")), "repeat", "两次输入的新密码不一致，请核对");
            Api.Session who = app.session;
            app.work(ACCOUNT, "正在修改密码…", call ->
                    acknowledgement(call.post(who, "/api/password", obj("password", current, "nextPassword", next))),
                    success -> app.logout("密码已修改，使用这个账号的设备都要重新登录", false), failure -> {
                if (LedgerModel.code(failure) == 403) app.error("原密码不正确，或当前身份不能修改密码");
                else if (LedgerModel.code(failure) == 0 || LedgerModel.code(failure) >= 500)
                    app.error("暂时无法确认密码是否已修改。请先核对当前账号的登录状态。");
                else accountError(failure);
            });
        } catch (Invalid invalid) { app.invalid(invalid); }
    }

    private void accountError(Throwable failure) {
        switch (LedgerModel.code(failure)) {
            case 400: app.error("请核对填写的内容"); break;
            case 403: app.error("当前没有这项权限"); break;
            case 429: app.error("操作过于频繁，请稍后再试"); break;
            default: app.error("没有收到结果。请先核对账本状态，再决定是否继续。");
        }
    }
}
