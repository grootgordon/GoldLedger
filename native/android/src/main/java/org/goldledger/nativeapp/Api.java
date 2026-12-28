package org.goldledger.nativeapp;

import org.json.JSONObject;

import java.io.FilterOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

import static org.goldledger.nativeapp.Values.*;

/** Each request has one destination. Credentials are never forwarded to another origin. */
final class Api {
    private Api() {}
    static final int MAX_POST = 32 * 1024 * 1024;
    static final int MAX_READ = 8 * 1024 * 1024;
    private static final SecureRandom RANDOM = new SecureRandom();

    static String origin(String text, boolean debug) {
        String address = trimmed(text);
        try {
            if (address.isEmpty() || address.length() > 300 || address.indexOf('\\') >= 0 ||
                    address.indexOf('%') >= 0 || address.indexOf('@') >= 0) throw new IllegalArgumentException();
            if (!address.contains("://")) address = "https://" + address;
            URI uri = URI.create(address);
            String host = uri.getHost().toLowerCase(Locale.ROOT);
            int port = uri.getPort();
            if (host.isEmpty() || host.endsWith(".") || uri.getRawAuthority().endsWith(":")
                    || port == 0 || port > 65535 || uri.getRawUserInfo() != null
                    || uri.getRawQuery() != null || uri.getRawFragment() != null
                    || !("".equals(uri.getRawPath()) || "/".equals(uri.getRawPath())))
                throw new IllegalArgumentException();
            String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
            if (!scheme.equals("https") && !(debug && scheme.equals("http") &&
                    (host.equals("127.0.0.1") || host.equals("localhost"))))
                throw new IllegalArgumentException();
            return scheme + "://" + host + (port == -1 ? "" : ":" + port);
        } catch (RuntimeException e) {
            throw new Invalid("origin", "请填可信的 HTTPS 账本地址，只保留域名和端口");
        }
    }

    static String operationId() {
        byte[] bytes = new byte[16];
        RANDOM.nextBytes(bytes);
        StringBuilder hex = new StringBuilder(32);
        for (byte b : bytes) hex.append(Character.forDigit((b >>> 4) & 15, 16)).append(Character.forDigit(b & 15, 16));
        return hex.toString();
    }

    static final class Session {
        final String origin, token, operation;
        final int previous;
        Session(String service, String bearer, String pending, int revision, boolean debug) {
            origin = Api.origin(service, debug);
            Book.check(bearer != null && bearer.matches("[a-f0-9]{64}"));
            Book.check(pending == null || (pending.matches("[a-f0-9]{32}") && revision >= 0));
            token = bearer;
            operation = pending;
            previous = pending == null ? -1 : revision;
        }
        Session pending(String id, int revision) {
            return new Session(origin, token, id, revision, BuildConfig.DEBUG);
        }
    }

    static final class Failure extends Exception {
        final int status;
        final String advice;
        Failure(int status) { this(status, "相关记录有变化，请核对。原来的输入仍在。"); }
        Failure(int status, String advice) {
            super("request failed");
            this.status = status;
            this.advice = advice;
        }

        static Failure response(HttpURLConnection http, int status) {
            if (status == 409) {
                try (InputStream in = http.getErrorStream()) {
                    if (in != null) {
                        JSONObject body = new JSONObject(new String(Photos.bounded(in, 512), StandardCharsets.UTF_8));
                        switch (body.optString("issue")) {
                            case "party": return new Failure(status, "所选档案有变化，请重新核对名称和存料卡。");
                            case "weight": return new Failure(status, "扣料卡的结存已变化，请核对实际要扣的重量。");
                            case "voided": return new Failure(status, "这张单已作废或找不到了，请返回流水核对。");
                            case "changed": return new Failure(status, "这张单已有新记录，请先核对原单。");
                            case "policy": return new Failure(status, "记账方式已调整，请返回重新核对。");
                            case "member": return new Failure(status, "这名成员的权限已变化，请先核对。");
                            case "decided": return new Failure(status, "这笔已经处理，请查看处理记录。");
                            case "remaining":
                                long remaining = integer(body.opt("remaining"));
                                if (remaining >= 0) return new Failure(status, remaining == 0 ?
                                        "这张单已收清，请勿再收。" : "这张单还可收 " + yuan(remaining) + "，请核对金额。");
                                break;
                            default: break;
                        }
                    }
                } catch (Exception ignored) { /* Display a fixed local message only. */ }
            }
            return new Failure(status);
        }
    }

    interface Progress { void update(int percent); }

    /** Immutable body for manual retry, including every byte of selected originals. */
    static final class Payload {
        final List<byte[]> chunks = new ArrayList<>();
        final List<Photos.File> files;
        final int size;

        Payload(JSONObject data) { this(data, Collections.emptyList(), ""); }

        Payload(JSONObject data, List<Photos.File> selected, String type) {
            files = new ArrayList<>(selected);
            String json = data.toString();
            if (files.isEmpty()) chunks.add(utf8(json));
            else {
                String prefix = json.substring(0, json.length() - 1) + ",\"files\":[";
                for (Photos.File image : files) {
                    String meta = obj("type", type, "src", "相册").toString();
                    chunks.add(utf8(prefix + meta.substring(0, meta.length() - 1)
                            + ",\"bytes\":\"data:" + image.mime + ";base64,"));
                    prefix = "\"},";
                }
                chunks.add(utf8("\"}]}"));
            }
            long count = Photos.payloadSize(files);
            for (byte[] chunk : chunks) count += chunk.length;
            require(count <= MAX_POST, "", "本次内容太大，请分批补图");
            size = (int) count;
        }

        static byte[] utf8(String value) { return value.getBytes(StandardCharsets.UTF_8); }

        void write(OutputStream out, Progress progress) throws IOException {
            int sent = 0;
            long last = System.nanoTime();
            for (int i = 0; i < files.size(); i++) {
                out.write(chunks.get(i));
                byte[] raw = files.get(i).bytes;
                // Closing the encoder emits padding, but the next JSON part uses the same socket.
                try (OutputStream encoder = Base64.getEncoder().wrap(new FilterOutputStream(out) {
                    @Override public void close() { }
                    @Override public void write(byte[] bytes, int off, int len) throws IOException {
                        out.write(bytes, off, len);
                    }
                })) {
                    for (int offset = 0; offset < raw.length;) {
                        int length = Math.min(49152, raw.length - offset);
                        encoder.write(raw, offset, length);
                        offset += length;
                        sent += length;
                        long now = System.nanoTime();
                        if (progress != null && now - last >= 200_000_000L) {
                            last = now;
                            progress.update((int) Math.min(99, sent * 400L / 3 / size));
                        }
                    }
                }
            }
            out.write(chunks.get(chunks.size() - 1));
        }
    }

    static final class IdentityChanged extends Exception { }

    static Book verifiedSummary(Book expected, JSONObject snapshot) throws IdentityChanged {
        // Check ownership before interpreting the capability fields. A stale
        // mode hint must never mask a switch to a different account or role.
        if (!expected.username.equals(snapshot.opt("username")) ||
                !expected.role.equals(snapshot.opt("role")) ||
                !Boolean.valueOf(expected.paired).equals(snapshot.opt("paired"))) throw new IdentityChanged();
        return new Book(snapshot);
    }

    static final class Call {
        private interface Reader<T> {
            T read(String mime, long length, InputStream in) throws Exception;
        }

        private volatile HttpURLConnection connection;
        private volatile boolean cancelled, submittingLogin;

        boolean abandon() {
            // After sending a login, let a late token arrive so it can immediately be revoked.
            if (submittingLogin) return false;
            cancelled = true;
            return true;
        }

        void cancel() {
            cancelled = true;
            HttpURLConnection current = connection;
            if (current != null) current.disconnect();
        }

        JSONObject get(Session session, String path) throws Exception {
            return send(session.origin, session.token, path, null, null);
        }

        String workHeader = "";

        Book refresh(Session session, Book expected, int current, boolean full) throws Exception {
            if (!full) {
                JSONObject head = json(session.origin, session.token, "/api/revision", null, null, current);
                int revision = Book.number(head.opt("revision"));
                Book.check(revision >= current);
                if (revision == current && !head.has("rows")) return null;
                if (head.has("rows")) return verifiedSummary(expected, head);
                current = revision;
            }
            Book page = verifiedSummary(expected, get(session, "/api/ledger/summary"));
            Book.check(page.revision >= current);
            return page;
        }

        JSONObject post(Session session, String path, JSONObject body) throws Exception {
            return send(session.origin, session.token, path, new Payload(body), null);
        }

        JSONObject send(String service, String token, String path, Payload body, Progress progress) throws Exception {
            return json(service, token, path, body, progress, null);
        }

        private JSONObject json(String service, String token, String path, Payload body, Progress progress,
                                Integer knownRevision) throws Exception {
            return request(service, token, path, body, progress, knownRevision, "application/json", (mime, length, in) -> {
                if (!mime.equals("application/json")) throw new IOException();
                int max = path.startsWith("/api/originals/") ? 14_100_000 : MAX_READ;
                if (length > max) throw new IOException();
                byte[] response = Photos.bounded(in, max);
                if (cancelled || (length >= 0 && length != response.length)) throw new IOException();
                return new JSONObject(new String(response, StandardCharsets.UTF_8));
            });
        }

        Photos.File original(Session session, String asset, int expectedChars) throws Exception {
            if (!asset.matches("[a-f0-9]{32}")) throw new IOException();
            String path = "/api/originals/" + asset;
            try {
                return request(session.origin, session.token, path + "/bytes", null, null, null,
                        "image/png, image/jpeg, image/webp", (mime, length, in) ->
                                Photos.binary(in, mime, length, expectedChars));
            } catch (Failure failure) {
                if (failure.status != 404) throw failure;
                return Photos.original(string(get(session, path), "bytes"), expectedChars);
            }
        }

        private <T> T request(String service, String token, String path, Payload body, Progress progress,
                              Integer knownRevision, String accept, Reader<T> reader) throws Exception {
            if (cancelled) throw new IOException();
            if (!path.startsWith("/api/") || !path.matches("/api/[a-zA-Z0-9/_-]+")) throw new IOException();
            URL url = new URL(service + path);
            HttpURLConnection http = (HttpURLConnection) url.openConnection();
            connection = http;
            try {
                if (cancelled) throw new IOException();
                http.setConnectTimeout(7000);
                http.setReadTimeout(path.startsWith("/api/originals/") ||
                        (body != null && !body.files.isEmpty()) ? 45_000 : 12_000);
                http.setInstanceFollowRedirects(false);
                http.setUseCaches(false);
                http.setRequestProperty("Accept", accept);
                http.setRequestProperty("Cache-Control", "no-store");
                if (token != null) http.setRequestProperty("Authorization", "Bearer " + token);
                if (knownRevision != null) {
                    http.setRequestProperty("GoldLedger-Revision", knownRevision.toString());
                    if (!workHeader.isEmpty()) http.setRequestProperty("GoldLedger-Work", workHeader);
                }
                if (body != null) {
                    if (path.equals("/api/ledger")) http.setRequestProperty("GoldLedger-Return", "summary");
                    http.setRequestMethod("POST");
                    http.setDoOutput(true);
                    http.setFixedLengthStreamingMode(body.size);
                    http.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                    submittingLogin = path.equals("/api/login") || path.equals("/api/join");
                    if (cancelled) throw new IOException();
                    try (OutputStream out = http.getOutputStream()) { body.write(out, progress); }
                }
                int status = http.getResponseCode();
                if (status != 200) throw Failure.response(http, status);
                String mime = http.getContentType();
                if (mime == null || cancelled) throw new IOException();
                mime = mime.split(";", 2)[0].trim().toLowerCase(Locale.ROOT);
                try (InputStream in = http.getInputStream()) {
                    T result = reader.read(mime, http.getContentLengthLong(), in);
                    if (cancelled) throw new IOException();
                    return result;
                }
            } finally {
                submittingLogin = false;
                connection = null;
                http.disconnect();
            }
        }
    }
}
