package org.goldledger.nativeapp;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.FrameMetrics;
import android.view.View;
import android.view.ViewTreeObserver;
import android.view.Window;

import androidx.test.core.app.ActivityScenario;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.Predicate;

import static org.junit.Assert.*;

/** Aggregate timings on synthetic accounts only. Never log views, identities, network data or business values. */
final class Measurements {
    private final Map<String, List<Long>> samples = new LinkedHashMap<>();
    private int overBudget, missingCallbacks;
    private int totalRows, totalCards;
    private long lastVsync;

    static long now() { return SystemClock.elapsedRealtimeNanos(); }

    /** First Android onDraw after the requested state. No assumption about physical display scanout. */
    static final class Draw implements ViewTreeObserver.OnDrawListener {
        final Predicate<MainActivity> ready;
        final CountDownLatch drawn = new CountDownLatch(1);
        private MainActivity activity;
        private View root;
        private long when;

        Draw(ActivityScenario<MainActivity> scenario, Predicate<MainActivity> ready) {
            this.ready = ready;
            scenario.onActivity(a -> {
                activity = a;
                root = a.findViewById(android.R.id.content);
                root.getViewTreeObserver().addOnDrawListener(this);
                root.invalidate();
            });
        }

        @Override public void onDraw() {
            if (when != 0 || !ready.test(activity)) return;
            when = now();
            root.post(() -> {
                if (root.getViewTreeObserver().isAlive()) root.getViewTreeObserver().removeOnDrawListener(this);
            });
            drawn.countDown();
        }

        long elapsed(long started) throws InterruptedException {
            assertTrue("Expected state not drawn", drawn.await(15, TimeUnit.SECONDS));
            assertTrue(when >= started);
            return when - started;
        }
    }

    synchronized void add(String name, long duration) {
        samples.computeIfAbsent(name, key -> new ArrayList<>()).add(duration);
    }

    void startWith(Book book) {
        totalRows = book.entries;
        totalCards = book.cards.size();
    }

    private final Window.OnFrameMetricsAvailableListener timing = (window, metrics, dropped) -> {
        long time = metrics.getMetric(FrameMetrics.TOTAL_DURATION);
        if (time > 0) {
            add("frame", time);
            add("frame_ui", metrics.getMetric(FrameMetrics.INPUT_HANDLING_DURATION)
                    + metrics.getMetric(FrameMetrics.ANIMATION_DURATION)
                    + metrics.getMetric(FrameMetrics.LAYOUT_MEASURE_DURATION)
                    + metrics.getMetric(FrameMetrics.DRAW_DURATION));
            add("frame_wait", metrics.getMetric(FrameMetrics.UNKNOWN_DELAY_DURATION));
            add("frame_render", metrics.getMetric(FrameMetrics.SYNC_DURATION)
                    + metrics.getMetric(FrameMetrics.COMMAND_ISSUE_DURATION)
                    + metrics.getMetric(FrameMetrics.SWAP_BUFFERS_DURATION));
            long vsync = metrics.getMetric(FrameMetrics.INTENDED_VSYNC_TIMESTAMP);
            if (lastVsync > 0 && vsync > lastVsync) add("vsync_gap", vsync - lastVsync);
            lastVsync = vsync;
            if (time > 16_666_667L) overBudget++;
        }
        missingCallbacks += dropped;
    };

    void begin(MainActivity activity) {
        activity.getWindow().addOnFrameMetricsAvailableListener(timing, new Handler(Looper.getMainLooper()));
    }

    void gestureStart() {
        // Exclude the deliberate idle pause between gestures from the vsync gaps.
        lastVsync = 0;
    }

    void end(MainActivity activity) {
        activity.getWindow().removeOnFrameMetricsAvailableListener(timing);
        assertTrue("No scroll frames measured", samples.containsKey("frame"));
    }

    private static double value(List<Long> ordered, double percent) {
        return ordered.get((int) Math.ceil(ordered.size() * percent) - 1) / 1e6;
    }

    synchronized void finish(Context context, int failures) throws IOException {
        StringBuilder text = new StringBuilder();
        text.append("initial_rows ").append(totalRows).append('\n');
        text.append("initial_cards ").append(totalCards).append('\n');
        for (Map.Entry<String, List<Long>> sample : samples.entrySet()) {
            List<Long> ordered = sample.getValue();
            if (ordered.isEmpty()) continue;
            Collections.sort(ordered);
            double mean = ordered.stream().mapToDouble(Long::doubleValue).average().orElse(0) / 1e6;
            text.append(String.format(Locale.ROOT, "%s %d %.2f %.2f %.2f %.2f %.2f%n", sample.getKey(),
                    ordered.size(), mean, value(ordered, .50), value(ordered, .95), value(ordered, .99), value(ordered, 1)));
        }
        text.append("over_frame_budget ").append(overBudget).append('\n');
        text.append("callbacks_skipped ").append(missingCallbacks).append('\n');
        text.append("failures ").append(failures).append('\n');
        Files.write(new File(context.getCacheDir(), "ledger_timings").toPath(),
                text.toString().getBytes(StandardCharsets.US_ASCII));
    }
}
