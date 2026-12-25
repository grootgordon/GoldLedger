package com.example.goldledger;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.DialogInterface;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "GoldChoices")
public class GoldChoicesPlugin extends Plugin {
    private AlertDialog active;

    @PluginMethod
    public void show(PluginCall call) {
        Activity activity = getActivity();
        activity.runOnUiThread(() -> {
            if (active != null || activity.isFinishing() || activity.isDestroyed()) {
                call.reject("Dialog unavailable");
                return;
            }
            try {
                JSArray items = call.getArray("items");
                String[] labels = new String[items.length()];
                for (int i = 0; i < labels.length; i++) labels[i] = items.getString(i);
                int selected = call.getInt("selected", -1);
                // Resolve once on dismiss, including outside taps and system Back.
                JSObject result = new JSObject().put("index", -1);
                DialogInterface.OnClickListener choose = (dialog, index) -> {
                    result.put("index", index);
                    dialog.dismiss();
                };
                AlertDialog.Builder builder = new AlertDialog.Builder(activity)
                    .setTitle(call.getString("title"))
                    .setNegativeButton(call.getString("cancel", "取消"), null);
                if (call.getBoolean("destructive", false)) {
                    builder.setMessage(call.getString("message"))
                        .setPositiveButton(labels[0], (dialog, which) -> result.put("index", 0));
                } else if (selected >= 0) {
                    builder.setSingleChoiceItems(labels, selected, choose);
                } else {
                    builder.setItems(labels, choose);
                }
                AlertDialog dialog = builder.create();
                dialog.setOnDismissListener(d -> {
                    active = null;
                    call.resolve(result);
                });
                dialog.show();
                active = dialog;
            } catch (Exception error) {
                call.reject("Cannot present dialog", error);
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        if (active != null) active.dismiss();
    }
}
