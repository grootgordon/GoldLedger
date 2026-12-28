package org.goldledger.nativeapp;

import android.content.ContentResolver;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;

import static org.goldledger.nativeapp.LedgerModel.Mode.*;
import static org.goldledger.nativeapp.Page.Route.*;
import static org.goldledger.nativeapp.Values.*;

final class Reports {
    final LedgerModel app;
    private Page exporting;
    private List<byte[]> pages;
    private boolean picker;

    Reports(LedgerModel app) { this.app = app; }

    static Page newReport() {
        LocalDate today = today();
        return new Page(REPORT).with("from", today.withDayOfMonth(1)).with("to", today);
    }

    static JSONObject query(Book book, Page form) {
        String from = date("from", form.get("from"));
        String to = date("to", form.get("to"));
        require(from.compareTo(to) <= 0, "from", "开始日期不能晚于结束日期");
        return obj("revision", book.revision, "from", from, "to", to);
    }

    static void validate(JSONObject request, JSONObject result) {
        Book.check(integer(result.opt("revision")) == integer(request.opt("revision")));
        Book.check(string(request, "from").equals(string(result, "from"))
                && string(request, "to").equals(string(result, "to")));
        JSONArray weights = result.optJSONArray("weights"), counts = result.optJSONArray("counts");
        Book.check(weights != null && weights.length() == 7 && counts != null && counts.length() == 7);
        long closing = integer(result.opt("openingMg"));
        for (int t = 0; t < 7; t++) {
            long mg = integer(weights.opt(t));
            Book.check(mg >= 0 && integer(counts.opt(t)) >= 0);
            if (t != 1) closing += t >= 3 ? -mg : mg;
        }
        Book.check(closing == integer(result.opt("closingMg")));
        for (String key : new String[]{"purchaseTotal", "saleTotal", "received", "paid", "unpriced", "voided"})
            Book.check(integer(result.opt(key)) >= 0);
    }

    void open() {
        if (app.busy()) return;
        Page page = newReport();
        app.push(page);
        load(page);
    }

    void load(Page form) {
        if (app.busy() || app.page() != form || app.book == null) return;
        try {
            JSONObject query = query(app.book, form);
            Api.Session who = app.session;
            app.work(READ, "正在核对进销存…", call -> {
                JSONObject result = call.post(who, "/api/report", query);
                validate(query, result);
                return result;
            }, result -> {
                form.row = result;
                form.revision = result.optInt("revision");
                form.info("", false);
                app.render();
            }, app::readError);
        } catch (Invalid problem) { app.invalid(problem); }
    }

    boolean current(Page form) {
        return form.row != null && app.book != null && form.revision == app.book.revision
                && form.get("from").equals(string(form.row, "from")) && form.get("to").equals(string(form.row, "to"));
    }

    static int records(JSONObject report) {
        JSONArray counts = report.optJSONArray("counts");
        Book.check(counts != null && counts.length() == 7);
        int expected = Book.number(report.opt("voided"));
        for (int i = 0; i < counts.length(); i++) expected = Math.addExact(expected, Book.number(counts.opt(i)));
        return expected;
    }

    /** The export contract replaces embedded line breaks in text fields with spaces. */
    static int rows(String csv, boolean first) {
        Book.check(!csv.isEmpty() && first == csv.startsWith("\ufeff"));
        int count = first ? -1 : 0, start = first ? 1 : 0;
        while (start < csv.length()) {
            int lf = csv.indexOf('\n', start);
            Book.check(lf > start);
            int end = csv.charAt(lf - 1) == '\r' ? lf - 1 : lf;
            boolean quoted = false;
            int fields = 1;
            for (int i = start; i < end; i++) {
                char ch = csv.charAt(i);
                if (ch == '"') quoted = !quoted;
                else if (!quoted && ch == ',') fields++;
                else Book.check(ch != '\r');
            }
            Book.check(!quoted && fields == 10);
            count++;
            start = lf + 1;
        }
        Book.check(count >= 0 && count <= 1000);
        return count;
    }

    static List<byte[]> gather(Api.Call call, Api.Session who, JSONObject query, int count, int expected)
            throws Exception {
        Book.check(expected <= count);
        long limit = Math.min(128L << 20, Runtime.getRuntime().maxMemory() / 4);
        long size = 0;
        int previous = count;
        List<byte[]> chunks = new ArrayList<>();
        int version = query.optInt("revision");
        while (true) {
            JSONObject result = call.post(who, "/api/export", query);
            Book.check(Book.number(result.opt("revision")) == version);
            int before = Book.number(result.opt("before"));
            Book.check(before == 0 || before < previous);
            String csv = string(result, "csv");
            int received = rows(csv, chunks.isEmpty());
            Book.check(received > 0 || chunks.isEmpty() && expected == 0);
            expected -= received;
            Book.check(expected >= 0 && (before == 0) == (expected == 0));
            byte[] bytes = csv.getBytes(StandardCharsets.UTF_8);
            size += bytes.length;
            require(size <= limit, "", "这个期间的文件较大，请缩短日期范围分批导出");
            chunks.add(bytes);
            if (before == 0) return chunks;
            put(query, "before", before);
            previous = before;
        }
    }

    void prepare(Page form) {
        if (app.busy() || app.page() != form || !current(form) || !app.book.canManage || exporting != null) return;
        try {
            JSONObject query = query(app.book, form);
            Api.Session who = app.session;
            int count = app.book.entries;
            JSONObject report = form.row;
            app.work(READ, "正在逐页核对流水…", call -> gather(call, who, query, count, records(report)), complete -> {
                pages = complete;
                exporting = form;
                picker = false;
                app.render();
            }, failure -> {
                if (failure instanceof Invalid) app.invalid((Invalid) failure);
                else app.readError(failure);
            });
        } catch (Invalid invalid) { app.invalid(invalid); }
    }

    String filename(Page page) {
        if (picker || pages == null) return null;
        if (exporting != page || !current(page)) { clear(); return null; }
        picker = true;
        return "GoldLedger-" + page.get("from") + "-" + page.get("to") + ".csv";
    }

    private static boolean empty(ContentResolver resolver, Uri destination) {
        try (Cursor cursor = resolver.query(destination, new String[]{OpenableColumns.SIZE}, null, null, null)) {
            if (cursor == null || !cursor.moveToFirst()) return false;
            int index = cursor.getColumnIndex(OpenableColumns.SIZE);
            if (index < 0 || cursor.isNull(index)) return false;
            long size = cursor.getLong(index);
            require(size <= 0, "", "所选位置已有内容，请使用新文件名导出");
            return size == 0;
        } catch (Invalid problem) {
            throw problem;
        } catch (IllegalArgumentException | UnsupportedOperationException unsupported) {
            // Some cloud providers do not expose a size for newly created documents.
            return false;
        }
    }

    void clear() {
        exporting = null;
        picker = false;
        pages = null;
    }

    void save(Uri destination) {
        Page page = exporting;
        List<byte[]> data = pages;
        clear();
        if (page == null || page != app.page() || app.busy() || data == null) return;
        if (destination == null) { app.info("已取消导出"); return; }
        if (!"content".equals(destination.getScheme()) || !app.book.canManage || !current(page)) {
            app.error("本次未导出，请重新核对期间与权限");
            return;
        }
        int version = page.revision;
        Api.Session who = app.session;
        Book previous = app.book;
        app.work(ACCOUNT, "正在保存文件…", call -> {
            ContentResolver resolver = app.getApplication().getContentResolver();
            boolean removable = empty(resolver, destination)
                    && DocumentsContract.isDocumentUri(app.getApplication(), destination);
            try {
                JSONObject summary = call.get(who, "/api/ledger/summary");
                Book latest = new Book(summary);
                if (!latest.sameIdentity(previous)) throw new Api.Failure(401);
                if (!latest.canManage) throw new Api.Failure(403);
                if (latest.revision != version) throw new Api.Failure(409);
                try (OutputStream stream = resolver.openOutputStream(destination, "wt")) {
                    if (stream == null) throw new IOException();
                    for (byte[] chunk : data) stream.write(chunk);
                }
                return true;
            } catch (Exception ex) {
                if (removable) {
                    try { DocumentsContract.deleteDocument(resolver, destination); }
                    catch (Exception ignored) { /* The provider may not support deletion. */ }
                }
                throw ex;
            }
        }, result -> app.info("文件已保存，未加密，请妥善保管"), failure -> {
            if (failure instanceof Invalid) app.invalid((Invalid) failure);
            else if (LedgerModel.code(failure) == 409 || LedgerModel.code(failure) == 403) app.readError(failure);
            else app.error("未能完整保存，请检查目标位置，清理未完成的文件后重试");
        });
    }
}
