package org.goldledger.nativeapp;

import android.app.Dialog;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.res.Configuration;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.MenuItem;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.PickVisualMediaRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.OneShotPreDrawListener;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.core.widget.NestedScrollView;
import androidx.fragment.app.DialogFragment;
import androidx.lifecycle.ViewModelProvider;

import com.google.android.material.appbar.MaterialToolbar;
import com.google.android.material.bottomnavigation.BottomNavigationView;
import com.google.android.material.button.MaterialButton;
import com.google.android.material.card.MaterialCardView;
import com.google.android.material.navigation.NavigationBarView;
import com.google.android.material.progressindicator.CircularProgressIndicator;
import com.google.android.material.textview.MaterialTextView;

import java.util.List;

import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.ViewGroup.LayoutParams.WRAP_CONTENT;
import static org.goldledger.nativeapp.Page.Route.*;
import static org.goldledger.nativeapp.Values.*;

public final class MainActivity extends AppCompatActivity implements LedgerModel.Listener {
    private static final String[] TABS = {"首页", "流水", "存料卡", "我的"};
    private static final int[] ICONS = {R.drawable.ic_home, R.drawable.ic_ledger, R.drawable.ic_cards, R.drawable.ic_account};
    private LedgerModel model;
    private final ActivityResultLauncher<PickVisualMediaRequest> photos =
            registerForActivityResult(new ActivityResultContracts.PickMultipleVisualMedia(Photos.MAX_COUNT),
                    selected -> model.selectedPhotos(selected));
    private final ActivityResultLauncher<String> export =
            registerForActivityResult(new ActivityResultContracts.CreateDocument("text/csv"), uri -> model.reports.save(uri));
    private final OnBackPressedCallback callback = new OnBackPressedCallback(false) {
        @Override public void handleOnBackPressed() { back(); }
    };

    private FrameLayout root;
    private Ui ui;
    private LinearLayout screen;
    private MaterialToolbar header;
    private BottomNavigationView navigation;
    private Dialog modal;
    private DialogFragment picker;
    private MaterialTextView noticeText, busyText;
    private MaterialButton noticeAction, cancel;
    private LinearLayout notice;
    private FrameLayout shield;
    private boolean keyboard, attached, capturedOnStop, inlineNotice;
    private boolean gateBusy;
    private boolean startupReported;
    private static final String READING = "reading";
    private static final String SIZE = "size";
    int readingSize;

    @Override protected void attachBaseContext(Context base) {
        Object size = base.getSharedPreferences(READING, MODE_PRIVATE).getAll().get(SIZE);
        readingSize = size instanceof Integer ? (Integer) size : 0;
        if (readingSize != 125 && readingSize != 150 && readingSize != 200) readingSize = 0;
        // The app setting is a minimum. Never reduce the user's system text size.
        float minimum = readingSize / 100f;
        if (minimum > base.getResources().getConfiguration().fontScale) {
            Configuration override = new Configuration();
            override.fontScale = minimum;
            base = base.createConfigurationContext(override);
        }
        super.attachBaseContext(base);
    }

    void changeReadingSize(int size) {
        if (size == readingSize || !attached || model.busy()) return;
        getSharedPreferences(READING, MODE_PRIVATE).edit().putInt(SIZE, size).apply();
        recreate();
    }

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        EdgeToEdge.enable(this);
        if (!BuildConfig.DEBUG) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        model = new ViewModelProvider(this).get(LedgerModel.class);
        getOnBackPressedDispatcher().addCallback(this, callback);
        root = new FrameLayout(this);
        root.setSaveFromParentEnabled(false);
        privateContent(root);
        root.setBackgroundColor(getColor(R.color.surface));
        setContentView(root);
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            keyboard = insets.isVisible(WindowInsetsCompat.Type.ime());
            adapt();
            return WindowInsetsCompat.CONSUMED;
        });
        if (state != null) {
            androidx.fragment.app.Fragment old = getSupportFragmentManager().findFragmentByTag("picker");
            if (old instanceof DialogFragment) ((DialogFragment) old).dismissAllowingStateLoss();
        }
    }

    @Override protected void onStart() {
        super.onStart();
        attached = true;
        model.attach(this);
    }

    @Override protected void onStop() {
        if (ui != null && !model.covered()) ui.capture();
        capturedOnStop = true;
        attached = false;
        // A resumed activity creates a new screen. A prior dialog may not act on that screen.
        dismissPrompts();
        root.removeAllViews();
        ui = null;
        shield = null;
        screen = null;
        model.detach(this);
        super.onStop();
    }

    @Override protected void onDestroy() {
        dismissPrompts();
        super.onDestroy();
    }

    boolean live(Ui candidate) {
        return attached && candidate == ui && !isFinishing() && !isDestroyed();
    }

    void hideKeyboard() {
        if (root == null) return;
        new WindowInsetsControllerCompat(getWindow(), root).hide(WindowInsetsCompat.Type.ime());
        View focused = getCurrentFocus();
        if (focused != null) focused.clearFocus();
    }

    boolean canPrompt() {
        return !isFinishing() && !isDestroyed() && !getSupportFragmentManager().isStateSaved()
                && (modal == null || !modal.isShowing()) && (picker == null || !picker.isAdded());
    }

    private static void privateContent(View view) {
        view.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        if (android.os.Build.VERSION.SDK_INT >= 30)
            view.setImportantForContentCapture(View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS);
    }

    void present(Dialog dialog) {
        if (!canPrompt()) return;
        modal = dialog;
        if (!BuildConfig.DEBUG && dialog.getWindow() != null)
            dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        dialog.setOnDismissListener(result -> { if (modal == dialog) modal = null; });
        dialog.show();
        if (dialog.getWindow() != null) privateContent(dialog.getWindow().getDecorView());
    }

    void present(DialogFragment dialog) {
        if (!canPrompt()) return;
        picker = dialog;
        dialog.showNow(getSupportFragmentManager(), "picker");
        if (dialog.getDialog() != null && dialog.getDialog().getWindow() != null) {
            android.view.Window window = dialog.getDialog().getWindow();
            if (!BuildConfig.DEBUG) window.addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            privateContent(window.getDecorView());
        }
    }

    private void dismissPrompts() {
        if (modal != null) modal.dismiss();
        if (picker != null && picker.isAdded()) picker.dismissAllowingStateLoss();
        modal = null;
        picker = null;
    }

    void pick() {
        if (model.picking != null || model.busy() || model.page().route != FORM) return;
        model.picking = model.page();
        try {
            photos.launch(new PickVisualMediaRequest.Builder()
                    .setMediaType(ActivityResultContracts.PickVisualMedia.ImageOnly.INSTANCE).build());
        } catch (ActivityNotFoundException | SecurityException ex) {
            model.picking = null;
            model.error("系统照片选择器暂不可用，请检查相册或文件应用");
        }
    }

    private void back() {
        if (model.covered()) { moveTaskToBack(true); return; }
        if (model.cancellable()) { model.cancel(); return; }
        if (model.busy()) return;
        Page page = model.page();
        if (page.route == FORM && page.draft.dirty) {
            ui.prompts.confirm("这笔还没保存", "放弃后将清除本次输入和已选凭证。", "放弃这笔",
                    "继续填写", true, model::pop);
        } else if (page.route == DECLINE && !page.get("reason").trim().isEmpty()) {
            ui.prompts.confirm("驳回原因还没提交", "返回会清除刚填写的原因，不会驳回申请。", "放弃填写",
                    "继续填写", true, model::pop);
        } else if (page.route == RESULT && !page.get("returnField").isEmpty() && !model.behind()) {
            model.submissions.returnToForm(page);
        } else if (page.route == PENDING) {
            model.tab(0);
        } else model.pop();
    }

    private String title(Page page) {
        switch (page.route) {
            case HOME: return "黄金账户";
            case JOURNAL: return "流水";
            case FILTER: return "查找流水";
            case REPORT: return "进销存汇总";
            case CARDS: return "存料卡";
            case CARD: return "档案详情";
            case ME: return "我的";
            case CHOOSE: return "记一笔";
            case FORM: return page.draft.kind == Draft.Kind.CREATE ? Book.TYPES[page.draft.type] : page.draft.title();
            case REVIEW: return "核对这一笔";
            case REBASE: return "核对变化";
            case DETAIL: return "原单详情";
            case RESULT: return "保存结果";
            case PENDING: return "结果待确认";
            case DEVICES: return "已登录设备";
            case WORK: return model.book.owner ? "审核与复核" : "我的提交";
            case WORK_ITEM: return "核对申请";
            case DECLINE: return "驳回申请";
            case INVITE: return "添加设备";
            case CODE: return "加入码";
            case PASSWORD: return "修改密码";
            case PHOTO: return "查看凭证";
            default: return "黄金账户";
        }
    }

    private void toolbar(Page page) {
        header = null;
        if (page.route == LOGIN || page.route == BOOT) return;
        header = new MaterialToolbar(this);
        header.setContentInsetsRelative(ui.dp(ui.margin), ui.dp(6));
        header.setBackgroundColor(ui.color(R.color.surface));
        header.setTitleTextColor(ui.color(R.color.ink));
        header.setTitle(title(page));
        header.setMinimumHeight(ui.dp(56));
        if (model.stack.size() > 1) {
            header.setNavigationIcon(R.drawable.ic_back);
            header.setNavigationContentDescription("返回");
            header.setNavigationOnClickListener(button -> back());
        } else {
            MenuItem item = header.getMenu().add("重新核对账本");
            item.setIcon(R.drawable.ic_refresh);
            item.setContentDescription("重新核对账本");
            item.setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM);
            item.setOnMenuItemClickListener(view -> {
                if (!model.busy()) model.refresh(true);
                return true;
            });
        }
        ui.add(screen, header, 0);
    }

    private void navigation() {
        navigation = null;
        if (model.stack.size() != 1 || model.book == null) return;
        BottomNavigationView bar = new BottomNavigationView(this);
        bar.setLabelVisibilityMode(NavigationBarView.LABEL_VISIBILITY_LABELED);
        bar.setItemHorizontalTranslationEnabled(false);
        bar.setLabelFontScalingEnabled(true);
        bar.setLabelMaxLines(2);
        android.content.res.Configuration config = getResources().getConfiguration();
        if (config.screenHeightDp < 420 && config.screenWidthDp >= 560) {
            bar.setItemIconGravity(NavigationBarView.ITEM_ICON_GRAVITY_START);
            bar.setItemPaddingTop(ui.dp(4));
            bar.setItemPaddingBottom(ui.dp(4));
            bar.setMinimumHeight(ui.dp(56));
        }
        bar.setBackgroundColor(ui.color(R.color.paper));
        bar.setItemActiveIndicatorColor(ui.tint(R.color.tinted));
        bar.setItemActiveIndicatorEnabled(true);
        boolean tight = config.screenWidthDp < 188 * ui.font;
        bar.setItemTextAppearanceActive(tight ? R.style.NavTitleCompact : R.style.NavTitleActive);
        bar.setItemTextAppearanceInactive(tight ? R.style.NavTitleCompact : R.style.NavTitle);
        bar.setItemTextAppearanceActiveBoldEnabled(true);
        ColorStateList colors = new ColorStateList(new int[][]{{android.R.attr.state_checked}, {}},
                new int[]{ui.color(R.color.primary), ui.color(R.color.secondary)});
        bar.setItemTextColor(colors);
        bar.setItemIconTintList(colors);
        for (int i = 0; i < TABS.length; i++) bar.getMenu().add(0, i + 1, i, TABS[i]).setIcon(ICONS[i]);
        bar.setSelectedItemId(model.section + 1);
        bar.setOnItemSelectedListener(item -> {
            if (model.busy()) return false;
            if (model.section != item.getItemId() - 1) model.tab(item.getItemId() - 1);
            return true;
        });
        ui.add(screen, bar, 0);
        navigation = bar;
    }

    private void banner() {
        inlineNotice = getResources().getConfiguration().screenHeightDp < 520 || ui.font > 1.35f;
        notice = ui.column();
        notice.setVisibility(View.GONE);
        notice.setPadding(ui.dp(ui.margin), ui.dp(6), ui.dp(ui.margin), ui.dp(6));
        noticeText = ui.text(notice, "", 16, R.color.on_tinted, true, 0);
        noticeText.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        noticeAction = ui.add(notice, ui.button("", 0, false, false, () -> {}), 4);
        if (inlineNotice) ui.statusBanner = notice;
        ui.add(inlineNotice ? ui.content : screen, notice, 0);
    }

    private void overlay() {
        shield = new FrameLayout(this);
        shield.setBackgroundColor(Color.argb(110, 10, 25, 22));
        shield.setClickable(true);
        shield.setFocusable(true);
        shield.setFocusableInTouchMode(true);
        shield.setVisibility(View.GONE);
        shield.setPadding(ui.dp(24), ui.dp(12), ui.dp(24), ui.dp(12));
        NestedScrollView scroll = new NestedScrollView(this);
        MaterialCardView card = ui.card(R.color.paper);
        LinearLayout panel = ui.column();
        int pad = ui.dp(18);
        panel.setPadding(pad, pad, pad, pad);
        CircularProgressIndicator progress = new CircularProgressIndicator(this);
        progress.setIndeterminate(true);
        progress.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT);
        lp.gravity = Gravity.CENTER_HORIZONTAL;
        panel.addView(progress, lp);
        busyText = ui.text(panel, "", 20, R.color.ink, true, 12);
        busyText.setGravity(Gravity.CENTER);
        busyText.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        cancel = ui.add(panel, ui.button("取消", 0, false, false, () -> {}), 14);
        cancel.setOnClickListener(button -> {
            if (button != cancel) return;
            if (model.canCheckSaving()) model.checkSaving();
            else model.cancel();
        });
        card.addView(panel, MATCH_PARENT, WRAP_CONTENT);
        scroll.addView(card, MATCH_PARENT, WRAP_CONTENT);
        shield.addView(scroll, new FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT, Gravity.CENTER));
        root.addView(shield, MATCH_PARENT, MATCH_PARENT);
    }

    private void coveredPage() {
        dismissPrompts();
        hideKeyboard();
        callback.setEnabled(true);
        root.removeAllViews();
        shield = null;
        screen = null;
        ui = new Ui(this, model);
        Ui gate = ui;
        capturedOnStop = true;
        NestedScrollView scroll = new NestedScrollView(this);
        LinearLayout panel = gate.column();
        int pad = gate.dp(20);
        panel.setPadding(pad, pad, pad, pad);
        boolean verifying = model.verifyingLogin();
        gateBusy = model.busy();
        if (verifying) {
            CircularProgressIndicator progress = new CircularProgressIndicator(this);
            progress.setIndeterminate(true);
            panel.addView(progress);
        }
        MaterialTextView title = gate.text(panel, verifying ? "正在核对登录…" : "账本已遮挡",
                24, R.color.ink, true, 12);
        title.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        ViewCompat.setAccessibilityHeading(title, true);
        if (!verifying) {
            gate.text(panel, "暂时无法核对登录。填写的内容还在，请连网后再试。", 18, R.color.secondary, false, 12);
            MaterialButton retry = gate.button("重新核对", 0, true, false, model::verifyLogin);
            retry.setOnClickListener(view -> {
                if (live(gate) && model.covered()) model.verifyLogin();
            });
            gate.add(panel, retry, 22);
            if (model.busy()) {
                gate.text(panel, "还有操作正在进行，请稍候。", 18, R.color.secondary, false, 12);
            } else {
                gate.add(panel, gate.button("退出登录", 0, false, true, () -> gate.prompts.confirm(
                        "退出登录？", "退出会清除本机草稿。如有未确认的保存，请登录后先查流水，勿重复记账。",
                        "清除并退出", "继续保留", true, () -> {
                            if (model.covered()) model.logout("本机已退出。请管理者核对已登录设备。", true);
                        })), 12);
            }
        }
        scroll.addView(panel, MATCH_PARENT, WRAP_CONTENT);
        int width = getResources().getConfiguration().screenWidthDp;
        root.addView(scroll, new FrameLayout.LayoutParams(width > 560 ? gate.dp(560) : MATCH_PARENT,
                WRAP_CONTENT, Gravity.CENTER));
    }

    @Override public void render() {
        if (isFinishing() || isDestroyed() || model.page() == null) return;
        if (model.covered()) { coveredPage(); return; }
        Page page = model.page();
        if (ui != null) {
            if (!capturedOnStop) ui.capture();
            if (ui.page != page) {
                dismissPrompts();
                hideKeyboard();
            }
        }
        capturedOnStop = false;
        root.removeAllViews();
        ui = new Ui(this, model);
        screen = ui.column();
        int width = getResources().getConfiguration().screenWidthDp;
        root.addView(screen, new FrameLayout.LayoutParams(width > 800 ? ui.dp(800) : MATCH_PARENT,
                MATCH_PARENT, Gravity.CENTER_HORIZONTAL));
        toolbar(page);
        if (page.route != BOOT || !page.message.isEmpty()) banner();
        else {
            notice = null;
            noticeAction = null;
            noticeText = null;
        }
        screen.addView(ui.body, new LinearLayout.LayoutParams(MATCH_PARENT, 0, 1));
        ui.add(screen, ui.footer, 0);
        navigation();
        switch (page.route) {
            case BOOT: case LOGIN: case ME: case DEVICES: case INVITE: case CODE: case PASSWORD:
                new AccessViews(ui).show();
                break;
            case HOME: case JOURNAL: case FILTER: case REPORT: case CARD: case CARDS: case DETAIL: case PHOTO:
                new ReadingViews(ui).show();
                break;
            case WORK: case WORK_ITEM: case DECLINE: new WorkViews(ui).show(); break;
            default: new WritingViews(ui).show();
        }
        ui.finish();
        // Avoid constructing a second Material view tree on every navigation or refresh.
        shield = null;
        busyText = null;
        cancel = null;
        status();
        reportWhenUsable(ui);
        String file = model.reports.filename(page);
        if (file != null) {
            try { export.launch(file); }
            catch (ActivityNotFoundException | SecurityException ex) {
                model.reports.clear();
                model.error("没有可用的系统文件选择器，请检查文件应用");
            }
        }
    }

    // The opening screen is not usable until the login form or a confirmed home page is drawn.
    private void reportWhenUsable(Ui target) {
        if (startupReported || (target.page.route != LOGIN && target.page.route != HOME)) return;
        OneShotPreDrawListener.add(screen, () -> root.post(() -> {
            if (startupReported || !live(target) || model.page() != target.page || model.busy()
                    || model.covered() || !screen.isShown()) return;
            if (target.page.route == HOME && (model.behind() || model.offline || model.pending())) return;
            startupReported = true;
            reportFullyDrawn();
        }));
    }

    private void adapt() {
        if (ui == null || screen == null) return;
        boolean narrow = getResources().getConfiguration().screenHeightDp < 500;
        if (header != null) header.setVisibility(keyboard && (narrow || ui.font > 1.25) ? View.GONE : View.VISIBLE);
        if (navigation != null) navigation.setVisibility(keyboard ? View.GONE : View.VISIBLE);
    }

    private static void label(TextView view, String text) {
        if (!view.getText().toString().equals(text)) view.setText(text);
    }

    @Override public void status() {
        if (model.covered()) {
            if (!model.verifyingLogin() && !model.busy() && attached && ui != null && gateBusy) coveredPage();
            return;
        }
        if (ui == null || ui.page != model.page() || screen == null) return;
        callback.setEnabled(model.busy() || model.hasBack());
        boolean active = model.busy();
        if (ui.openingStatus != null) {
            if (active) label(ui.openingStatus, model.busyText);
            ui.openingCancel.setVisibility(model.cancellable() ? View.VISIBLE : View.GONE);
            return;
        }
        if (active && shield == null) overlay();
        boolean showShield = active && shield.getVisibility() != View.VISIBLE;
        if (shield != null) shield.setVisibility(active ? View.VISIBLE : View.GONE);
        screen.setDescendantFocusability(active ? ViewGroup.FOCUS_BLOCK_DESCENDANTS
                : ViewGroup.FOCUS_BEFORE_DESCENDANTS);
        screen.setImportantForAccessibility(active ? View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
                : View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
        if (active) {
            boolean delayed = model.canCheckSaving();
            label(busyText, model.busyText + (delayed ? "\n等待较久，可以先核对这笔是否已保存。" : ""));
            label(cancel, delayed ? "先核对结果" : "取消");
            cancel.setVisibility(model.cancellable() || delayed ? View.VISIBLE : View.GONE);
            if (showShield) {
                // A hardware keyboard must not edit a field hidden behind a pending action.
                if (getCurrentFocus() instanceof android.widget.EditText) hideKeyboard();
                if (model.cancellable() && !root.isInTouchMode()) cancel.requestFocus();
                else shield.requestFocus();
            }
        }
        if (ui.clock != null) label(ui.clock,
                model.manuallyChecking() ? "正在核对…" : "上次核对 " + lastChecked(model.checked));
        Page page = model.page();
        String message = page.message;
        boolean warning = page.warning;
        String action = "";
        Runnable click = null;
        if (model.book != null && !active) {
            if (model.pending() && page.route != PENDING) {
                message = "结果待确认，请先核对，别再记一笔";
                action = "核对结果";
                click = model.submissions::check;
                warning = true;
            } else if (model.offline) {
                message = page.route == RESULT ? (page.id("ticket") > 0 && page.row == null ?
                        "已收到申请结果，尚未入账。请勿重复提交" : "已保存，最新结存暂未取到") :
                        "连接中断 · 上次核对 " + lastChecked(model.checked);
                action = "重新连接";
                click = () -> model.refresh(true);
                warning = true;
            } else if (page.draft != null && !model.pending() && page.route != REBASE
                    && page.draft.requiresCheck(model.book)) {
                if (message.isEmpty()) message = "这笔涉及的记录有变化。输入仍在，请核对。";
                action = "查看变化";
                click = () -> model.submissions.inspect(page.draft);
                warning = true;
            } else if (page.draft != null && page.route != REBASE && message.isEmpty()
                    && page.draft.base.revision != model.book.revision) {
                message = "其他人刚记了账。这笔可以继续，结存以保存结果为准。";
                warning = false;
            } else if (model.manuallyChecking() && ui.clock == null) {
                message = "正在核对账本…";
                warning = false;
            } else if (model.behind() && page.route != RESULT) {
                message = "正在核对最新结存…";
                warning = false;
            } else if (message.isEmpty() && model.temporary) {
                message = model.shared ? "未能清除本机旧登录，暂时不能记账。请在其他设备核对并撤销旧登录。"
                        : "本次仅临时登录，暂时不能记账。请检查系统安全存储。";
                warning = true;
            }
        }
        boolean announce = !active && inlineNotice && !message.isEmpty() && warning && !keyboard
                && (!message.equals(page.message) || !ui.wrappers.containsKey(page.errorField))
                && (notice.getVisibility() == View.GONE || !message.contentEquals(noticeText.getText()));
        int nextVisibility = message.isEmpty() || active ? View.GONE : View.VISIBLE;
        if (keyboard && !active && (notice.getVisibility() != nextVisibility
                || nextVisibility == View.VISIBLE && (!message.contentEquals(noticeText.getText())
                || (click != null) != (noticeAction.getVisibility() == View.VISIBLE)
                || click != null && !action.contentEquals(noticeAction.getText())))) {
            ui.keepEditorInPlace();
        }
        notice.setVisibility(nextVisibility);
        if (!message.isEmpty()) {
            notice.setBackgroundColor(ui.color(warning ? R.color.caution_surface : R.color.tinted));
            noticeText.setTextColor(ui.color(warning ? R.color.caution : R.color.on_tinted));
            label(noticeText, message);
            noticeAction.setVisibility(click == null ? View.GONE : View.VISIBLE);
            if (click != null) {
                label(noticeAction, action);
                ui.click(noticeAction, click);
            }
            if (announce) {
                View target = notice;
                target.post(() -> {
                    if (target != notice || !target.isShown() || keyboard) return;
                    int height = Math.min(target.getHeight(), Math.max(1, ui.body.getHeight() - ui.dp(8)));
                    target.requestRectangleOnScreen(new android.graphics.Rect(0, 0, target.getWidth(), height), true);
                });
            }
        }
        adapt();
    }

    @Override public void fieldError(String key, String message) {
        if (ui != null) ui.fieldError(key, message);
    }
}
