package com.example.goldledger;

import android.app.Activity;
import android.app.DatePickerDialog;
import android.app.Dialog;
import android.app.TimePickerDialog;
import android.content.DialogInterface;
import android.text.format.DateFormat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Calendar;
import java.util.GregorianCalendar;
import java.util.Locale;

@CapacitorPlugin(name = "GoldDatePicker")
public class GoldDatePickerPlugin extends Plugin {
    private Dialog active;

    @PluginMethod
    public void pick(PluginCall call) {
        Activity activity = getActivity();
        activity.runOnUiThread(() -> {
            if (active != null || activity.isFinishing() || activity.isDestroyed()) {
                call.reject("Picker unavailable");
                return;
            }
            try {
                Dialog dialog = "time".equals(call.getString("kind"))
                    ? timeDialog(activity, call) : dateDialog(activity, call);
                dialog.setOnCancelListener(d -> call.resolve(new JSObject().put("cancelled", true)));
                dialog.setOnDismissListener(d -> {
                    if (active == dialog) active = null;
                });
                dialog.show();
                active = dialog;
            } catch (RuntimeException error) {
                call.reject("Cannot open picker", error);
            }
        });
    }

    // The ledger sends a civil date. Android's min/max values are in device
    // local time, so never parse the ledger value as a UTC instant.
    static Calendar parseDay(String value) {
        if (value == null || !value.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}")) {
            throw new IllegalArgumentException("Invalid date");
        }
        Calendar day = new GregorianCalendar();
        day.clear();
        day.setLenient(false);
        day.set(Integer.parseInt(value.substring(0, 4)), Integer.parseInt(value.substring(5, 7)) - 1,
                Integer.parseInt(value.substring(8)), 12, 0);
        day.getTimeInMillis();
        return day;
    }

    private DatePickerDialog dateDialog(Activity activity, PluginCall call) {
        Calendar initial = parseDay(call.getString("value"));
        String min = call.getString("min", "");
        String max = call.getString("max", "");
        String today = call.getString("today", "");
        DatePickerDialog dialog = new DatePickerDialog(activity, (view, year, month, day) ->
            resolve(call, String.format(Locale.ROOT, "%04d-%02d-%02d", year, month + 1, day)),
            initial.get(Calendar.YEAR), initial.get(Calendar.MONTH), initial.get(Calendar.DAY_OF_MONTH));
        if (!min.isEmpty()) dialog.getDatePicker().setMinDate(parseDay(min).getTimeInMillis());
        if (!max.isEmpty()) dialog.getDatePicker().setMaxDate(parseDay(max).getTimeInMillis());
        if (!today.isEmpty() && today.compareTo(min) >= 0 && (max.isEmpty() || today.compareTo(max) <= 0)) {
            dialog.setButton(DialogInterface.BUTTON_NEUTRAL, activity.getString(R.string.pick_today),
                (d, which) -> resolve(call, today));
        }
        return dialog;
    }

    private TimePickerDialog timeDialog(Activity activity, PluginCall call) {
        String value = call.getString("value", "");
        if (!value.matches("([01][0-9]|2[0-3]):[0-5][0-9]")) {
            throw new IllegalArgumentException("Invalid time");
        }
        return new TimePickerDialog(activity, (view, hour, minute) ->
            resolve(call, String.format(Locale.ROOT, "%02d:%02d", hour, minute)),
            Integer.parseInt(value.substring(0, 2)), Integer.parseInt(value.substring(3)),
            DateFormat.is24HourFormat(activity));
    }

    private void resolve(PluginCall call, String value) {
        call.resolve(new JSObject().put("value", value));
    }

    @Override
    protected void handleOnDestroy() {
        if (active != null) active.cancel();
    }
}
