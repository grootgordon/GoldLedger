package org.goldledger.nativeapp;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.text.Normalizer;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Locale;

/** All operator input passes through the same unit and range checks. */
final class Values {
    private Values() {}
    static final long MAX_WEIGHT = 99_999_999_000L;
    static final long MAX_MONEY = 99_999_999_900L;
    static final long MAX_PRICE = 9_999_990_000L;
    static final long SAFE_INTEGER = 9_007_199_254_740_991L;
    static final ZoneId BUSINESS_ZONE = ZoneId.of("Asia/Shanghai");
    static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("HH:mm", Locale.ROOT);
    static final DateTimeFormatter DATE_TIME =
            DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm", Locale.ROOT);
    private static final DateTimeFormatter DEVICE_TIME =
            DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss", Locale.ROOT);
    static final LocalDate MIN_DATE = LocalDate.of(2000, 1, 1);

    static LocalDate today() { return LocalDate.now(BUSINESS_ZONE); }
    static String now() { return LocalTime.now(BUSINESS_ZONE).format(TIME); }

    static String stamp(String isoDate) {
        try { return LocalDateTime.ofInstant(Instant.parse(isoDate), BUSINESS_ZONE).format(DATE_TIME); }
        catch (RuntimeException ex) { return "时间未知"; }
    }

    static String loginTime(String isoDate) {
        try { return LocalDateTime.ofInstant(Instant.parse(isoDate), BUSINESS_ZONE).format(DEVICE_TIME); }
        catch (RuntimeException ex) { return "时间未知"; }
    }

    static String lastChecked(Instant checked) {
        if (checked == null) return "尚未核对";
        LocalDateTime local = LocalDateTime.ofInstant(checked, BUSINESS_ZONE);
        return local.format(local.toLocalDate().equals(today()) ? TIME : DATE_TIME);
    }

    static final class Invalid extends IllegalArgumentException {
        final String field;
        Invalid(String field, String message) {
            super(message);
            this.field = field;
        }
    }

    static void require(boolean ok, String field, String message) {
        if (!ok) throw new Invalid(field, message);
    }

    // Match service-side trimming, including Chinese keyboards' ideographic spaces.
    static String trimmed(String value) {
        int start = 0, end = value.length();
        while (start < end && blank(value.charAt(start))) start++;
        while (end > start && blank(value.charAt(end - 1))) end--;
        return value.substring(start, end);
    }

    private static boolean blank(char c) {
        return (c >= '\t' && c <= '\r') || c == '\ufeff' || Character.isSpaceChar(c);
    }

    static String text(String key, String title, String value, int min, int max) {
        String result = trimmed(value);
        require(result.length() >= min, key, min == 1 ? "请填写" + title : title + "至少填 " + min + " 个字");
        require(result.length() <= max, key, title + "最多填 " + max + " 个字");
        require(result.indexOf('\0') < 0, key, title + "含有无法使用的字符");
        return result;
    }

    static String account(String value) {
        String result = trimmed(value);
        require(result.matches("[-_.\\p{L}\\p{N}]{1,48}"), "username",
                "名称限 1 到 48 个字，可用汉字、字母、数字、点、下划线或短横线");
        return result;
    }

    static String joinCode(String value) {
        String code = numberInput(value).replace(" ", "");
        require(code.matches("[0-9]{10}"), "code", "请填 10 位数字，开头的 0 也要填");
        return code;
    }

    static String normalize(String value) {
        return Normalizer.normalize(trimmed(value), Normalizer.Form.NFKC);
    }

    // Convert the full-width keyboard keys only. NFKC would turn a pasted 1² into 12.
    private static String numberInput(String raw) {
        StringBuilder text = new StringBuilder(raw.length());
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c >= '０' && c <= '９') c = (char) (c - '０' + '0');
            else if (c == '．') c = '.';
            else if (c == '－') c = '-';
            else if (c == '　') c = ' ';
            text.append(c);
        }
        return trimmed(text.toString());
    }

    static long scaled(String key, String label, String input, int scale, long max, boolean signed) {
        String value = numberInput(input);
        require(!value.isEmpty(), key, "请填写" + label);
        require(value.length() <= 36 && value.matches((signed ? "-?" : "") +
                        "(?:[0-9]+(?:[.][0-9]+)?|[.][0-9]+)"), key,
                label + "请只填数字和小数点" + (signed ? "，欠料可加负号" : ""));
        BigDecimal number = new BigDecimal(value);
        require(number.scale() <= scale, key, label + "最多填 " + scale + " 位小数，请核对数字");
        require(signed || number.signum() > 0, key, label + "要大于 0");
        require(number.abs().movePointRight(scale).compareTo(BigDecimal.valueOf(max)) <= 0,
                key, label + "超出范围，请核对单位和小数点");
        return number.movePointRight(scale).longValueExact();
    }

    static long weight(String raw) {
        return scaled("w", "重量", raw, 3, MAX_WEIGHT, false);
    }

    static long price(String raw) {
        return scaled("price", "单价", raw, 4, MAX_PRICE, false);
    }

    static long money(String key, String label, String raw) {
        return scaled(key, label, raw, 2, MAX_MONEY, false);
    }

    static long autoTotal(long weight, long price) {
        BigDecimal cents = BigDecimal.valueOf(weight).multiply(BigDecimal.valueOf(price))
                .movePointLeft(5).setScale(0, RoundingMode.HALF_UP);
        require(cents.signum() > 0, "price", "算出的总额不足 1 分，请核对重量和单价");
        require(cents.compareTo(BigDecimal.valueOf(MAX_MONEY)) <= 0, "price",
                "算出的总额超出范围，请核对重量和单价");
        return cents.longValueExact();
    }

    static String weightOf(long mg) { return BigDecimal.valueOf(mg, 3).toPlainString(); }
    static String grams(long mg) { return weightOf(mg) + " 克"; }
    static String moneyOf(long cents) { return BigDecimal.valueOf(cents, 2).toPlainString(); }
    static String yuan(long cents) { return moneyOf(cents) + " 元"; }
    static String priceOf(Object raw) {
        return new BigDecimal(raw.toString()).stripTrailingZeros().toPlainString() + " 元/克";
    }

    static String date(String key, String value) {
        LocalDate day;
        try { day = LocalDate.parse(value); }
        catch (RuntimeException ex) { throw new Invalid(key, "请选择日期"); }
        require(!day.isBefore(MIN_DATE) && !day.isAfter(today()), key, "请选择 2000 年起至今天的日期");
        return value;
    }

    static JSONObject obj(Object... fields) {
        JSONObject out = new JSONObject();
        for (int i = 0; i < fields.length; i += 2) put(out, (String) fields[i], fields[i + 1]);
        return out;
    }

    static void put(JSONObject target, String key, Object value) {
        try { target.put(key, value); }
        catch (JSONException ex) { throw new IllegalArgumentException("无法核对，请检查输入"); }
    }

    static void set(JSONArray target, int index, Object value) {
        try { target.put(index, value); }
        catch (JSONException ex) { throw new IllegalArgumentException("请重新选择档案"); }
    }

    static JSONObject copy(JSONObject source) {
        try { return new JSONObject(source.toString()); }
        catch (JSONException ex) { throw new IllegalArgumentException("账本暂时无法读取，请重新核对"); }
    }

    static JSONArray copy(JSONArray source) {
        try { return new JSONArray(source.toString()); }
        catch (JSONException ex) { throw new IllegalArgumentException("账本暂时无法读取，请重新核对"); }
    }

    static String string(JSONObject object, String key) {
        return object == null || object.isNull(key) ? "" : object.optString(key, "");
    }

    static boolean includes(JSONArray arr, int value) {
        for (int i = 0; i < arr.length(); i++) if (arr.optInt(i, -1) == value) return true;
        return false;
    }

    static long integer(Object value) {
        if (value instanceof Integer || value instanceof Long) {
            long result = ((Number) value).longValue();
            if (result <= SAFE_INTEGER && result >= -SAFE_INTEGER) return result;
        }
        throw new IllegalArgumentException("无法核对账本数字");
    }
}
