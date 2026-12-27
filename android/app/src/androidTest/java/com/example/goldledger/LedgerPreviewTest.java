package com.example.goldledger;

import android.graphics.Bitmap;
import android.graphics.Rect;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.PixelCopy;
import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.io.FileOutputStream;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

/** Opt-in UI smoke test on a fresh emulator. Never clear or capture an existing book. */
@RunWith(AndroidJUnit4.class)
public class LedgerPreviewTest {
    private ActivityScenario<MainActivity> scenario;

    private String js(String expression) throws Exception {
        ArrayBlockingQueue<String> result = new ArrayBlockingQueue<>(1);
        scenario.onActivity(a -> a.getBridge().getWebView().evaluateJavascript(expression, result::offer));
        String value = result.poll(10, TimeUnit.SECONDS);
        assertNotNull("WebView did not respond", value);
        return value;
    }

    private void waitFor(String condition) throws Exception {
        long until = SystemClock.elapsedRealtime() + 20000;
        do {
            if ("true".equals(js("Boolean(" + condition + ")"))) return;
            SystemClock.sleep(200);
        } while (SystemClock.elapsedRealtime() < until);
        fail("Timed out waiting for " + condition);
    }

    private void capture(String name) throws Exception {
        if (!"yes".equals(InstrumentationRegistry.getArguments().getString("ledgerPreview"))) return;
        waitFor("!$('toast').textContent");
        SystemClock.sleep(600);
        ArrayBlockingQueue<Bitmap> result = new ArrayBlockingQueue<>(1);
        scenario.onActivity(a -> {
            WebView view = a.getBridge().getWebView();
            int[] pos = new int[2];
            view.getLocationInWindow(pos);
            int w = view.getWidth(), h = view.getHeight();
            Rect area = new Rect(pos[0], pos[1], pos[0] + w, pos[1] + h);
            Bitmap image = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
            PixelCopy.request(a.getWindow(), area, image, status -> {
                if (status == PixelCopy.SUCCESS) result.offer(image);
            }, new Handler(Looper.getMainLooper()));
        });
        Bitmap image = result.poll(10, TimeUnit.SECONDS);
        assertNotNull("Could not capture app window", image);
        File dir = InstrumentationRegistry.getInstrumentation().getTargetContext().getCacheDir();
        try (FileOutputStream out = new FileOutputStream(new File(dir, name + ".png"))) {
            assertTrue(image.compress(Bitmap.CompressFormat.PNG, 100, out));
        } finally {
            image.recycle();
        }
    }

    @Test public void purchaseAndTransfer() throws Exception {
        assumeTrue("yes".equals(InstrumentationRegistry.getArguments().getString("ledgerPreview"))
            || "yes".equals(InstrumentationRegistry.getArguments().getString("ledgerCheck")));
        assertEquals("ranchu", Build.HARDWARE);
        assertEquals(34, Build.VERSION.SDK_INT);
        try (ActivityScenario<MainActivity> activity = ActivityScenario.launch(MainActivity.class)) {
            scenario = activity;
            waitFor("typeof local !== 'undefined' && local && !switching");
            assertEquals("true", js("revision===0 && !acc.length && !data.length"));
            js("editLabels(-1); $('vendor').value='甲金行'; void saveLabels()");
            waitFor("!writing && acc.length===1");
            js("showAccount(0); create(0,0,true)");
            waitFor("dlg.open && $('price') && $('amount')");
            js("$('weight').value='100'; $('price').value='800'; "
                + "$('price').dispatchEvent(new Event('input',{bubbles:true}))");
            assertEquals("Incorrect purchase total", "true", js("$('amount').value==='80000.00'"));
            // Hardware pointer and screen size determine whether a custom pad is available.
            js("if ($('price').inputMode==='none') { $('price').focus(); $('price').click() }");
            capture("purchase");
            js("void submitEntry()");
            waitFor("!writing && data.length===1 && document.querySelector('.receipt')");
            js("create(1,0,true,data[0].w); $('vendor').value='乙金行'; void saveLabels()");
            waitFor("!writing && $('target') && $('target').value==='1' && $('weight').value==='100.000'");
            js("$('weight').value='30'; recalc()");
            capture("transfer");
            js("void submitEntry()");
            waitFor("!writing && data.length===2 && document.querySelector('.receipt')");
            js("dlg.close(); showAccount(-1)");
            waitFor("balances(date).join(',')==='70000,30000'");
            capture("balance");
            js("payment(0); $('payMethod').value='现金'; $('payMethod').dispatchEvent(new Event('input')); "
                + "$('amt').value='5000.01'; $('form').requestSubmit()");
            waitFor("!writing && data[0].pays.length===1");
            js("stockReport(true); $('actual0').value='5000'; $('actual0').dispatchEvent(new Event('input'))");
            assertEquals("true", js("$('gap0').textContent.includes('多 ¥0.01') && $('report').textContent.includes('期末净结存100.000 克')"));
            js("window.handleLedgerBack()");
            waitFor("!dlg.open");
            js("manage(); void (async()=>{const bytes=await GoldNative.packBook(await activeStore(),revision);"
                + "const files=new DataTransfer(); files.items.add(new File([bytes],'sample.goldbook'));"
                + "$('verifyBook').files=files.files; $('verifyBook').dispatchEvent(new Event('change'))})()");
            waitFor("!exporting && dlg.textContent.includes('与本机当前版本一致')");
            activity.recreate();
            waitFor("typeof local !== 'undefined' && local && !switching && data.length===2");
            assertEquals("true", js("balances(date).join(',')==='70000,30000' && data[0].pays[0].amount===500001 "
                + "&& $('notice').textContent.includes('上次核验便携备份')"));
        }
    }
}
