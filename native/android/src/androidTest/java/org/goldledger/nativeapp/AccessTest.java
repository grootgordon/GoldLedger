package org.goldledger.nativeapp;

import android.content.Context;
import android.os.SystemClock;
import android.widget.EditText;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;

import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.*;
import static org.goldledger.nativeapp.Page.Route.*;
import static org.goldledger.nativeapp.Values.*;

@RunWith(AndroidJUnit4.class)
@SdkSuppress(minSdkVersion = 29)
public final class AccessTest extends DeviceHarness {
    @Test public void sharedDevice() throws Exception {
        Api.Session manager = signIn("Windows");
        Book initial = ensureCard(manager);
        tap("在这台设备上保持登录");
        login();
        scenario.onActivity(a -> assertTrue(app(a).shared));
        Vault vault = new Vault(instrumentation.getTargetContext());
        assertNull(vault.read());
        newDeposit("0.012");
        scenario.recreate();
        expect(FORM);
        scenario.onActivity(a -> {
            assertTrue(app(a).shared);
            assertEquals("0.012", app(a).page().draft.get("w"));
        });
        reviewed();
        assertNull(vault.read());
        scenario.close();
        scenario = ActivityScenario.launch(MainActivity.class);
        expect(LOGIN);
        assertNull(vault.read());
        Book after = read(manager);
        assertEquals(initial.entries + 1, after.entries);
        assertEquals(initial.net + 12, after.net);
        assertEquals(initial.revision + 1, after.revision);
    }

    private String issueCode(String name) {
        tap("添加设备");
        expect(INVITE);
        input("username", name);
        tap("生成加入码");
        dialogTap("生成加入码");
        expect(CODE);
        AtomicReference<String> code = new AtomicReference<>();
        scenario.onActivity(a -> code.set(app(a).page().get("code")));
        tap("完成");
        expect(ME);
        return code.get();
    }

    @Test public void access() throws Exception {
        login();
        tap("我的");
        expect(ME);
        String name = "展示设备" + SystemClock.elapsedRealtime();
        String code = issueCode(name);
        JSONObject result = new Api.Call().send(origin, null, "/api/join",
                new Api.Payload(obj("code", code, "device", "Android")), null);
        Api.Session viewer = new Api.Session(origin, string(result, "token"), null, -1, true);
        Book forViewer = read(viewer);
        assertTrue(forViewer.paired);
        assertFalse(forViewer.canWrite);
        try {
            new Api.Call().send(origin, null, "/api/join",
                    new Api.Payload(obj("code", code, "device", "Android")), null);
            fail("A code must not be reusable");
        } catch (Api.Failure failure) { assertEquals(401, failure.status); }
        tap("已登录设备");
        expect(DEVICES);
        tap("撤销这台设备");
        dialogTap("确认撤销");
        await("device revoked", a -> !app(a).busy() && !app(a).page().devices.toString().contains(name));
        try { read(viewer); fail("Revoked device still has access"); }
        catch (Api.Failure failure) { assertEquals(401, failure.status); }
        back();
        expect(ME);
        String join = issueCode("查账" + SystemClock.elapsedRealtime());
        tap("退出登录");
        dialogTap("退出登录");
        expect(LOGIN);
        tap("用加入码");
        input("code", join);
        tap("加入账本");
        expect(HOME);
        scenario.onActivity(a -> {
            assertTrue(app(a).book.paired);
            assertFalse(app(a).book.canWrite);
            assertNull(find(a, "记一笔"));
            assertNull(find(a, "添加第一张存料卡"));
        });
        tap("我的");
        expect(ME);
        scenario.onActivity(a -> {
            assertNull(find(a, "添加设备"));
            assertNull(find(a, "修改密码"));
        });
    }

    /** Restrict fault injection to the debug package's own isolated no-backup directory. */
    @Test @SdkSuppress(minSdkVersion = 30) public void vaultRecovery() throws Exception {
        Context context = instrumentation.getTargetContext();
        File file = new File(context.getNoBackupFilesDir(), Vault.ALIAS);
        File backup = new File(file.getPath() + ".bak");
        File staging = new File(file.getPath() + ".new");
        File marker = new File(staging, "interrupted-test");
        Vault vault = new Vault(context);
        Api.Session sample = new Api.Session(origin, Api.operationId() + Api.operationId(), Api.operationId(), 37, true);
        assertTrue(vault.save(sample));
        String raw = new String(Files.readAllBytes(file.toPath()), StandardCharsets.ISO_8859_1);
        assertFalse(raw.contains(sample.origin) || raw.contains(sample.token) || raw.contains(sample.operation));
        assertTrue(file.renameTo(backup));
        Api.Session restored = vault.read();
        assertNotNull(restored);
        assertTrue(restored.operation.equals(sample.operation) && restored.token.equals(sample.token));
        assertEquals(37, restored.previous);
        assertTrue(file.exists() && !backup.exists());
        vault.clear();
        assertNull(vault.read());
        Files.write(staging.toPath(), new byte[5]);
        try {
            vault.read();
            fail("An interrupted first write needs a recovery warning");
        } catch (java.io.FileNotFoundException expected) {
            assertTrue(vault.clear());
        }
        Files.write(file.toPath(), new byte[5]);
        scenario.close();
        scenario = ActivityScenario.launch(MainActivity.class);
        expect(LOGIN);
        scenario.onActivity(a -> {
            assertNull(app(a).session);
            assertTrue(app(a).page().message.contains("无法恢复登录"));
        });
        Api.Session other = signIn("Android");
        Book before = ensureCard(other);
        login();
        newDeposit("0.025");
        assertTrue(staging.mkdir());
        try {
            assertTrue(marker.createNewFile());
            doubleConfirm();
            await("unwritable storage prevents submission", a -> {
                LedgerModel model = app(a);
                return model.page().route == FORM && !model.busy() && !model.pending() && model.temporary &&
                        model.page().message.contains("未提交") && model.page().draft.get("w").equals("0.025");
            });
            assertEquals(before.revision, read(other).revision);
            assertEquals(before.net, read(other).net);
        } finally {
            Files.deleteIfExists(marker.toPath());
            Files.deleteIfExists(staging.toPath());
        }
        scenario.close();
        scenario = ActivityScenario.launch(MainActivity.class);
        expect(HOME);
        scenario.onActivity(a -> {
            assertFalse(app(a).temporary);
            assertFalse(app(a).pending());
            assertTrue(app(a).mayWrite());
        });
        tap("我的");
        assertTrue(staging.mkdir());
        try {
            assertTrue(marker.createNewFile());
            tap("退出登录");
            dialogTap("退出登录");
            expect(LOGIN);
            await("storage cleanup warning", a -> app(a).page().message.contains("安全记录可能未清除"));
            scenario.onActivity(a -> {
                assertNull(app(a).book);
                assertNull(app(a).session);
            });
        } finally {
            Files.deleteIfExists(marker.toPath());
            Files.deleteIfExists(staging.toPath());
        }
        assertNull(vault.read());
        new Api.Call().post(other, "/api/logout", obj());
    }

    private String renew(String name) {
        tap("添加设备");
        expect(INVITE);
        input("username", name);
        tap("生成加入码");
        dialogTap("生成加入码");
        await("same name", a -> !app(a).busy() && app(a).page().get("repeat").equals(name));
        tap("给「" + name + "」重新授权");
        dialogTap("重新授权");
        expect(CODE);
        AtomicReference<String> value = new AtomicReference<>();
        scenario.onActivity(a -> value.set(app(a).page().get("code")));
        return value.get();
    }

    /** Destructive only to a disposable, blank fixture. Restore its temporary password after testing. */
    @Test public void accessRecovery() throws Exception {
        Api.Session other = signIn("Android");
        Book empty = read(other);
        assertTrue(empty.names.length() == 0 && empty.entries == 0 && empty.revision == 0);
        scenario.onActivity(a -> assertTrue(app(a).page().yes("join")));
        input("code", "0012345678");
        input("origin", origin);
        scenario.onActivity(a -> {
            assertTrue(app(a).page().get("code").isEmpty());
            assertTrue(((EditText) find(a, "field:code")).getText().length() == 0);
        });
        tap("用账号密码");
        input("password", secret);
        input("origin", "");
        scenario.onActivity(a -> assertTrue(app(a).page().get("password").isEmpty()));
        input("password", secret);
        tap("用加入码");
        scenario.onActivity(a -> assertTrue(app(a).page().get("password").isEmpty()));
        login();
        tap("我的");
        expect(ME);
        String name = "杉木查账";
        Api.Session first = redeem(issueCode(name));
        assertTrue(read(first).paired);
        String cancelled = renew(name);
        tap("取消这个加入码");
        dialogTap("确认取消");
        expect(ME);
        try { redeem(cancelled); fail("Cancelled invitation remains active"); }
        catch (Api.Failure failure) { assertEquals(401, failure.status); }
        assertTrue(read(first).paired);
        String replacement = renew(name);
        assertTrue(read(first).paired);
        Api.Session fresh = redeem(replacement);
        tap("完成");
        expect(ME);
        try { read(first); fail("Previous device remains active"); }
        catch (Api.Failure failure) { assertEquals(401, failure.status); }
        assertTrue(read(fresh).paired);
        tap("修改密码");
        expect(PASSWORD);
        String temporary = Api.operationId();
        input("password", secret);
        input("next", temporary);
        input("repeat", secret);
        masked("password");
        masked("next");
        masked("repeat");
        tap("primary");
        dialogTap("确认修改");
        await("mismatched confirmation", a -> app(a).page().message.contains("两次输入"));
        assertTrue(read(other).owner);
        input("repeat", temporary);
        tap("primary");
        dialogTap("确认修改");
        expect(LOGIN);
        String prior = secret;
        secret = temporary;
        Api.Session changed = signIn("Android");
        try {
            assertTrue(read(changed).owner);
            try { read(other); fail("Password change must revoke the same identity"); }
            catch (Api.Failure failure) { assertEquals(401, failure.status); }
            assertTrue(read(fresh).paired);
        } finally {
            JSONObject confirmation = new Api.Call().post(changed, "/api/password",
                    obj("password", temporary, "nextPassword", prior));
            assertTrue(confirmation.optBoolean("ok"));
            secret = prior;
        }
        login();
        scenario.onActivity(a -> assertEquals(0, app(a).book.revision));
        new Api.Call().post(fresh, "/api/logout", obj());
    }

    /** Revoke a real invited session while an unsent payment or collection is on the review screen. */
    @Test public void revokedPayments() throws Exception {
        Api.Session owner = signIn("Windows");
        Book before = ensureCard(owner);
        assertTrue(before.entries == 0 && before.cards.size() == 1);
        Draft seller = Draft.card(before, Draft.Kind.NEW_PARTY, -1);
        seller.set("name", "桃木料行");
        save(owner, seller);
        for (int type : new int[]{0, 5}) {
            boolean collection = type == 5;
            String label = collection ? "收款" : "付款";
            String editor = collection ? "登记收款" : "登记付款";
            Draft trade = Draft.create(read(owner), type, 0);
            trade.set("party", 1);
            trade.set("w", "1.000");
            trade.set("price", "16");
            int revision = save(owner, trade);
            Book prepared = read(owner);
            JSONObject row = prepared.recent(prepared.entries - 1);
            JSONObject invite = new Api.Call().post(owner, "/api/invitations",
                    obj("username", editor, "role", "editor"));
            input("origin", origin);
            input("code", string(invite, "code"));
            tap("加入账本");
            expect(HOME);
            tap(Book.title(row) + " · " + string(row, "d"));
            expect(DETAIL);
            tap("登记" + label);
            expect(FORM);
            input("amount", "8.50");
            choose("method", collection ? "微信" : "银行转账");
            if (!collection) {
                input("from", "测试付款标记");
                input("to", "测试收款标记");
            }
            tap("primary");
            expect(REVIEW);
            scenario.recreate();
            expect(REVIEW);
            scenario.onActivity(a -> {
                assertTrue(app(a).book.paired);
                assertEquals("8.50", app(a).page().draft.get("amount"));
            });
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED);
            removeInvited(owner, editor, "editor");
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED);
            expect(LOGIN);
            scenario.onActivity(a -> {
                LedgerModel model = app(a);
                assertNull(model.book);
                assertNull(model.session);
                assertEquals(1, model.stack.size());
                assertTrue(model.page().yes("join"));
                assertTrue(model.page().message.contains(label + "没有提交"));
                assertTrue(model.page().message.contains("已清除本机草稿"));
                assertTrue(model.page().message.contains("新的加入码"));
                assertNull(find(a, "测试付款标记"));
                assertNull(model.page().draft);
            });
            Book unchanged = read(owner);
            assertEquals(revision, unchanged.revision);
            assertEquals(0, unchanged.recent(unchanged.entries - 1).getJSONArray("pays").length());
        }
        new Api.Call().post(owner, "/api/logout", obj());
    }

    private void clearSession() {
        expect(LOGIN);
        scenario.onActivity(a -> {
            LedgerModel model = app(a);
            assertNull(model.book);
            assertNull(model.session);
            assertNull(model.picking);
            assertTrue(model.stack.size() == 1 && model.page().draft == null);
            for (Page old : model.sections) assertNull(old);
            assertTrue(model.page().get("username").isEmpty() && model.page().get("code").isEmpty()
                    && model.page().get("password").isEmpty());
            assertNull(find(a, "记一笔"));
            assertNull(find(a, "添加设备"));
            WindowTest.completeText(a.findViewById(android.R.id.content), LOGIN);
        });
    }

    @Test public void guestTransitions() throws Exception {
        Api.Session owner = signIn("Windows");
        try {
            Book start = ensureCard(owner);
            Draft row = Draft.create(start, 2, start.cards.get(0));
            row.set("w", "0.091");
            row.set("note", "换设备查账");
            int version = save(owner, row);
            login();
            tap("流水");
            tap("查单号、名称或日期");
            expect(FILTER);
            input("q", "换设备查账");
            tap("primary");
            expect(JOURNAL);
            scenario.onActivity(a -> assertTrue(app(a).page().journal.filtered()));
            tap("我的");
            expect(ME);
            tap("退出登录");
            dialogTap("先不退出");
            expect(ME);
            tap("退出登录");
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED);
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED);
            await("exit dialog discarded", a -> a.hasWindowFocus() && app(a).book.owner);
            tap("退出登录");
            dialogTap("退出登录");
            clearSession();

            for (String role : new String[]{"viewer", "editor"}) {
                boolean readOnly = role.equals("viewer");
                String name = (readOnly ? "查账设备" : "录单设备") + SystemClock.elapsedRealtime();
                JSONObject invite = new Api.Call().post(owner, "/api/invitations", obj("username", name, "role", role));
                tap("用加入码");
                input("code", string(invite, "code"));
                tap("加入账本");
                expect(HOME);
                scenario.close();
                scenario = ActivityScenario.launch(MainActivity.class);
                expect(HOME);
                scenario.onActivity(a -> {
                    LedgerModel model = app(a);
                    assertTrue(model.book.username.equals(name) && role.equals(model.book.role));
                    assertTrue(model.book.paired && !model.book.canManage);
                    assertEquals(version, model.book.revision);
                    assertEquals(!readOnly, model.mayWrite());
                    assertEquals(readOnly, find(a, "记一笔") == null);
                    assertFalse(model.sections[1].journal.filtered());
                    WindowTest.completeText(a.findViewById(android.R.id.content), HOME);
                });
                tap("存入 · " + today());
                expect(DETAIL);
                scenario.onActivity(a -> {
                    assertEquals("换设备查账", string(app(a).page().row, "note"));
                    assertNull(find(a, "作废这张单"));
                    WindowTest.completeText(a.findViewById(android.R.id.content), DETAIL);
                });
                back();
                tap("我的");
                expect(ME);
                scenario.onActivity(a -> {
                    assertNull(find(a, "添加设备"));
                    assertNull(find(a, "修改密码"));
                    WindowTest.completeText(a.findViewById(android.R.id.content), ME);
                });
                tap("退出登录");
                if (readOnly) {
                    scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED);
                    removeInvited(owner, name, role);
                    scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED);
                } else dialogTap("退出登录");
                clearSession();
                scenario.onActivity(a -> {
                    assertTrue(app(a).page().yes("join"));
                    assertTrue(app(a).page().message.contains("新的加入码"));
                });
            }
            login();
            scenario.onActivity(a -> {
                assertTrue(app(a).book.owner && app(a).book.canManage);
                assertFalse(app(a).sections[1].journal.filtered());
                assertEquals(version, app(a).book.revision);
            });
            tap("我的");
            tap("退出登录");
            dialogTap("退出登录");
            clearSession();
        } finally {
            new Api.Call().post(owner, "/api/logout", obj());
        }
    }
}
