package com.example.goldledger;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;
import java.util.Calendar;
import java.util.TimeZone;
import org.junit.Test;

public class GoldDatePickerTest {
    @Test public void ledgerDatesRemainLocalAcrossTimeZones() {
        TimeZone original = TimeZone.getDefault();
        try {
            for (String zone : new String[]{"Asia/Shanghai", "America/Los_Angeles", "Pacific/Kiritimati"}) {
                TimeZone.setDefault(TimeZone.getTimeZone(zone));
                Calendar day = GoldDatePickerPlugin.parseDay("2024-02-29");
                assertEquals(2024, day.get(Calendar.YEAR));
                assertEquals(Calendar.FEBRUARY, day.get(Calendar.MONTH));
                assertEquals(29, day.get(Calendar.DAY_OF_MONTH));
                assertEquals(Calendar.JANUARY, GoldDatePickerPlugin.parseDay("2000-01-01").get(Calendar.MONTH));
            }
        } finally {
            TimeZone.setDefault(original);
        }
    }

    @Test public void rejectsImpossibleDates() {
        assertThrows(IllegalArgumentException.class, () -> GoldDatePickerPlugin.parseDay("2026-02-29"));
        assertThrows(IllegalArgumentException.class, () -> GoldDatePickerPlugin.parseDay("2026-13-01"));
    }
}
