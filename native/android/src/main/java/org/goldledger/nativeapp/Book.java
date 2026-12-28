package org.goldledger.nativeapp;

import static org.goldledger.nativeapp.Values.*;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** Immutable handles to one confirmed revision. Draft commands copy all edited structures. */
final class Book {
    static final String[] TYPES = {"采购", "转存", "存入", "取出", "兑换", "销售", "自用"};
    static final String[] TYPE_NAMES = {"采购（买入）", "转存（换地方）", "存入（账外转入）",
            "取出（转到账外）", "兑换", "销售（卖出）", "自用"};
    static final String[] TYPE_HELP = {"金料增加，可以登记付款", "两张卡之间移料，全账不变",
            "从账外存入，不登记采购款", "移到账外，不登记销售款", "扣除换货用料，工费另记",
            "金料减少，可以登记收款", "扣除自用料，写清用途"};
    static final int[] TYPE_ORDER = {0, 5, 1, 2, 3, 4, 6};
    static final String[] ROLES = {"管理账本", "记账", "只读", "原有账号"};
    static final String[] METHODS = {"现金", "微信", "支付宝", "其他", "银行转账"};
    static final String[] MATERIALS = {"不指定", "板料", "旧料", "散料"};
    static final String[] PROFILES = {"本店", "公司", "个人", "未分类"};

    final JSONObject summary;
    final JSONObject directory;
    final JSONArray names, profiles, archived, opening, balances, rows;
    final int revision, entries, before;
    final String username, role, postingMode;
    final boolean workOpen;
    String workHeader() { return postingMode.isEmpty() ? "" : postingMode + (workOpen ? ".1" : ".0"); }
    final long net;
    final boolean receipts, objectWrites, paired, canWrite, canManage, owner;
    final List<Integer> cards = new ArrayList<>();
    final List<Integer> parties = new ArrayList<>();
    final List<Integer> known = new ArrayList<>();

    Book(JSONObject data) {
        summary = data;
        directory = data.optJSONObject("directory");
        check(directory != null);
        names = directory.optJSONArray("names");
        profiles = directory.optJSONArray("profiles");
        archived = directory.optJSONArray("archived");
        opening = data.optJSONArray("opening");
        balances = data.optJSONArray("balances");
        rows = data.optJSONArray("rows");
        check(names != null && profiles != null && archived != null && opening != null
                && balances != null && rows != null && directory.optJSONArray("links") != null
                && directory.optJSONArray("labels") != null);
        check(names.length() == profiles.length() && profiles.length() == opening.length()
                && opening.length() == balances.length());
        long sum = 0;
        for (int i = 0; i < names.length(); i++) {
            sum = Math.addExact(sum, integer(balances.opt(i)));
            integer(opening.opt(i));
            if (names.isNull(i)) {
                check(profiles.isNull(i) && balances.optLong(i) == 0);
                continue;
            }
            JSONObject profile = profiles.optJSONObject(i);
            check(profile != null && names.opt(i) instanceof String && !name(i).isEmpty()
                    && profile.opt("stock") instanceof Boolean && !string(profile, "type").isEmpty());
            known.add(i);
            if (stock(i)) cards.add(i);
            if (party(i)) parties.add(i);
        }
        JSONArray order = directory.optJSONArray("cardOrder");
        if (order != null) {
            check(order.length() == cards.size());
            cards.clear();
            java.util.HashSet<Integer> used = new java.util.HashSet<>();
            for (int i = 0; i < order.length(); i++) {
                int slot = number(order.opt(i));
                check(stock(slot) && used.add(slot));
                cards.add(slot);
            }
        }
        check(sum >= -SAFE_INTEGER && sum <= SAFE_INTEGER);
        net = sum;
        check(data.opt("username") instanceof String && data.opt("paired") instanceof Boolean
                && data.opt("role") instanceof String);
        username = string(data, "username");
        paired = data.optBoolean("paired");
        role = string(data, "role");
        check(role.equals("editor") || role.equals("viewer")
                || (!paired && (role.equals("owner") || role.equals("legacy"))));
        receipts = Boolean.TRUE.equals(data.opt("receipts"));
        objectWrites = receipts && Boolean.TRUE.equals(data.opt("objectWrites"));
        owner = role.equals("owner");
        // A valid read-only snapshot may still carry mode hints from a newer
        // server. Keep the draft, but revoke all writing capabilities together.
        postingMode = receipts ? string(data, "postingMode") : "";
        workOpen = receipts && Boolean.TRUE.equals(data.opt("workOpen"));
        if (receipts && data.has("postingMode")) check(objectWrites && data.opt("workOpen") instanceof Boolean &&
                (role.equals("editor") || owner) && (postingMode.equals("direct") ||
                !owner && (postingMode.equals("review") || postingMode.equals("approval"))));
        canManage = receipts && (owner || role.equals("legacy"));
        canWrite = canManage || (receipts && role.equals("editor"));
        revision = number(data.opt("revision"));
        entries = number(data.opt("entries"));
        before = number(data.opt("before"));
        check(!username.trim().isEmpty() && rows.length() == entries - before
                && rows.length() <= Journal.LIMIT && (entries == 0 || rows.length() > 0));
        for (int i = 0; i < rows.length(); i++) checkRow(rows.optJSONObject(i), before + i);
        for (String key : new String[]{"dueIn", "dueOut", "unpriced", "overpaid"})
            if (!summary.isNull(key)) check(integer(summary.opt(key)) >= 0);
    }

    static int number(Object value) {
        long n = integer(value);
        check(n >= 0 && n <= Integer.MAX_VALUE);
        return (int) n;
    }

    static void check(boolean valid) {
        if (!valid) throw new IllegalArgumentException("账本无法核对，请联系管理账本的人");
    }

    void checkRow(JSONObject row, int seq) {
        check(seq < entries);
        checkRecord(row, seq);
    }

    boolean sameIdentity(Book other) {
        return username.equals(other.username) && role.equals(other.role) && paired == other.paired;
    }

    void checkRecord(JSONObject row, int seq) {
        check(row != null && seq >= 0 && number(row.opt("i")) == seq);
        int type = number(row.opt("t"));
        check(type < TYPES.length && string(row, "id").matches("[A-Za-z0-9-]{1,64}"));
        int from = number(row.opt("a")), to = number(row.opt("b"));
        check(stock(to) && (type == 0 ? party(from) : stock(from)));
        check(type != 1 || from != to);
        check(type != 5 || party(number(row.opt("buyer"))));
        check(!string(row, "d").isEmpty() && integer(row.opt("w")) > 0
                && row.optJSONArray("pays") != null && row.optJSONArray("files") != null
                && row.optJSONArray("logs") != null);
        if (!row.isNull("total")) check(integer(row.opt("total")) > 0);
        if (!row.isNull("price")) {
            check(row.opt("price") instanceof Number && row.optDouble("price") > 0);
            priceOf(row.opt("price"));
        }
        if (type == 5) check(!row.isNull("total") && paid(row) <= row.optLong("total"));
        else paid(row);
    }

    static String roleName(String role) {
        switch (role) {
            case "owner": return ROLES[0];
            case "editor": return ROLES[1];
            case "legacy": return ROLES[3];
            default: return ROLES[2];
        }
    }

    String name(int i) { return names.isNull(i) ? "" : names.optString(i, ""); }
    String type(int i) { return string(profiles.optJSONObject(i), "type"); }
    boolean stock(int i) { return profiles.optJSONObject(i) != null && profiles.optJSONObject(i).optBoolean("stock"); }
    boolean party(int i) { return profiles.optJSONObject(i) != null && !type(i).equals("本店"); }
    boolean active(int i) { return !name(i).isEmpty() && !includes(archived, i); }
    long balance(int i) { return integer(balances.opt(i)); }
    boolean hasCard() { for (int i : cards) if (active(i)) return true; return false; }

    String label(int i, boolean withAmount) {
        if (name(i).isEmpty()) return "请重新选择";
        return name(i) + (active(i) ? "" : "（已停用）")
                + (withAmount && stock(i) ? "  ·  " + grams(balance(i))
                + (balance(i) < 0 ? "（我方欠料）" : "") : "");
    }

    String due(String key) {
        return summary.isNull(key) ? "暂无法汇总" : yuan(summary.optLong(key));
    }

    JSONObject recent(int seq) {
        return rows.optJSONObject(seq - before);
    }

    static String title(JSONObject row) {
        return row.optBoolean("direct") ? "直送采购" : TYPES[row.optInt("t")];
    }

    String route(JSONObject row) {
        String a = name(row.optInt("a")), b = name(row.optInt("b"));
        switch (row.optInt("t")) {
            case 0: return "向 " + a + " 买入，存入 " + b;
            case 1: return a + " 转至 " + b;
            case 2: return "存入 " + b;
            case 3: return "从 " + b + " 取出";
            case 4: return "从 " + b + " 扣料兑换";
            case 5: return "卖给 " + name(row.optInt("buyer")) + "，从 " + b + " 扣料";
            default: return "从 " + b + " 扣料自用";
        }
    }

    static long paid(JSONObject row) {
        JSONArray pays = row.optJSONArray("pays");
        long paid = 0;
        for (int i = 0; i < pays.length(); i++) {
            JSONObject pay = pays.optJSONObject(i);
            check(pay != null && pay.optJSONArray("files") != null);
            long amount = integer(pay.opt("amount"));
            check(amount > 0);
            paid = Math.addExact(paid, amount);
            check(paid <= SAFE_INTEGER);
        }
        return paid;
    }

    static String settlement(JSONObject row) {
        if (!row.isNull("voided")) return "已作废";
        int type = row.optInt("t");
        if (type != 0 && type != 5) return "";
        long paid = paid(row);
        if (row.isNull("total")) return "未定价" + (paid == 0 ? "" : " · 已付 " + yuan(paid));
        long due = row.optLong("total") - paid;
        if (due == 0) return type == 5 ? "已收清" : "已付清";
        if (due < 0) return "多付 " + yuan(-due);
        return (type == 5 ? "待收 " : "待付 ") + yuan(due);
    }

    static String flow(JSONObject row) {
        int type = row.optInt("t");
        String sign = type == 1 ? "转存 " : type >= 3 ? "减少 " : "增加 ";
        return (row.isNull("voided") ? sign : "原单 ") + grams(row.optLong("w"));
    }
}
