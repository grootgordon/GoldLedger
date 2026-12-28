package org.goldledger.nativeapp;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.goldledger.nativeapp.Values.*;

/** Cursor pages never mix revisions. Search limits and totals belong to the server. */
final class Journal {
    static final String[] STATUSES = {"", "valid", "void", "dueIn", "dueOut", "unpriced", "overpaid"};
    static final String[] STATUS_LABELS = {"全部状态", "有效单", "已作废", "待收", "待付", "未定价", "采购多付"};
    static final int TOP = -1;
    static final int LIMIT = 50;

    final Map<String, String> filters;
    final ArrayDeque<Integer> trail = new ArrayDeque<>();
    int cursor = TOP;
    int before, revision = -1;
    List<JSONObject> rows = new ArrayList<>();

    Journal() { filters = new HashMap<>(); }

    Journal(Map<String, String> input) {
        this();
        String q = text("q", "查询内容", input.getOrDefault("q", ""), 0, 64);
        if (!q.isEmpty()) filters.put("q", q);
        for (String key : new String[]{"card", "t"}) {
            String value = input.getOrDefault(key, "");
            if (value.matches("[0-9]{1,9}")) {
                require(!key.equals("t") || Integer.parseInt(value) < Book.TYPES.length, key, "请选择业务类型");
                filters.put(key, value);
            }
        }
        for (String key : new String[]{"from", "to"}) {
            String value = input.getOrDefault(key, "");
            if (!value.isEmpty()) filters.put(key, date(key, value));
        }
        if (filters.containsKey("from") && filters.containsKey("to"))
            require(filters.get("from").compareTo(filters.get("to")) <= 0, "from", "开始日期不能晚于结束日期");
        String status = input.getOrDefault("status", "");
        if (!status.isEmpty() && java.util.Arrays.asList(STATUSES).contains(status)) filters.put("status", status);
    }

    boolean filtered() { return !filters.isEmpty(); }

    JSONObject search(int version, int anchor) {
        JSONObject request = obj("revision", version, "limit", LIMIT);
        if (anchor >= 0) put(request, "before", anchor);
        filters.forEach((key, value) -> {
            if (key.equals("card") || key.equals("t")) put(request, key, Integer.parseInt(value));
            else put(request, key, value);
        });
        return request;
    }

    static final class Result {
        final int version, before;
        final List<JSONObject> rows = new ArrayList<>();

        Result(Book book, JSONObject response, int anchor, boolean filtered) {
            version = Book.number(response.opt("revision"));
            before = Book.number(response.opt("before"));
            JSONArray source = response.optJSONArray("rows");
            Book.check(source != null && version == book.revision && source.length() <= LIMIT);
            int bound = anchor < 0 ? book.entries : anchor;
            Book.check(bound <= book.entries && (before == 0 || (before < bound && source.length() > 0)));
            int previous = bound;
            for (int i = source.length() - 1; i >= 0; i--) {
                JSONObject row = source.optJSONObject(i);
                Book.check(row != null);
                int seq = Book.number(row.opt("i"));
                book.checkRow(row, seq);
                Book.check(seq < previous && seq >= before && (filtered || seq == previous - 1));
                rows.add(row);
                previous = seq;
            }
            Book.check(before == previous || (filtered && before == 0));
        }
    }

    Result load(Api.Call call, Api.Session session, Book book, int anchor) throws Exception {
        if (!filtered() && anchor < 0) return new Result(book, book.summary, anchor, false);
        JSONObject result = filtered()
                ? call.post(session, "/api/search", search(book.revision, anchor))
                : call.get(session, "/api/ledger/page/" + book.revision + "/" + anchor + "/" + LIMIT);
        return new Result(book, result, anchor, filtered());
    }

    void accept(Result result, int anchor) {
        if (revision != result.version) {
            trail.clear();
            if (anchor != TOP) trail.push(TOP);
        }
        else if (cursor != anchor) {
            if (!trail.isEmpty() && trail.peek() == anchor) trail.pop();
            else trail.push(cursor);
        }
        cursor = anchor;
        rows = result.rows;
        revision = result.version;
        before = result.before;
    }

    String label(Book book) {
        List<String> pieces = new ArrayList<>();
        if (filters.containsKey("q")) pieces.add("含「" + filters.get("q") + "」");
        if (filters.containsKey("card")) pieces.add(book.name(Integer.parseInt(filters.get("card"))));
        if (filters.containsKey("t")) pieces.add(Book.TYPES[Integer.parseInt(filters.get("t"))]);
        if (filters.containsKey("status"))
            pieces.add(STATUS_LABELS[java.util.Arrays.asList(STATUSES).indexOf(filters.get("status"))]);
        if (filters.containsKey("from") || filters.containsKey("to"))
            pieces.add(filters.getOrDefault("from", "最早") + " 至 " + filters.getOrDefault("to", "今天"));
        return String.join(" · ", pieces);
    }
}
