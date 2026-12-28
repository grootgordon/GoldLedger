package org.goldledger.nativeapp;

import android.content.ContentResolver;
import android.net.Uri;
import android.widget.EditText;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;

import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

import static org.junit.Assert.*;
import static org.goldledger.nativeapp.Page.Route.*;
import static org.goldledger.nativeapp.Values.*;

@RunWith(AndroidJUnit4.class)
@SdkSuppress(minSdkVersion = 29)
public final class MediaTest extends DeviceHarness {
    private void download(Uri destination, String expected) {
        Pick stub = new Pick(destination, true);
        instrumentation.addMonitor(stub);
        try {
            tap("导出本期流水");
            dialogTap("继续导出");
            await("export result", a -> stub.delivered && app(a).page().route == REPORT &&
                    !app(a).busy() && app(a).page().message.contains(expected));
        } finally { instrumentation.removeMonitor(stub); }
    }

    @Test public void photosAndExport() throws Exception {
        Api.Session other = signIn("Android");
        Book before = ensureCard(other);
        login();
        ContentResolver storage = instrumentation.getTargetContext().getContentResolver();
        Uri image = file(storage, true);
        Uri destination = null;
        try {
            byte[] bytes = synthetic();
            try (OutputStream output = storage.openOutputStream(image)) {
                assertNotNull(output);
                output.write(bytes);
            }
            newDeposit("0.345");
            reviewed();
            tap("给原单补图");
            expect(FORM);
            select("选择凭证照片", null, 0);
            select("选择凭证照片", image, 1);
            select("再选照片", image, 1);
            scenario.onActivity(a -> {
                assertTrue(app(a).page().message.contains("重复图片"));
                assertArrayEquals(bytes, app(a).page().draft.images.get(0).bytes);
            });
            scenario.recreate();
            tap("移除第 1 张");
            select("选择凭证照片", image, 1);
            reviewed();
            Book attached = read(other);
            assertEquals(before.revision + 2, attached.revision);
            JSONObject original = attached.recent(before.entries);
            String asset = string(original.optJSONArray("files").optJSONObject(0), "asset");
            assertTrue(asset.matches("[a-f0-9]{32}"));
            tap("查看原单");
            expect(DETAIL);
            tap("查看原图 1");
            expect(PHOTO);
            scenario.onActivity(a -> {
                assertArrayEquals(bytes, app(a).page().photo.bytes);
                assertEquals(63, app(a).page().photo.preview.getWidth());
            });
            tap("放大");
            tap("缩小");
            back();
            expect(DETAIL);
            tap("作废这张单");
            input("reason", "重复演示凭证");
            reviewed();
            tap("查看原单");
            expect(DETAIL);
            scenario.onActivity(a -> assertNull(find(a, "给原单补图")));
            tap("查看原图 1");
            expect(PHOTO);
            scenario.onActivity(a -> assertArrayEquals(bytes, app(a).page().photo.bytes));
            back();
            back();
            expect(RESULT);
            tap("回到首页");
            expect(HOME);
            tap("进销存汇总");
            expect(REPORT);
            download(null, "已取消");
            destination = file(storage, false);
            download(destination, "文件已保存");
            byte[] saved;
            try (InputStream in = storage.openInputStream(destination)) {
                assertNotNull(in);
                saved = Photos.bounded(in, 2 * 1024 * 1024);
            }
            String body = new String(saved, StandardCharsets.UTF_8);
            assertTrue(body.startsWith("\ufeff"));
            assertTrue(body.contains(string(original, "id")));
            assertFalse(body.contains(asset));
            assertFalse(body.contains(other.token));
            Book after = read(other);
            assertEquals(before.net, after.net);
            assertEquals(before.entries + 1, after.entries);
            assertEquals(before.revision + 3, after.revision);
        } finally {
            storage.delete(image, null, null);
            if (destination != null) storage.delete(destination, null, null);
            new Api.Call().post(other, "/api/logout", obj());
        }
    }

    private static int partPaid(Api.Session owner, String money) throws Exception {
        Book current = read(owner);
        Draft transfer = Draft.forRow(current, Draft.Kind.PAYMENT, current.recent(0), -1);
        transfer.set("amount", money);
        transfer.set("method", "现金");
        return save(owner, transfer);
    }

    private void transfer(String from, String to) {
        choose("method", "银行转账");
        input("from", from);
        input("to", to);
    }

    /** Run on a separate blank fixture. Owner and editor must both see a usable, accurate record. */
    @Test public void paymentSafety() throws Exception {
        Api.Session owner = signIn("Android");
        assertEquals(0, read(owner).names.length());
        Book initial = ensureCard(owner);
        Draft company = Draft.card(initial, Draft.Kind.NEW_PARTY, -1);
        company.set("name", "杉木料行");
        save(owner, company);
        login();
        tap("记一笔");
        tap("采购（买入）");
        choose("party", "杉木料行");
        input("w", "1.000");
        input("price", "14");
        reviewed();
        tap("登记付款");
        expect(FORM);
        scenario.onActivity(a -> {
            assertEquals("", app(a).page().draft.get("amount"));
            assertTrue(((EditText) find(a, "field:amount")).getText().length() == 0);
        });
        tap("填入剩余 14.00 元");
        scenario.onActivity(a -> assertEquals("14.00", app(a).page().draft.get("amount")));
        liveRevision(partPaid(owner, "3.00"));
        rebaseCurrentDraft();
        scenario.onActivity(a -> {
            assertEquals("", app(a).page().draft.get("amount"));
            assertNotNull(find(a, "填入剩余 11.00 元"));
        });
        input("amount", "5.00");
        liveRevision(partPaid(owner, "2.00"));
        rebaseCurrentDraft();
        scenario.onActivity(a -> {
            assertEquals("5.00", app(a).page().draft.get("amount"));
            assertNotNull(find(a, "填入剩余 9.00 元"));
        });
        transfer("青竹转出标记", "杉木转入标记");
        reviewed();
        tap("查看原单");
        expect(DETAIL);
        scenario.onActivity(a -> {
            assertNotNull(find(a, "青竹转出标记"));
            assertNotNull(find(a, "杉木转入标记"));
            assertEquals(400, app(a).book.summary.optLong("dueOut"));
        });
        ContentResolver storage = instrumentation.getTargetContext().getContentResolver();
        Uri image = file(storage, true);
        byte[] raw = synthetic();
        try {
            try (OutputStream output = storage.openOutputStream(image)) {
                assertNotNull(output);
                output.write(raw);
            }
            tap("给第 2 笔付款补图");
            expect(FORM);
            select("选择凭证照片", image, 1);
            tap("primary");
            expect(REVIEW);
            scenario.onActivity(a -> {
                Draft draft = app(a).page().draft;
                assertEquals(1, draft.payment);
                String when = string(draft.row.optJSONArray("pays").optJSONObject(1), "time");
                assertNotNull(find(a, "第 2 笔付款"));
                assertNotNull(find(a, "2.00 元\n" + when));
            });
            tap("primary");
            await("second payment proof", a -> app(a).page().route == RESULT && !app(a).behind());
        } finally {
            storage.delete(image, null, null);
        }
        tap("回到首页");
        expect(HOME);

        Book paid = read(owner);
        Draft archive = Draft.card(paid, Draft.Kind.EDIT, 0);
        archive.change("inactive", true);
        liveRevision(save(owner, archive));
        scenario.onActivity(a -> {
            assertFalse(app(a).book.hasCard());
            assertEquals(1000, app(a).book.net);
            assertNotNull(find(a, "存料卡都已停用"));
            assertNotNull(find(a, "最近流水"));
            assertNull(find(a, "添加第一张存料卡"));
        });
        tap("查看已停用的存料卡");
        expect(CARDS);
        scrollTo(1);
        tap("青竹库（已停用）");
        expect(CARD);
        tap("修改档案");
        tap("停用这个档案");
        reviewed();
        tap("回到首页");
        scenario.onActivity(a -> assertTrue(app(a).book.hasCard()));

        JSONObject invitation = new Api.Call().post(owner, "/api/invitations",
                obj("username", "小杉记账", "role", "editor"));
        tap("我的");
        tap("退出登录");
        dialogTap("退出登录");
        expect(LOGIN);
        tap("用加入码");
        input("code", string(invitation, "code"));
        tap("加入账本");
        expect(HOME);
        String label = Book.title(paid.recent(0)) + " · " + string(paid.recent(0), "d");
        tap(label);
        expect(DETAIL);
        scenario.onActivity(a -> {
            assertTrue(app(a).book.canWrite);
            assertFalse(app(a).book.canManage);
            assertNull(find(a, "青竹转出标记"));
            assertNull(find(a, "杉木转入标记"));
            assertNotNull(find(a, "转账标记仅管理账本的人可查看"));
            assertNull(find(a, "作废这张单"));
        });
        tap("登记付款");
        input("amount", "6");
        transfer("练习转出标记", "练习转入标记");
        reviewed();
        scenario.onActivity(a -> {
            JSONObject row = app(a).page().row;
            assertEquals(4, row.optJSONArray("pays").length());
            for (int index : new int[]{2, 3}) {
                JSONObject payment = row.optJSONArray("pays").optJSONObject(index);
                assertFalse(payment.has("from"));
                assertFalse(payment.has("to"));
            }
        });
        tap("回到首页");
        expect(HOME);
        tap("采购多付 2.00 元");
        expect(JOURNAL);
        scenario.onActivity(a -> {
            LedgerModel model = app(a);
            assertEquals("overpaid", model.page().journal.filters.get("status"));
            assertEquals(1, model.page().journal.rows.size());
            assertFalse(model.page().journal.rows.get(0).toString().contains("转出标记"));
            assertEquals(200, model.book.summary.optLong("overpaid"));
            assertEquals(0, model.book.summary.optLong("dueOut"));
        });
        JSONObject original = read(owner).recent(0);
        assertEquals("练习转出标记", original.getJSONArray("pays").getJSONObject(3).getString("from"));
        assertEquals("练习转入标记", original.getJSONArray("pays").getJSONObject(3).getString("to"));
        Draft revoke = Draft.forRow(read(owner), Draft.Kind.VOID, original, -1);
        revoke.set("reason", "重复演示付款");
        liveRevision(save(owner, revoke));
        JSONObject cancelled = read(owner).recent(0);
        assertEquals(0, cancelled.getJSONArray("files").length());
        for (int i = 0; i < 4; i++)
            assertEquals(i == 1 ? 1 : 0, cancelled.getJSONArray("pays").getJSONObject(i).getJSONArray("files").length());
        JSONObject proof = cancelled.getJSONArray("pays").getJSONObject(1).getJSONArray("files").getJSONObject(0);
        String asset = proof.getString("asset");
        int length = proof.getInt("chars");
        assertArrayEquals(raw, new Api.Call().original(owner, asset, length).bytes);
        JSONObject viewer = new Api.Call().post(owner, "/api/invitations",
                obj("username", "小杉查看", "role", "viewer"));
        Api.Session limited = redeem(string(viewer, "code"));
        String limitedRecord = read(limited).recent(0).toString();
        assertFalse(limitedRecord.contains("data:image/") || limitedRecord.contains("转出标记") || limitedRecord.contains("转入标记"));
        try { new Api.Call().original(limited, asset, length); fail("Viewer read a private original"); }
        catch (Api.Failure failure) { assertEquals(403, failure.status); }
        try { new Api.Call().get(limited, "/api/originals/" + asset); fail("Viewer read a legacy original"); }
        catch (Api.Failure failure) { assertEquals(403, failure.status); }
        Book active = read(owner);
        try {
            new Api.Call().post(limited, "/api/export", obj("revision", active.revision,
                    "from", today().toString(), "to", today().toString()));
            fail("Viewer exported the ledger");
        } catch (Api.Failure failure) { assertEquals(403, failure.status); }
        Draft blocked = Draft.create(active, 2, 0);
        blocked.set("w", "0.001");
        try { save(limited, blocked); fail("Viewer changed the ledger"); }
        catch (Api.Failure failure) { assertEquals(403, failure.status); }
        assertEquals(active.revision, read(owner).revision);
        new Api.Call().post(limited, "/api/logout", obj());
        tap("我的");
        tap("退出登录");
        dialogTap("退出登录");
        expect(LOGIN);
        JSONObject readonly = new Api.Call().post(owner, "/api/invitations",
                obj("username", "小杉只读", "role", "viewer"));
        input("code", string(readonly, "code"));
        tap("加入账本");
        expect(HOME);
        tap("已作废 · " + label);
        expect(DETAIL);
        scenario.onActivity(a -> {
            assertFalse(app(a).book.canWrite);
            assertNotNull(find(a, "1 张 · 当前权限不显示原图"));
            assertNull(find(a, "查看原图 1"));
            assertNull(find(a, "给第 2 笔付款补图"));
            assertNull(find(a, "登记付款"));
            assertNull(find(a, "练习转出标记"));
            assertNull(find(a, "练习转入标记"));
        });
        new Api.Call().post(owner, "/api/logout", obj());
    }
}
