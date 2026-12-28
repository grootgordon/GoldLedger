package org.goldledger.nativeapp;

import org.json.JSONArray;
import org.json.JSONObject;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.Iterator;
import java.util.Locale;

import static org.goldledger.nativeapp.Book.*;
import static org.goldledger.nativeapp.Values.*;

/** A receipt belongs to the submitted revision, even if the foreground book has since advanced. */
final class Receipts {
    private static final String[] CODES = {"CG", "ZC", "CR", "QC", "XF", "XS", "ZY"};
    private static final String[] ORIGINAL = {"t", "a", "b", "buyer", "w", "d", "price", "total",
            "material", "direct", "note"};

    private Receipts() {}

    // Optional display data is independent of the receipt. A missing or invalid
    // page needs a separate read, never a second submission.
    static Book savedPage(JSONObject result, Book visible) {
        JSONObject summary = result.optJSONObject("summary");
        if (summary == null) return null;
        try {
            Book fresh = new Book(summary);
            JSONArray balances = result.optJSONArray("balances");
            if (!fresh.receipts || !fresh.sameIdentity(visible) || fresh.revision <= visible.revision ||
                    (!result.has("before") && fresh.revision != visible.revision + 1) ||
                    fresh.revision != number(result.opt("revision")) || balances == null ||
                    fresh.balances.length() != balances.length()) return null;
            for (int i = 0; i < balances.length(); i++) {
                if (integer(fresh.balances.opt(i)) != integer(balances.opt(i))) return null;
            }
            return fresh;
        } catch (RuntimeException invalid) {
            return null;
        }
    }

    static void verify(JSONObject result, Api.Session who, Book visible, Draft.Review original) {
        check(result != null && who != null && who.operation != null && who.previous >= 0);
        int revision = number(result.opt("revision"));
        JSONObject ticket = result.optJSONObject("ticket");
        String mode = original == null ? "" : original.draft.mode();
        if (ticket != null || mode.equals("approval") || mode.equals("review")) {
            check(ticket != null && who.operation.equals(string(result, "operationId")) && number(ticket.opt("number")) > 0
                    && (original == null || mode.equals(string(ticket, "mode"))));
            String state = string(ticket, "state");
            boolean approval = string(ticket, "mode").equals("approval");
            if (approval && !state.equals("approved")) {
                check((state.equals("pending") || state.equals("rejected") || state.equals("withdrawn"))
                        && revision >= who.previous && result.optJSONArray("balances") != null
                        && result.optJSONArray("balances").length() == 0 && !result.has("row") && !result.has("before")
                        && !result.has("directory") && !result.has("opening") && !result.has("summary"));
                return;
            }
            check(approval || (string(ticket, "mode").equals("review") && state.equals("reviewing")));
        }
        boolean scoped = result.has("before") || result.has("operationId");
        if (original != null) check(scoped == original.command.has("scope"));
        if (!scoped) check(revision == (long) who.previous + 1);
        JSONArray balances = result.optJSONArray("balances");
        check(balances != null && balances.length() > 0);
        long net = 0;
        for (int i = 0; i < balances.length(); i++) net = Math.addExact(net, integer(balances.opt(i)));
        check(net >= -SAFE_INTEGER && net <= SAFE_INTEGER);
        check(visible != null && visible.revision >= who.previous);
        if (visible.revision == revision) same(visible.balances, balances);
        if (visible.revision > revision) check(balances.length() <= visible.names.length());

        Book base = original == null ? visible : original.draft.base;
        if (original != null) check(base.revision == who.previous && visible.sameIdentity(base));
        int entries = base.entries;
        JSONArray starting = base.balances;
        if (scoped) {
            JSONObject before = result.optJSONObject("before");
            check(before != null && who.operation.equals(string(result, "operationId")) && !result.isNull("row"));
            int previous = number(before.opt("revision"));
            check(previous >= who.previous && revision == (long) previous + 1);
            entries = number(before.opt("entries"));
            starting = before.optJSONArray("balances");
            check(entries <= previous && starting != null && starting.length() == balances.length());
            for (Book snapshot : new Book[]{base, visible}) {
                if (previous == snapshot.revision) {
                    check(entries == snapshot.entries);
                    same(starting, snapshot.balances);
                } else if (previous > snapshot.revision) {
                    check(entries >= snapshot.entries && starting.length() >= snapshot.balances.length());
                }
            }
            if (original != null) {
                JSONObject cmd = original.command;
                JSONObject conditions = cmd.optJSONObject("scope");
                if (conditions.has("debit"))
                    same(conditions.opt("debit"), starting.opt(cmd.optInt(cmd.optInt("t") == 1 ? "a" : "b")));
            }
        }
        if (result.isNull("row")) {
            directory(result, balances, base, original);
            return;
        }
        check(result.isNull("directory") && result.isNull("opening"));
        JSONObject row = result.optJSONObject("row");
        check(row != null);
        int index = number(row.opt("i"));
        if (scoped) check(row.optJSONArray("logs") != null &&
                (row.optJSONArray("logs").length() == 1 ? index == entries : index < entries));
        else {
            check(base.revision == who.previous ? index <= base.entries : index < base.entries);
            if (base.revision == who.previous) check(balances.length() == base.names.length());
        }
        base.checkRecord(row, index);
        check(row.optLong("w") <= MAX_WEIGHT && row.optJSONArray("logs").length() > 0);
        check(LocalDate.parse(string(row, "d")).compareTo(MIN_DATE) >= 0);
        for (String field : new String[]{"a", "b", "buyer"})
            if (!row.isNull(field)) check(number(row.opt(field)) < balances.length());
        JSONObject recent = visible.recent(index);
        if (recent != null) immutable(recent, row);
        if (original == null) {
            if (scoped) effect(row, starting, balances, index == entries ? 1 : row.isNull("voided") ? 0 : -1);
            return;
        }

        Draft draft = original.draft;
        JSONObject request = original.command;
        int sign;
        if (draft.kind == Draft.Kind.CREATE) {
            check(index == entries && row.optJSONArray("pays").length() == 0
                    && row.optJSONArray("files").length() == 0 && row.isNull("voided"));
            for (String field : ORIGINAL) same(request.opt(field), row.opt(field));
            String expected = CODES[draft.type] + string(row, "d").substring(2).replace("-", "")
                    + "-" + String.format(Locale.ROOT, "%03d", index + 1L);
            check(expected.equals(string(row, "id")));
            sign = 1;
        } else {
            check(draft.row != null && string(request, "reference").equals(string(row, "id")));
            immutable(draft.row, row);
            if (scoped) check(row.optJSONArray("logs").length() == draft.row.optJSONArray("logs").length() + 1);
            mutation(draft, request, row);
            sign = draft.kind == Draft.Kind.VOID ? -1 : 0;
        }
        effect(row, starting, balances, sign);
    }

    private static void effect(JSONObject row, JSONArray starting, JSONArray balances, int sign) {
        int type = number(row.opt("t"));
        long weight = integer(row.opt("w")) * sign;
        for (int i = 0; i < balances.length(); i++) {
            long expected = integer(starting.opt(i));
            if (type == 1 && i == row.optInt("a")) expected -= weight;
            if (i == row.optInt("b")) expected += type >= 3 ? -weight : weight;
            check(integer(balances.opt(i)) == expected);
        }
    }

    private static void directory(JSONObject result, JSONArray balances, Book base, Draft.Review original) {
        JSONObject directory = result.optJSONObject("directory");
        JSONArray opening = result.optJSONArray("opening");
        check(directory != null && opening != null);
        // Reuse the summary's directory checks without manufacturing a ledger row.
        Book supplied = new Book(obj("username", base.username, "role", base.role, "paired", base.paired,
                "directory", directory, "opening", opening,
                "balances", balances, "rows", new JSONArray(), "entries", 0, "before", 0,
                "revision", result.opt("revision")));
        if (original == null) return;
        Draft draft = original.draft;
        same(original.command.optJSONArray("opening"), opening);
        if (draft.kind == Draft.Kind.OPENING) same(opening, balances);
        else {
            check(draft.kind == Draft.Kind.NEW_CARD || draft.kind == Draft.Kind.NEW_PARTY
                    || draft.kind == Draft.Kind.EDIT);
            for (int i = 0; i < balances.length(); i++)
                check(supplied.balance(i) == (i < base.names.length() ? base.balance(i) : integer(opening.opt(i))));
        }
        JSONObject source = draft.kind == Draft.Kind.OPENING ? base.directory : original.command.optJSONObject("directory");
        for (String field : new String[]{"names", "profiles", "links", "labels", "archived", "cardOrder"})
            same(source.opt(field), directory.opt(field));
    }

    private static void immutable(JSONObject before, JSONObject after) {
        for (String field : ORIGINAL) same(before.opt(field), after.opt(field));
        same(before.opt("id"), after.opt("id"));
        same(before.opt("i"), after.opt("i"));
    }

    private static void mutation(Draft draft, JSONObject request, JSONObject row) {
        JSONObject prior = draft.row;
        JSONArray previous = prior.optJSONArray("pays"), current = row.optJSONArray("pays");
        boolean payment = draft.kind == Draft.Kind.PAYMENT;
        boolean attachment = draft.kind == Draft.Kind.ATTACH;
        check(payment || attachment || draft.kind == Draft.Kind.VOID);
        same(request.opt("reason"), row.opt("voided"));
        check(current.length() == previous.length() + (payment ? 1 : 0));
        if (payment) {
            JSONObject added = current.optJSONObject(previous.length());
            check(added != null);
            JSONObject requested = request.optJSONObject("payment");
            if (maskedTransfer(draft, requested)) {
                requested = copy(requested);
                requested.remove("from");
                requested.remove("to");
            }
            subset(requested, added);
        }
        for (int i = -1; i < previous.length(); i++) {
            JSONObject before = i < 0 ? prior : previous.optJSONObject(i);
            JSONObject after = i < 0 ? row : current.optJSONObject(i);
            if (i >= 0) {
                for (String field : new String[]{"amount", "by", "time", "method"})
                    same(before.opt(field), after.opt(field));
                if (!maskedTransfer(draft, before)) {
                    same(before.opt("from"), after.opt("from"));
                    same(before.opt("to"), after.opt("to"));
                }
            }
            JSONArray oldFiles = before.optJSONArray("files"), files = after.optJSONArray("files");
            int added = attachment && draft.payment == i ? draft.images.size() : 0;
            check(files.length() == oldFiles.length() + added);
            for (int j = 0; j < oldFiles.length(); j++) same(oldFiles.opt(j), files.opt(j));
            for (int j = 0; j < added; j++) {
                JSONObject file = files.optJSONObject(oldFiles.length() + j);
                Photos.File image = draft.images.get(j);
                long chars = ("data:" + image.mime + ";base64,").length() + (image.bytes.length + 2L) / 3 * 4;
                check(file != null && string(file, "asset").matches("[0-9a-f]{32}")
                        && draft.assetTitle().equals(string(file, "type")) && integer(file.opt("chars")) == chars);
            }
        }
    }

    private static boolean maskedTransfer(Draft draft, JSONObject payment) {
        return draft.type == 0 && !draft.base.canManage && payment.isNull("method");
    }

    private static void subset(JSONObject expected, JSONObject actual) {
        check(expected != null && actual != null);
        Iterator<String> keys = expected.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            check(actual.has(key));
            same(expected.opt(key), actual.opt(key));
        }
    }

    private static void same(Object a, Object b) {
        if (a == null || a == JSONObject.NULL) check(b == null || b == JSONObject.NULL);
        else if (a instanceof Number && b instanceof Number)
            check(new BigDecimal(a.toString()).compareTo(new BigDecimal(b.toString())) == 0);
        else if (a instanceof JSONArray && b instanceof JSONArray) {
            JSONArray left = (JSONArray) a, right = (JSONArray) b;
            check(left.length() == right.length());
            for (int i = 0; i < left.length(); i++) same(left.opt(i), right.opt(i));
        } else if (a instanceof JSONObject && b instanceof JSONObject) {
            check(((JSONObject) a).length() == ((JSONObject) b).length());
            subset((JSONObject) a, (JSONObject) b);
        } else check(a.equals(b));
    }
}
