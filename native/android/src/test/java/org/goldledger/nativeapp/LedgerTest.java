package org.goldledger.nativeapp;

import static org.goldledger.nativeapp.Values.*;
import static org.junit.Assert.*;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashSet;

public class LedgerTest {
    @Test public void aStalledContentProviderCannotBusyLoop() {
        java.io.InputStream bad = new java.io.InputStream() {
            int calls;
            @Override public int read() { return -1; }
            @Override public int read(byte[] bytes, int start, int len) {
                if (++calls > 1) throw new AssertionError();
                return 0;
            }
        };
        assertThrows(java.io.IOException.class, () -> Photos.bounded(bad, Photos.MAX_FILE));
    }

    @Test public void originalLengthRequiresAllowedMimeAndLimitedBase64Groups() {
        int prefix = "data:image/png;base64,".length();
        int max = prefix + (Photos.MAX_FILE + 2) / 3 * 4;
        assertEquals(6, Photos.capacity("image/png", prefix + 8));
        assertEquals(Photos.MAX_FILE + 2, Photos.capacity("image/png", max));
        for (int bad : new int[]{Integer.MIN_VALUE, 0, prefix, prefix + 5, max + 4, Integer.MAX_VALUE})
            assertThrows(Invalid.class, () -> Photos.capacity("image/png", bad));
        assertThrows(Invalid.class, () -> Photos.capacity("image/gif", prefix + 8));
        assertThrows(Invalid.class, () -> Photos.capacity("image/jpeg", prefix + 8));
        assertEquals(3, Photos.capacity("image/webp", prefix + 5));
    }

    @Test public void binaryReadRefusesMetadataAndSizeMismatchBeforeDecode() {
        int expected = "data:image/png;base64,".length() + 8;
        for (int bytes : new int[]{0, 2, 3, 7, 99})
            assertThrows(Invalid.class, () ->
                    Photos.binary(new java.io.ByteArrayInputStream(new byte[bytes]), "image/png", -1, expected));
        for (long announced : new long[]{-2, 1, 4, 7, 10485761, Long.MAX_VALUE})
            assertThrows(Invalid.class, () ->
                    Photos.binary(new java.io.ByteArrayInputStream(new byte[5]), "image/png", announced, expected));
    }
    private static JSONArray array(Object... items) {
        JSONArray a = new JSONArray();
        for (Object item : items) a.put(item);
        return a;
    }
    static JSONObject summary(String role) {
        return obj("username", "演示角色", "receipts", true, "role", role, "paired", false, "revision", 3,
                "entries", 0, "before", 0, "opening", array(12000, 0, 0),
                "balances", array(12000, 0, 0), "rows", array(),
                "directory", obj("names", array("青竹库", "云杉库", "春岚"),
                        "profiles", array(obj("type", "本店", "stock", true),
                                obj("type", "公司", "stock", true), obj("type", "个人", "stock", false)),
                        "labels", array(), "links", array(array(), array(), array()), "log", array("新建"),
                        "archived", array(), "legacyBuyers", array(), "cardOrder", array(1, 0)));
    }
    static Book sample() { return new Book(summary("owner")); }
    static JSONObject row(int type) {
        return obj("t", type, "i", 0, "d", "2023-10-09", "id", "TEST-001",
                "w", 3000, "a", type == 0 ? 2 : 0, "b", 0, "buyer", 2,
                "total", 2600, "pays", array(obj("amount", 1200, "files", array())),
                "files", array(), "logs", array());
    }

    @Test public void chineseInputTrimsBoundarySpacesWithoutDroppingInvalidCharacters() {
        assertEquals("白桦", text("name", "名称", "\ufeff　白桦\u00a0", 1, 48));
        assertEquals("春竹", account("　春竹　"));
        assertEquals("0012345678", joinCode(" ００１２　３４５６７８ "));
        assertEquals(12, weight("　０．０１２\u00a0"));
        assertThrows(Invalid.class, () -> text("name", "名称", "　　", 1, 48));
        assertThrows(Invalid.class, () -> weight("\0１.０００"));
        assertThrows(Invalid.class, () -> text("name", "名称", "\0杉", 1, 48));
        assertThrows(Invalid.class, () -> Accounts.password("　　　　　　　 　　　　　　　　　", "password"));
    }

    @Test public void unitPrecisionAndLimits() {
        assertEquals(1012, weight("１.０１２"));
        assertEquals(1012, weight("　１．０１２　"));
        assertThrows(Invalid.class, () -> weight("1²"));
        assertThrows(Invalid.class, () -> money("amount", "金额", "⑩"));
        assertEquals(1, weight(".001"));
        assertEquals(901234, price("90.1234"));
        assertEquals(MAX_WEIGHT, weight("99999999.000"));
        assertEquals(MAX_PRICE, price("999999"));
        assertEquals(MAX_MONEY, money("total", "金额", "999999999.00"));
        for (String input : new String[]{"1.0000", "0", "-1", "NaN", "1e9", "1.", "99999999.001", "1,000"})
            assertThrows(Invalid.class, () -> weight(input));
        assertThrows(Invalid.class, () -> price("1.00001"));
        assertThrows(Invalid.class, () -> money("total", "金额", "0.001"));
        assertEquals("-0.001 克", grams(-1));
        assertEquals("123.04 元", yuan(12304));
    }

    @Test public void roundsHalfUpExactlyOnceAndRejectsOverflow() {
        assertEquals(1, autoTotal(1, 50000));
        assertEquals(2, autoTotal(3, 50000));
        assertEquals(1, autoTotal(3, 49999));
        assertThrows(Invalid.class, () -> autoTotal(1, 49999));
        assertThrows(Invalid.class, () -> autoTotal(MAX_WEIGHT, MAX_PRICE));
        assertEquals(99999999000L, autoTotal(99999999L, 100000000L));
    }

    @Test public void serviceOriginRefusesHeadersPathsAndHttp() {
        assertEquals("https://ledger.example:9443", Api.origin("LEDGER.example:9443/", false));
        assertEquals("http://127.0.0.1:3456", Api.origin("http://127.0.0.1:3456", true));
        for (String address : new String[]{"", "http://127.0.0.1", "http://ledger.example",
                "https://example.org:0", "https://example.org:65536", "https://example.org/a",
                "https://example.org?x", "https://example.org#secret", "https://user@example.org",
                "https://example.org\\x", "https://example.org\nmore", "https://example.org%2f"})
            assertThrows(Invalid.class, () -> Api.origin(address, false));
        assertThrows(Invalid.class, () -> Api.origin("http://localhost.example", true));
    }

    @Test public void invitationCodePreservesLeadingZero() {
        assertThrows(Invalid.class, () -> joinCode("①234567890"));
        assertEquals("0123456789", joinCode("01234 56789"));
        assertThrows(Invalid.class, () -> joinCode("123456789"));
        assertThrows(Invalid.class, () -> joinCode("0123456789x"));
    }

    @Test public void loginTimeSeparatesSessionsWithinOneMinute() {
        assertEquals("2024-02-29 19:12:32", loginTime("2024-02-29T11:12:32.123Z"));
        assertNotEquals(loginTime("2024-02-29T11:12:32Z"), loginTime("2024-02-29T11:12:34Z"));
        assertEquals("时间未知", loginTime(""));
    }

    @Test public void accountChangePrecedesModeValidation() throws Exception {
        Book previous = new Book(summary("owner"));
        JSONObject next = summary("viewer");
        put(next, "postingMode", "direct");
        put(next, "workOpen", true);
        assertThrows(Api.IdentityChanged.class, () -> Api.verifiedSummary(previous, next));
        put(next, "role", "owner");
        assertThrows(IllegalArgumentException.class, () -> Api.verifiedSummary(previous, next));
        put(next, "objectWrites", true);
        assertEquals("direct.1", Api.verifiedSummary(previous, next).workHeader());
    }

    @Test public void summaryChecksRevisionSequenceAndPermissions() {
        Book book = sample();
        assertEquals(12000, book.net);
        assertEquals(Arrays.asList(1, 0), book.cards);
        assertFalse(book.party(0));
        assertTrue(book.party(1));
        assertFalse(book.stock(2));
        assertEquals("暂无法汇总", book.due("dueIn"));
        JSONObject invalid = summary("viewer");
        put(invalid, "entries", 1);
        assertThrows(IllegalArgumentException.class, () -> new Book(invalid));
        Book viewer = new Book(summary("viewer"));
        assertThrows(Invalid.class, () -> Draft.create(viewer, 2, 0).review());
        assertThrows(IllegalArgumentException.class, () -> new Book(summary("unknown")));
        JSONObject missing = summary("owner");
        missing.remove("receipts");
        assertFalse(new Book(missing).canWrite);
        put(missing, "objectWrites", true);
        put(missing, "postingMode", "direct");
        put(missing, "workOpen", true);
        Book readOnly = new Book(missing);
        assertFalse(readOnly.objectWrites);
        assertFalse(readOnly.canWrite);
        assertFalse(readOnly.workOpen);
        assertEquals("", readOnly.workHeader());
        assertThrows(Invalid.class, () -> Draft.create(readOnly, 2, 0).review());
        put(missing, "receipts", true);
        assertTrue(new Book(missing).canWrite);
        put(missing, "postingMode", "approval");
        assertThrows(IllegalArgumentException.class, () -> new Book(missing));
    }

    @Test public void directoryAddPreservesSourceAndSlotOrder() {
        Book book = sample();
        Draft card = Draft.card(book, Draft.Kind.NEW_CARD, -1);
        card.set("name", "墨兰库");
        card.set("opening", "-1.502");
        JSONObject command = card.review().command;
        assertEquals(-1502, command.optJSONArray("opening").optLong(3));
        JSONObject dir = command.optJSONObject("directory");
        assertEquals("[1,0,3]", dir.optJSONArray("cardOrder").toString());
        assertEquals("墨兰库", dir.optJSONArray("names").optString(3));
        assertFalse(dir.has("log"));
        assertEquals(3, book.names.length());
        assertEquals(1, book.directory.optJSONArray("log").length());
        card.set("name", "青竹库");
        assertThrows(Invalid.class, card::review);
        Draft party = Draft.card(book, Draft.Kind.NEW_PARTY, -1);
        party.set("name", "木蓝");
        assertFalse(party.review().command.optJSONObject("directory")
                .optJSONArray("profiles").optJSONObject(3).optBoolean("stock"));
    }

    @Test public void editorCanOnlyAppendWithZeroOpening() {
        Book book = new Book(summary("editor"));
        Draft card = Draft.card(book, Draft.Kind.NEW_CARD, -1);
        card.set("name", "冬青");
        assertEquals("[12000,0,0,0]", card.review().command.optJSONArray("opening").toString());
        card.set("opening", "2");
        assertThrows(Invalid.class, card::review);
        assertThrows(Invalid.class, () -> Draft.card(book, Draft.Kind.EDIT, 0).review());
        assertThrows(Invalid.class, () -> Draft.card(book, Draft.Kind.OPENING, 0).review());
        assertThrows(Invalid.class, () -> Draft.forRow(book, Draft.Kind.VOID, row(0), -1).review());
    }

    @Test public void similarEntriesNeverBlockTheNextOperation() {
        JSONObject page = summary("owner");
        JSONObject sale = row(5);
        put(page, "entries", 1);
        put(page, "rows", array(sale));
        Book book = new Book(page);
        Draft draft = Draft.create(book, 5, 0);
        draft.set("party", 2);
        draft.set("w", "3");
        draft.set("manual", true);
        draft.set("total", "26.00");
        draft.set("d", "2023-10-09");
        assertTrue(draft.review().similar.contains("TEST-001"));
        assertFalse(draft.review().command.has("similar"));
        draft.set("party", 1);
        assertNull(draft.review().similar);
        draft.set("party", 2);
        draft.set("total", "26.01");
        assertNull(draft.review().similar);
        draft.set("total", "26");
        draft.set("d", "2023-10-10");
        assertNull(draft.review().similar);
        draft.set("d", "2023-10-09");
        put(sale.optJSONArray("pays").optJSONObject(0), "time", "2023-10-09 10:11");
        Draft part = Draft.forRow(book, Draft.Kind.PAYMENT, sale, -1);
        part.set("amount", "12");
        part.set("method", "微信");
        part.set("d", "2023-10-09");
        assertTrue(part.review().similar.contains("同额收款"));
        part.set("d", "2023-10-10");
        assertNull(part.review().similar);
        put(sale, "voided", "合成测试");
        assertNull(draft.review().similar);
    }

    @Test public void allSevenCreatesMatchCardSemantics() {
        Book book = sample();
        for (int type = 0; type < 7; type++) {
            Draft entry = Draft.create(book, type, 0);
            entry.set("w", "1.001");
            entry.set("party", "2");
            entry.set("note", "试算");
            entry.set("price", "12.0001");
            JSONObject command = entry.review().command;
            assertEquals("create", command.optString("action"));
            assertEquals(3, command.optInt("revision"));
            assertEquals(type, command.optInt("t"));
            assertEquals(1001, command.optLong("w"));
            assertEquals(type == 0 ? 2 : 0, command.optInt("a"));
            assertEquals(type == 1 ? 1 : 0, command.optInt("b"));
            if (type == 0 || type == 5) {
                assertEquals(1201, command.optLong("total"));
                assertEquals(12.0001, command.optDouble("price"), 0);
            } else assertFalse(command.has("price"));
            assertEquals(type == 5, command.has("buyer"));
            assertFalse(command.has("operationId"));
        }
        Draft transfer = Draft.create(book, 1, 0);
        transfer.set("w", "1");
        transfer.set("b", "0");
        assertThrows(Invalid.class, transfer::review);
        Draft personal = Draft.create(book, 6, 0);
        personal.set("w", "1");
        assertThrows(Invalid.class, personal::review);
    }

    @Test public void saleMustBePricedManualTotalDoesNotReuseEstimate() {
        Draft sale = Draft.create(sample(), 5, 0);
        sale.set("party", 1);
        sale.set("w", "0.125");
        assertThrows(Invalid.class, sale::review);
        sale.set("price", "999.1111");
        sale.set("manual", true);
        sale.set("total", "12.30");
        assertEquals(1230, sale.review().command.optLong("total"));
        assertTrue(sale.review().command.optBoolean("manual"));
        Draft buy = Draft.create(sample(), 0, 0);
        buy.set("party", 1);
        buy.set("w", "0.125");
        assertFalse(buy.review().command.has("total"));
        buy.set("party", 0);
        assertThrows(Invalid.class, buy::review);
    }

    @Test public void paymentsAndVoidStayOnOriginal() {
        JSONObject sale = row(5);
        Draft pay = Draft.forRow(sample(), Draft.Kind.PAYMENT, sale, -1);
        assertEquals("", pay.get("amount"));
        pay.fillRemaining();
        assertEquals("14.00", pay.get("amount"));
        pay.set("method", "现金");
        assertEquals(1400, pay.review().command.optJSONObject("payment").optInt("amount"));
        pay.set("amount", "14.01");
        assertThrows(Invalid.class, pay::review);
        Draft purchase = Draft.forRow(sample(), Draft.Kind.PAYMENT, row(0), -1);
        purchase.set("method", "银行转账");
        assertThrows(Invalid.class, purchase::review);
        purchase.set("from", "测试转出账户");
        purchase.set("to", "测试接收账户");
        purchase.set("amount", "15.00");
        assertTrue(purchase.review().warnings.get(0).contains("多付"));
        Draft cancel = Draft.forRow(sample(), Draft.Kind.VOID, sale, -1);
        assertThrows(Invalid.class, cancel::review);
        cancel.set("reason", "合成测试");
        assertEquals("TEST-001", cancel.review().command.optString("reference"));
        put(sale, "voided", "已经作废");
        assertThrows(Invalid.class, cancel::review);
        assertThrows(Invalid.class, pay::review);
    }

    @Test public void openFormReportsAffectedCardsWithoutMutatingDraft() {
        Draft d = Draft.create(sample(), 1, 0);
        d.change("w", "3.124");
        JSONObject changed = summary("owner");
        put(changed, "balances", array(5000, 7000, 0));
        put(changed, "revision", 4);
        assertEquals(2, d.changes(new Book(changed), null).size());
        assertEquals("3.124", d.get("w"));
        assertEquals(3, d.base.revision);
    }

    @Test public void originalPayloadEncodesWithoutChangingBytesOrOperationId() throws Exception {
        HashSet<String> ids = new HashSet<>();
        for (int i = 0; i < 100; i++) {
            String id = Api.operationId();
            assertTrue(id.matches("[0-9a-f]{32}"));
            assertTrue(ids.add(id));
        }
        byte[] first = new byte[]{0, 1, 2, 3, -127}, second = new byte[50003];
        Arrays.fill(second, (byte) 99);
        String id = Api.operationId();
        JSONObject cmd = obj("operationId", id, "action", "attach", "payment", -1);
        Api.Payload payload = new Api.Payload(cmd, Arrays.asList(new Photos.File(first, "image/png", null),
                new Photos.File(second, "image/jpeg", null)), "业务原单");
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        payload.write(out, null);
        assertEquals(payload.size, out.size());
        JSONObject parsed = new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
        assertEquals(id, parsed.optString("operationId"));
        JSONArray images = parsed.optJSONArray("files");
        assertEquals(2, images.length());
        assertEquals("data:image/png;base64," + Base64.getEncoder().encodeToString(first),
                images.optJSONObject(0).optString("bytes"));
        assertEquals("data:image/jpeg;base64," + Base64.getEncoder().encodeToString(second),
                images.optJSONObject(1).optString("bytes"));
        byte[] original = out.toByteArray();
        out.reset();
        payload.write(out, null);
        assertArrayEquals(original, out.toByteArray());
    }

    @Test public void openingChangedElsewhereRequiresFreshReview() {
        Book start = sample();
        JSONObject updated = summary("owner");
        put(updated, "revision", start.revision + 1);
        Values.set(updated.optJSONArray("opening"), 0, 777L);
        Values.set(updated.optJSONArray("balances"), 0, 777L);
        Book latest = new Book(updated);
        Draft same = Draft.card(start, Draft.Kind.OPENING, 0);
        same.change("opening", "12.0");
        same.rebase(latest, null);
        assertEquals("0.777", same.get("opening"));
        assertThrows(Invalid.class, same::review);
        Draft different = Draft.card(start, Draft.Kind.OPENING, 0);
        different.change("opening", "2.345");
        assertTrue(different.changes(latest, null).toString().contains("都修改了期初"));
        different.rebase(latest, null);
        assertEquals(2345, different.review().command.optJSONArray("opening").optLong(0));
    }

    @Test public void removingNewCardDoesNotSubmitItsHiddenOpening() {
        Draft party = Draft.card(sample(), Draft.Kind.NEW_PARTY, -1);
        party.change("name", "云杉分库");
        party.change("stock", true);
        party.change("opening", "3.321");
        party.change("stock", false);
        assertEquals(0, party.review().command.optJSONArray("opening").optLong(3));
        party.change("stock", true);
        assertEquals(3321, party.review().command.optJSONArray("opening").optLong(3));
    }
}
