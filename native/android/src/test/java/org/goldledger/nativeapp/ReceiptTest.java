package org.goldledger.nativeapp;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;

import static org.goldledger.nativeapp.Values.*;
import static org.junit.Assert.*;

public final class ReceiptTest {
    private static Api.Session pending() {
        return new Api.Session("https://ledger.example", Api.operationId() + Api.operationId(),
                Api.operationId(), 3, false);
    }

    private static JSONArray logs() {
        return new JSONArray().put(new JSONArray().put("演示设备").put("2024-02-29").put("登记"));
    }

    @Test public void optionalPageHasToMatchIdentityRevisionAndEveryBalance() {
        Book base = LedgerTest.sample();
        JSONObject summary = copy(base.summary);
        put(summary, "revision", base.revision + 1);
        JSONObject result = obj("revision", base.revision + 1, "balances", base.balances, "summary", summary);
        assertNotNull(Receipts.savedPage(result, base));
        for (String key : new String[]{"username", "role", "receipts", "revision", "balances", "rows"}) {
            JSONObject bad = copy(result);
            JSONObject page = bad.optJSONObject("summary");
            switch (key) {
                case "username": put(page, key, "其他设备"); break;
                case "role": put(page, key, "editor"); break;
                case "receipts": put(page, key, false); break;
                case "revision": put(page, key, base.revision + 2); break;
                case "balances": put(page, key, new JSONArray().put(12001).put(0).put(0)); break;
                default: page.remove(key);
            }
            assertNull(Receipts.savedPage(bad, base));
        }
        result.remove("summary");
        assertNull(Receipts.savedPage(result, base));
    }

    @Test public void onlyTheOriginalRevisionContentAndAllBalancesCanConfirm() {
        Book base = LedgerTest.sample();
        Draft deposit = Draft.create(base, 2, 0);
        deposit.set("w", "0.001");
        deposit.set("d", "2024-02-29");
        Draft.Review original = deposit.review();
        JSONObject row = obj("i", 0, "id", "CR240229-001", "a", 0, "b", 0, "t", 2, "w", 1,
                "d", "2024-02-29", "note", "", "files", new JSONArray(), "pays", new JSONArray(), "logs", logs());
        JSONArray balances = new JSONArray().put(12001).put(0).put(0);
        JSONObject response = obj("revision", 4, "row", row, "balances", balances);
        Receipts.verify(response, pending(), base, original);
        for (int version : new int[]{2, 3, 5, 6}) {
            JSONObject wrong = copy(response);
            put(wrong, "revision", version);
            assertThrows(IllegalArgumentException.class, () -> Receipts.verify(wrong, pending(), base, original));
        }
        for (String key : new String[]{"row", "balances", "revision"}) {
            JSONObject wrong = copy(response);
            wrong.remove(key);
            assertThrows(IllegalArgumentException.class, () -> Receipts.verify(wrong, pending(), base, original));
        }
        for (String key : new String[]{"i", "t", "a", "b", "w", "id", "note"}) {
            JSONObject wrong = copy(response);
            put(wrong.optJSONObject("row"), key, key.equals("id") ? "CR240229-002" : key.equals("t") ? 3 : 2);
            assertThrows(IllegalArgumentException.class, () -> Receipts.verify(wrong, pending(), base, original));
        }
        for (JSONArray invalid : new JSONArray[]{
                new JSONArray().put(12001).put(0), new JSONArray().put(12000).put(0).put(0),
                new JSONArray().put(12001).put(1).put(0), new JSONArray().put("12001").put(0).put(0)}) {
            JSONObject wrong = copy(response);
            put(wrong, "balances", invalid);
            assertThrows(IllegalArgumentException.class, () -> Receipts.verify(wrong, pending(), base, original));
        }
        JSONObject live = copy(base.summary);
        put(live, "rows", new JSONArray().put(row));
        put(live, "entries", 1);
        put(live, "revision", 4);
        put(live, "balances", balances);
        Receipts.verify(response, pending(), new Book(live), null);
        put(live, "revision", 7);
        put(live, "balances", new JSONArray().put(11999).put(0).put(0));
        Receipts.verify(response, pending(), new Book(live), original);
        Receipts.verify(response, pending(), new Book(live), null);
    }

    @Test public void scopedReceiptChecksOperationAndEffectAfterOtherSaves() {
        JSONObject data = LedgerTest.summary("owner");
        put(data, "objectWrites", true);
        Book base = new Book(data);
        Draft draft = Draft.create(base, 2, 0);
        draft.set("w", "0.001");
        draft.set("d", "2024-02-29");
        Draft.Review requested = draft.review();
        assertFalse(requested.command.has("revision"));
        assertEquals(base.name(0), requested.command.optJSONObject("scope").optJSONArray("names").optString(1));
        Api.Session who = pending();
        JSONObject row = obj("i", 2, "id", "CR240229-003", "a", 0, "b", 0, "t", 2, "w", 1,
                "d", "2024-02-29", "note", "", "files", new JSONArray(), "pays", new JSONArray(), "logs", logs());
        JSONObject prior = obj("revision", 5, "entries", 2, "balances", new JSONArray().put(12005).put(0).put(0));
        JSONObject result = obj("operationId", who.operation, "before", prior, "revision", 6, "row", row,
                "balances", new JSONArray().put(12006).put(0).put(0));
        Receipts.verify(result, who, base, requested);
        Receipts.verify(result, who, base, null);
        assertThrows(IllegalArgumentException.class, () -> Receipts.verify(result, pending(), base, requested));
        for (String key : new String[]{"revision", "entries", "balances"}) {
            JSONObject fake = copy(result);
            put(fake.optJSONObject("before"), key, key.equals("balances") ? base.balances : 0);
            assertThrows(IllegalArgumentException.class, () -> Receipts.verify(fake, who, base, requested));
        }
        JSONObject stripped = copy(result);
        stripped.remove("operationId");
        stripped.remove("before");
        put(stripped, "revision", 4);
        assertThrows(IllegalArgumentException.class, () -> Receipts.verify(stripped, who, base, requested));
    }

    @Test public void directoryConfirmationBindsNamesAndOpening() {
        Book base = LedgerTest.sample();
        Draft add = Draft.card(base, Draft.Kind.NEW_CARD, -1);
        add.set("name", "山榆库");
        add.set("opening", "0.123");
        Draft.Review expected = add.review();
        JSONObject response = obj("revision", 4, "directory", copy(expected.command.optJSONObject("directory")),
                "opening", expected.command.optJSONArray("opening"), "balances", expected.command.optJSONArray("opening"));
        Receipts.verify(response, pending(), base, expected);
        Values.set(response.optJSONObject("directory").optJSONArray("names"), 3, "另一张卡");
        assertThrows(IllegalArgumentException.class, () -> Receipts.verify(response, pending(), base, expected));
    }

    @Test public void redactionOnlyAppliesToTheTwoTransferFields() {
        for (String role : new String[]{"editor", "owner"}) {
            JSONObject data = LedgerTest.summary(role);
            JSONObject row = LedgerTest.row(0);
            put(data, "entries", 1);
            put(data, "rows", new JSONArray().put(row));
            Book before = new Book(data);
            Draft payment = Draft.forRow(before, Draft.Kind.PAYMENT, row, -1);
            payment.set("method", "银行转账");
            payment.set("amount", "1.00");
            payment.set("from", "合成转出说明");
            payment.set("to", "合成转入说明");
            Draft.Review expected = payment.review();
            JSONObject current = copy(row);
            put(current, "logs", logs());
            JSONObject pay = copy(expected.command.optJSONObject("payment"));
            put(pay, "files", new JSONArray());
            current.optJSONArray("pays").put(pay);
            JSONObject result = obj("revision", 4, "row", current, "balances", before.balances);
            Receipts.verify(result, pending(), before, expected);
            pay.remove("from");
            pay.remove("to");
            if (before.canManage)
                assertThrows(IllegalArgumentException.class, () -> Receipts.verify(result, pending(), before, expected));
            else Receipts.verify(result, pending(), before, expected);
            put(pay, "amount", 101);
            assertThrows(IllegalArgumentException.class, () -> Receipts.verify(result, pending(), before, expected));
        }
    }

    @Test public void rejectAnimationOrLengthMismatchBeforeUploadOrDisplay() {
        byte[] animation = new byte[28];
        ByteBuffer.wrap(animation).order(ByteOrder.LITTLE_ENDIAN).putInt(4, 20);
        System.arraycopy(Api.Payload.utf8("ANIM"), 0, animation, 12, 4);
        assertThrows(Invalid.class, () -> Photos.checkStatic(animation, "image/webp"));
        byte[] apng = new byte[32];
        System.arraycopy(Api.Payload.utf8("acTL"), 0, apng, 12, 4);
        assertThrows(Invalid.class, () -> Photos.checkStatic(apng, "image/png"));
        assertThrows(Invalid.class, () -> Photos.checkStatic(new byte[]{1,2,3}, "image/jpeg"));
        assertThrows(Invalid.class, () -> Photos.original("data:image/png;base64,AAAA", 99));
    }
}
