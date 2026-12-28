package org.goldledger.nativeapp;

import android.graphics.Rect;
import android.view.KeyEvent;
import android.view.inspector.WindowInspector;
import android.widget.EditText;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import android.view.View;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;

import org.junit.Test;
import org.junit.runner.RunWith;

import static org.junit.Assert.*;
import static org.goldledger.nativeapp.Page.Route.*;
import static org.goldledger.nativeapp.Values.*;

@RunWith(AndroidJUnit4.class)
@SdkSuppress(minSdkVersion = 29)
public final class WindowTest extends DeviceHarness {
    private void selectNumber(String unit, int number, int first) {
        await("picker field " + unit, a -> {
            for (View root : WindowInspector.getGlobalWindowViews()) {
                if (!root.hasWindowFocus() || root == a.getWindow().getDecorView()) continue;
                View item = locate(root, "picker:" + unit);
                if (!(item instanceof android.widget.Spinner) || !item.isLaidOut()) continue;
                ((android.widget.Spinner) item).setSelection(number - first);
                return true;
            }
            return false;
        });
        instrumentation.waitForIdleSync();
    }

    private void filterChoices(String text) {
        await("visible search", a -> {
            for (View root : WindowInspector.getGlobalWindowViews()) {
                if (!root.hasWindowFocus() || root == a.getWindow().getDecorView()) continue;
                View item = locate(root, "choice-search");
                if (!(item instanceof android.widget.EditText) || !item.isLaidOut()
                        || !item.getGlobalVisibleRect(new android.graphics.Rect())) continue;
                ((android.widget.EditText) item).setText(text);
                return true;
            }
            return false;
        });
        instrumentation.waitForIdleSync();
    }

    @Test public void findParty() throws Exception {
        Api.Session other = signIn("Windows");
        Book before = ensureCard(other);
        for (int i = 1; i <= 9; ++i) {
            Draft party = Draft.card(before, Draft.Kind.NEW_PARTY, -1);
            party.set("name", "青藤材料" + i);
            save(other, party);
            before = read(other);
        }
        int revision = before.revision;
        login();
        tap("记一笔");
        tap("采购（买入）");
        expect(FORM);
        input("w", "5.010");
        tap("field:party");
        filterChoices("未找到");
        filterChoices("材料9");
        dialogTap("青藤材料9");
        await("filtered party", a -> {
            Draft draft = app(a).page().draft;
            int id = draft.id("party");
            return a.hasWindowFocus() && id >= 0 && draft.base.name(id).equals("青藤材料9");
        });
        tap("field:party");
        filterChoices("材料2");
        dialogTap("取消");
        await("cancelled change", a -> a.hasWindowFocus());
        scenario.onActivity(a -> {
            Draft draft = app(a).page().draft;
            assertEquals("青藤材料9", draft.base.name(draft.id("party")));
            assertEquals("5.010", draft.get("w"));
            assertEquals(revision, app(a).book.revision);
        });
        assertEquals(revision, read(other).revision);
    }

    @Test public void fontChoice() throws Exception {
        float system = instrumentation.getTargetContext().getResources().getConfiguration().fontScale;
        input("code", "0012345678");
        tap("文字大小");
        dialogTap("取消");
        await("size menu dismissed", a -> a.hasWindowFocus() && a.readingSize == 0);
        tap("文字大小");
        dialogTap("大字 · 150%");
        await("login enlarged", a -> a.readingSize == 150 && a.hasWindowFocus() &&
                a.getResources().getConfiguration().fontScale >= Math.max(system, 1.5f));
        expect(LOGIN);
        scenario.onActivity(a -> {
            assertEquals("0012345678", ((EditText)find(a, "field:code")).getText().toString());
            assertNull(app(a).session);
        });
        masked("code");
        scenario.close();
        scenario = androidx.test.core.app.ActivityScenario.launch(MainActivity.class);
        expect(LOGIN);
        scenario.onActivity(a -> {
            assertEquals(150, a.readingSize);
            assertEquals("", ((EditText)find(a, "field:code")).getText().toString());
        });
        login();
        tap("我的");
        expect(ME);
        tap("文字大小");
        dialogTap("跟随系统");
        await("system size restored", a -> a.readingSize == 0 && !app(a).covered() &&
                a.hasWindowFocus() && a.getResources().getConfiguration().fontScale == system);
        expect(ME);
        scenario.onActivity(a -> assertEquals(0, app(a).book.entries));
    }

    private boolean typing(MainActivity activity, String key) {
        EditText field = (EditText) find(activity, "field:" + key);
        if (field == null || !field.hasFocus() || field.getLayout() == null) return false;
        WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(field);
        if (insets == null || !insets.isVisible(WindowInsetsCompat.Type.ime())) return false;
        int line = field.getLayout().getLineForOffset(field.getSelectionEnd());
        int top = field.getTotalPaddingTop() - field.getScrollY();
        Rect bounds = new Rect();
        return field.getLocalVisibleRect(bounds)
                && top + field.getLayout().getLineTop(line) >= bounds.top
                && top + field.getLayout().getLineBottom(line) <= bounds.bottom;
    }

    @Test public void softKeyboard() throws Exception {
        Api.Session other = signIn("Windows");
        Book before = ensureCard(other);
        login();
        newDeposit("");
        tap("field:w");
        await("numeric editor above software keyboard", a -> typing(a, "w"));
        instrumentation.sendStringSync("5.010");
        await("entered decimal weight", a -> app(a).page().draft.get("w").equals("5.010"));
        scenario.onActivity(a -> ((EditText)find(a, "field:w")).setSelection(2, 4));
        Draft remote = Draft.create(before, 2, before.cards.get(0));
        remote.set("w", "0.043");
        liveRevision(save(other, remote));
        await("editing line visible after peer refresh", a -> typing(a, "w"));
        scenario.onActivity(a -> {
            EditText field = (EditText)find(a, "field:w");
            assertEquals("5.010", field.getText().toString());
            assertEquals(2, field.getSelectionStart());
            assertEquals(4, field.getSelectionEnd());
        });
        instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK);
        await("back closes only the keyboard", a -> {
            WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(a.getWindow().getDecorView());
            return insets != null && !insets.isVisible(WindowInsetsCompat.Type.ime())
                    && app(a).page().route == FORM && a.hasWindowFocus();
        });
        tap("field:note");
        await("note above software keyboard", a -> typing(a, "note"));
        instrumentation.sendStringSync("test");
        await("note retained", a -> app(a).page().draft.get("note").equals("test"));
        instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK);
        expect(FORM);
        scenario.onActivity(a -> assertEquals("5.010", app(a).page().draft.get("w")));
        assertEquals(before.entries + 1, read(other).entries);
    }

    @Test public void largeControls() throws Exception {
        Api.Session other = signIn("Android");
        Book before = ensureCard(other);
        if (before.parties.isEmpty()) {
            Draft party = Draft.card(before, Draft.Kind.NEW_PARTY, -1);
            party.set("name", "山榆");
            save(other, party);
            before = read(other);
        }
        Draft purchase = Draft.create(before, 0, before.cards.get(0));
        purchase.set("party", before.parties.get(0));
        purchase.set("w", "0.123");
        purchase.set("price", "10.0001");
        save(other, purchase);
        int count = before.entries + 1;
        login();
        scenario.onActivity(a -> assertTrue(a.getResources().getConfiguration().fontScale >= 1.4f));
        newDeposit("0.001");
        tap("field:d");
        selectNumber("年", 2024, 2000);
        selectNumber("月", 2, 1);
        selectNumber("日", 31, 1);
        dialogTap("确定");
        await("invalid day", a -> {
            for (View root : WindowInspector.getGlobalWindowViews()) {
                if (locate(root, "这个月没有这一天，请重新选择") != null) return true;
            }
            return false;
        });
        dialogTap("取消");
        await("date unchanged", a -> a.hasWindowFocus() && app(a).page().draft.get("d").equals(today().toString()));
        tap("field:d");
        selectNumber("年", 2024, 2000);
        selectNumber("月", 2, 1);
        selectNumber("日", 29, 1);
        dialogTap("确定");
        await("selected leap day", a -> a.hasWindowFocus() && app(a).page().draft.get("d").equals("2024-02-29"));
        tap("field:d");
        selectNumber("日", 14, 1);
        scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED);
        scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED);
        await("paused dialog ignored", a -> a.hasWindowFocus() && app(a).page().draft.get("d").equals("2024-02-29"));
        back();
        dialogTap("放弃这笔");
        expect(CHOOSE);
        back();
        expect(HOME);
        tap("采购 · " + today());
        expect(DETAIL);
        tap("登记付款");
        expect(FORM);
        tap("field:time");
        selectNumber("时", 9, 0);
        selectNumber("分", 7, 0);
        dialogTap("确定");
        await("time selected", a -> a.hasWindowFocus() && app(a).page().draft.get("time").equals("09:07"));
        scenario.recreate();
        scenario.onActivity(a -> assertEquals("09:07", app(a).page().draft.get("time")));
        assertEquals(count, read(other).entries);
        new Api.Call().post(other, "/api/logout", obj());
    }

    private static String fullName(String piece) {
        StringBuilder name = new StringBuilder();
        while (name.length() < 48) name.append(piece);
        return name.substring(0, 48);
    }

    /** Inspect real TextView layouts. Never include account or screen text in failure data. */
    static void completeText(View node, Page.Route page) {
        if (node.getVisibility() != View.VISIBLE || node.getAlpha() == 0 || !node.isLaidOut()) return;
        if (node instanceof android.widget.TextView && !(node instanceof android.widget.EditText)) {
            android.widget.TextView label = (android.widget.TextView) node;
            android.text.Layout layout = label.getLayout();
            if (layout != null && label.length() > 0 && node.getHeight() > 0 && node.getWidth() > 0) {
                String category = page + " " + node.getClass().getSimpleName() + " chars=" + label.length();
                assertTrue("Vertical clip " + category, layout.getHeight() <= node.getHeight() + 2);
                if (label.getText().toString().matches("-?[0-9]+(?:\\.[0-9]+)? (克|元)"))
                    assertEquals("Split quantity " + category, 1, layout.getLineCount());
                for (int i = 0; i < layout.getLineCount(); i++)
                    assertEquals("Ellipsis " + category, 0, layout.getEllipsisCount(i));
            }
        }
        if (node instanceof android.view.ViewGroup) {
            android.view.ViewGroup group = (android.view.ViewGroup) node;
            for (int i = 0; i < group.getChildCount(); i++) completeText(group.getChildAt(i), page);
        }
    }

    private void legible() {
        instrumentation.waitForIdleSync();
        await("content ready", a -> a.hasWindowFocus() && !app(a).busy() && !app(a).behind());
        scenario.onActivity(a -> {
            View root = a.findViewById(android.R.id.content);
            completeText(root, app(a).page().route);
            View primary = find(a, "primary");
            if (primary != null) assertTrue(primary.getHeight() >= 48 * a.getResources().getDisplayMetrics().density);
        });
    }

    /** Run once for each display size and font setting, using a separate blank fixture. */
    @Test public void readingScale() throws Exception {
        String card = fullName("青竹库存");
        String seller = fullName("杉木往来");
        Api.Session other = signIn("Windows");
        assertEquals(0, read(other).revision);
        login();
        legible();
        tap("添加第一张存料卡");
        expect(FORM);
        input("name", card + "库");
        tap("primary");
        await("long name warning", a -> app(a).page().warning);
        legible();
        scenario.onActivity(a -> assertEquals("name", app(a).page().errorField));
        input("name", card);
        input("opening", "-99999999.000");
        scenario.onActivity(a -> {
            Page form = app(a).page();
            assertTrue(form.message.isEmpty() && !form.warning);
            assertEquals(card, form.draft.get("name"));
            assertEquals("-99999999.000", form.draft.get("opening"));
        });
        tap("primary");
        expect(REVIEW);
        legible();
        tap("primary");
        await("long card accepted", a -> app(a).page().route == RESULT && !app(a).behind());
        tap("回到首页");
        expect(HOME);
        legible();
        scenario.onActivity(a -> {
            assertNotNull(find(a, "我方欠料"));
            View amount = find(a, grams(-MAX_WEIGHT));
            assertNotNull(amount);
            assertTrue(amount.getContentDescription().toString().contains("我方欠料 " + grams(MAX_WEIGHT)));
            assertEquals(-MAX_WEIGHT, app(a).book.net);
        });
        Draft party = Draft.card(read(other), Draft.Kind.NEW_PARTY, -1);
        party.set("name", seller);
        liveRevision(save(other, party));
        tap("记一笔");
        legible();
        tap("采购（买入）");
        choose("party", seller);
        input("w", "0.0001");
        tap("primary");
        await("precision warning", a -> app(a).page().message.contains("3 位小数"));
        legible();
        input("w", "2.000");
        scenario.onActivity(a -> assertFalse(app(a).page().warning));
        tap("按单据手填总额");
        input("total", "999999999.00");
        input("w", "3.125");
        tap("直送采购，卖方直接交给收料方");
        legible();
        tap("primary");
        expect(REVIEW);
        legible();
        scenario.onActivity(a -> {
            assertEquals(MAX_MONEY, app(a).page().review.command.optLong("total"));
            assertEquals(3125, app(a).page().review.command.optLong("w"));
            assertTrue(app(a).page().review.command.optBoolean("direct"));
        });
        tap("primary");
        await("large manual total", a -> app(a).page().route == RESULT && !app(a).behind());
        legible();
        tap("查看原单");
        expect(DETAIL);
        legible();
        back();
        tap("回到首页");
        expect(HOME);
        legible();
        scenario.onActivity(a -> {
            Book book = app(a).book;
            assertEquals(1, book.entries);
            assertEquals(-MAX_WEIGHT + 3125, book.net);
            assertEquals(MAX_MONEY, book.summary.optLong("dueOut"));
            assertNotNull(find(a, yuan(MAX_MONEY)));
            assertTrue(book.recent(0).optBoolean("direct"));
        });
        new Api.Call().post(other, "/api/logout", obj());
    }
}
