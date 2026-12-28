package org.goldledger.nativeapp;

import android.app.Instrumentation;
import android.content.Context;
import android.os.Process;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;
import androidx.test.platform.app.InstrumentationRegistry;

import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardOpenOption;

import static org.goldledger.nativeapp.DeviceHarness.*;
import static org.goldledger.nativeapp.Values.grams;
import static org.junit.Assert.*;

/** A fresh instrumentation process per sample, keeping only the synthetic Keystore session. */
@RunWith(AndroidJUnit4.class)
@SdkSuppress(minSdkVersion = 29)
public final class ColdHomeTest {
    @Test public void start() throws Exception {
        assertTrue(BuildConfig.DEBUG && "isolated-start".equals(InstrumentationRegistry.getArguments().getString("ledger")));
        long process = Process.getStartElapsedRealtime() * 1_000_000L;
        Instrumentation runner = InstrumentationRegistry.getInstrumentation();
        Context context = runner.getTargetContext();
        Api.Session session = new Vault(context).read();
        assertTrue(session != null && session.operation == null &&
                session.origin.matches("http://127[.]0[.]0[.]1:[1-9][0-9]{1,4}"));
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            Measurements.Draw ready = new Measurements.Draw(scenario, a -> {
                LedgerModel model = app(a);
                if (model.book == null || model.page().route != Page.Route.HOME || model.busy()
                        || !model.book.owner || model.book.rows.length() < 1 || model.behind() || model.offline)
                    return false;
                android.view.View root = a.findViewById(android.R.id.content);
                return locate(root, "记一笔") != null && locate(root, grams(model.book.net)) != null;
            });
            long elapsed = ready.elapsed(process);
            String sample = process + " " + elapsed + "\n";
            Files.write(new File(context.getCacheDir(), "ledger_starts").toPath(),
                    sample.getBytes(StandardCharsets.US_ASCII), StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        }
    }
}
