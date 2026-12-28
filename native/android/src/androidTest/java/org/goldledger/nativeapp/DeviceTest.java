package org.goldledger.nativeapp;

import android.widget.EditText;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;

import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

import static org.junit.Assert.*;
import static org.goldledger.nativeapp.Page.Route.*;
import static org.goldledger.nativeapp.Values.*;

@RunWith(AndroidJUnit4.class)
@SdkSuppress(minSdkVersion = 29)
public final class DeviceTest extends DeviceHarness {
    @Test public void dailyBook() throws Exception {
        login();
        scenario.onActivity(activity -> {
            assertEquals(0, app(activity).book.entries);
            assertEquals(0, app(activity).book.names.length());
        });
        tap("添加第一张存料卡");
        expect(FORM);
        input("name", "青竹库");
        input("opening", "12.000");
        scenario.recreate();
        scenario.onActivity(a -> assertEquals("12.000", app(a).page().draft.get("opening")));
        reviewed();
        tap("回到首页");
        expect(HOME);
        scenario.onActivity(a -> assertEquals(12000, app(a).book.net));

        tap("记一笔");
        tap("采购（买入）");
        expect(FORM);
        input("w", "2.0001");
        input("price", "100.1234");
        tap("添加往来方");
        input("name", "云杉库");
        tap("也在这里存料，开通存料卡");
        reviewed();
        tap("返回原来的记账单");
        expect(FORM);
        scenario.onActivity(a -> {
            Draft form = app(a).page().draft;
            assertEquals("2.0001", form.get("w"));
            assertEquals("100.1234", form.get("price"));
            assertEquals(1, form.id("party"));
        });
        tap("primary");
        await("weight validation", a -> app(a).page().warning && app(a).page().message.contains("3 位小数"));
        input("w", "2.003");
        reviewed();
        scenario.onActivity(a -> {
            assertEquals(14003, app(a).book.net);
            assertEquals(20055, app(a).book.summary.optLong("dueOut"));
        });
        tap("登记付款");
        input("amount", "50.25");
        choose("method", "现金");
        reviewed();
        scenario.onActivity(a -> {
            assertEquals(15030, app(a).book.summary.optLong("dueOut"));
            assertEquals(1, app(a).book.entries);
        });
        tap("回到首页");

        tap("记一笔");
        tap("转存（换地方）");
        choose("a", "青竹库");
        choose("b", "云杉库");
        input("w", "3.5");
        reviewed();
        scenario.onActivity(a -> {
            assertEquals(14003, app(a).book.net);
            assertEquals(3500, app(a).book.balance(1));
            assertEquals(2, app(a).book.entries);
        });
        tap("查看原单");
        tap("作废这张单");
        input("reason", "重复演示");
        reviewed();
        scenario.onActivity(a -> {
            assertEquals(14003, app(a).book.balance(0));
            assertEquals(0, app(a).book.balance(1));
            assertEquals("重复演示", app(a).book.recent(1).optString("voided"));
        });
        tap("回到首页");

        tap("记一笔");
        tap("销售（卖出）");
        choose("party", "云杉库");
        choose("b", "青竹库");
        input("w", "2.000");
        tap("按单据手填总额");
        input("total", "20.00");
        reviewed();
        tap("登记收款");
        choose("method", "微信");
        input("amount", "20.01");
        tap("primary");
        await("overpayment warning", a -> app(a).page().message.contains("超过剩余金额"));
        input("amount", "20.00");
        reviewed();
        tap("回到首页");
        for (int type : new int[]{2, 3, 4, 6}) {
            tap("记一笔");
            tap(Book.TYPE_NAMES[type]);
            choose("b", "青竹库");
            input("w", "0.001");
            if (type == 6) input("note", "合成测试耗用");
            reviewed();
            tap("回到首页");
        }
        scenario.onActivity(a -> {
            assertEquals(12001, app(a).book.net);
            assertEquals(7, app(a).book.entries);
            assertEquals(0, app(a).book.summary.optLong("dueIn"));
            assertEquals(15030, app(a).book.summary.optLong("dueOut"));
        });
        tap("进销存汇总");
        expect(REPORT);
        scenario.onActivity(a -> {
            JSONObject report = app(a).page().row;
            assertNotNull(report);
            assertEquals(12001, report.optLong("closingMg"));
            assertEquals(2000, report.optLong("received"));
            assertEquals(5025, report.optLong("paid"));
            assertEquals(1, report.optInt("voided"));
        });
        back();
        tap("查看全部流水");
        expect(JOURNAL);
        tap("查单号、名称或日期");
        input("q", "云杉库");
        tap("primary");
        expect(JOURNAL);
        scenario.onActivity(a -> assertEquals(3, app(a).page().journal.rows.size()));
    }

    @Test public void workflow() throws Exception {
        Api.Session owner = signIn("Windows");
        Book original = ensureCard(owner);
        Api.Session other = editor(owner);
        String name = read(other).username;
        login();
        tap("我的");
        expect(ME);
        tap("审核与复核");
        expect(WORK);
        tap("成员记账方式");
        await("modes", a -> find(a, name) != null && app(a).page().get("view").equals("members"));
        tap(name);
        dialogTap("审核后记账");
        dialogTap("确认调整");
        await("approval policy", a -> !app(a).busy() && find(a, "审核后记账") != null);
        Book member = read(other);
        assertEquals("approval", member.postingMode);
        Draft debit = Draft.create(member, 3, 0);
        debit.set("w", "0.125");
        assertEquals(member.revision, save(other, debit));
        Draft first = Draft.create(member, 2, 0);
        first.set("w", "0.123");
        assertEquals(member.revision, save(other, first));
        assertEquals(original.net, read(owner).net);
        tap("返回待处理");
        tap("取出　0.125 克");
        expect(WORK_ITEM);
        String debt = "通过后，" + member.name(0) + " 我方欠料 " + grams(125) + "。";
        scenario.onActivity(a -> assertNotNull(find(a, debt)));
        tap("通过并入账");
        dialogContains(debt);
        dialogTap("取消");
        back();
        expect(WORK);
        tap("存入　0.123 克");
        expect(WORK_ITEM);
        tap("通过并入账");
        dialogTap("取消");
        assertEquals(original.net, read(owner).net);
        tap("通过并入账");
        dialogTap("确认通过并入账");
        await("approved", a -> !app(a).busy() && app(a).page().route == WORK
                && find(a, "存入　0.123 克") == null && find(a, "取出　0.125 克") != null);
        liveRevision(original.revision + 1);
        assertEquals(original.net + 123, read(owner).net);
        tap("取出　0.125 克");
        expect(WORK_ITEM);
        scenario.onActivity(a -> {
            assertNotNull(find(a, "扣料卡的结存已变化，请核对后重新提交。"));
            assertNull(find(a, "通过并入账"));
            assertNull(find(a, debt));
        });
        tap("驳回申请");
        expect(DECLINE);
        input("reason", "请核对存料卡");
        back();
        dialogTap("继续填写");
        scenario.onActivity(a -> assertEquals("请核对存料卡", app(a).page().get("reason")));
        tap("primary");
        dialogTap("确认驳回申请");
        await("rejected", a -> !app(a).busy() && find(a, "没有待处理的单据") != null);
        assertEquals(original.net + 123, read(owner).net);
        JSONObject history = new Api.Call().get(other, "/api/workflow/history/0");
        // History follows submission number, even when the older request was handled last.
        assertEquals(2, history.optJSONArray("items").length());
        JSONObject posted = history.optJSONArray("items").optJSONObject(0);
        JSONObject declined = history.optJSONArray("items").optJSONObject(1);
        assertTrue(posted.optInt("number") > declined.optInt("number"));
        assertEquals("approved", posted.optString("state"));
        assertEquals(123, posted.optLong("w"));
        assertEquals("rejected", declined.optString("state"));
        assertEquals(125, declined.optLong("w"));
        assertEquals("请核对存料卡", declined.optString("reason"));
        tap("成员记账方式");
        tap(name);
        dialogTap("事后复核");
        dialogTap("确认调整");
        await("review policy", a -> !app(a).busy() && find(a, "事后复核") != null);
        Draft immediate = Draft.create(read(other), 2, 0);
        immediate.set("w", "0.005");
        assertEquals(original.revision + 2, save(other, immediate));
        assertEquals(original.net + 128, read(owner).net);
        tap("返回待处理");
        tap("存入　0.005 克");
        tap("确认已复核");
        dialogTap("确认复核");
        await("reviewed", a -> !app(a).busy() && find(a, "没有待处理的单据") != null);
        assertEquals(original.net + 128, read(owner).net);
        assertEquals("reviewed", new Api.Call().get(other, "/api/workflow/history/0")
                .optJSONArray("items").optJSONObject(0).optString("state"));
        tap("成员记账方式");
        tap(name);
        dialogTap("审核后记账");
        dialogTap("确认调整");
        await("approval restored", a -> !app(a).busy() && find(a, "审核后记账") != null);
        back();
        expect(ME);
        tap("退出登录");
        dialogTap("退出登录");
        expect(LOGIN);
        input("origin", origin);
        JSONObject invite = new Api.Call().post(owner, "/api/invitations",
                obj("username", name, "role", "editor", "renew", true));
        tap("用加入码");
        input("code", string(invite, "code"));
        tap("加入账本");
        expect(HOME);
        newDeposit("0.301");
        tap("primary");
        expect(REVIEW);
        tap("提交审核");
        expect(RESULT);
        await("not posted", a -> find(a, "已送审，尚未入账") != null);
        assertEquals(original.net + 128, read(owner).net);
        tap("我的提交");
        expect(WORK);
        tap("存入　0.301 克");
        tap("撤回申请");
        dialogTap("确认撤回申请");
        await("withdrawn", a -> !app(a).busy() && find(a, "没有待处理的单据") != null);
        JSONObject reviews = new Api.Call().get(owner, "/api/workflow/history/0");
        assertEquals("withdrawn", reviews.optJSONArray("items").optJSONObject(0).optString("state"));
        assertEquals(original.revision + 2, read(owner).revision);
    }

    @Test public void collaboration() throws Exception {
        Api.Session other = signIn("Windows");
        Book before = ensureCard(other);
        login();
        newDeposit("1.123");
        input("note", "另一台设备更新前的草稿");
        scenario.onActivity(a -> {
            EditText note = (EditText) find(a, "field:note");
            note.requestFocus();
            note.setSelection(1, 4);
        });
        scenario.recreate();
        scenario.onActivity(a -> {
            EditText note = (EditText) find(a, "field:note");
            assertTrue(note.hasFocus());
            assertEquals(1, note.getSelectionStart());
            assertEquals(4, note.getSelectionEnd());
            a.hideKeyboard();
        });
        back();
        dialogTap("继续填写");
        await("draft retained", a -> a.hasWindowFocus() && app(a).page().draft.get("w").equals("1.123"));
        Draft elsewhere = Draft.create(before, 2, before.cards.get(0));
        elsewhere.set("w", "0.025");
        int v = save(other, elsewhere);
        await("remote update", a -> app(a).book.revision == v);
        scenario.onActivity(a -> {
            LedgerModel model = app(a);
            assertEquals(before.net + 25, model.book.net);
            assertEquals("1.123", model.page().draft.get("w"));
            assertEquals("另一台设备更新前的草稿", model.page().draft.get("note"));
        });
        scenario.onActivity(a -> assertNull(find(a, "查看变化")));
        tap("primary");
        expect(REVIEW);
        // Another independent save after the review must not discard this confirmation.
        Draft second = Draft.create(read(other), 2, before.cards.get(0));
        second.set("w", "0.002");
        save(other, second);
        tap("primary");
        expect(RESULT);
        Book after = read(other);
        assertEquals(before.entries + 3, after.entries);
        assertEquals(before.net + 25 + 2 + 1123, after.net);
        assertEquals("另一台设备更新前的草稿", after.recent(after.entries - 1).optString("note"));
        tap("回到首页");
        expect(HOME);
        scenario.close();
        scenario = ActivityScenario.launch(MainActivity.class);
        expect(HOME);
        scenario.onActivity(a -> assertEquals(after.net, app(a).book.net));
        new Api.Call().post(other, "/api/logout", obj());
    }

    private static void closing(Book book, int expectedCount) {
        assertEquals(expectedCount, book.entries);
        assertEquals(4000, book.balance(0));
        assertEquals(7120, book.balance(1));
        assertEquals(11120, book.net);
        assertEquals(30300, book.summary.optLong("dueIn"));
        assertEquals(245326, book.summary.optLong("dueOut"));
    }

    private void search(String term, String status, int count) {
        scrollTo(0);
        tap("查单号、名称或日期");
        expect(FILTER);
        tap("重设全部条件");
        if (!term.isEmpty()) input("q", term);
        if (!status.isEmpty()) choose("status", status);
        tap("primary");
        expect(JOURNAL);
        scenario.onActivity(a -> assertEquals(count, app(a).page().journal.rows.size()));
    }

    /** Ledger checks L1–L10. The second operator is a separate editor session using the public API. */
    /** The other two writers use the actual .NET and Swift clients on the test host. */
    @Test public void crossNative() throws Exception {
        login();
        tap("添加第一张存料卡");
        input("name", "本店库存");
        input("opening", "2.000");
        reviewed();
        tap("回到首页");
        tap("存料卡");
        expect(CARDS);
        tap("添加存料卡");
        tap("对方存料");
        input("name", "甲料行");
        reviewed();
        tap("回到首页");
        tap("记一笔");
        tap("采购（买入）");
        choose("party", "甲料行");
        choose("b", "甲料行");
        input("w", "10.125");
        input("price", "736.1250");
        doubleConfirm();
        await("purchase confirmed", a -> app(a).page().route == RESULT && !app(a).behind());
        tap("回到首页");
        liveRevision(4);
        scenario.onActivity(a -> {
            Book paid = app(a).book;
            assertEquals(1, paid.entries);
            assertEquals(745327, paid.recent(0).optLong("total"));
            assertEquals(245326, paid.summary.optLong("dueOut"));
            assertEquals(12125, paid.net);
        });
        tap("记一笔");
        tap("转存（换地方）");
        choose("a", "甲料行");
        choose("b", "本店库存");
        input("w", "3.005");
        reviewed();
        tap("回到首页");
        liveRevision(6);
        scenario.onActivity(a -> assertEquals(80300, app(a).book.summary.optLong("dueIn")));
        tap("销售 · " + today());
        expect(DETAIL);
        tap("登记收款");
        choose("method", "现金");
        input("amount", "500");
        reviewed();
        tap("回到首页");
        liveRevision(7);
        scenario.onActivity(a -> {
            Book done = app(a).book;
            assertEquals(3, done.entries);
            assertEquals(4000, done.balance(0));
            assertEquals(7120, done.balance(1));
            assertEquals(11120, done.net);
            assertEquals(30300, done.summary.optLong("dueIn"));
            assertEquals(245326, done.summary.optLong("dueOut"));
        });

        // Both policy changes arrive without a new ledger revision. The
        // desktop payment stays pending while the second receipt posts.
        tap("我的");
        expect(ME);
        tap("审核与复核");
        expect(WORK);
        tap("成员记账方式");
        tap("测试电脑");
        dialogTap("审核后记账");
        dialogTap("确认调整");
        await("desk waiting", a -> !app(a).busy() && app(a).book.workOpen &&
                find(a, "审核后记账") != null);
        scenario.onActivity(a -> {
            assertEquals(7, app(a).book.revision);
            assertEquals(245326, app(a).book.summary.optLong("dueOut"));
        });
        tap("测试移动端");
        dialogTap("事后复核");
        dialogTap("确认调整");
        liveRevision(8);
        scenario.onActivity(a -> {
            assertEquals(30000, app(a).book.summary.optLong("dueIn"));
            assertEquals(245326, app(a).book.summary.optLong("dueOut"));
            assertEquals(11120, app(a).book.net);
        });
        tap("返回待处理");
        tap("收款　" + yuan(300));
        expect(WORK_ITEM);
        scenario.onActivity(a -> assertNotNull(find(a, "向 " + app(a).book.name(1) + " 收款，克重不变")));
        tap("确认已复核");
        dialogContains("原单号 ", "收款，克重不变", "不会重复入账");
        dialogTap("确认复核");
        await("only payment remains", a -> !app(a).busy() && app(a).page().route == WORK &&
                find(a, "付款　" + yuan(5326)) != null && find(a, "收款　" + yuan(300)) == null);
        liveRevision(8);
        tap("付款　" + yuan(5326));
        expect(WORK_ITEM);
        String left = "通过后待付 " + yuan(240000) + "。";
        scenario.onActivity(a -> {
            assertNotNull(find(a, "付给 " + app(a).book.name(1) + "，克重不变"));
            assertNotNull(find(a, left));
        });
        tap("通过并入账");
        dialogContains("原单号 ", "克重不变", left);
        dialogTap("确认通过并入账");
        await("both handled", a -> !app(a).busy() && find(a, "没有待处理的单据") != null);
        liveRevision(9);
        scenario.onActivity(a -> {
            Book closed = app(a).book;
            assertFalse(closed.workOpen);
            assertEquals(30000, closed.summary.optLong("dueIn"));
            assertEquals(240000, closed.summary.optLong("dueOut"));
            assertEquals(3, closed.entries);
            assertEquals(11120, closed.net);
        });
    }

    @Test public void jointJourney() throws Exception {
        Api.Session owner = signIn("Android");
        Api.Session b = editor(owner);
        assertEquals(0, read(owner).names.length());
        login();

        tap("添加第一张存料卡");
        input("name", "本店库存");
        input("opening", "2.000");
        reviewed();
        tap("回到首页");
        tap("存料卡");
        expect(CARDS);
        tap("添加存料卡");
        tap("对方存料");
        input("name", "甲料行");
        reviewed();
        assertEquals(2000, read(b).net);
        tap("回到首页");

        tap("记一笔");
        tap("采购（买入）");
        choose("party", "甲料行");
        choose("b", "甲料行");
        input("w", "10.125");
        input("price", "736.1250");
        tap("primary");
        expect(REVIEW);
        tap("返回修改");
        input("note", "核对后登记");
        doubleConfirm();
        await("one purchase", a -> app(a).page().route == RESULT && !app(a).behind());
        Book purchase = read(b);
        assertEquals(1, purchase.entries);
        assertEquals(10125, purchase.balance(1));
        assertEquals(12125, purchase.net);
        assertEquals(745327, purchase.recent(0).optLong("total"));
        assertEquals("核对后登记", string(purchase.recent(0), "note"));
        assertThrows(Invalid.class, () -> Draft.card(purchase, Draft.Kind.OPENING, 0).review());
        tap("回到首页");

        tap("记一笔");
        tap("采购（买入）");
        choose("party", "甲料行");
        choose("b", "甲料行");
        input("w", "10.125");
        input("price", "736.1250");
        tap("primary");
        expect(REVIEW);
        scenario.onActivity(a -> assertNotNull(find(a, "可能已记过。相似单号 " +
                string(purchase.recent(0), "id") + "。请核对原单，确实是另一笔再确认。")));
        tap("返回修改");
        expect(FORM);
        scenario.onActivity(a -> assertEquals("10.125", app(a).page().draft.get("w")));
        back();
        dialogTap("放弃这笔");
        expect(CHOOSE);
        back();
        expect(HOME);
        assertEquals(1, read(b).entries);

        Draft pay = Draft.forRow(purchase, Draft.Kind.PAYMENT, purchase.recent(0), -1);
        pay.set("amount", "5000.01");
        pay.set("method", "现金");
        liveRevision(save(b, pay));
        scenario.onActivity(a -> {
            assertEquals(1, app(a).book.entries);
            assertEquals(245326, app(a).book.summary.optLong("dueOut"));
            assertEquals(12125, app(a).book.net);
        });

        tap("记一笔");
        tap("转存（换地方）");
        choose("a", "甲料行");
        choose("b", "本店库存");
        input("w", "3.005");
        reviewed();
        Book moved = read(b);
        assertEquals(2, moved.entries);
        assertEquals(5005, moved.balance(0));
        assertEquals(7120, moved.balance(1));
        assertEquals(12125, moved.net);
        tap("回到首页");
        for (int slot = 0; slot < 2; slot++) {
            JSONObject found = new Api.Call().post(b, "/api/search",
                    obj("revision", moved.revision, "card", slot, "t", 1));
            assertEquals(1, found.optJSONArray("rows").length());
            assertEquals(string(moved.recent(1), "id"), string(found.optJSONArray("rows").optJSONObject(0), "id"));
        }

        Draft sale = Draft.create(moved, 5, 0);
        sale.set("party", 1);
        sale.set("price", "799");
        sale.set("w", "1.005");
        liveRevision(save(b, sale));
        scenario.onActivity(a -> {
            assertEquals(80300, app(a).book.summary.optLong("dueIn"));
            assertEquals(245326, app(a).book.summary.optLong("dueOut"));
        });
        tap("销售 · " + today());
        expect(DETAIL);
        tap("登记收款");
        choose("method", "现金");
        input("amount", "500");
        reviewed();
        tap("查看原单");
        tap("登记收款");
        choose("method", "现金");
        input("amount", "303.01");
        tap("primary");
        await("excess receipt rejected", a -> app(a).page().message.contains("超过剩余金额"));
        Book received = read(b);
        closing(received, 3);
        assertEquals(1, received.recent(0).optJSONArray("pays").length());
        assertEquals(1, received.recent(2).optJSONArray("pays").length());
        back();
        dialogTap("放弃这笔");
        expect(DETAIL);
        back();
        expect(RESULT);
        tap("回到首页");

        Draft sample = Draft.create(received, 6, 0);
        sample.set("w", "0.100");
        sample.set("note", "样品用料");
        save(b, sample);
        Book used = read(b);
        assertEquals(3900, used.balance(0));
        assertEquals(11020, used.net);
        assertThrows(Invalid.class, () -> Draft.forRow(used, Draft.Kind.VOID, used.recent(3), -1).review());
        Draft evidence = Draft.forRow(used, Draft.Kind.ATTACH, used.recent(3), -1);
        byte[] png = synthetic();
        evidence.images.add(Photos.decode(png, 360));
        JSONObject upload = evidence.review().command;
        put(upload, "operationId", Api.operationId());
        liveRevision(new Api.Call().send(origin, b.token, "/api/ledger",
                new Api.Payload(upload, evidence.images, evidence.assetTitle()), null).optInt("revision"));
        tap("自用 · " + today());
        expect(DETAIL);
        tap("查看原图 1");
        expect(PHOTO);
        scenario.onActivity(a -> assertArrayEquals(png, app(a).page().photo.bytes));
        tap("放大");
        back();
        tap("作废这张单");
        input("reason", "模拟误记");
        tap("primary");
        expect(REVIEW);
        tap("返回修改");
        back();
        dialogTap("放弃这笔");
        expect(DETAIL);
        assertEquals(11020, read(b).net);
        tap("作废这张单");
        input("reason", "模拟误记");
        reviewed();
        Book after = read(b);
        closing(after, 4);
        assertEquals(10, after.revision);
        assertEquals("模拟误记", string(after.recent(3), "voided"));
        assertTrue(after.recent(3).optJSONArray("logs").length() >= 3);
        assertEquals(1, after.recent(3).optJSONArray("files").length());
        tap("查看原单");
        tap("查看原图 1");
        expect(PHOTO);
        scenario.onActivity(a -> assertArrayEquals(png, app(a).page().photo.bytes));

        scenario.close();
        scenario = ActivityScenario.launch(MainActivity.class);
        expect(HOME);
        scenario.onActivity(a -> {
            closing(app(a).book, 4);
            assertNull(app(a).page().photo);
            assertNull(app(a).page().draft);
        });
        int version = after.revision;
        for (int i = 0; i < 50; i++) version = changeStock(b, version, 2 + i % 2);
        liveRevision(version);
        scenario.onActivity(a -> {
            closing(app(a).book, 54);
            assertEquals(60, app(a).book.revision);
            assertEquals(4, app(a).book.before);
            assertEquals(50, app(a).book.rows.length());
            assertNull(app(a).book.recent(2));
        });
        tap("流水");
        expect(JOURNAL);
        scrollTo(-1);
        tap("查看更早的流水");
        expect(JOURNAL);
        scenario.onActivity(a -> {
            Journal j = app(a).page().journal;
            assertEquals(4, j.rows.size());
            for (int i = 0; i < 4; i++) assertEquals(3 - i, j.rows.get(i).optInt("i"));
        });
        scrollTo(2);
        tap("销售 · " + today());
        expect(DETAIL);
        int advanced = changeStock(b, version, 2);
        liveRevision(advanced);
        scenario.onActivity(a -> {
            assertEquals(advanced, app(a).page().revision);
            assertEquals(2, app(a).page().row.optInt("i"));
        });
        back();
        expect(JOURNAL);
        scenario.onActivity(a -> {
            assertEquals(4, app(a).page().journal.rows.size());
            assertEquals(advanced, app(a).page().journal.revision);
        });
        scrollTo(0);
        tap("查看较新的流水");
        expect(JOURNAL);
        scenario.onActivity(a -> assertEquals(54, app(a).page().journal.rows.get(0).optInt("i")));
        search(string(after.recent(2), "id"), "", 1);
        search("甲料行", "", 3);
        search("", "待收", 1);
        scenario.onActivity(a -> assertEquals(2, app(a).page().journal.rows.get(0).optInt("i")));
        liveRevision(changeStock(b, advanced, 3));
        await("same filter after update", a -> {
            Journal journal = app(a).page().journal;
            return journal.revision == app(a).book.revision && journal.rows.size() == 1
                    && "dueIn".equals(journal.filters.get("status"));
        });
        closing(read(owner), 56);
        new Api.Call().post(b, "/api/logout", obj());
        new Api.Call().post(owner, "/api/logout", obj());
    }

    /** Same sale, independent sessions. Confirming a stale review cannot overwrite a collection or a void. */
    @Test public void saleConflict() throws Exception {
        Api.Session other = signIn("Windows");
        Book blank = ensureCard(other);
        assertTrue(blank.entries == 0 && blank.cards.size() == 1);
        Draft party = Draft.card(blank, Draft.Kind.NEW_PARTY, -1);
        party.set("name", "春芽料行");
        save(other, party);
        login();
        tap("记一笔");
        tap("采购（买入）");
        choose("party", "春芽料行");
        input("w", "2");
        tap("直送采购，卖方直接交给收料方");
        reviewed();
        scenario.onActivity(a -> {
            Book book = app(a).book;
            assertEquals(1, book.entries);
            assertTrue(book.recent(0).optBoolean("direct"));
            assertTrue(book.recent(0).isNull("total"));
            assertEquals(2000, book.balance(0));
            assertEquals(0, book.balance(1));
            assertEquals(1, book.summary.optInt("unpriced"));
            assertEquals(0, book.summary.optLong("dueOut"));
        });
        tap("回到首页");
        tap("未定价采购 1 笔");
        expect(JOURNAL);
        scenario.onActivity(a -> {
            assertEquals("unpriced", app(a).page().journal.filters.get("status"));
            assertEquals(1, app(a).page().journal.rows.size());
        });
        tap("记一笔");
        tap("销售（卖出）");
        choose("party", "春芽料行");
        input("w", "0.250");
        input("price", "56");
        reviewed();
        tap("登记收款");
        expect(FORM);
        tap("填入剩余 14.00 元");
        choose("method", "微信");
        Book sale = read(other);
        Draft received = Draft.forRow(sale, Draft.Kind.PAYMENT, sale.recent(1), -1);
        received.set("method", "现金");
        received.set("amount", "3.00");
        liveRevision(save(other, received));
        tap("primary");
        expect(REBASE);
        scenario.onActivity(a -> {
            Page current = app(a).page();
            String changes = current.draft.changes(app(a).book, current.row).toString();
            assertTrue(changes.contains("14.00") && changes.contains("11.00"));
            assertTrue(changes.contains("清空"));
        });
        tap("按最新账本继续填写");
        expect(FORM);
        scenario.onActivity(a -> {
            Draft current = app(a).page().draft;
            assertEquals("", current.get("amount"));
            assertEquals("微信", current.get("method"));
            assertEquals(1100, current.remaining());
        });
        input("amount", "14.00");
        tap("primary");
        await("stale amount refused", a -> app(a).page().message.contains("超过剩余金额"));
        input("amount", "11.00");
        tap("primary");
        expect(REVIEW);
        Book current = read(other);
        Draft cancelled = Draft.forRow(current, Draft.Kind.VOID, current.recent(1), -1);
        cancelled.set("reason", "重复演示销售");
        int version = save(other, cancelled);
        liveRevision(version);
        tap("primary");
        expect(REBASE);
        scenario.onActivity(a -> {
            assertNotNull(find(a, "原单已经作废，无法继续修改。"));
            assertNull(find(a, "按最新账本继续填写"));
        });
        Book end = read(other);
        assertEquals(version, end.revision);
        assertEquals(2000, end.net);
        assertEquals(1, end.recent(1).optJSONArray("pays").length());
        assertEquals(0, end.summary.optLong("dueIn"));
        assertEquals(1, end.summary.optLong("unpriced"));
        new Api.Call().post(other, "/api/logout", obj());
    }

    private void visibleRecord(int expected) {
        await("same visible record", a -> {
            Journal j = app(a).page().journal;
            androidx.recyclerview.widget.RecyclerView list = feed(a.findViewById(android.R.id.content));
            if (list == null || j == null || app(a).busy()) return false;
            int index = ((androidx.recyclerview.widget.LinearLayoutManager) list.getLayoutManager())
                    .findFirstVisibleItemPosition();
            return index > 0 && index <= j.rows.size() && j.rows.get(index - 1).optInt("i") == expected;
        });
    }

    /** Follow a stable ledger sequence across an insert, a second page and a remote void. */
    @Test public void readingPosition() throws Exception {
        Api.Session other = signIn("Windows");
        Book blank = ensureCard(other);
        assertTrue(blank.cards.size() == 1 && blank.hasCard());
        int version = blank.revision;
        for (int i = blank.entries; i < 81; i++) version = changeStock(other, version, 2);
        login();
        liveRevision(version);
        tap("流水");
        expect(JOURNAL);
        scrollTo(7);
        int count = read(other).entries;
        visibleRecord(count - 7);
        liveRevision(changeStock(other, version, 2));
        visibleRecord(count - 7);
        scrollTo(-1);
        tap("查看更早的流水");
        expect(JOURNAL);
        scrollTo(7);
        int seq = count + 1 - Journal.LIMIT - 7;
        visibleRecord(seq);
        tap("存入 · " + today());
        expect(DETAIL);
        scenario.onActivity(a -> assertEquals(seq, app(a).page().row.optInt("i")));
        Book current = read(other);
        JSONObject original = LedgerModel.row(new Api.Call(), other, current, seq);
        Draft cancel = Draft.forRow(current, Draft.Kind.VOID, original, -1);
        cancel.set("reason", "演示核对翻页");
        int revised = save(other, cancel);
        liveRevision(revised);
        scenario.onActivity(a -> {
            assertEquals(revised, app(a).page().revision);
            assertEquals("演示核对翻页", string(app(a).page().row, "voided"));
        });
        back();
        expect(JOURNAL);
        visibleRecord(seq);
        tap("已作废 · 存入 · " + today());
        expect(DETAIL);
        back();
        expect(JOURNAL);
        search(string(original, "id"), "已作废", 1);
        scenario.onActivity(a -> assertEquals(seq, app(a).page().journal.rows.get(0).optInt("i")));
        tap("清除筛选");
        expect(JOURNAL);
        scenario.onActivity(a -> {
            Journal journal = app(a).page().journal;
            assertEquals(Journal.LIMIT, journal.rows.size());
            assertEquals(count, journal.rows.get(0).optInt("i"));
            assertFalse(journal.filtered());
        });
        new Api.Call().post(other, "/api/logout", obj());
    }

    /** A transfer keeps manual input, but must recheck an automatically filled source balance. */
    @Test public void transferConflict() throws Exception {
        Api.Session other = signIn("Windows");
        assertEquals(0, read(other).revision);
        String[] names = {"青竹库", "云杉库", "银杏库"};
        for (int i = 0; i < names.length; i++) {
            Draft card = Draft.card(read(other), Draft.Kind.NEW_CARD, -1);
            card.set("name", names[i]);
            if (i > 0) card.set("profile", "公司");
            card.set("opening", i == 0 ? "5" : i == 1 ? "1" : "0");
            save(other, card);
        }
        login();
        tap("记一笔");
        tap("转存（换地方）");
        choose("a", names[0]);
        choose("b", names[1]);
        tap("填入当前结存 5.000 克");
        tap("交换转出卡和转入卡");
        scenario.onActivity(a -> {
            Draft current = app(a).page().draft;
            assertEquals(1, current.id("a"));
            assertEquals(0, current.id("b"));
            assertEquals("", current.get("w"));
            assertTrue(app(a).page().message.contains("已清空"));
        });
        tap("交换转出卡和转入卡");
        tap("填入当前结存 5.000 克");
        input("note", "保留转存草稿");
        scenario.onActivity(a -> {
            EditText field = (EditText) find(a, "field:note");
            field.requestFocus();
            field.setSelection(1, 4);
        });
        scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED);
        Draft withdrawal = Draft.create(read(other), 3, 0);
        withdrawal.set("w", "1");
        int version = save(other, withdrawal);
        scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED);
        liveRevision(version);
        scenario.onActivity(a -> {
            Draft current = app(a).page().draft;
            assertEquals(0, current.id("a"));
            assertEquals(1, current.id("b"));
            assertEquals("5.000", current.get("w"));
            assertEquals("保留转存草稿", current.get("note"));
            EditText note = (EditText) find(a, "field:note");
            assertTrue(note.hasFocus());
            assertEquals(1, note.getSelectionStart());
            assertEquals(4, note.getSelectionEnd());
            a.hideKeyboard();
        });
        tap("查看变化");
        expect(REBASE);
        scenario.onActivity(a -> {
            String changes = app(a).page().draft.changes(app(a).book, null).toString();
            assertTrue(changes.contains("5.000 克") && changes.contains("4.000 克") && changes.contains("清空"));
        });
        tap("按最新账本继续填写");
        expect(FORM);
        scenario.onActivity(a -> assertEquals("", app(a).page().draft.get("w")));
        input("w", "3.500");
        Draft archived = Draft.card(read(other), Draft.Kind.EDIT, 1);
        archived.set("inactive", true);
        liveRevision(save(other, archived));
        rebaseCurrentDraft();
        tap("primary");
        await("closed destination refused", a -> app(a).page().warning && app(a).page().message.contains("可用的存料卡"));
        scenario.onActivity(a -> assertEquals("3.500", app(a).page().draft.get("w")));
        choose("b", names[2]);
        reviewed();
        Book result = read(other);
        assertEquals(2, result.entries);
        assertEquals(500, result.balance(0));
        assertEquals(1000, result.balance(1));
        assertEquals(3500, result.balance(2));
        assertEquals(5000, result.net);
        assertEquals(1, result.recent(1).optInt("t"));
        assertEquals("保留转存草稿", string(result.recent(1), "note"));
        new Api.Call().post(other, "/api/logout", obj());
    }
}
