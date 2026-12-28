package org.goldledger.nativeapp;

import android.content.res.Configuration;
import android.view.View;
import android.view.ViewGroup;
import android.widget.AbsListView;
import android.widget.ArrayAdapter;
import android.widget.LinearLayout;
import android.widget.Spinner;
import android.widget.TextView;

import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.widget.AppCompatSpinner;
import androidx.core.view.ViewCompat;
import androidx.core.widget.NestedScrollView;

import com.google.android.material.dialog.MaterialAlertDialogBuilder;
import com.google.android.material.textview.MaterialTextView;

import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.LocalTime;
import java.util.function.Consumer;
import java.util.function.Supplier;

import static android.view.ViewGroup.LayoutParams.MATCH_PARENT;
import static android.view.ViewGroup.LayoutParams.WRAP_CONTENT;
import static org.goldledger.nativeapp.Values.*;

/** The fixed-height calendar grid clips large digits. Use native, wrapping choices in that case. */
final class LargePicker {
    private final Ui ui;
    private final LinearLayout panel;
    private final NestedScrollView scroll;

    static boolean needed(Ui ui) {
        Configuration config = ui.host.getResources().getConfiguration();
        return config.fontScale > 1.2f || config.screenHeightDp < 510 || config.screenWidthDp < 340
                || !"zh".equals(config.getLocales().get(0).getLanguage());
    }

    LargePicker(Ui ui, String title) {
        this.ui = ui;
        scroll = new NestedScrollView(ui.host);
        panel = ui.column();
        int pad = ui.dp(ui.stacked ? 12 : 20);
        panel.setPadding(pad, pad, pad, pad);
        MaterialTextView heading = ui.text(panel, title, ui.stacked ? 20 : 22, R.color.ink, true, 0);
        ViewCompat.setAccessibilityHeading(heading, true);
        scroll.addView(panel, MATCH_PARENT, WRAP_CONTENT);
    }

    private AppCompatSpinner choice(String unit, int min, int max, int initial) {
        String[] options = new String[max - min + 1];
        for (int i = 0; i < options.length; i++) options[i] = (i + min) + " " + unit;
        AppCompatSpinner input = new AppCompatSpinner(ui.host, Spinner.MODE_DROPDOWN);
        input.setSaveEnabled(false);
        input.setPrompt("选择" + unit);
        input.setTag("picker:" + unit);
        input.setMinimumHeight(ui.dp(58));
        input.setDropDownWidth(MATCH_PARENT);
        input.setAdapter(new ArrayAdapter<String>(ui.host, android.R.layout.simple_spinner_item, options) {
            @Override public View getView(int index, View recycled, ViewGroup parent) {
                MaterialTextView display = ui.text(getItem(index), 20, R.color.ink, true);
                display.setPaddingRelative(ui.dp(10), ui.dp(6), 0, ui.dp(6));
                return display;
            }

            @Override public View getDropDownView(int index, View recycled, ViewGroup parent) {
                TextView item = (TextView) ui.host.getLayoutInflater()
                        .inflate(android.R.layout.simple_spinner_dropdown_item, parent, false);
                item.setText(getItem(index));
                item.setTextColor(ui.color(R.color.ink));
                item.setTextSize(18);
                item.setMinHeight(ui.dp(56));
                item.setSingleLine(false);
                item.setPaddingRelative(ui.dp(12), ui.dp(10), ui.dp(10), ui.dp(10));
                item.setLayoutParams(new AbsListView.LayoutParams(MATCH_PARENT, WRAP_CONTENT));
                if (input.getSelectedItemPosition() == index) {
                    item.setBackgroundColor(ui.color(R.color.tinted));
                    item.setTextColor(ui.color(R.color.on_tinted));
                    item.setTypeface(null, android.graphics.Typeface.BOLD);
                    item.setContentDescription("已选 " + getItem(index));
                }
                return item;
            }
        });
        input.setSelection(initial - min);
        return ui.add(panel, input, ui.stacked ? 6 : 12);
    }

    void date(LocalDate initial, Consumer<String> change) {
        LocalDate latest = today();
        if (latest.isBefore(MIN_DATE)) { ui.app.error("请先检查设备的日期"); return; }
        LocalDate open = initial.isAfter(latest) ? latest : initial.isBefore(MIN_DATE) ? MIN_DATE : initial;
        AppCompatSpinner year = choice("年", MIN_DATE.getYear(), latest.getYear(), open.getYear());
        AppCompatSpinner month = choice("月", 1, 12, open.getMonthValue());
        AppCompatSpinner day = choice("日", 1, 31, open.getDayOfMonth());
        present(() -> {
            LocalDate selected = LocalDate.of(year.getSelectedItemPosition() + MIN_DATE.getYear(),
                    month.getSelectedItemPosition() + 1, day.getSelectedItemPosition() + 1);
            require(!selected.isAfter(today()), "", "日期不能晚于今天");
            return selected.toString();
        }, change);
    }

    void time(LocalTime initial, Consumer<String> change) {
        AppCompatSpinner hour = choice("时", 0, 23, initial.getHour());
        AppCompatSpinner minute = choice("分", 0, 59, initial.getMinute());
        present(() -> LocalTime.of(hour.getSelectedItemPosition(), minute.getSelectedItemPosition())
                .format(TIME), change);
    }

    private void present(Supplier<String> selected, Consumer<String> change) {
        AlertDialog dialog = new MaterialAlertDialogBuilder(ui.host).setView(scroll).create();
        MaterialTextView message = ui.text(panel, "", 17, R.color.danger, false, 10);
        message.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        message.setVisibility(View.GONE);
        ui.add(panel, ui.button("确定", R.drawable.ic_check, true, false, () -> {
            if (!dialog.isShowing()) return;
            String value;
            try { value = selected.get(); }
            catch (Invalid | DateTimeException problem) {
                message.setText(problem instanceof Invalid ? problem.getMessage() : "这个月没有这一天，请重新选择");
                message.setVisibility(View.VISIBLE);
                return;
            }
            dialog.dismiss();
            if (ui.active()) change.accept(value);
        }), ui.stacked ? 10 : 20);
        ui.add(panel, ui.button("取消", 0, false, false, dialog::dismiss), ui.stacked ? 6 : 10);
        ui.host.present(dialog);
    }
}
