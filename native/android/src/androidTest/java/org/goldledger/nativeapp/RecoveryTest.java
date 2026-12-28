package org.goldledger.nativeapp;

import android.os.SystemClock;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;

import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.File;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.Assert.*;
import static org.goldledger.nativeapp.Page.Route.*;
import static org.goldledger.nativeapp.Values.*;

@RunWith(AndroidJUnit4.class)
@SdkSuppress(minSdkVersion = 29)
public final class RecoveryTest extends DeviceHarness {
    private JSONObject fault(String mode) throws Exception {
        assertTrue(relay);
        return new Api.Call().send(origin, null, "/api/android-fault", new Api.Payload(obj("mode", mode)), null);
    }

    private void unknown() {
        await("pending receipt", a -> {
            LedgerModel model = app(a);
            return !model.busy() && model.pending() && model.page().route == PENDING && model.submissions.notFound;
        });
    }

    @Test public void uncertain() throws Exception {
        assertTrue(relay);
        Api.Session other = signIn("Windows");
        Book before = ensureCard(other);
        login();

        newDeposit("0.007");
        int count = fault("lost-reply").optInt("ledgerRequests");
        doubleConfirm();
        await("result by receipt", a -> app(a).page().route == RESULT && !app(a).behind());
        assertEquals(count + 1, fault("normal").optInt("ledgerRequests"));
        assertEquals(before.entries + 1, read(other).entries);
        tap("回到首页");

        newDeposit("0.008");
        count = fault("after-commit").optInt("ledgerRequests");
        doubleConfirm();
        unknown();
        tap("核对并停止这次保存");
        dialogTap("核对并停止");
        await("already committed", a -> app(a).page().route == RESULT && !app(a).behind());
        assertEquals(count + 1, fault("normal").optInt("ledgerRequests"));
        assertEquals(before.entries + 2, read(other).entries);
        tap("回到首页");

        newDeposit("0.009");
        count = fault("absent").optInt("ledgerRequests");
        doubleConfirm();
        unknown();
        AtomicReference<String> operation = new AtomicReference<>();
        scenario.onActivity(a -> operation.set(app(a).session.operation));
        for (int status : new int[]{400, 403, 409, 413, 422, 429}) {
            fault("retry-" + status);
            tap("原样重试本次保存");
            dialogTap("原样重试");
            unknown();
            scenario.onActivity(a -> {
                assertTrue(operation.get().equals(app(a).session.operation));
                assertEquals(before.revision + 2, app(a).session.previous);
                assertTrue(app(a).submissions.mayRetry());
                assertFalse(app(a).mayWrite());
            });
        }
        tap("原样重试本次保存");
        dialogTap("原样重试");
        await("explicit retry", a -> app(a).page().route == RESULT && !app(a).behind());
        assertEquals(count + 8, fault("normal").optInt("ledgerRequests"));
        assertEquals(before.entries + 3, read(other).entries);
        assertEquals(before.revision + 3,
                new Api.Call().get(other, "/api/operations/" + operation.get()).optInt("revision"));
        tap("回到首页");

        newDeposit("0.100");
        count = fault("in-flight").optInt("ledgerRequests");
        doubleConfirm();
        unknown();
        scenario.onActivity(a -> operation.set(app(a).session.operation));
        scenario.close();
        scenario = ActivityScenario.launch(MainActivity.class);
        unknown();
        scenario.onActivity(a -> {
            assertTrue(operation.get().equals(app(a).session.operation));
            assertNull(find(a, "原样重试本次保存"));
        });
        tap("核对并停止这次保存");
        dialogTap("核对并停止");
        await("cancelled pending operation", a -> !app(a).pending() && app(a).page().route == HOME);
        JSONObject state = fault("normal");
        assertEquals(count + 1, state.optInt("ledgerRequests"));
        assertTrue(state.optBoolean("refusedDelayed"));
        assertEquals(before.entries + 3, read(other).entries);

        newDeposit("0.010");
        fault("summary-unavailable");
        doubleConfirm();
        await("receipt separate from summary", a -> {
            LedgerModel model = app(a);
            return model.page().route == RESULT && !model.pending() && model.offline && model.behind();
        });
        fault("normal");
        tap("重新连接");
        await("summary recovered", a -> !app(a).behind() && !app(a).offline);
        assertEquals(before.entries + 4, read(other).entries);
        assertEquals(before.net + 34, read(other).net);
        tap("回到首页");

        newDeposit("0.011");
        count = fault("damaged").optInt("ledgerRequests");
        doubleConfirm();
        await("damaged receipt stays pending", a -> {
            LedgerModel model = app(a);
            return !model.busy() && model.pending() && model.page().route == PENDING &&
                    !model.submissions.notFound && !model.submissions.mayRetry();
        });
        assertEquals(count + 1, fault("normal").optInt("ledgerRequests"));
        Book afterDamage = read(other);
        assertEquals(before.entries + 5, afterDamage.entries);
        Draft elsewhere = Draft.create(afterDamage, 2, afterDamage.cards.get(0));
        elsewhere.set("w", "0.012");
        int current = save(other, elsewhere);
        liveRevision(current);
        scenario.onActivity(a -> assertTrue(app(a).pending()));
        tap("primary");
        await("original receipt despite later revision", a -> {
            LedgerModel model = app(a);
            return model.page().route == RESULT && !model.pending() && model.book.revision == current &&
                    model.page().revision == current - 1;
        });
        assertEquals(count + 2, fault("normal").optInt("ledgerRequests"));
        tap("回到首页");
        newDeposit("0.013");
        fault("expired");
        doubleConfirm();
        await("expired receipt stays pending", a -> {
            LedgerModel model = app(a);
            return !model.busy() && model.pending() && model.page().route == PENDING &&
                    model.submissions.pendingMessage.contains("查询期限") &&
                    find(a, "原样重试本次保存") == null && find(a, "核对并停止这次保存") == null;
        });
        fault("normal");
        tap("primary");
        await("receipt rechecked", a -> app(a).page().route == RESULT && !app(a).behind());
        assertEquals(before.entries + 7, read(other).entries);
        assertEquals(before.net + 70, read(other).net);
        tap("回到首页");

        newDeposit("0.013");
        count = fault("after-commit").optInt("ledgerRequests");
        doubleConfirm();
        unknown();
        fault("retry-403");
        tap("原样重试本次保存");
        dialogTap("原样重试");
        await("first receipt after refused retry", a ->
                app(a).page().route == RESULT && !app(a).behind() && !app(a).pending());
        assertEquals(count + 2, fault("normal").optInt("ledgerRequests"));
        assertEquals(before.entries + 8, read(other).entries);
        assertEquals(before.net + 83, read(other).net);
        tap("回到首页");

        newDeposit("0.200");
        count = fault("summary-404").optInt("ledgerRequests");
        scenario.onActivity(a -> app(a).refresh(true));
        await("summary 404 blocks writes", a -> app(a).offline);
        tap("primary");
        await("offline input retained", a -> !app(a).manuallyChecking() && app(a).page().route == FORM
                && app(a).page().draft.get("w").equals("0.200"));
        fault("no-receipts");
        scenario.onActivity(a -> app(a).refresh(true));
        await("missing receipt capability", a -> !app(a).offline && !app(a).book.receipts);
        tap("primary");
        await("incompatible service", a -> app(a).page().message.contains("已暂停记账"));
        assertEquals(count, fault("normal").optInt("ledgerRequests"));
        scenario.onActivity(a -> app(a).refresh(true));
        await("ledger service restored", a -> app(a).mayWrite());
        fault("stale-session");
        expect(LOGIN);
        scenario.onActivity(a -> {
            assertNull(app(a).book);
            assertNull(app(a).session);
            assertNull(app(a).page().draft);
            assertFalse(app(a).pending());
        });
        fault("normal");
        assertEquals(before.entries + 8, read(other).entries);
        login();
        newDeposit("0.300");
        fault("different-identity");
        scenario.onActivity(a -> app(a).refresh(true));
        expect(LOGIN);
        scenario.onActivity(a -> {
            assertNull(app(a).book);
            assertNull(app(a).session);
            assertNull(app(a).page().draft);
            assertTrue(app(a).page().message.contains("权限"));
        });
        fault("slow-login");
        tap("用账号密码");
        input("origin", origin);
        input("username", user);
        input("password", secret);
        tap("登录");
        await("slow login in progress", a -> app(a).mode == LedgerModel.Mode.LOGIN);
        long patience = SystemClock.elapsedRealtime() + 6000;
        while (!fault("slow-login").optBoolean("lateReady")) {
            assertTrue(SystemClock.elapsedRealtime() < patience);
            SystemClock.sleep(80);
        }
        back();
        expect(LOGIN);
        patience = SystemClock.elapsedRealtime() + 10000;
        while (!fault("normal").optBoolean("lateRevoked")) {
            assertTrue(SystemClock.elapsedRealtime() < patience);
            SystemClock.sleep(100);
        }
        scenario.onActivity(a -> {
            assertNull(app(a).session);
            assertNull(app(a).book);
            assertEquals(LOGIN, app(a).page().route);
        });
        fault("normal");
        assertEquals(before.entries + 8, read(other).entries);
        new Api.Call().post(other, "/api/logout", obj());
    }

    /** The relay mutates only reads and counts every legacy fallback. */
    @Test public void imageTransport() throws Exception {
        assertTrue(relay);
        Api.Session operator = signIn("Android");
        try {
            Book before = ensureCard(operator);
            Draft add = Draft.create(before, 2, before.cards.get(0));
            add.set("w", "0.001");
            save(operator, add);
            Book created = read(operator);
            Draft attach = Draft.forRow(created, Draft.Kind.ATTACH, created.recent(before.entries), -1);
            byte[] raw = synthetic();
            attach.images.add(Photos.decode(raw, 360));
            JSONObject request = attach.review().command;
            put(request, "operationId", Api.operationId());
            JSONObject response = new Api.Call().send(operator.origin, operator.token, "/api/ledger",
                    new Api.Payload(request, attach.images, attach.assetTitle()), null);
            JSONObject metadata = response.getJSONObject("row").getJSONArray("files").getJSONObject(0);
            String asset = string(metadata, "asset");
            int chars = metadata.getInt("chars");
            assertEquals(chars, "data:image/png;base64,".length() + (raw.length + 2) / 3 * 4);

            for (String mode : new String[]{"normal", "image-chunked", "image-404"}) {
                JSONObject start = fault(mode);
                Photos.File result = new Api.Call().original(operator, asset, chars);
                assertArrayEquals(raw, result.bytes);
                assertEquals("image/png", result.mime);
                assertEquals(63, result.preview.getWidth());
                JSONObject end = fault("normal");
                assertEquals(start.getInt("binaryRequests") + 1, end.getInt("binaryRequests"));
                assertEquals(start.getInt("legacyRequests") + (mode.equals("image-404") ? 1 : 0),
                        end.getInt("legacyRequests"));
            }
            for (String mode : new String[]{"image-401", "image-403", "image-503", "image-truncated",
                    "image-oversize", "image-type", "normal"}) {
                JSONObject start = fault(mode);
                try {
                    new Api.Call().original(operator, asset, chars + (mode.equals("normal") ? 4 : 0));
                    fail("Invalid original accepted");
                } catch (Api.Failure failure) {
                    assertEquals("image-" + failure.status, mode);
                } catch (Invalid | java.io.IOException ignored) {
                    assertFalse(mode.matches("image-[45][0-9][0-9]"));
                }
                JSONObject end = fault("normal");
                assertEquals(start.getInt("binaryRequests") + 1, end.getInt("binaryRequests"));
                assertEquals(start.getInt("legacyRequests"), end.getInt("legacyRequests"));
            }
            try {
                Photos.binary(new java.io.ByteArrayInputStream(raw), "image/jpeg", raw.length, chars + 1);
                fail("Declared and actual MIME must match");
            } catch (Invalid expected) { assertTrue(expected.getMessage().contains("类型")); }
        } finally {
            fault("normal");
            new Api.Call().post(operator, "/api/logout", obj());
        }
    }

    @Test public void imageDraft() throws Exception {
        assertTrue(relay);
        Api.Session other = signIn("Windows");
        Book before = ensureCard(other);
        login();
        newDeposit("0.025");
        reviewed();
        tap("给原单补图");
        expect(FORM);
        android.content.ContentResolver store = instrumentation.getTargetContext().getContentResolver();
        android.net.Uri chosen = file(store, true);
        android.net.Uri bad = file(store, true);
        byte[] picture = synthetic();
        try {
            try (java.io.OutputStream out = store.openOutputStream(chosen)) {
                assertNotNull(out);
                out.write(picture);
            }
            select("选择凭证照片", chosen, 1);
            try (java.io.OutputStream out = store.openOutputStream(bad)) {
                assertNotNull(out);
                out.write(new byte[]{0, 1, 2, 3});
            }
            select("再选照片", bad, 1);
            scenario.onActivity(a -> {
                assertTrue(app(a).page().warning);
                assertArrayEquals(picture, app(a).page().draft.images.get(0).bytes);
            });
            try (java.io.OutputStream out = store.openOutputStream(bad, "wt")) {
                assertNotNull(out);
                byte[] block = new byte[65536];
                for (int i = 0; i < 160; i++) out.write(block);
                out.write(1);
            }
            select("再选照片", bad, 1);
            scenario.onActivity(a -> assertTrue(app(a).page().message.contains("10 MB")));
            int requests = fault("offline").getInt("ledgerRequests");
            scenario.onActivity(a -> app(a).refresh(true));
            await("lost connection after photo", a -> app(a).offline && find(a, "重新连接") != null);
            tap("primary");
            expect(FORM);
            scenario.recreate();
            await("covered photo draft", a -> app(a).covered() && find(a, "重新核对") != null);
            scenario.onActivity(a -> {
                assertTrue(app(a).offline);
                assertTrue(app(a).page().draft.dirty);
                assertArrayEquals(picture, app(a).page().draft.images.get(0).bytes);
            });
            assertEquals(requests, fault("normal").getInt("ledgerRequests"));
            tap("重新核对");
            expect(FORM);
            back();
            dialogTap("继续填写");
            await("photo draft reconnected", a -> !app(a).offline && !app(a).manuallyChecking());
            assertEquals(0, read(other).recent(before.entries).getJSONArray("files").length());
            reviewed();
            assertEquals(requests + 1, fault("normal").getInt("ledgerRequests"));
            tap("查看原单");
            expect(DETAIL);
            int started = fault("slow-image").getInt("binaryRequests");
            tap("查看原图 1");
            await("image request active", a -> app(a).mode == LedgerModel.Mode.READ);
            long until = android.os.SystemClock.elapsedRealtime() + 3000;
            while (fault("slow-image").getInt("binaryRequests") <= started) {
                assertTrue(android.os.SystemClock.elapsedRealtime() < until);
                android.os.SystemClock.sleep(30);
            }
            back();
            expect(DETAIL);
            android.os.SystemClock.sleep(1900);
            expect(DETAIL);
            fault("normal");
            tap("查看原图 1");
            expect(PHOTO);
            scenario.onActivity(a -> assertArrayEquals(picture, app(a).page().photo.bytes));
        } finally {
            store.delete(chosen, null, null);
            store.delete(bad, null, null);
            fault("normal");
            new Api.Call().post(other, "/api/logout", obj());
        }
    }

    /** Cancel a delayed query, open an existing row, then verify a fresh search and a complete CSV. */
    @Test public void queryRecovery() throws Exception {
        assertTrue(relay);
        Api.Session other = signIn("Windows");
        try {
            Book start = ensureCard(other);
            assertEquals(0, start.entries);
            int created = changeStock(other, start.revision, 2);
            changeStock(other, created, 3);
            Book book = read(other);
            assertEquals(2, book.entries);
            String reference = string(book.recent(0), "id");
            login();
            tap("流水");
            tap("查单号、名称或日期");
            expect(FILTER);
            input("q", reference);
            fault("slow-search");
            tap("primary");
            await("pending search", a -> app(a).busy() && app(a).cancellable());
            scenario.onActivity(a -> assertFalse(find(a, "field:q").requestFocus()));
            long deadline = SystemClock.elapsedRealtime() + 5000;
            while (!fault("slow-search").optBoolean("searchWaiting")) {
                if (SystemClock.elapsedRealtime() > deadline) fail("Search never started");
                SystemClock.sleep(60);
            }
            back();
            expect(FILTER);
            scenario.onActivity(a -> assertEquals(reference, app(a).page().get("q")));
            back();
            expect(JOURNAL);
            tap("取出 · " + today());
            expect(DETAIL);
            deadline = SystemClock.elapsedRealtime() + 6000;
            while (fault("normal").optBoolean("searchWaiting")) {
                if (SystemClock.elapsedRealtime() > deadline) fail("Search never finished");
                SystemClock.sleep(100);
            }
            scenario.onActivity(a -> {
                assertEquals(DETAIL, app(a).page().route);
                assertEquals(1, app(a).page().row.optInt("i"));
            });
            back();
            expect(JOURNAL);
            tap("查单号、名称或日期");
            input("q", reference);
            tap("primary");
            expect(JOURNAL);
            scenario.onActivity(a -> {
                Journal journal = app(a).page().journal;
                assertEquals(reference, journal.filters.get("q"));
                assertEquals(1, journal.rows.size());
                assertEquals(0, journal.rows.get(0).optInt("i"));
            });
            tap("清除筛选");
            expect(JOURNAL);
            scenario.onActivity(a -> assertEquals(2, app(a).page().journal.rows.size()));

            JSONObject query = Reports.query(book, Reports.newReport());
            JSONObject report = new Api.Call().post(other, "/api/report", query);
            Reports.validate(query, report);
            int expected = Reports.records(report);
            assertEquals(2, expected);
            byte[] original = Reports.gather(new Api.Call(), other, copy(query), book.entries, expected).get(0);
            fault("split-export");
            java.util.List<byte[]> pages = Reports.gather(new Api.Call(), other, copy(query), book.entries, expected);
            assertEquals(2, pages.size());
            java.io.ByteArrayOutputStream complete = new java.io.ByteArrayOutputStream();
            for (byte[] page : pages) complete.write(page);
            assertArrayEquals(original, complete.toByteArray());
            for (String mode : new String[]{"missing-export", "repeated-page", "wrong-version"}) {
                fault(mode);
                try {
                    Reports.gather(new Api.Call(), other, copy(query), book.entries, expected);
                    fail("Incomplete export accepted");
                } catch (IllegalArgumentException expectedFailure) {
                    assertNotNull(expectedFailure.getMessage());
                }
            }
        } finally {
            fault("normal");
            new Api.Call().post(other, "/api/logout", obj());
        }
    }

    @Test public void slowSave() throws Exception {
        assertTrue(relay);
        Api.Session other = signIn("Windows");
        try {
            Book start = ensureCard(other);
            login();
            newDeposit("0.251");
            int sent = fault("slow-save").optInt("ledgerRequests");
            doubleConfirm();
            await("saving", a -> app(a).mode == LedgerModel.Mode.SAVE && app(a).pending());
            back();
            AtomicReference<String> pending = new AtomicReference<>();
            scenario.onActivity(a -> {
                LedgerModel model = app(a);
                assertTrue(model.pending() && model.busy() && !model.cancellable());
                assertNull(find(a, "取消"));
                assertNull(find(a, "先核对结果"));
                pending.set(model.session.operation);
            });
            scenario.recreate();
            AtomicReference<android.graphics.Rect> target = new AtomicReference<>();
            await("verify delayed save", a -> {
                android.view.View button = find(a, "先核对结果");
                if (!app(a).canCheckSaving() || button == null || !button.isEnabled()) return false;
                android.graphics.Rect rect = new android.graphics.Rect();
                if (!button.getGlobalVisibleRect(rect) || rect.height() < 8) return false;
                target.set(rect);
                return true;
            });
            Api.Session durable = new Vault(instrumentation.getTargetContext()).read();
            assertTrue(pending.get().equals(durable.operation));
            assertEquals(start.revision, durable.previous);
            touch(target.get());
            await("verified delayed save", a -> app(a).page().route == RESULT && !app(a).pending() && !app(a).behind());
            tap("回到首页");
            expect(HOME);
            long deadline = SystemClock.elapsedRealtime() + 12000;
            JSONObject state;
            do {
                if (SystemClock.elapsedRealtime() > deadline) fail("Missing delayed reply");
                SystemClock.sleep(100);
                state = fault("normal");
            } while (!state.optBoolean("finishedReply"));
            assertEquals(sent + 1, state.optInt("ledgerRequests"));
            Book latest = read(other);
            assertEquals(start.entries + 1, latest.entries);
            assertEquals(start.net + 251, latest.net);
            scenario.onActivity(a -> {
                assertEquals(HOME, app(a).page().route);
                assertEquals(latest.revision, app(a).book.revision);
                assertFalse(app(a).canCheckSaving());
                assertFalse(app(a).pending());
            });
        } finally {
            fault("normal");
            new Api.Call().post(other, "/api/logout", obj());
        }
    }

    private void joinEditor(Api.Session owner, String name) throws Exception {
        JSONObject invite = new Api.Call().post(owner, "/api/invitations", obj("username", name, "role", "editor"));
        input("origin", origin);
        input("code", string(invite, "code"));
        tap("加入账本");
        expect(HOME);
        scenario.onActivity(a -> assertTrue(app(a).book.paired && app(a).book.canWrite));
    }

    private void held(String mode) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + 5000L;
        while (!mode.equals(string(fault(mode), "held"))) {
            if (SystemClock.elapsedRealtime() > deadline) fail("Response not held");
            SystemClock.sleep(50);
        }
    }

    @Test public void restoreCancel() throws Exception {
        assertTrue(relay);
        Api.Session owner = signIn("Android");
        Vault vault = new Vault(instrumentation.getTargetContext());
        try {
            Book before = ensureCard(owner);
            Draft draft = Draft.create(before, 2, before.cards.get(0));
            draft.set("w", "0.136");
            JSONObject command = draft.review().command;
            String operation = Api.operationId();
            put(command, "operationId", operation);
            scenario.close();
            assertTrue(vault.save(owner.pending(operation, before.revision)));
            int version = new Api.Call().post(owner, "/api/ledger", command).optInt("revision");
            int writes = fault("hold-foreground").optInt("ledgerRequests");
            scenario = ActivityScenario.launch(MainActivity.class);
            held("hold-foreground");
            await("opening with saved operation", a -> app(a).pending() && app(a).cancellable());
            back();
            expect(BOOT);
            scenario.onActivity(a -> {
                assertTrue(app(a).pending());
                assertNull(app(a).book);
                assertNotNull(find(a, "重新连接"));
            });
            Api.Session stillPending = vault.read();
            assertNotNull(stillPending);
            assertTrue(operation.equals(stillPending.operation) && stillPending.previous == before.revision);
            fault("normal");
            tap("退出并更换账本");
            dialogTap("先不退出");
            tap("重新连接");
            await("single receipt after reconnect", a -> app(a).page().route == RESULT &&
                    !app(a).pending() && !app(a).busy() && !app(a).behind());
            assertEquals(writes, fault("normal").optInt("ledgerRequests"));
            Book actual = read(owner);
            assertEquals(before.revision + 1, version);
            assertEquals(version, actual.revision);
            assertEquals(before.entries + 1, actual.entries);
            assertEquals(before.net + 136, actual.net);
        } finally {
            fault("normal");
            new Api.Call().post(owner, "/api/logout", obj());
        }
    }

    @Test public void foregroundGate() throws Exception {
        assertTrue(relay);
        Api.Session owner = signIn("Windows");
        try {
            Book before = ensureCard(owner);
            String examiner = "核对端" + SystemClock.elapsedRealtime();
            joinEditor(owner, examiner);
            newDeposit("0.138");
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED);
            int writes = fault("offline").optInt("ledgerRequests");
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED);
            await("covered offline editor", a -> app(a).covered() && find(a, "重新核对") != null);
            scenario.onActivity(a -> {
                assertNull(find(a, "field:w"));
                assertNotNull(find(a, "账本已遮挡"));
                assertEquals("0.138", app(a).page().draft.get("w"));
            });
            tap("退出登录");
            dialogTap("继续保留");
            fault("normal");
            tap("重新核对");
            expect(FORM);
            scenario.onActivity(a -> {
                assertEquals("0.138", app(a).page().draft.get("w"));
                assertNotNull(find(a, "field:w"));
            });
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED);
            fault("hold-foreground");
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED);
            held("hold-foreground");
            scenario.onActivity(a -> {
                assertTrue(app(a).covered());
                assertNull(find(a, "field:w"));
            });
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED);
            removeInvited(owner, examiner, "editor");
            fault("normal");
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED);
            expect(LOGIN);
            scenario.onActivity(a -> {
                assertNull(find(a, "field:w"));
                assertNull(app(a).book);
                assertNull(app(a).session);
            });
            assertEquals(writes, fault("normal").optInt("ledgerRequests"));
            assertEquals(before.revision, read(owner).revision);
        } finally {
            fault("normal");
            new Api.Call().post(owner, "/api/logout", obj());
        }
    }

    @Test public void revokedContent() throws Exception {
        assertTrue(relay);
        Api.Session owner = signIn("Windows");
        try {
            Book before = ensureCard(owner);
            Draft deposit = Draft.create(before, 2, before.cards.get(0));
            deposit.set("w", "0.123");
            save(owner, deposit);
            Book created = read(owner);
            Draft attach = Draft.forRow(created, Draft.Kind.ATTACH, created.recent(before.entries), -1);
            byte[] png = synthetic();
            attach.images.add(Photos.decode(png, 360));
            JSONObject command = attach.review().command;
            put(command, "operationId", Api.operationId());
            new Api.Call().send(owner.origin, owner.token, "/api/ledger",
                    new Api.Payload(command, attach.images, attach.assetTitle()), null);
            java.util.concurrent.atomic.AtomicBoolean protectedState = new java.util.concurrent.atomic.AtomicBoolean();
            java.util.concurrent.atomic.AtomicBoolean imageExposed = new java.util.concurrent.atomic.AtomicBoolean();
            scenario.onActivity(a -> a.findViewById(android.R.id.content).getViewTreeObserver().addOnDrawListener(() -> {
                if (protectedState.get() && find(a, "放大") != null) imageExposed.set(true);
            }));
            String first = "传输中" + SystemClock.elapsedRealtime();
            joinEditor(owner, first);
            tap("存入 · " + today());
            expect(DETAIL);
            protectedState.set(true);
            fault("hold-original");
            tap("查看原图 1");
            held("hold-original");
            removeInvited(owner, first, "editor");
            fault("normal");
            expect(LOGIN);
            assertFalse(imageExposed.get());
            protectedState.set(false);

            String second = "已离开" + SystemClock.elapsedRealtime();
            joinEditor(owner, second);
            tap("存入 · " + today());
            tap("查看原图 1");
            expect(PHOTO);
            scenario.onActivity(a -> assertArrayEquals(png, app(a).page().photo.bytes));
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED);
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED);
            await("authorized original restored", a -> !app(a).busy() && find(a, "放大") != null);
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.CREATED);
            protectedState.set(true);
            removeInvited(owner, second, "editor");
            scenario.moveToState(androidx.lifecycle.Lifecycle.State.RESUMED);
            expect(LOGIN);
            assertFalse(imageExposed.get());

            String third = "回执中" + SystemClock.elapsedRealtime();
            joinEditor(owner, third);
            newDeposit("0.215");
            int writes = fault("hold-save").optInt("ledgerRequests");
            doubleConfirm();
            held("hold-save");
            removeInvited(owner, third, "editor");
            fault("normal");
            expect(LOGIN);
            scenario.onActivity(a -> {
                assertTrue(app(a).page().message.contains("结果仍待核对"));
                assertNull(app(a).session);
                assertNull(app(a).book);
            });
            login();
            assertEquals(writes + 1, fault("normal").optInt("ledgerRequests"));
            scenario.onActivity(a -> {
                assertTrue(app(a).book.owner && !app(a).pending());
                assertEquals(before.entries + 2, app(a).book.entries);
                assertEquals(before.net + 338, app(a).book.net);
            });
        } finally {
            fault("normal");
            new Api.Call().post(owner, "/api/logout", obj());
        }
    }
}
