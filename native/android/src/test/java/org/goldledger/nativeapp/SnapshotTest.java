package org.goldledger.nativeapp;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.util.HashMap;
import java.util.Map;

import static org.goldledger.nativeapp.Values.*;
import static org.junit.Assert.*;

public final class SnapshotTest {
    private static JSONObject row(int i) {
        JSONObject row = LedgerTest.row(5);
        put(row, "id", "XS-" + i);
        put(row, "i", i);
        return row;
    }

    private static Book sample() {
        JSONObject response = LedgerTest.summary("owner");
        put(response, "entries", 100);
        put(response, "before", 98);
        put(response, "rows", new JSONArray().put(row(98)).put(row(99)));
        put(response, "dueIn", 2510);
        return new Book(response);
    }

    @Test public void unusableFirstPagesAreRejectedBeforeOpeningTheJournal() {
        JSONObject response = LedgerTest.summary("owner");
        put(response, "entries", 1);
        put(response, "before", 1);
        assertThrows(IllegalArgumentException.class, () -> new Book(response));
        put(response, "before", 0);
        JSONArray rows = response.optJSONArray("rows");
        for (int i = 0; i < Journal.LIMIT; i++) rows.put(row(i));
        put(response, "entries", rows.length());
        Book full = new Book(response);
        assertEquals(Journal.LIMIT, new Journal.Result(full, response, Journal.TOP, false).rows.size());
        rows.put(row(rows.length()));
        put(response, "entries", rows.length());
        assertThrows(IllegalArgumentException.class, () -> new Book(response));
    }

    @Test public void invitationsCanNeverFallBackToLegacyOrOwnerPrivileges() {
        JSONObject response = LedgerTest.summary("owner");
        assertTrue(new Book(LedgerTest.summary("legacy")).canManage);
        response.remove("paired");
        assertThrows(IllegalArgumentException.class, () -> new Book(response));
        put(response, "paired", false);
        response.remove("role");
        assertThrows(IllegalArgumentException.class, () -> new Book(response));
        put(response, "paired", true);
        assertThrows(IllegalArgumentException.class, () -> new Book(response));
        for (String role : new String[]{"owner", "legacy", "other"}) {
            put(response, "role", role);
            assertThrows(IllegalArgumentException.class, () -> new Book(response));
        }
        for (String role : new String[]{"viewer", "editor"}) {
            put(response, "role", role);
            Book invitee = new Book(response);
            assertFalse(invitee.owner || invitee.canManage);
            assertEquals(role.equals("editor"), invitee.canWrite);
        }
    }

    @Test public void staleCursorAndInvalidPagesAreNeverCombined() {
        Book book = sample();
        Journal journal = new Journal();
        journal.accept(new Journal.Result(book, book.summary, Journal.TOP, false), Journal.TOP);
        assertEquals(99, journal.rows.get(0).optInt("i"));
        assertEquals("25.10 元", book.due("dueIn"));
        JSONObject wrong = obj("revision", 2, "before", 96, "rows", new JSONArray().put(row(96)).put(row(97)));
        assertThrows(IllegalArgumentException.class, () -> new Journal.Result(book, wrong, 98, false));
        put(wrong, "revision", 3);
        put(wrong, "rows", new JSONArray().put(row(96)).put(row(96)));
        assertThrows(IllegalArgumentException.class, () -> new Journal.Result(book, wrong, 98, false));
        put(wrong, "rows", new JSONArray().put(row(95)).put(row(97)));
        put(wrong, "before", 95);
        assertThrows(IllegalArgumentException.class, () -> new Journal.Result(book, wrong, 98, false));
        Journal.Result filtered = new Journal.Result(book, wrong, 98, true);
        assertEquals(2, filtered.rows.size());
        assertEquals(95, filtered.before);
        assertEquals(99, journal.rows.get(0).optInt("i"));
    }

    @Test public void queryValidationDoesNotGuessDatesOrMonetaryTotals() {
        Map<String, String> filters = new HashMap<>();
        filters.put("from", "2024-02-29");
        filters.put("to", "2024-02-28");
        assertThrows(Invalid.class, () -> new Journal(filters));
        filters.put("to", "2024-02-29");
        filters.put("q", "  云杉库  ");
        filters.put("t", "0");
        filters.put("card", "0");
        filters.put("status", "unpriced");
        Journal query = new Journal(filters);
        JSONObject body = query.search(3, Journal.TOP);
        assertFalse(body.has("before"));
        assertEquals(0, body.optInt("card"));
        assertEquals("云杉库", body.optString("q"));
        assertEquals("unpriced", body.optString("status"));
        assertEquals(35, query.search(3, 35).optInt("before"));
        filters.put("from", "2023-02-29");
        assertThrows(Invalid.class, () -> new Journal(filters));
    }

    @Test public void csvRowsIncludeVoidsAndRespectQuotedNamesAndHeader() {
        JSONObject report = obj("voided", 2, "counts", new JSONArray().put(5).put(1).put(3).put(2)
                .put(1).put(4).put(0));
        assertEquals(18, Reports.records(report));
        String header = "\ufeff日期,编号,业务,状态,对方,转出,存入,克数,总额,已收付\r\n";
        String row = "\"2024-02-02\",\"XS-002\",销售,有效,\"白 \"\"芽,梅\"\"\",\"青竹\",\"\",0.100,10.00,3.00\r\n";
        assertEquals(0, Reports.rows(header, true));
        assertEquals(1, Reports.rows(header + row, true));
        assertEquals(2, Reports.rows(row + row, false));
        for (String malformed : new String[]{row, header + "少一列\n", header + row.trim(),
                header + row.replace("0.100", "0.100,\""), header + "\r\n"})
            assertThrows(IllegalArgumentException.class, () -> Reports.rows(malformed, true));
        assertThrows(IllegalArgumentException.class, () -> Reports.rows(header + row, false));
    }

    @Test public void reportChecksPeriodAndTransferConservation() {
        JSONObject query = obj("revision", 4, "from", "2024-02-01", "to", "2024-02-29");
        JSONObject answer = copy(query);
        JSONArray weights = new JSONArray(), counts = new JSONArray();
        for (int t = 0; t < 7; t++) {
            weights.put(t == 1 ? 1000 : 1);
            counts.put(1);
        }
        put(answer, "weights", weights);
        put(answer, "counts", counts);
        put(answer, "openingMg", 10);
        put(answer, "closingMg", 8);
        for (String key : new String[]{"purchaseTotal", "saleTotal", "received", "paid", "unpriced", "voided"})
            put(answer, key, 0);
        Reports.validate(query, answer);
        put(answer, "closingMg", 1008);
        assertThrows(IllegalArgumentException.class, () -> Reports.validate(query, answer));
        put(answer, "closingMg", 8);
        put(answer, "from", "2024-02-02");
        assertThrows(IllegalArgumentException.class, () -> Reports.validate(query, answer));
    }

    @Test public void aSessionCannotSilentlyChangeIdentityOrPermissions() {
        Book original = new Book(LedgerTest.summary("editor"));
        JSONObject changed = copy(original.summary);
        assertTrue(original.sameIdentity(new Book(changed)));
        put(changed, "username", "另一设备");
        assertFalse(original.sameIdentity(new Book(changed)));
        put(changed, "username", original.username);
        put(changed, "paired", !original.paired);
        assertFalse(original.sameIdentity(new Book(changed)));
        put(changed, "paired", original.paired);
        put(changed, "role", "viewer");
        assertFalse(original.sameIdentity(new Book(changed)));
    }

    @Test public void concurrentDirectoryChangesAreNeverSilentlyReverted() {
        Book before = LedgerTest.sample();
        Draft rename = Draft.card(before, Draft.Kind.EDIT, 2);
        assertThrows(Invalid.class, rename::review);
        rename.change("name", "白桦");
        JSONObject updated = copy(before.summary);
        put(updated, "revision", 4);
        JSONObject other = updated.optJSONObject("directory");
        Values.set(other.optJSONArray("profiles"), 2, obj("type", "公司", "stock", true));
        other.optJSONArray("cardOrder").put(2);
        other.optJSONArray("archived").put(2);
        Values.set(other.optJSONArray("names"), 2, "青松");
        Book latest = new Book(updated);
        assertTrue(rename.changes(latest, null).toString().contains("你和其他人都修改了名称"));
        rename.rebase(latest, null);
        JSONObject cmd = rename.review().command;
        assertEquals(4, cmd.optInt("revision"));
        JSONObject saved = cmd.optJSONObject("directory");
        assertEquals("白桦", saved.optJSONArray("names").optString(2));
        assertEquals("公司", saved.optJSONArray("profiles").optJSONObject(2).optString("type"));
        assertTrue(saved.optJSONArray("profiles").optJSONObject(2).optBoolean("stock"));
        assertEquals(2, saved.optJSONArray("archived").optInt(0));
        assertEquals("春岚", before.name(2));
        assertEquals("青松", latest.name(2));
    }

    @Test public void wholeBalanceShortcutsFollowTheSourceCardUntilManuallyEdited() {
        Book original = LedgerTest.sample();
        JSONObject changed = copy(original.summary);
        Values.set(changed.optJSONArray("balances"), 0, 9000);
        Book latest = new Book(changed);
        for (int type : new int[]{1, 3, 4, 5, 6}) {
            Draft form = Draft.create(original, type, 0);
            form.fillBalance();
            assertEquals("12.000", form.get("w"));
            assertTrue(form.change(type == 1 ? "a" : "b", 1));
            assertEquals("", form.get("w"));
            form.change(type == 1 ? "a" : "b", 0);
            form.fillBalance();
            assertTrue(form.changes(latest, null).toString().contains("清空自动填入的重量"));
            form.rebase(latest, null);
            assertEquals("", form.get("w"));
            form.fillBalance();
            assertEquals("9.000", form.get("w"));
            form.change("w", "8.00");
            form.rebase(original, null);
            assertEquals("8.00", form.get("w"));
        }
    }

    @Test public void concurrentPaymentClearsOnlyTheExplicitRemainderShortcut() {
        Book book = LedgerTest.sample();
        JSONObject row = LedgerTest.row(5);
        Draft untouched = Draft.forRow(book, Draft.Kind.PAYMENT, row, -1);
        Draft edited = Draft.forRow(book, Draft.Kind.PAYMENT, row, -1);
        assertEquals("", untouched.get("amount"));
        untouched.fillRemaining();
        assertEquals("14.00", untouched.get("amount"));
        edited.change("amount", "6.00");
        edited.change("amount", "14.00");
        JSONObject other = copy(row);
        other.optJSONArray("pays").put(obj("amount", 900, "files", new JSONArray()));
        assertTrue(untouched.changes(book, other).toString().contains("继续后将清空"));
        untouched.rebase(book, other);
        edited.rebase(book, other);
        assertEquals("", untouched.get("amount"));
        untouched.fillRemaining();
        assertEquals("5.00", untouched.get("amount"));
        assertEquals("14.00", edited.get("amount"));
        assertThrows(Invalid.class, edited::review);
        JSONObject settled = copy(other);
        settled.optJSONArray("pays").put(obj("amount", 500, "files", new JSONArray()));
        untouched.rebase(book, settled);
        assertEquals("", untouched.get("amount"));
    }
}
