package org.goldledger.nativeapp;

import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.Drawable;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.appcompat.content.res.AppCompatResources;
import androidx.core.view.OneShotPreDrawListener;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.core.widget.NestedScrollView;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import com.google.android.material.button.MaterialButton;
import com.google.android.material.button.MaterialButtonToggleGroup;
import com.google.android.material.card.MaterialCardView;
import com.google.android.material.checkbox.MaterialCheckBox;
import com.google.android.material.textfield.TextInputEditText;
import com.google.android.material.textfield.TextInputLayout;
import com.google.android.material.textview.MaterialTextView;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.ViewGroup.LayoutParams.WRAP_CONTENT;

/** Shared Material components with wrapping text, explicit labels and real system text fields. */
final class Ui {
    static final int TEXT = InputType.TYPE_CLASS_TEXT;
    static final int PRIVATE = TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD;
    static final int DECIMAL = InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL;
    static final int SIGNED = DECIMAL | InputType.TYPE_NUMBER_FLAG_SIGNED;
    static final int CODE = InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD;
    static final int ADDRESS = TEXT | InputType.TYPE_TEXT_VARIATION_URI;
    static final int MULTILINE = TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE;

    final MainActivity host;
    final LedgerModel app;
    final Page page;
    final Prompts prompts;
    final LinearLayout content;
    final LinearLayout body;
    final LinearLayout footer;
    final Map<String, View> fields = new HashMap<>();
    final Map<String, TextInputLayout> wrappers = new HashMap<>();
    final List<Line> items = new ArrayList<>();
    final float font;
    final boolean compact, stacked;
    final int margin;

    MaterialTextView clock;
    View statusBanner;
    MaterialButton primary;
    View bottomContent;
    MaterialTextView openingStatus;
    MaterialButton openingCancel;
    private NestedScrollView scroller;
    private RecyclerView list;
    private LinearLayoutManager rows;
    private boolean listMode;

    Ui(MainActivity host, LedgerModel app) {
        this.host = host;
        this.app = app;
        page = app.page();
        prompts = new Prompts(this);
        android.content.res.Configuration config = host.getResources().getConfiguration();
        font = config.fontScale;
        compact = config.screenWidthDp <= 360;
        stacked = config.screenWidthDp < 340 || font > 1.22f;
        margin = compact ? 14 : 20;
        content = column();
        content.setPadding(dp(margin), dp(8), dp(margin), dp(18));
        body = column();
        footer = column();
        footer.setPadding(dp(margin), dp(8), dp(margin), dp(10));
        footer.setVisibility(View.GONE);
    }

    boolean active() { return host.live(this) && app.page() == page && !app.busy(); }
    void click(View v, Runnable action) {
        v.setFilterTouchesWhenObscured(true);
        v.setOnClickListener(view -> { if (active()) action.run(); });
    }

    int dp(int points) { return Math.round(points * host.getResources().getDisplayMetrics().density); }
    int color(int resource) { return host.getColor(resource); }
    ColorStateList tint(int resource) { return ColorStateList.valueOf(color(resource)); }

    LinearLayout column() {
        LinearLayout view = new LinearLayout(host);
        view.setOrientation(LinearLayout.VERTICAL);
        return view;
    }

    LinearLayout row() {
        LinearLayout view = new LinearLayout(host);
        view.setOrientation(LinearLayout.HORIZONTAL);
        view.setGravity(Gravity.CENTER_VERTICAL);
        return view;
    }

    <V extends View> V add(LinearLayout parent, V child, int top) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT);
        params.topMargin = dp(top);
        parent.addView(child, params);
        return child;
    }

    <V extends View> V add(V child, int top) { return add(content, child, top); }

    <V extends View> V flex(LinearLayout parent, V child, int left) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, WRAP_CONTENT, 1);
        params.setMarginStart(dp(left));
        parent.addView(child, params);
        return child;
    }

    MaterialTextView text(String value, int sp, int colorId, boolean bold) {
        MaterialTextView view = new LedgerText(host, sp);
        view.setText(value);
        view.setTextColor(color(colorId));
        if (bold) view.setTypeface(Typeface.create("sans-serif-medium", Typeface.BOLD));
        view.setLineSpacing(dp(sp >= 24 ? 2 : 3), 1f);
        view.setIncludeFontPadding(true);
        return view;
    }

    MaterialTextView text(LinearLayout parent, String value, int sp, int color, boolean bold, int gap) {
        return add(parent, text(value, sp, color, bold), gap);
    }

    void heading(String value) {
        MaterialTextView view = text(content, value, 22, R.color.ink, true, 18);
        ViewCompat.setAccessibilityHeading(view, true);
    }

    void hint(String value) { text(content, value, 16, R.color.secondary, false, 6); }
    void body(String value) { text(content, value, 18, R.color.ink, false, 8); }

    ImageView icon(int resource, int size, int tint) {
        ImageView icon = new ImageView(host);
        icon.setImageResource(resource);
        if (tint != 0) icon.setImageTintList(tint(tint));
        icon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        icon.setLayoutParams(new LinearLayout.LayoutParams(dp(size), dp(size)));
        return icon;
    }

    MaterialButton button(String label, int icon, boolean filled, boolean danger, Runnable action) {
        MaterialButton view = new MaterialButton(host);
        view.setText(label);
        view.setTextSize(18);
        view.setAllCaps(false);
        view.setSingleLine(false);
        view.setMaxLines(Integer.MAX_VALUE);
        view.setEllipsize(null);
        view.setInsetTop(0);
        view.setInsetBottom(0);
        view.setMinHeight(dp(filled ? 56 : 52));
        view.setMinWidth(dp(48));
        view.setPaddingRelative(dp(14), dp(11), dp(14), dp(11));
        view.setCornerRadius(dp(16));
        int accent = danger ? R.color.danger : R.color.primary;
        int foreground = filled ? (danger ? R.color.on_danger : R.color.on_primary) : accent;
        view.setBackgroundTintList(tint(filled ? accent : R.color.paper));
        view.setTextColor(color(foreground));
        if (!filled) {
            view.setStrokeColor(tint(danger ? accent : R.color.outline));
            view.setStrokeWidth(dp(1));
        }
        if (icon != 0) {
            view.setIconResource(icon);
            view.setIconTint(tint(foreground));
            view.setIconPadding(dp(8));
            view.setIconSize(dp(23));
            view.setIconGravity(MaterialButton.ICON_GRAVITY_TEXT_START);
        }
        click(view, action);
        return view;
    }

    MaterialButton action(String label, int icon, Runnable action) {
        return add(button(label, icon, false, false, action), 12);
    }

    void danger(String label, Runnable action) {
        add(button(label, R.drawable.ic_alert, false, true, action), 24);
    }

    void primary(String label, int icon, Runnable action) { primary(label, icon, false, action); }

    void primary(String label, int icon, boolean danger, Runnable action) {
        footer.setVisibility(View.VISIBLE);
        primary = add(footer, button(label, icon, true, danger, action), 0);
        primary.setTag("primary");
    }

    MaterialCardView card(int shade) {
        MaterialCardView card = new MaterialCardView(host);
        card.setCardBackgroundColor(color(shade));
        card.setRadius(dp(20));
        card.setCardElevation(0);
        card.setUseCompatPadding(false);
        card.setPreventCornerOverlap(false);
        card.setStrokeWidth(shade == R.color.paper ? dp(1) : 0);
        card.setStrokeColor(color(R.color.line));
        return card;
    }

    LinearLayout panel(LinearLayout parent, int shade, int gap, int padding) {
        MaterialCardView card = add(parent, card(shade), gap);
        LinearLayout stack = column();
        int pad = dp(padding);
        stack.setPadding(pad, pad, pad, pad);
        card.addView(stack, MATCH_PARENT, WRAP_CONTENT);
        return stack;
    }

    LinearLayout panel() { return panel(content, R.color.paper, 12, 16); }

    void note(String value, boolean warning) {
        LinearLayout panel = panel(content, warning ? R.color.caution_surface : R.color.tinted, 12, 14);
        text(panel, value, 17, warning ? R.color.caution : R.color.on_tinted, false, 0);
    }

    void pair(LinearLayout group, String label, String value) {
        if (group.getChildCount() > 0) divider(group, 13);
        text(group, label, 16, R.color.secondary, false, group.getChildCount() == 0 ? 0 : 11);
        text(group, value, 19, R.color.ink, true, 3);
    }

    void divider(LinearLayout group, int gap) {
        View line = new View(host);
        line.setBackgroundColor(color(R.color.line));
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(MATCH_PARENT, dp(1));
        params.topMargin = dp(gap);
        group.addView(line, params);
    }

    interface Changed { void update(String value); }

    static void watch(TextView input, Changed action) {
        input.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {}
            @Override public void afterTextChanged(Editable value) { action.update(value.toString()); }
        });
    }

    TextInputEditText input(String key, String label, String value, String hint, int type, Changed action) {
        MaterialTextView header = text(content, label, 18, R.color.ink, true, 17);
        TextInputLayout box = new TextInputLayout(host, null, com.google.android.material.R.attr.textInputOutlinedStyle);
        box.setHintEnabled(false);
        box.setBoxBackgroundMode(TextInputLayout.BOX_BACKGROUND_OUTLINE);
        box.setBoxCornerRadii(dp(14), dp(14), dp(14), dp(14));
        box.setBoxBackgroundColor(color(R.color.paper));
        box.setBoxStrokeColor(color(R.color.primary));
        TextInputEditText input = new TextInputEditText(box.getContext());
        input.setId(View.generateViewId());
        header.setLabelFor(input.getId());
        input.setSaveEnabled(false);
        input.setSingleLine(type != MULTILINE);
        if (type == DECIMAL || type == SIGNED || type == CODE) {
            // Keep all pasted signs and separators available for validation.
            input.setInputType(type == CODE ? PRIVATE : TEXT);
            input.setRawInputType(type);
        } else input.setInputType(type);
        input.setTextSize(19);
        input.setMinHeight(dp(58));
        input.setPaddingRelative(dp(14), dp(12), dp(14), dp(12));
        input.setTextColor(color(R.color.ink));
        input.setHintTextColor(color(R.color.secondary));
        input.setHint(hint);
        input.setText(value);
        if (type == MULTILINE) {
            input.setImeOptions(EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
            input.setMinLines(2);
            input.setMaxLines(8);
            input.setGravity(Gravity.TOP | Gravity.START);
        } else {
            input.setImeOptions(EditorInfo.IME_ACTION_DONE | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
            input.setOnEditorActionListener((field, actionId, event) -> {
                if (actionId != EditorInfo.IME_ACTION_DONE) return false;
                host.hideKeyboard();
                return true;
            });
        }
        box.setErrorTextColor(tint(R.color.danger));
        box.setErrorIconDrawable(null);
        box.setErrorAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        box.addView(input, MATCH_PARENT, WRAP_CONTENT);
        if (type == PRIVATE || type == CODE) {
            input.setTransformationMethod(android.text.method.PasswordTransformationMethod.getInstance());
            box.setEndIconMode(TextInputLayout.END_ICON_PASSWORD_TOGGLE);
            box.setEndIconContentDescription(type == CODE ? "显示或隐藏加入码" : "显示或隐藏密码");
        }
        add(box, 6);
        input.setTag("field:" + key);
        fields.put(key, input);
        wrappers.put(key, box);
        if (key.equals(page.errorField)) box.setError(page.message);
        watch(input, next -> {
            if (!active()) return;
            box.setError(null);
            if (key.equals(page.errorField)) {
                page.info("", false);
                app.status();
            }
            action.update(next);
        });
        return input;
    }

    TextInputEditText formInput(String key, String label, String hint, int type) {
        Draft form = page.draft;
        return input(key, label, form.get(key), hint, type, value -> form.change(key, value));
    }

    TextInputEditText pageInput(String key, String label, String hint, int type) {
        return input(key, label, page.get(key), hint, type, value -> page.with(key, value));
    }

    MaterialButton selector(String key, String label, String value, int icon, Runnable picker) {
        text(content, label, 18, R.color.ink, true, 17);
        String shown = value.isEmpty() ? "请选择" : value;
        MaterialButton button = button(shown, icon, false, false, picker);
        button.setStrokeColor(tint(R.color.outline));
        button.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        button.setTextColor(color(value.isEmpty() ? R.color.secondary : R.color.ink));
        button.setIconGravity(MaterialButton.ICON_GRAVITY_END);
        button.setMinHeight(dp(58));
        button.setContentDescription(label + "，" + shown);
        button.setTag("field:" + key);
        fields.put(key, button);
        return add(button, 6);
    }

    void checkbox(String label, boolean checked, Consumer<Boolean> action) {
        MaterialCheckBox view = new MaterialCheckBox(host);
        view.setText(label);
        view.setTextSize(18);
        view.setTextColor(color(R.color.ink));
        view.setMinHeight(dp(54));
        view.setPaddingRelative(dp(8), dp(8), dp(4), dp(8));
        view.setChecked(checked);
        view.setFilterTouchesWhenObscured(true);
        view.setOnCheckedChangeListener((v, selected) -> { if (active()) action.accept(selected); });
        add(view, 10);
    }

    void segment(String first, String second, boolean chooseSecond, Consumer<Boolean> change) {
        MaterialButtonToggleGroup group = new MaterialButtonToggleGroup(host);
        group.setSingleSelection(true);
        group.setSelectionRequired(true);
        boolean vertical = (first.length() + second.length()) * 17 * font + 96
                > host.getResources().getConfiguration().screenWidthDp - 2 * margin;
        group.setOrientation(vertical ? LinearLayout.VERTICAL : LinearLayout.HORIZONTAL);
        for (String label : new String[]{first, second}) {
            MaterialButton option = new MaterialButton(host, null, com.google.android.material.R.attr.materialButtonOutlinedStyle);
            option.setId(View.generateViewId());
            option.setText(label);
            if (label.equals(chooseSecond ? second : first)) {
                option.setIconResource(R.drawable.ic_check);
                option.setIconTint(tint(R.color.on_tinted));
                option.setIconSize(dp(18));
                option.setIconPadding(dp(4));
                option.setIconGravity(MaterialButton.ICON_GRAVITY_TEXT_START);
            }
            option.setTextSize(17);
            option.setMinHeight(dp(52));
            option.setInsetTop(0);
            option.setInsetBottom(0);
            option.setSingleLine(false);
            option.setEllipsize(null);
            option.setFilterTouchesWhenObscured(true);
            option.setPaddingRelative(dp(6), dp(9), dp(6), dp(9));
            int[][] states = new int[][]{{android.R.attr.state_checked}, {}};
            option.setBackgroundTintList(new ColorStateList(states, new int[]{color(R.color.tinted), color(R.color.paper)}));
            option.setTextColor(new ColorStateList(states, new int[]{color(R.color.on_tinted), color(R.color.secondary)}));
            option.setStrokeColor(tint(R.color.outline));
            option.setStrokeWidth(dp(1));
            group.addView(option, new LinearLayout.LayoutParams(vertical ? MATCH_PARENT : 0, WRAP_CONTENT,
                    vertical ? 0 : 1));
        }
        group.check(group.getChildAt(chooseSecond ? 1 : 0).getId());
        group.addOnButtonCheckedListener((parent, id, selected) -> {
            if (selected && active()) {
                boolean next = id == group.getChildAt(1).getId();
                if (next != chooseSecond) change.accept(next);
            }
        });
        add(group, 14);
    }

    static final class Line {
        final String title, details, emphasis;
        final boolean caution;
        final int icon, anchor;
        final Runnable action;
        Line(String title, String details, String emphasis, boolean caution, int icon, Runnable action) {
            this(-1, title, details, emphasis, caution, icon, action);
        }
        Line(int anchor, String title, String details, String emphasis, boolean caution, int icon, Runnable action) {
            this.anchor = anchor;
            this.title = title;
            this.details = details;
            this.emphasis = emphasis;
            this.caution = caution;
            this.icon = icon;
            this.action = action;
        }
    }

    private final class Cell extends MaterialCardView {
        final TextView title, details, emphasis;
        final ImageView leading;

        Cell() {
            super(host);
            setCardBackgroundColor(color(R.color.paper));
            setRadius(dp(18));
            setCardElevation(0);
            setStrokeWidth(dp(1));
            setStrokeColor(color(R.color.line));
            setUseCompatPadding(false);
            setPreventCornerOverlap(false);
            // Text and icons are already inset. Only the card background and ripple need rounded corners.
            setClipToOutline(false);
            setFocusable(true);
            LinearLayout line = row();
            line.setPaddingRelative(dp(14), dp(13), dp(12), dp(13));
            line.setMinimumHeight(dp(72));
            leading = icon(R.drawable.ic_ledger, 26, R.color.primary);
            line.addView(leading);
            LinearLayout labels = flex(line, column(), 0);
            title = text(labels, "", 19, R.color.ink, true, 0);
            emphasis = text(labels, "", 18, R.color.primary, true, 3);
            details = text(labels, "", 16, R.color.secondary, false, 3);
            line.addView(icon(R.drawable.ic_next, 22, R.color.secondary));
            addView(line, MATCH_PARENT, WRAP_CONTENT);
        }

        void bind(Line value) {
            leading.setVisibility(value.icon == 0 || font > 1.45 ? GONE : VISIBLE);
            if (value.icon != 0) leading.setImageResource(value.icon);
            ((LinearLayout) title.getParent()).setPaddingRelative(leading.getVisibility() == VISIBLE ? dp(11) : 0,
                    0, dp(4), 0);
            title.setText(value.title);
            details.setVisibility(value.details.isEmpty() ? GONE : VISIBLE);
            details.setText(value.details);
            emphasis.setVisibility(value.emphasis.isEmpty() ? GONE : VISIBLE);
            emphasis.setText(value.emphasis);
            emphasis.setTextColor(color(value.caution ? R.color.danger : R.color.primary));
            setContentDescription(value.title + (value.emphasis.isEmpty() ? "" : "。" + value.emphasis)
                    + (value.details.isEmpty() ? "" : "。" + value.details));
            click(this, value.action);
        }
    }

    void link(Line data) {
        Cell item = add(new Cell(), 10);
        item.bind(data);
    }

    void link(String title, String details, int icon, Runnable action) {
        link(new Line(title, details, "", false, icon, action));
    }

    LinearLayout listFooter() {
        listMode = true;
        LinearLayout footer = column();
        footer.setPadding(dp(margin), 0, dp(margin), dp(14));
        bottomContent = footer;
        return footer;
    }

    void finish() {
        if (listMode) {
            list = new RecyclerView(host);
            rows = new LinearLayoutManager(host);
            list.setLayoutManager(rows);
            list.setSaveEnabled(false);
            list.setHasFixedSize(true);
            list.setItemAnimator(null);
            list.setAdapter(new Feed());
            body.addView(list, MATCH_PARENT, MATCH_PARENT);
        } else {
            scroller = new NestedScrollView(host);
            scroller.setFillViewport(true);
            scroller.setSaveEnabled(false);
            scroller.addView(content, MATCH_PARENT, WRAP_CONTENT);
            body.addView(scroller, MATCH_PARENT, MATCH_PARENT);
        }
        boolean shortWindow = host.getResources().getConfiguration().screenHeightDp < 420;
        boolean entryPoint = listMode || page.route == Page.Route.HOME;
        if (primary != null && (shortWindow || page.route == Page.Route.REVIEW || font > 1.4f && !entryPoint)) {
            footer.removeView(primary);
            footer.setVisibility(View.GONE);
            if (entryPoint) {
                LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT);
                params.bottomMargin = dp(12);
                content.addView(primary, statusBanner == null ? 0 : 1, params);
            } else add(primary, 18);
        }
        restore();
    }

    final class Feed extends RecyclerView.Adapter<RecyclerView.ViewHolder> {
        @Override public int getItemCount() { return items.size() + 2; }
        @Override public int getItemViewType(int index) {
            return index == 0 ? 0 : index == getItemCount() - 1 ? 2 : 1;
        }
        @Override public RecyclerView.ViewHolder onCreateViewHolder(ViewGroup parent, int type) {
            View item = type == 0 ? content : type == 2 ? bottomContent : new Cell();
            RecyclerView.LayoutParams lp = new RecyclerView.LayoutParams(MATCH_PARENT, WRAP_CONTENT);
            if (type == 1) lp.setMargins(dp(margin), 0, dp(margin), dp(10));
            item.setLayoutParams(lp);
            return new RecyclerView.ViewHolder(item) {};
        }
        @Override public void onBindViewHolder(RecyclerView.ViewHolder holder, int i) {
            if (holder.itemView instanceof Cell) ((Cell) holder.itemView).bind(items.get(i - 1));
        }
    }

    void capture() {
        if (page.resetPosition) return;
        if (list != null) {
            int index = rows.findFirstVisibleItemPosition();
            View item = rows.findViewByPosition(index);
            if (index >= 0 && item != null) {
                page.listIndex = index;
                page.listAnchor = index > 0 && index <= items.size() ? items.get(index - 1).anchor : -1;
                page.scroll = rows.getDecoratedTop(item);
            }
        } else if (scroller != null && page.route != Page.Route.JOURNAL) page.scroll = scroller.getScrollY();
        page.focused = "";
        page.keepKeyboard = false;
        for (Map.Entry<String, View> entry : fields.entrySet()) {
            if (entry.getValue().hasFocus() && entry.getValue() instanceof TextInputEditText) {
                TextInputEditText input = (TextInputEditText) entry.getValue();
                page.focused = entry.getKey();
                page.selection = input.getSelectionStart();
                page.selectionEnd = input.getSelectionEnd();
                WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(input);
                page.keepKeyboard = insets != null && insets.isVisible(WindowInsetsCompat.Type.ime());
            }
        }
    }

    private void restore() {
        if (page.resetPosition) page.listAnchor = -1;
        page.resetPosition = false;
        if (list != null) {
            // Newer activity may prepend rows. Follow the old transaction or card when it is still in this page.
            int target = Math.min(page.listIndex, items.size());
            if (page.listAnchor >= 0) for (int i = 0; i < items.size(); i++) {
                if (items.get(i).anchor == page.listAnchor) {
                    target = i + 1;
                    break;
                }
            }
            rows.scrollToPositionWithOffset(target, page.scroll);
        } else if (scroller != null && page.route != Page.Route.JOURNAL) scroller.post(() -> {
            if (host.live(this)) scroller.scrollTo(0, page.scroll);
        });
        View focus = fields.get(page.focused);
        if (focus instanceof TextInputEditText && page.selection >= 0) {
            TextInputEditText input = (TextInputEditText) focus;
            input.requestFocus();
            int end = page.selectionEnd >= 0 ? page.selectionEnd : page.selection;
            input.setSelection(Math.min(page.selection, input.length()), Math.min(end, input.length()));
            if (page.keepKeyboard) input.post(() -> {
                if (active() && input.hasFocus() && host.canPrompt())
                    new WindowInsetsControllerCompat(host.getWindow(), input).show(WindowInsetsCompat.Type.ime());
            });
        }
    }

    // A live status message can insert several lines above a focused field at large text sizes.
    // Compensate once, before drawing, without replacing the editor or disturbing an IME selection.
    void keepEditorInPlace() {
        if (scroller == null || !scroller.isLaidOut() || !host.hasWindowFocus()) return;
        View editor = scroller.findFocus();
        if (!(editor instanceof TextInputEditText) || !editor.isShown()) return;
        android.graphics.Rect visible = new android.graphics.Rect();
        if (!editor.getLocalVisibleRect(visible)) return;
        int[] location = new int[2];
        editor.getLocationInWindow(location);
        int prior = location[1];
        OneShotPreDrawListener.add(scroller, () -> {
            if (!active() || !editor.hasFocus() || !editor.isShown()) return;
            WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(editor);
            if (insets == null || !insets.isVisible(WindowInsetsCompat.Type.ime())) return;
            editor.getLocationInWindow(location);
            scroller.scrollBy(0, location[1] - prior);
        });
    }

    void fieldError(String key, String message) {
        TextInputLayout box = wrappers.get(key);
        if (box != null) box.setError(message);
        View view = fields.get(key);
        if (view == null) return;
        if (view instanceof TextInputEditText) view.requestFocus();
        view.post(() -> {
            if (!host.live(this)) return;
            android.graphics.Rect bounds = new android.graphics.Rect(0, -dp(56), view.getWidth(),
                    view.getHeight() + dp(52));
            view.requestRectangleOnScreen(bounds, true);
        });
    }
}
