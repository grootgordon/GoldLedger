package org.goldledger.nativeapp;

import android.view.View;
import android.view.ViewConfiguration;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.LinearLayout;

import androidx.appcompat.app.AlertDialog;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.widget.NestedScrollView;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import com.google.android.material.bottomsheet.BottomSheetBehavior;
import com.google.android.material.bottomsheet.BottomSheetDialog;
import com.google.android.material.button.MaterialButton;
import com.google.android.material.datepicker.CalendarConstraints;
import com.google.android.material.datepicker.CompositeDateValidator;
import com.google.android.material.datepicker.DateValidatorPointBackward;
import com.google.android.material.datepicker.DateValidatorPointForward;
import com.google.android.material.datepicker.MaterialDatePicker;
import com.google.android.material.dialog.MaterialAlertDialogBuilder;
import com.google.android.material.radiobutton.MaterialRadioButton;
import com.google.android.material.textfield.TextInputEditText;
import com.google.android.material.textfield.TextInputLayout;
import com.google.android.material.textview.MaterialTextView;
import com.google.android.material.timepicker.MaterialTimePicker;
import com.google.android.material.timepicker.TimeFormat;

import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.function.Consumer;

import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.ViewGroup.LayoutParams.WRAP_CONTENT;
import static org.goldledger.nativeapp.Values.*;

final class Prompts {
    final Ui ui;
    final MainActivity host;

    Prompts(Ui ui) { this.ui = ui; host = ui.host; }

    void confirm(String title, String detail, String accept, boolean danger, Runnable action) {
        confirm(title, detail, accept, "取消", danger, action);
    }

    void confirm(String title, String detail, String accept, String dismiss, boolean danger, Runnable action) {
        if (!ui.active() || !host.canPrompt()) return;
        host.hideKeyboard();
        NestedScrollView scroll = new NestedScrollView(host);
        LinearLayout panel = ui.column();
        int pad = ui.dp(ui.stacked ? 12 : 20);
        panel.setPadding(pad, pad, pad, pad);
        MaterialTextView heading = ui.text(panel, title, 22, R.color.ink, true, 0);
        ViewCompat.setAccessibilityHeading(heading, true);
        ui.text(panel, detail, 18, R.color.secondary, false, ui.stacked ? 6 : 10);
        scroll.addView(panel, MATCH_PARENT, WRAP_CONTENT);
        AlertDialog dialog = new MaterialAlertDialogBuilder(host).setView(scroll).create();
        MaterialButton cancel = ui.button(dismiss, 0, danger, false, dialog::dismiss);
        MaterialButton positive = ui.button(accept, 0, !danger, danger, () -> {
            if (!dialog.isShowing()) return;
            dialog.dismiss();
            if (ui.active()) action.run();
        });
        ui.add(panel, danger ? cancel : positive, ui.stacked ? 12 : 22);
        ui.add(panel, danger ? positive : cancel, ui.stacked ? 6 : 10);
        host.present(dialog);
        positive.setEnabled(false);
        positive.postDelayed(() -> positive.setEnabled(true), ViewConfiguration.getDoubleTapTimeout());
        cancel.requestFocus();
    }

    void choose(String title, List<String> options, int selected, Consumer<Integer> change) {
        choose(title, options, selected, change, "", null);
    }

    void choose(String title, List<String> options, int selected, Consumer<Integer> change,
                String extraLabel, Runnable extra) {
        if (!ui.active() || !host.canPrompt() || options.isEmpty()) return;
        host.hideKeyboard();
        BottomSheetDialog dialog = new BottomSheetDialog(host);
        LinearLayout panel = ui.column();
        boolean shortWindow = host.getResources().getConfiguration().screenHeightDp < 420;
        boolean searchable = options.size() > 7;
        panel.setPadding(ui.dp(shortWindow ? 12 : 18), ui.dp(shortWindow ? 4 : 12),
                ui.dp(shortWindow ? 12 : 18), ui.dp(shortWindow ? 6 : 18));
        ViewCompat.setAccessibilityPaneTitle(panel, title);
        // A header, search and fixed footer can leave no room for choices in a short window.
        LinearLayout top = shortWindow ? ui.add(panel, ui.row(), 0) : panel;
        MaterialTextView heading = ui.text(title, shortWindow ? 19 : 22, R.color.ink, true);
        if (!shortWindow) ui.add(panel, heading, 4);
        else if (!searchable) ui.flex(top, heading, 0);
        ViewCompat.setAccessibilityHeading(heading, true);
        List<Integer> shown = new ArrayList<>();
        for (int i = 0; i < options.size(); i++) shown.add(i);
        RecyclerView list = new RecyclerView(host);
        list.setLayoutManager(new LinearLayoutManager(host));
        RecyclerView.Adapter<RecyclerView.ViewHolder> adapter = new RecyclerView.Adapter<RecyclerView.ViewHolder>() {
            @Override public int getItemCount() { return shown.size() + (extra == null ? 0 : 1); }
            @Override public int getItemViewType(int position) { return position == shown.size() ? 1 : 0; }
            @Override public RecyclerView.ViewHolder onCreateViewHolder(ViewGroup parent, int type) {
                if (type == 1) {
                    MaterialButton add = ui.button(extraLabel, R.drawable.ic_add, false, false, () -> {
                        if (!dialog.isShowing()) return;
                        dialog.dismiss();
                        if (ui.active()) extra.run();
                    });
                    RecyclerView.LayoutParams params = new RecyclerView.LayoutParams(MATCH_PARENT, WRAP_CONTENT);
                    params.topMargin = ui.dp(10);
                    add.setLayoutParams(params);
                    return new RecyclerView.ViewHolder(add) {};
                }
                MaterialRadioButton choice = new MaterialRadioButton(host);
                choice.setTextSize(18);
                choice.setTextColor(ui.color(R.color.ink));
                choice.setMinHeight(ui.dp(56));
                choice.setSingleLine(false);
                choice.setPaddingRelative(ui.dp(10), ui.dp(10), ui.dp(5), ui.dp(10));
                choice.setLayoutParams(new RecyclerView.LayoutParams(MATCH_PARENT, WRAP_CONTENT));
                return new RecyclerView.ViewHolder(choice) {};
            }
            @Override public void onBindViewHolder(RecyclerView.ViewHolder holder, int position) {
                if (holder.getItemViewType() == 1) return;
                int i = shown.get(position);
                MaterialRadioButton choice = (MaterialRadioButton) holder.itemView;
                choice.setText(options.get(i));
                choice.setChecked(selected == i);
                ui.click(choice, () -> {
                    if (!dialog.isShowing() || holder.getBindingAdapterPosition() == RecyclerView.NO_POSITION)
                        return;
                    dialog.dismiss();
                    if (ui.active() && i != selected) change.accept(i);
                });
            }
        };
        list.setAdapter(adapter);
        MaterialTextView empty = ui.text("没有匹配的结果，请换个名称", 17, R.color.secondary, false);
        empty.setVisibility(View.GONE);
        if (searchable) {
            List<String> normalized = new ArrayList<>();
            for (String option : options) normalized.add(normalize(option).toLowerCase(Locale.ROOT));
            TextInputLayout box = new TextInputLayout(host, null,
                    com.google.android.material.R.attr.textInputOutlinedStyle);
            box.setHint(shortWindow ? "查找" + title : "按名称查找");
            TextInputEditText search = new TextInputEditText(box.getContext());
            search.setTag("choice-search");
            search.setTextSize(18);
            search.setSingleLine(true);
            search.setImeOptions(EditorInfo.IME_ACTION_DONE | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
            search.setSaveEnabled(false);
            box.addView(search, MATCH_PARENT, WRAP_CONTENT);
            if (shortWindow) ui.flex(top, box, 0);
            else ui.add(panel, box, 10);
            Ui.watch(search, value -> {
                String query = normalize(value).toLowerCase(Locale.ROOT);
                int previousCount = shown.size();
                shown.clear();
                for (int i = 0; i < normalized.size(); i++)
                    if (normalized.get(i).contains(query)) shown.add(i);
                empty.setVisibility(shown.isEmpty() ? View.VISIBLE : View.GONE);
                if (previousCount > 0) adapter.notifyItemRangeRemoved(0, previousCount);
                if (!shown.isEmpty()) adapter.notifyItemRangeInserted(0, shown.size());
                if (!shown.isEmpty()) list.scrollToPosition(0);
            });
        }
        ui.add(panel, empty, 8);
        panel.addView(list, new LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT, 1));
        MaterialButton cancel = ui.button("取消", 0, false, false, dialog::dismiss);
        if (shortWindow) {
            LinearLayout.LayoutParams action = new LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT);
            action.setMarginStart(ui.dp(8));
            top.addView(cancel, action);
        } else ui.add(panel, cancel, 10);
        ViewCompat.setOnApplyWindowInsetsListener(panel, (view, insets) -> {
            boolean typing = insets.isVisible(WindowInsetsCompat.Type.ime());
            heading.setVisibility(typing && ui.font > 1.2f ? View.GONE : View.VISIBLE);
            cancel.setVisibility(typing && !shortWindow ? View.GONE : View.VISIBLE);
            return insets;
        });
        dialog.setContentView(panel);
        dialog.getBehavior().setState(BottomSheetBehavior.STATE_EXPANDED);
        dialog.getBehavior().setSkipCollapsed(true);
        if (dialog.getWindow() != null)
            dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        host.present(dialog);
        if (selected >= 0) list.scrollToPosition(selected);
    }

    void choose(String title, String[] options, String chosen, Consumer<String> change) {
        List<String> values = Arrays.asList(options);
        choose(title, values, values.indexOf(chosen), index -> change.accept(values.get(index)));
    }

    void date(String title, String current, Consumer<String> change) {
        if (!ui.active() || !host.canPrompt()) return;
        host.hideKeyboard();
        LocalDate open = current.isEmpty() ? today() : LocalDate.parse(current);
        if (LargePicker.needed(ui)) {
            new LargePicker(ui, title).date(open, change);
            return;
        }
        long first = MIN_DATE.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli();
        long last = today().atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli();
        long focus = open.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli();
        CalendarConstraints constraints = new CalendarConstraints.Builder().setStart(first).setEnd(last)
                .setOpenAt(Math.max(first, Math.min(focus, last)))
                .setValidator(CompositeDateValidator.allOf(Arrays.asList(
                        DateValidatorPointForward.from(first), DateValidatorPointBackward.before(last))))
                .build();
        MaterialDatePicker<Long> picker = MaterialDatePicker.Builder.datePicker()
                .setTitleText(title).setCalendarConstraints(constraints)
                .setSelection(Math.max(first, Math.min(focus, last)))
                .setPositiveButtonText("确定").setNegativeButtonText("取消").build();
        picker.addOnPositiveButtonClickListener(value -> {
            if (ui.active()) change.accept(Instant.ofEpochMilli(value).atZone(ZoneOffset.UTC).toLocalDate().toString());
        });
        host.present(picker);
    }

    void time(String current, Consumer<String> change) {
        if (!ui.active() || !host.canPrompt()) return;
        host.hideKeyboard();
        LocalTime previous = LocalTime.parse(current);
        if (LargePicker.needed(ui)) {
            new LargePicker(ui, "选择时间").time(previous, change);
            return;
        }
        MaterialTimePicker picker = new MaterialTimePicker.Builder().setTitleText("选择时间")
                .setHour(previous.getHour()).setMinute(previous.getMinute()).setTimeFormat(TimeFormat.CLOCK_24H)
                .setPositiveButtonText("确定").setNegativeButtonText("取消").build();
        picker.addOnPositiveButtonClickListener(button -> {
            if (ui.active()) change.accept(LocalTime.of(picker.getHour(), picker.getMinute()).format(TIME));
        });
        host.present(picker);
    }
}
