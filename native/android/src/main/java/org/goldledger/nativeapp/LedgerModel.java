package org.goldledger.nativeapp;

import android.app.Application;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;

import androidx.lifecycle.AndroidViewModel;

import org.json.JSONObject;

import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadLocalRandom;
import java.util.function.Consumer;

import static org.goldledger.nativeapp.Page.Route.*;
import static org.goldledger.nativeapp.Values.*;

/** One process-local session. Background work returns immutable results to the main thread. */
public final class LedgerModel extends AndroidViewModel {
    interface Listener {
        void render();
        void status();
        void fieldError(String key, String message);
    }
    interface Worker<T> { T run(Api.Call call) throws Exception; }

    enum Mode { BOOT, LOGIN, READ, SAVE, CHECK, ACCOUNT }
    private final Handler main = new Handler(Looper.getMainLooper());
    // A late login response can require revocation after its screen has gone away.
    private static final ExecutorService NETWORK = Executors.newFixedThreadPool(3);
    // Logout, acknowledgement and the next launch share a queue, even across Activity teardown.
    private static final ExecutorService STORAGE = Executors.newSingleThreadExecutor();
    private final Vault vault;
    private final Runnable tick = () -> refresh(false);
    private long pollStarted;
    private Api.Call checking, working, foreground;
    private boolean covered;
    private int failures;
    private boolean started, visible, manualCheck, slowSave;
    private volatile boolean disposed;
    private Listener listener;

    final ArrayDeque<Page> stack = new ArrayDeque<>();
    final Page[] sections = new Page[4];
    final Reports reports = new Reports(this);
    final Accounts accounts = new Accounts(this);
    final Submissions submissions = new Submissions(this);
    int section;
    volatile Api.Session session;
    Book book;
    Mode mode;
    String busyText = "";
    Instant checked;
    int minimumRevision;
    boolean offline, temporary;
    // A deliberate session-only login is separate from a failed storage operation.
    volatile boolean shared;
    Page picking;

    public LedgerModel(Application app) {
        super(app);
        vault = new Vault(app);
        stack.push(new Page(BOOT));
    }

    Page page() { return stack.peek(); }
    boolean busy() { return working != null; }
    boolean covered() { return covered; }
    boolean verifyingLogin() { return foreground != null; }
    boolean manuallyChecking() { return manualCheck && checking != null; }
    boolean pending() { return session != null && session.operation != null; }
    boolean behind() { return book == null || book.revision < minimumRevision; }
    boolean mayWrite() { return book != null && book.canWrite && !temporary && !pending() && !behind(); }
    boolean hasBack() { return stack.size() > 1 || section != 0 || cancellable(); }
    boolean cancellable() { return busy() && (mode == Mode.READ || mode == Mode.LOGIN); }
    boolean canCheckSaving() { return busy() && mode == Mode.SAVE && pending() && slowSave; }

    private final Runnable offerCheck = () -> {
        if (busy() && mode == Mode.SAVE && pending() && !disposed) {
            slowSave = true;
            status();
        }
    };

    /** Only a durable operation identifier allows switching from waiting to receipt lookup. */
    void sending(Api.Call call) {
        main.post(() -> {
            if (working == call && mode == Mode.SAVE && !disposed)
                main.postDelayed(offerCheck, 15_000L);
        });
    }

    void checkSaving() {
        if (!canCheckSaving()) return;
        cancelWork();
        submissions.pendingMessage = "保存时间较长，正在核对原操作。请先不要再记一笔。";
        submissions.check();
    }

    void attach(Listener host) {
        listener = host;
        visible = true;
        if (!started) {
            started = true;
            // Start the authorized read without waiting for the launch screen to finish inflating.
            // Post the identity before the result so cancellation and 401 handling refer to this login.
            work(Mode.BOOT, "正在连接账本…", call -> {
                Api.Session restored = STORAGE.submit(vault::read).get();
                if (restored == null || disposed) return null;
                main.post(() -> {
                    if (working != call || disposed) return;
                    session = restored;
                    mode = Mode.LOGIN;
                    busyText = "正在核对账本…";
                    status();
                });
                return new Book(call.get(restored, "/api/ledger/summary"));
            }, fresh -> {
                if (fresh == null) toLogin("", "", true);
                else receive(fresh);
            }, failure -> {
                if (session != null) { connectionFailed(); return; }
                STORAGE.execute(vault::clear);
                toLogin("无法恢复登录，请重新登录并核对上次操作", "", false);
            });
            render();
        } else if (book != null && session != null) {
            covered = true;
            verifyLogin();
        } else {
            render();
            if (session != null && !busy()) refresh(false);
        }
    }

    void detach(Listener host) {
        if (listener != host) return;
        if (page().route == PHOTO && page().asset != null) page().verifyPhoto = true;
        visible = false;
        listener = null;
        cancelForeground();
        stopChecking();
    }

    private void cancelForeground() {
        Api.Call previous = foreground;
        foreground = null;
        if (previous != null) NETWORK.execute(previous::cancel);
    }

    /** Independent of an in-flight save, so that a late receipt can never uncover a page. */
    void verifyLogin() {
        if (!covered || !visible || disposed || foreground != null || session == null || book == null) return;
        Api.Call call = new Api.Call();
        foreground = call;
        Book expected = book;
        Api.Session who = session;
        int current = Math.max(book.revision, minimumRevision);
        render();
        NETWORK.execute(() -> {
            try {
                Book fresh = call.refresh(who, expected, current, true);
                main.post(() -> {
                    if (foreground != call || !visible || disposed) return;
                    foreground = null;
                    if (!fresh.sameIdentity(book) || !fresh.receipts && book.receipts) {
                        logout("账号或权限已经变化，请重新登录", true);
                        return;
                    }
                    if (fresh.revision < Math.max(book.revision, minimumRevision)) {
                        // A receipt might have arrived after this read began.
                        verifyLogin();
                        return;
                    }
                    covered = false;
                    if (page().route == PHOTO && fresh.canWrite) page().verifyPhoto = false;
                    if (busy()) {
                        minimumRevision = Math.max(minimumRevision, fresh.revision);
                        render();
                    } else receive(fresh, true);
                });
            } catch (Exception | OutOfMemoryError failure) {
                main.post(() -> {
                    if (foreground != call || !visible || disposed) return;
                    foreground = null;
                    if (failure instanceof Api.IdentityChanged) logout("账号或权限已经变化，请重新登录", true);
                    else if (code(failure) == 401) logout("登录已失效，请重新登录", false);
                    else {
                        offline = true;
                        render();
                    }
                });
            }
        });
    }

    void render() { if (listener != null) listener.render(); }
    void status() { if (listener != null) listener.status(); }
    void error(String message) { page().info(message, true); status(); }
    void info(String message) { page().info(message, false); status(); }
    void invalid(Invalid problem) {
        page().info(problem.getMessage(), true);
        page().errorField = problem.field;
        status();
        if (listener != null) listener.fieldError(problem.field, problem.getMessage());
    }

    void push(Page page) {
        if (busy()) return;
        stack.push(page);
        showPage();
    }

    void pop() {
        if (busy()) return;
        if (stack.size() > 1) stack.pop();
        else if (section != 0) { tab(0); return; }
        showPage();
    }

    void tab(int next) {
        if (busy() || book == null) return;
        section = next;
        stack.clear();
        stack.push(sections[next]);
        showPage();
    }

    void showPage() {
        Page target = page();
        if (target == null) return;
        if (book != null && target.route == JOURNAL && target.journal.revision != book.revision) {
            int anchor = target.journal.cursor;
            fetchJournal(target.journal, anchor > 0 && anchor <= book.entries ? anchor : Journal.TOP, false);
        } else if (book != null && target.route == DETAIL && target.revision != book.revision) {
            fetchDetail(target);
        } else render();
    }

    void openRow(JSONObject row) {
        if (busy() || book == null) return;
        Page detail = new Page(DETAIL);
        detail.row = row;
        detail.revision = book.revision;
        push(detail);
    }

    static JSONObject row(Api.Call call, Api.Session who, Book snapshot, int index) throws Exception {
        JSONObject recent = snapshot.recent(index);
        if (recent != null) return recent;
        JSONObject response = call.get(who, "/api/ledger/entry/" + snapshot.revision + "/" + index);
        Book.check(Book.number(response.opt("revision")) == snapshot.revision);
        JSONObject fresh = response.optJSONObject("row");
        snapshot.checkRow(fresh, index);
        return fresh;
    }

    void fetchDetail(Page detail) {
        int seq = detail.row.optInt("i");
        Book snapshot = book;
        Api.Session who = session;
        JSONObject recent = snapshot.recent(seq);
        if (recent != null) {
            detail.row = recent;
            detail.revision = snapshot.revision;
            render();
            return;
        }
        detail.info("", false);
        render();
        work(Mode.READ, "正在核对原单…", call -> row(call, who, snapshot, seq), updated -> {
            detail.row = updated;
            detail.revision = snapshot.revision;
            render();
        }, this::readError);
    }

    void filter(Map<String, String> filters) {
        if (busy() || book == null) return;
        try { fetchJournal(new Journal(filters), Journal.TOP, true); }
        catch (Invalid invalid) { invalid(invalid); }
    }

    void fetchJournal(Journal target, int cursor, boolean switchToJournal) {
        if (busy() || book == null) return;
        Book snapshot = book;
        Api.Session who = session;
        Consumer<Journal.Result> display = result -> {
            boolean reset = target.revision == snapshot.revision || target != sections[1].journal;
            target.accept(result, cursor);
            sections[1].journal = target;
            sections[1].info("", false);
            if (reset || switchToJournal) {
                sections[1].resetPosition = true;
                sections[1].listIndex = sections[1].scroll = 0;
            }
            if (switchToJournal) tab(1);
            else render();
        };
        if (cursor == Journal.TOP && !target.filtered()) {
            display.accept(new Journal.Result(snapshot, snapshot.summary, cursor, false));
            return;
        }
        render();
        work(Mode.READ, "正在查流水…", call -> target.load(call, who, snapshot, cursor), display, this::readError);
    }

    private static boolean confirmPhotoAccess(Api.Call call, Api.Session who, Book expected) throws Exception {
        Book latest = new Book(call.get(who, "/api/ledger/summary"));
        if (!expected.sameIdentity(latest)) throw new Api.Failure(401);
        if (!latest.canWrite) throw new Api.Failure(403);
        if (latest.revision < expected.revision) throw new Api.Failure(409);
        return true;
    }

    void verifyPhoto(Page photo) {
        if (busy() || photo != page() || !photo.verifyPhoto || book == null || !book.canWrite) return;
        Book expected = book;
        Api.Session who = session;
        work(Mode.READ, "正在核对凭证权限…", call -> confirmPhotoAccess(call, who, expected), ok -> {
            photo.verifyPhoto = !visible;
            photo.info("", false);
            render();
        }, failure -> error("本次未能确认凭证权限，请重新核对"));
    }

    void fetchOriginal(String asset, int expectedChars) {
        if (busy() || book == null || !book.canWrite || !asset.matches("[0-9a-f]{32}")) return;
        Api.Session who = session;
        Book expected = book;
        work(Mode.READ, "正在读取原图…", call -> {
            Photos.File file = call.original(who, asset, expectedChars);
            // Access might have been revoked while a slow original was in transit.
            confirmPhotoAccess(call, who, expected);
            return file;
        }, image -> {
            Page page = new Page(PHOTO);
            page.photo = image;
            page.asset = asset;
            page.verifyPhoto = !visible;
            push(page);
        }, failure -> {
            if (failure instanceof Invalid) invalid((Invalid) failure);
            else error(code(failure) == 403 ? "当前没有查看原图的权限" : "暂时无法读取原图，请稍后再试");
        });
    }

    void selectedPhotos(List<Uri> uris) {
        Page destination = picking;
        picking = null;
        if (destination == null || destination != page() || destination.draft == null
                || busy() || session == null || uris.isEmpty()) return;
        Draft draft = destination.draft;
        List<Photos.File> current = new ArrayList<>(draft.images);
        work(Mode.READ, "正在检查所选原图…", call ->
                Photos.load(getApplication().getContentResolver(), uris, current), result -> {
            draft.images.clear();
            draft.images.addAll(result);
            draft.dirty = true;
            destination.info("已选择 " + result.size() + " 张，确认上传后才会保存", false);
            render();
        }, failure -> error(failure instanceof Invalid ? failure.getMessage() : "未能读取照片，请重新选择"));
    }

    void preview(Photos.File photo) {
        if (busy()) return;
        work(Mode.READ, "正在打开照片…", call -> Photos.decode(photo.bytes, 2048), image -> {
            Page page = new Page(PHOTO);
            page.photo = image;
            push(page);
        }, failure -> error("无法预览这张照片，请重新选择"));
    }

    void login(Page page) {
        if (busy() || page != page()) return;
        try {
            String origin = Api.origin(page.get("origin"), BuildConfig.DEBUG);
            boolean combine = page.yes("join");
            JSONObject login;
            if (combine) login = obj("code", joinCode(page.get("code")), "device", "Android");
            else {
                String username = account(page.get("username"));
                String password = Accounts.password(page.get("password"), "password");
                login = obj("username", username, "password", password, "device", "Android");
            }
            page.info("", false);
            work(Mode.LOGIN, combine ? "正在加入账本…" : "正在登录…", call -> {
                JSONObject result = call.send(origin, null, combine ? "/api/join" : "/api/login",
                        new Api.Payload(login), null);
                return new Api.Session(origin, string(result, "token"), null, -1, BuildConfig.DEBUG);
            }, this::connect, failure -> {
                int status = code(failure);
                if (status == 401 || status == 400)
                    error(combine ? "加入码无效或已过期，请核对数字或重新授权" : "账号或密码不正确，请核对后再试");
                else if (status == 429) error("尝试次数过多，请稍后再试");
                else if (combine) error("连接未完成。请先让管理账本的人核对已登录设备，再决定是否重新加入");
                else error("暂时无法连接，请检查账本地址和网络");
            });
        } catch (Invalid problem) { invalid(problem); }
    }

    private void connect(Api.Session identity) {
        boolean restoring = page().route == BOOT;
        boolean needsStorage = !restoring || temporary;
        if (!restoring) shared = page().yes("shared");
        boolean memoryOnly = shared;
        session = identity;
        if (restoring) page().info("", false);
        else {
            stack.clear();
            stack.push(new Page(BOOT));
            render();
        }
        work(Mode.LOGIN, "正在核对账本…", call -> {
            // The restored record was authenticated on read. Persist again before every new operation.
            boolean safe = !needsStorage || (memoryOnly
                    ? STORAGE.submit(() -> session == identity && !disposed && vault.clear()).get()
                    : persist(identity));
            main.post(() -> { if (identity == session) temporary = !safe; });
            return new Book(call.get(identity, "/api/ledger/summary"));
        }, this::receive, failure -> connectionFailed());
    }

    private void connectionFailed() {
        offline = true;
        page().info("账本暂时无法读取。请检查网络，也可以更换账本地址。", true);
        render();
    }

    private void toLogin(String reason, String address, boolean join) {
        cancelForeground();
        covered = false;
        stopChecking();
        session = null;
        book = null;
        submissions.clear();
        reports.clear();
        picking = null;
        temporary = offline = shared = false;
        checked = null;
        failures = minimumRevision = section = 0;
        stack.clear();
        java.util.Arrays.fill(sections, null);
        Page login = new Page(LOGIN).with("origin", address.isEmpty() ? BuildConfig.SERVICE_ORIGIN : address)
                .with("join", join);
        login.info(reason, !reason.isEmpty());
        stack.push(login);
        render();
    }

    void logout(String reason, boolean remote) {
        Api.Session old = session;
        if (pending()) reason = "上次保存结果仍待核对。请登录后按原单和操作时间查账，勿重复记账。";
        else if (page().draft != null && page().draft.kind == Draft.Kind.PAYMENT && page().draft.dirty)
            reason += "\n这笔" + (page().draft.type == 5 ? "收款" : "付款") + "没有提交，已清除本机草稿。";
        else if (stack.stream().anyMatch(screen -> screen.draft != null && screen.draft.dirty))
            reason += "\n已清除本机未提交的草稿。";
        if (working != null) cancelWork();
        boolean paired = book != null && book.paired;
        if (paired) reason += "\n请向管理账本的人索取新的加入码。";
        toLogin(reason, old == null ? "" : old.origin, paired);
        Page login = page();
        String message = reason;
        STORAGE.execute(() -> {
            if (!vault.clear()) main.post(() -> {
                if (!disposed && page() == login && session == null)
                    error(message + "\n本机安全记录可能未清除，请从其他设备撤销本次登录。");
            });
        });
        if (remote && old != null) revoke(old);
    }

    private void revoke(Api.Session old) {
        NETWORK.execute(() -> {
            try { new Api.Call().post(old, "/api/logout", obj()); }
            catch (Exception ignored) { /* A device owner can revoke an unreachable session separately. */ }
        });
    }

    boolean persist(Api.Session value) throws Exception {
        // A cancelled login may still be waiting on the storage executor.
        return STORAGE.submit(() -> session == value && !disposed && (shared || vault.save(value))).get();
    }

    void markComplete() {
        if (!pending()) return;
        Api.Session cleared = session.pending(null, -1);
        session = cleared;
        if (shared) return;
        STORAGE.execute(() -> {
            boolean safe = vault.save(cleared);
            main.post(() -> {
                if (session == cleared && !safe) {
                    temporary = true;
                    render();
                }
            });
        });
    }

    void receive(Book fresh) {
        receive(fresh, false);
    }

    private void receive(Book fresh, boolean resumed) {
        if (book != null && !fresh.sameIdentity(book)) {
            logout("账号或权限已经变化，请重新登录", true);
            return;
        }
        if (book != null && fresh.revision < book.revision) {
            failedToSync();
            return;
        }
        boolean first = book == null;
        boolean recovered = offline;
        boolean changed = first || fresh.revision != book.revision || fresh.receipts != book.receipts
                || !fresh.workHeader().equals(book.workHeader());
        book = fresh;
        checked = Instant.now();
        offline = false;
        failures = 0;
        if (first) {
            sections[0] = new Page(HOME);
            sections[1] = new Page(JOURNAL);
            sections[2] = new Page(CARDS);
            sections[3] = new Page(ME);
            tab(0);
            if (pending()) submissions.check();
        } else if (recovered && pending() && page().route == PENDING) {
            if (resumed) render();
            submissions.check();
        } else if (changed && !page().preservesInput()) {
            if (page().route == PHOTO && !fresh.canWrite) stack.pop();
            if (page().route == REPORT && page().row != null
                    && page().get("from").equals(string(page().row, "from"))
                    && page().get("to").equals(string(page().row, "to"))) {
                render();
                reports.load(page());
            } else showPage();
        } else if (resumed) render();
        else status();
        schedule();
    }

    void refresh(boolean force) {
        if (!visible || covered || disposed || session == null || busy()) return;
        if (checking != null) {
            if (!force || manualCheck) return;
            stopChecking();
        }
        if (book == null) { connect(session); return; }
        main.removeCallbacks(tick);
        Api.Call call = new Api.Call();
        checking = call;
        Api.Session who = session;
        int current = Math.max(book.revision, minimumRevision);
        Book expected = book;
        boolean full = force || behind() || offline;
        call.workHeader = expected.workHeader();
        pollStarted = android.os.SystemClock.elapsedRealtime();
        manualCheck = force;
        if (force) status();
        NETWORK.execute(() -> {
            try {
                Book snapshot = call.refresh(who, expected, current, full);
                main.post(() -> {
                    if (call != checking || who != session || disposed) return;
                    checking = null;
                    if (snapshot != null) receive(snapshot);
                    else {
                        checked = Instant.now();
                        boolean recovered = offline;
                        offline = false;
                        failures = 0;
                        if (recovered && pending() && page().route == PENDING) submissions.check();
                        else status();
                        schedule();
                    }
                });
            } catch (Exception | OutOfMemoryError failure) {
                main.post(() -> {
                    if (call != checking || who != session || disposed) return;
                    checking = null;
                    if (failure instanceof Api.IdentityChanged) logout("账号或权限已经变化，请重新登录", true);
                    else if (code(failure) == 401) logout("登录已失效，请重新登录", false);
                    else failedToSync();
                });
            }
        });
    }

    private void failedToSync() {
        offline = true;
        failures = Math.min(6, failures + 1);
        status();
        schedule();
    }

    private void schedule() {
        main.removeCallbacks(tick);
        if (visible && !covered && !disposed && !busy() && checking == null && session != null && book != null) {
            long elapsed = pollStarted == 0 ? 0 : android.os.SystemClock.elapsedRealtime() - pollStarted;
            long delay = failures == 0 ? Math.max(450, ThreadLocalRandom.current().nextInt(1050, 1281) - elapsed) :
                    Math.min(29000, 1200 << failures) + ThreadLocalRandom.current().nextInt(1001);
            pollStarted = 0;
            main.postDelayed(tick, delay);
        }
    }

    private void stopChecking() {
        pollStarted = 0;
        main.removeCallbacks(tick);
        if (checking != null) {
            Api.Call old = checking;
            checking = null;
            if (old.abandon()) NETWORK.execute(old::cancel);
        }
    }

    void cancel() {
        if (!cancellable()) return;
        cancelWork();
        if (page().route == BOOT && pending()) {
            page().info("已暂停连接。上次保存的结果还没核对，请重新连接。", true);
            render();
        } else if (page().route == BOOT && session != null) logout("已取消连接，请核对地址", true);
        else if (page().route == LOGIN && page().yes("join"))
            info("已取消。若加入码不能再用，请管理账本的人核对设备。");
        else info("已取消");
        schedule();
    }

    private void cancelWork() {
        Api.Call old = working;
        finishWork();
        if (old != null && old.abandon()) NETWORK.execute(old::cancel);
    }

    private void finishWork() {
        main.removeCallbacks(offerCheck);
        slowSave = false;
        working = null;
        mode = null;
        busyText = "";
    }

    void progress(Api.Call request, int value) {
        main.post(() -> {
            if (working == request && !disposed) {
                busyText = "正在上传原图 " + value + "%";
                status();
            }
        });
    }

    <T> void work(Mode type, String progress, Worker<T> task, Consumer<T> success, Consumer<Throwable> failed) {
        if (busy() || disposed) return;
        stopChecking();
        mode = type;
        busyText = progress;
        Api.Call request = new Api.Call();
        working = request;
        status();
        NETWORK.execute(() -> {
            try {
                T result = task.run(request);
                main.post(() -> {
                    if (request != working || disposed) {
                        if (result instanceof Api.Session) revoke((Api.Session) result);
                        return;
                    }
                    finishWork();
                    success.accept(result);
                    status();
                    schedule();
                });
            } catch (Exception | OutOfMemoryError failure) {
                main.post(() -> {
                    if (request != working || disposed) return;
                    finishWork();
                    if (session != null && code(failure) == 401) logout("登录已失效，请重新登录", false);
                    else failed.accept(failure);
                    status();
                    schedule();
                });
            }
        });
    }

    static int code(Throwable error) { return error instanceof Api.Failure ? ((Api.Failure) error).status : 0; }

    void readError(Throwable failure) {
        if (code(failure) == 409) {
            error("账本有更新，请核对后再查");
            refresh(true);
        } else if (code(failure) == 403) error("当前没有查看权限，请联系管理账本的人");
        else if (code(failure) == 400 || code(failure) == 404) error("当前服务不支持这项查询，请联系管理账本的人");
        else error("暂时无法读取，请检查网络后重试");
    }

    @Override protected void onCleared() {
        visible = false;
        disposed = true;
        listener = null;
        cancelForeground();
        stopChecking();
        cancelWork();
        submissions.clear();
        reports.clear();
        stack.clear();
        super.onCleared();
    }
}
