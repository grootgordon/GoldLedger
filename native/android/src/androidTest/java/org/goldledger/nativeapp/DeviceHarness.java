package org.goldledger.nativeapp;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Rect;
import android.net.Uri;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.text.method.PasswordTransformationMethod;
import android.view.MotionEvent;
import android.view.inspector.WindowInspector;
import android.view.View;
import android.view.ViewGroup;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.EditText;
import android.widget.TextView;

import androidx.lifecycle.ViewModelProvider;
import androidx.test.core.app.ActivityScenario;
import androidx.test.platform.app.InstrumentationRegistry;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Predicate;

import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;
import static org.goldledger.nativeapp.Page.Route.*;
import static org.goldledger.nativeapp.Values.*;

/** Runs only on a dedicated emulator with an empty synthetic instance. No secrets in runner arguments. */
public abstract class DeviceHarness {
    final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
    ActivityScenario<MainActivity> scenario;
    String origin, user, secret, secondUser, secondSecret;
    boolean relay;

    @Before public void prepare() throws Exception {
        assumeTrue(BuildConfig.DEBUG && "isolated".equals(InstrumentationRegistry.getArguments().getString("ledger")));
        Context app = instrumentation.getTargetContext();
        File fixture = new File(app.getCacheDir(), "gl_fixture");
        JSONObject seed;
        try { seed = new JSONObject(new String(Files.readAllBytes(fixture.toPath()), StandardCharsets.UTF_8)); }
        finally { Files.deleteIfExists(fixture.toPath()); }
        origin = string(seed, "origin");
        relay = seed.optBoolean("relay");
        user = string(seed, "username");
        secret = string(seed, "password");
        secondUser = string(seed, "secondUsername");
        secondSecret = string(seed, "secondPassword");
        assertTrue(origin.matches("http://127[.]0[.]0[.]1:[1-9][0-9]{1,4}"));
        new Vault(app).clear();
        scenario = ActivityScenario.launch(MainActivity.class);
        expect(LOGIN);
    }

    @After public void finish() {
        if (scenario != null) scenario.close();
        secret = user = secondUser = secondSecret = null;
    }

    static LedgerModel app(MainActivity activity) {
        return new ViewModelProvider(activity).get(LedgerModel.class);
    }

    void await(String event, Predicate<MainActivity> ready) {
        long until = SystemClock.elapsedRealtime() + 18000;
        AtomicBoolean done = new AtomicBoolean();
        while (SystemClock.elapsedRealtime() < until) {
            scenario.onActivity(activity -> done.set(ready.test(activity)));
            if (done.get()) return;
            SystemClock.sleep(40);
        }
        StringBuilder state = new StringBuilder();
        scenario.onActivity(activity -> {
            LedgerModel model = app(activity);
            state.append(model.page().route).append(", busy=").append(model.mode)
                    .append(", offline=").append(model.offline)
                    .append(", notice=").append(model.page().warning);
        });
        fail("Timed out waiting for " + event + " at " + state);
    }

    void expect(Page.Route route) {
        await(route.name(), activity -> !app(activity).busy() && !app(activity).covered()
                && app(activity).page().route == route);
    }

    static View locate(View view, String key) {
        if (view.getVisibility() != View.VISIBLE) return null;
        if (key.equals(view.getTag()) || view instanceof TextView && key.contentEquals(((TextView) view).getText()))
            return view;
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) {
                View result = locate(group.getChildAt(i), key);
                if (result != null) return result;
            }
        }
        return null;
    }

    View find(MainActivity activity, String key) {
        return locate(activity.findViewById(android.R.id.content), key);
    }

    void input(String key, String value) {
        scenario.onActivity(activity -> {
            EditText field = (EditText) find(activity, "field:" + key);
            assertNotNull("Missing input " + key, field);
            field.requestFocus();
            field.setText(value);
            field.setSelection(value.length());
            activity.hideKeyboard();
        });
    }

    void masked(String key) {
        scenario.onActivity(activity -> {
            EditText input = (EditText) find(activity, "field:" + key);
            assertTrue(input.getTransformationMethod() instanceof PasswordTransformationMethod);
            AccessibilityNodeInfo node = input.createAccessibilityNodeInfo();
            assertTrue(node.isPassword());
        });
    }

    void tap(String label) {
        AtomicReference<Rect> coordinates = new AtomicReference<>();
        await("control " + label, activity -> {
            if (app(activity).busy()) return false;
            View view = find(activity, label);
            if (view == null || !view.isEnabled() || view.getHeight() <= 0) return false;
            while (!view.isClickable() && view.getParent() instanceof View) view = (View) view.getParent();
            if (coordinates.get() == null)
                view.requestRectangleOnScreen(new Rect(0, 0, view.getWidth(), view.getHeight()), true);
            Rect r = new Rect();
            if (!view.getGlobalVisibleRect(r) || r.width() < 8 || r.height() < 8) {
                coordinates.set(null);
                return false;
            }
            // Wait for reflow after a new warning, keyboard change or validation scroll.
            if (r.equals(coordinates.get())) return true;
            coordinates.set(r);
            return false;
        });
        instrumentation.waitForIdleSync();
        touch(coordinates.get());
    }

    void touch(Rect r) {
        long down = SystemClock.uptimeMillis();
        for (int action : new int[]{MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP}) {
            MotionEvent event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action,
                    r.exactCenterX(), r.exactCenterY(), 0);
            event.setSource(android.view.InputDevice.SOURCE_TOUCHSCREEN);
            instrumentation.sendPointerSync(event);
            event.recycle();
        }
        instrumentation.waitForIdleSync();
    }

    void login() {
        tap("用加入码");
        input("code", "0012345678");
        masked("code");
        tap("用账号密码");
        scenario.onActivity(activity -> assertTrue(app(activity).page().get("code").isEmpty()));
        input("origin", origin);
        input("username", user);
        input("password", secret);
        masked("password");
        scenario.recreate();
        masked("password");
        tap("登录");
        expect(HOME);
        scenario.onActivity(activity -> {
            assertTrue(app(activity).book.owner);
            assertFalse(app(activity).temporary);
        });
    }

    void reviewed() {
        tap("primary");
        expect(REVIEW);
        tap("primary");
        await("confirmed result", a -> app(a).page().route == RESULT && !app(a).behind());
    }

    void choose(String field, String option) {
        tap("field:" + field);
        dialogTap(option);
        await("selected option", a -> {
            TextView selected = (TextView) find(a, "field:" + field);
            return a.hasWindowFocus() && selected != null && selected.getText().toString().startsWith(option);
        });
    }

    static View option(View view, String prefix) {
        if (view.getVisibility() != View.VISIBLE) return null;
        if (view instanceof TextView && view.isEnabled() && view.isClickable()
                && ((TextView) view).getText().toString().startsWith(prefix))
            return view;
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) {
                View result = option(group.getChildAt(i), prefix);
                if (result != null) return result;
            }
        }
        return null;
    }

    private static boolean includesText(View view, String[] parts) {
        if (view.getVisibility() != View.VISIBLE) return false;
        if (view instanceof TextView) {
            String value = ((TextView) view).getText().toString();
            for (String part : parts) if (!value.contains(part)) return false;
            return true;
        }
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++)
                if (includesText(group.getChildAt(i), parts)) return true;
        }
        return false;
    }

    void dialogContains(String... parts) {
        await("dialog summary", a -> {
            for (View root : WindowInspector.getGlobalWindowViews())
                if (root.hasWindowFocus() && root != a.getWindow().getDecorView() && includesText(root, parts)) return true;
            return false;
        });
    }

    void dialogTap(String prefix) {
        AtomicReference<Rect> bounds = new AtomicReference<>();
        await("dialog action", a -> {
            for (View root : WindowInspector.getGlobalWindowViews()) {
                if (!root.hasWindowFocus() || root == a.getWindow().getDecorView()) continue;
                View target = option(root, prefix);
                if (target == null || !target.isLaidOut()) continue;
                target.requestRectangleOnScreen(new Rect(0, 0, target.getWidth(), target.getHeight()), true);
                int[] location = new int[2];
                target.getLocationOnScreen(location);
                Rect rect = new Rect();
                if (!target.getLocalVisibleRect(rect) || rect.height() < target.getHeight() / 2) continue;
                rect.offset(location[0], location[1]);
                // Wait for the sheet to finish moving before dispatching a real tap.
                if (rect.equals(bounds.get())) return true;
                bounds.set(rect);
            }
            return false;
        });
        touch(bounds.get());
    }

    void back() {
        scenario.onActivity(a -> a.getOnBackPressedDispatcher().onBackPressed());
        instrumentation.waitForIdleSync();
    }

    Api.Session signIn(String platform) throws Exception {
        return signIn(platform, user, secret);
    }

    Api.Session signIn(String platform, String identity, String credential) throws Exception {
        JSONObject result = new Api.Call().send(origin, null, "/api/login",
                new Api.Payload(obj("username", identity, "password", credential, "device", platform)), null);
        return new Api.Session(origin, string(result, "token"), null, -1, true);
    }

    static Book read(Api.Session session) throws Exception {
        return new Book(new Api.Call().get(session, "/api/ledger/summary"));
    }

    static int save(Api.Session session, Draft draft) throws Exception {
        JSONObject request = draft.review().command;
        put(request, "operationId", Api.operationId());
        return new Api.Call().post(session, "/api/ledger", request).optInt("revision");
    }

    Book ensureCard(Api.Session session) throws Exception {
        Book initial = read(session);
        if (initial.cards.isEmpty()) {
            Draft create = Draft.card(initial, Draft.Kind.NEW_CARD, -1);
            create.set("name", "青竹库");
            save(session, create);
            initial = read(session);
        }
        return initial;
    }

    void newDeposit(String weight) {
        newDeposit(weight, "青竹库");
    }

    void newDeposit(String weight, String name) {
        tap("记一笔");
        tap("存入（账外转入）");
        expect(FORM);
        AtomicBoolean selected = new AtomicBoolean();
        scenario.onActivity(a -> selected.set(app(a).page().draft.id("b") >= 0));
        if (!selected.get()) choose("b", name);
        input("w", weight);
    }

    void doubleConfirm() {
        tap("primary");
        expect(REVIEW);
        await("enabled confirmation", a -> {
            View confirm = find(a, "primary");
            return confirm != null && confirm.isEnabled();
        });
        scenario.onActivity(activity -> {
            View button = find(activity, "primary");
            button.performClick();
            button.performClick();
        });
    }

    /** System picker results are injected. Files and the ContentResolver are real, private test data. */
    static final class Pick extends Instrumentation.ActivityMonitor {
        final Uri file;
        final boolean exporting;
        volatile boolean delivered;
        Pick(Uri file, boolean exporting) { this.file = file; this.exporting = exporting; }
        @Override public Instrumentation.ActivityResult onStartActivity(Intent request) {
            String action = request.getAction();
            if (exporting) {
                assertEquals(Intent.ACTION_CREATE_DOCUMENT, action);
                assertEquals("text/csv", request.getType());
                assertTrue(request.getStringExtra(Intent.EXTRA_TITLE).endsWith(".csv"));
            } else {
                assertTrue(Intent.ACTION_OPEN_DOCUMENT.equals(action)
                        || action != null && action.contains("PICK_IMAGES"));
            }
            delivered = true;
            if (file == null) return new Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null);
            return new Instrumentation.ActivityResult(Activity.RESULT_OK, new Intent().setData(file));
        }
    }

    void select(String key, Uri file, int after) {
        Pick stub = new Pick(file, false);
        instrumentation.addMonitor(stub);
        try {
            tap(key);
            await("photo picker result", a -> {
                LedgerModel model = app(a);
                return stub.delivered && model.picking == null && !model.busy() && model.page().route == FORM
                        && model.page().draft.images.size() == after;
            });
        } finally { instrumentation.removeMonitor(stub); }
    }

    static Uri file(ContentResolver storage, boolean image) {
        ContentValues fields = new ContentValues();
        fields.put(MediaStore.MediaColumns.DISPLAY_NAME,
                "LedgerDemo" + SystemClock.elapsedRealtime() + (image ? ".png" : ".csv"));
        fields.put(MediaStore.MediaColumns.MIME_TYPE, image ? "image/png" : "text/csv");
        fields.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri item = storage.insert(image ? MediaStore.Images.Media.EXTERNAL_CONTENT_URI
                : MediaStore.Downloads.EXTERNAL_CONTENT_URI, fields);
        assertNotNull(item);
        return item;
    }

    static byte[] synthetic() {
        Bitmap image = Bitmap.createBitmap(63, 42, Bitmap.Config.ARGB_8888);
        image.eraseColor(0xffe9efec);
        for (int i = 0; i < 42; i++) image.setPixel(i + 7, i, 0xff00695c);
        ByteArrayOutputStream stream = new ByteArrayOutputStream();
        assertTrue(image.compress(Bitmap.CompressFormat.PNG, 100, stream));
        image.recycle();
        return stream.toByteArray();
    }

    Api.Session editor(Api.Session owner) throws Exception {
        String name = "录单" + SystemClock.elapsedRealtime();
        JSONObject invitation = new Api.Call().post(owner, "/api/invitations",
                obj("username", name, "role", "editor"));
        JSONObject result = new Api.Call().send(origin, null, "/api/join",
                new Api.Payload(obj("code", string(invitation, "code"), "device", "Windows")), null);
        Api.Session other = new Api.Session(origin, string(result, "token"), null, -1, true);
        Book view = read(other);
        assertTrue(view.canWrite && view.paired && !view.canManage);
        return other;
    }

    void liveRevision(int version) {
        await("foreground revision", a -> app(a).book != null && app(a).book.revision == version
                && !app(a).busy() && !app(a).behind());
    }

    static androidx.recyclerview.widget.RecyclerView feed(View view) {
        if (view instanceof androidx.recyclerview.widget.RecyclerView)
            return (androidx.recyclerview.widget.RecyclerView) view;
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int i = 0; i < group.getChildCount(); i++) {
                androidx.recyclerview.widget.RecyclerView found = feed(group.getChildAt(i));
                if (found != null) return found;
            }
        }
        return null;
    }

    void scrollTo(int index) {
        scenario.onActivity(a -> {
            androidx.recyclerview.widget.RecyclerView list = feed(a.findViewById(android.R.id.content));
            assertNotNull(list);
            int target = index < 0 ? list.getAdapter().getItemCount() - 1 : index;
            ((androidx.recyclerview.widget.LinearLayoutManager) list.getLayoutManager())
                    .scrollToPositionWithOffset(target, 0);
        });
        instrumentation.waitForIdleSync();
    }

    static int changeStock(Api.Session editor, int version, int type) throws Exception {
        JSONObject command = obj("action", "create", "operationId", Api.operationId(), "revision", version,
                "a", 0, "b", 0, "t", type, "w", 1, "d", today().toString(), "note", "核对翻页");
        JSONObject result = new Api.Call().post(editor, "/api/ledger", command);
        assertEquals(version + 1, result.optInt("revision"));
        return result.optInt("revision");
    }

    void rebaseCurrentDraft() {
        tap("查看变化");
        expect(REBASE);
        tap("按最新账本继续填写");
        expect(FORM);
    }

    Api.Session redeem(String code) throws Exception {
        JSONObject result = new Api.Call().send(origin, null, "/api/join",
                new Api.Payload(obj("code", code, "device", "Android")), null);
        return new Api.Session(origin, string(result, "token"), null, -1, true);
    }

    void removeInvited(Api.Session owner, String username, String role) throws Exception {
        org.json.JSONArray devices = new Api.Call().get(owner, "/api/devices").getJSONArray("devices");
        long id = -1L;
        for (int i = 0; i < devices.length(); i++) {
            JSONObject item = devices.getJSONObject(i);
            if (string(item, "username").equals(username) && role.equals(string(item, "role"))) {
                assertFalse(item.getBoolean("current"));
                id = item.getLong("id");
            }
        }
        assertTrue(id > 0);
        assertTrue(new Api.Call().post(owner, "/api/devices/revoke", obj("id", id)).getBoolean("ok"));
    }
}
