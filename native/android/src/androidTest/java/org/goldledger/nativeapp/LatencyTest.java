package org.goldledger.nativeapp;

import android.graphics.Rect;
import android.os.SystemClock;
import android.view.View;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;

import org.junit.Test;
import org.junit.runner.RunWith;

import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.*;
import static org.goldledger.nativeapp.Page.Route.*;
import static org.goldledger.nativeapp.Values.*;

@RunWith(AndroidJUnit4.class)
@SdkSuppress(minSdkVersion = 29)
public final class LatencyTest extends DeviceHarness {
    @Test public void startup() throws Exception {
        Api.Session manager = signIn("Windows");
        ensureCard(manager);
        login();
        scenario.onActivity(a -> assertNotNull(find(a, "记一笔")));
    }

    private Rect enabledConfirm() {
        AtomicReference<Rect> box = new AtomicReference<>();
        await("confirmation visible", a -> {
            View confirm = find(a, "primary");
            if (confirm == null || !confirm.isEnabled() || confirm.getHeight() == 0) return false;
            confirm.requestRectangleOnScreen(new Rect(0, 0, confirm.getWidth(), confirm.getHeight()), true);
            Rect rect = new Rect();
            if (!confirm.getGlobalVisibleRect(rect) || rect.height() < 36) return false;
            box.set(rect);
            return true;
        });
        instrumentation.waitForIdleSync();
        return box.get();
    }

    /** Optional local measurements. The synthetic second session starts the upper-bound timer before POST. */
    @Test public void performance() throws Exception {
        measure(false);
    }

    @Test public void volumePerformance() throws Exception {
        assertTrue(!secondUser.isEmpty() && !secondSecret.isEmpty() && !secondUser.equals(user));
        measure(true);
    }

    private void measure(boolean volume) throws Exception {
        Api.Session second = volume ? signIn("Windows", secondUser, secondSecret) : signIn("Windows");
        Measurements stats = new Measurements();
        int failures = 1;
        try {
            Book initial = volume ? read(second) : ensureCard(second);
            stats.startWith(initial);
            assertTrue(initial.active(0) && initial.stock(0));
            if (volume) {
                assertEquals("editor", initial.role);
                assertTrue(initial.cards.size() == 12 && initial.entries >= 1000);
                assertEquals("库存", initial.name(0));
            } else assertTrue(initial.cards.size() == 1 && initial.entries == 0);
            login();
            scenario.onActivity(a -> {
                assertTrue(app(a).book.owner);
                assertEquals(initial.revision, app(a).book.revision);
                assertEquals(initial.net, app(a).book.net);
            });
            // Prime the normal form, connection, receipt and account display before timing.
            String stock = initial.name(0);
            newDeposit("0.001", stock);
            reviewed();
            tap("回到首页");
            expect(HOME);
            int revision = read(second).revision;
            long measured = Measurements.now();
            for (int i = 0; i < 40; i++) {
                boolean editing = i % 2 == 1;
                if (editing) newDeposit("0.002", stock);
                long ping = Measurements.now();
                int previous = new Api.Call().get(second, "/api/revision").optInt("revision");
                stats.add("revision_rtt", Measurements.now() - ping);
                assertEquals(revision, previous);
                int action = previous + 1;
                Measurements.Draw sync = new Measurements.Draw(scenario, a -> {
                    LedgerModel model = app(a);
                    if (model.book == null || model.book.revision != action || model.offline || model.behind()) return false;
                    if (editing) return model.page().route == FORM && find(a, "其他人刚记了账。这笔可以继续，结存以保存结果为准。") != null;
                    return model.page().route == HOME && find(a, grams(model.book.net)) != null;
                });
                long sent = Measurements.now();
                revision = changeStock(second, previous, 2);
                long posted = Measurements.now();
                stats.add("remote_round_trip", posted - sent);
                stats.add(editing ? "sync_edit" : "sync_home", sync.elapsed(sent));
                if (editing) {
                    scenario.onActivity(a -> assertNull(find(a, "查看变化")));
                    scenario.onActivity(a -> assertEquals("0.002", app(a).page().draft.get("w")));
                } else newDeposit("0.002", stock);
                tap("primary");
                expect(REVIEW);
                Rect target = enabledConfirm();
                int committed = revision + 1;
                Measurements.Draw feedback = new Measurements.Draw(scenario, a -> {
                    View button = find(a, "primary");
                    return app(a).busy() || app(a).page().route == RESULT || button != null && button.isPressed();
                });
                Measurements.Draw confirmed = new Measurements.Draw(scenario, a ->
                        app(a).page().route == RESULT && app(a).page().revision == committed);
                Measurements.Draw totals = new Measurements.Draw(scenario, a ->
                        app(a).page().route == RESULT && !app(a).behind() && app(a).book.revision == committed);
                long tap = Measurements.now();
                touch(target);
                stats.add("save_feedback", feedback.elapsed(tap));
                stats.add("save_receipt", confirmed.elapsed(tap));
                stats.add("save_totals", totals.elapsed(tap));
                revision = committed;
                tap("回到首页");
                expect(HOME);
            }
            stats.add("all_writes", Measurements.now() - measured);
            Book complete = read(second);
            assertEquals(initial.entries + 81, complete.entries);
            assertEquals(initial.revision + 81, complete.revision);
            assertEquals(initial.net + 121, complete.net);
            assertEquals(initial.balance(0) + 121, complete.balance(0));
            for (int i = 1; i < initial.names.length(); i++) assertEquals(initial.balance(i), complete.balance(i));
            for (int i = 0; i < (volume ? 20 : 12); i++) {
                scenario.close();
                long launch = Measurements.now();
                scenario = ActivityScenario.launch(MainActivity.class);
                Measurements.Draw home = new Measurements.Draw(scenario, a -> {
                    LedgerModel model = app(a);
                    return model.page().route == HOME && model.book.revision == complete.revision &&
                            find(a, grams(complete.net)) != null && find(a, "记一笔") != null && !model.busy();
                });
                stats.add("warm_home", home.elapsed(launch));
            }
            measureScrolling(stats);
            if (volume) measureSearch(stats, complete);
            failures = 0;
        } finally {
            stats.finish(instrumentation.getTargetContext(), failures);
            new Api.Call().post(second, "/api/logout", obj());
        }
    }

    private void measureSearch(Measurements stats, Book current) throws Exception {
        for (int i = 0; i < 20; i++) {
            boolean absent = i % 2 == 1;
            scrollTo(0);
            tap("查单号、名称或日期");
            expect(FILTER);
            input("q", absent ? "未匹配样本" : "特定样本");
            Rect target = enabledConfirm();
            Measurements.Draw draw = new Measurements.Draw(scenario, a -> {
                LedgerModel model = app(a);
                if (model.page().route != JOURNAL || model.busy()) return false;
                Journal result = model.page().journal;
                if (result.revision != current.revision || !result.filtered()) return false;
                return absent ? result.rows.isEmpty() : result.rows.size() == 1 && result.rows.get(0).optInt("i") == 11;
            });
            long tap = Measurements.now();
            touch(target);
            stats.add(absent ? "search_absent" : "search_old", draw.elapsed(tap));
            if (i == 0) {
                AtomicReference<String> label = new AtomicReference<>();
                scenario.onActivity(a -> {
                    org.json.JSONObject item = app(a).page().journal.rows.get(0);
                    label.set(Book.title(item) + " · " + string(item, "d"));
                });
                tap(label.get());
                expect(DETAIL);
                scenario.onActivity(a -> assertEquals(11, app(a).page().row.optInt("i")));
                back();
                expect(JOURNAL);
            }
        }
        tap("清除筛选");
        expect(JOURNAL);
        scenario.onActivity(a -> assertFalse(app(a).page().journal.filtered()));
    }

    private void measureScrolling(Measurements stats) {
        tap("流水");
        expect(JOURNAL);
        scrollTo(0);
        scenario.onActivity(stats::begin);
        for (int i = 0; i < 4; i++) {
            int direction = i % 2 == 0 ? 1 : -1;
            scenario.onActivity(a -> {
                androidx.recyclerview.widget.RecyclerView list = feed(a.findViewById(android.R.id.content));
                assertNotNull(list);
                stats.gestureStart();
                list.smoothScrollBy(0, 2700 * direction, null, 1400);
            });
            SystemClock.sleep(1550);
        }
        scenario.onActivity(stats::end);
    }

    @Test public void scrolling() throws Exception {
        Api.Session second = signIn("Windows");
        Measurements stats = new Measurements();
        int failures = 1;
        try {
            Book initial = ensureCard(second);
            stats.startWith(initial);
            assertTrue(initial.cards.size() == 1 && initial.hasCard());
            int version = initial.revision;
            for (int i = initial.entries; i < 81; i++) version = changeStock(second, version, 2);
            login();
            liveRevision(version);
            measureScrolling(stats);
            failures = 0;
        } finally {
            stats.finish(instrumentation.getTargetContext(), failures);
            new Api.Call().post(second, "/api/logout", obj());
        }
    }
}
