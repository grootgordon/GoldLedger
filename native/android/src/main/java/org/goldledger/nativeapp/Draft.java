package org.goldledger.nativeapp;

import static org.goldledger.nativeapp.Book.*;
import static org.goldledger.nativeapp.Values.*;

import org.json.JSONArray;
import org.json.JSONObject;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** An in-memory form pinned to the last revision the operator explicitly reviewed. */
final class Draft {
    enum Kind { CREATE, NEW_CARD, NEW_PARTY, EDIT, OPENING, PAYMENT, VOID, ATTACH }

    final Kind kind;
    final int type;
    final int slot;
    final int payment;
    final Map<String, String> values = new HashMap<>();
    final List<Photos.File> images = new ArrayList<>();
    Book base;
    JSONObject row;
    boolean dirty;
    private boolean usedRemaining, usedBalance;
    String returnField = "";

    Draft(Kind kind, Book book, int type, int slot, JSONObject row, int payment) {
        this.kind = kind;
        this.base = book;
        this.type = type;
        this.slot = slot;
        this.row = row;
        this.payment = payment;
        set("d", today().toString());
        set("time", now());
        if (kind == Kind.CREATE) {
            List<Integer> active = new ArrayList<>();
            for (int i : book.cards) if (book.active(i)) active.add(i);
            if (book.stock(slot) && book.active(slot)) set(type == 1 ? "a" : "b", slot);
            else if (active.size() == 1 && type != 1) set("b", active.get(0));
            if (type == 1 && active.size() == 2 && id("a") >= 0)
                set("b", active.get(0) == id("a") ? active.get(1) : active.get(0));
            set("material", MATERIALS[0]);
        } else if (kind == Kind.NEW_CARD || kind == Kind.NEW_PARTY) {
            set("profile", kind == Kind.NEW_CARD ? "本店" : "公司");
            set("stock", kind == Kind.NEW_CARD);
        } else if (kind == Kind.EDIT) {
            set("name", book.name(slot));
            set("profile", book.type(slot));
            set("stock", book.stock(slot));
            set("inactive", !book.active(slot));
        } else if (kind == Kind.OPENING) {
            set("opening", weightOf(book.opening.optLong(slot)));
        } else if (kind == Kind.PAYMENT) {
            if (book.username.length() <= 20) set("by", book.username);
        }
    }

    static Draft create(Book book, int type, int slot) {
        return new Draft(Kind.CREATE, book, type, slot, null, -1);
    }

    static Draft card(Book book, Kind kind, int slot) {
        return new Draft(kind, book, -1, slot, null, -1);
    }

    static Draft forRow(Book book, Kind kind, JSONObject row, int payment) {
        return new Draft(kind, book, row.optInt("t"), -1, row, payment);
    }

    void set(String key, Object value) { values.put(key, String.valueOf(value)); }
    String get(String key) { return values.getOrDefault(key, ""); }
    boolean yes(String key) { return "true".equals(get(key)); }
    int id(String key) {
        try { return Integer.parseInt(get(key)); }
        catch (NumberFormatException e) { return -1; }
    }

    /** Returns whether changing the source invalidated a previously filled balance. */
    boolean change(String key, Object value) {
        boolean cleared = false;
        if (!String.valueOf(value).equals(get(key))) {
            set(key, value);
            if ("amount".equals(key)) usedRemaining = false;
            if ("w".equals(key)) usedBalance = false;
            if (usedBalance && sourceKey().equals(key)) {
                set("w", "");
                usedBalance = false;
                cleared = true;
            }
            dirty = true;
        }
        return cleared;
    }

    private String sourceKey() { return type == 1 ? "a" : "b"; }

    void fillBalance() {
        int source = id(sourceKey());
        if (kind != Kind.CREATE || (type != 1 && type < 3) || !base.active(source) || !base.stock(source)) return;
        long balance = base.balance(source);
        if (balance <= 0 || balance > MAX_WEIGHT) return;
        change("w", weightOf(balance));
        usedBalance = true;
    }

    private boolean balanceChanged(Book latest) {
        if (!usedBalance) return false;
        int source = id(sourceKey());
        return !latest.active(source) || !latest.stock(source) || latest.balance(source) != base.balance(source);
    }

    long remaining() {
        return row.isNull("total") ? 0 : Math.max(0L, row.optLong("total") - paid(row));
    }

    void fillRemaining() {
        if (kind == Kind.PAYMENT && remaining() > 0) {
            change("amount", moneyOf(remaining()));
            usedRemaining = true;
        }
    }

    String title() {
        switch (kind) {
            case CREATE: return TYPE_NAMES[type];
            case NEW_CARD: return "添加存料卡";
            case NEW_PARTY: return "添加往来方";
            case EDIT: return "修改档案";
            case OPENING: return "修改期初";
            case PAYMENT: return type == 5 ? "登记收款" : "登记付款";
            case ATTACH: return "补充凭证";
            case VOID: return "作废这张单";
            default: throw new IllegalStateException();
        }
    }

    String mode() {
        return kind == Kind.CREATE || kind == Kind.PAYMENT ? base.postingMode : "";
    }

    String confirmText() {
        if (mode().equals("approval")) return "提交审核";
        switch (kind) {
            case CREATE: return "确认记账";
            case PAYMENT: return type == 5 ? "确认登记收款" : "确认登记付款";
            case ATTACH: return "确认上传原图";
            case VOID: return "确认作废";
            case NEW_CARD: case NEW_PARTY: return "确认添加";
            default: return "确认修改";
        }
    }

    String assetTitle() {
        return payment < 0 ? "业务原单" : "第 " + (payment + 1) + " 笔" + (type == 5 ? "收款" : "付款");
    }

    static final class Review {
        final Draft draft;
        final JSONObject command;
        final List<String> lines = new ArrayList<>();
        final List<String> warnings = new ArrayList<>();
        String similar;
        Review(Draft draft, String action) {
            this.draft = draft;
            command = obj("action", action, "revision", draft.base.revision);
            if (draft.row != null) put(command, "reference", string(draft.row, "id"));
        }
        void field(String key, Object value) { put(command, key, value); }
        void show(String label, String value) {
            if (!value.isEmpty()) lines.add(label + "\n" + value);
        }
        void warn(String message) { warnings.add(message); }
    }

    private boolean changedParty(Book latest, int key) {
        return key >= 0 && (!base.name(key).equals(latest.name(key)) || base.active(key) != latest.active(key)
                || base.stock(key) != latest.stock(key));
    }

    boolean requiresCheck(Book latest) {
        if (!base.sameIdentity(latest) || base.objectWrites != latest.objectWrites) return true;
        if ((kind == Kind.CREATE || kind == Kind.PAYMENT) && !base.postingMode.equals(latest.postingMode)) return true;
        if (base.revision == latest.revision) return false;
        if (!base.objectWrites) return true;
        if (kind == Kind.CREATE) {
            if (changedParty(latest, id("b")) || type == 1 && changedParty(latest, id("a"))
                    || (type == 0 || type == 5) && changedParty(latest, id("party"))) return true;
            int card = type == 1 ? id("a") : type >= 3 ? id("b") : -1;
            return card >= 0 && latest.balance(card) != base.balance(card);
        }
        if (row == null) return true;
        for (String key : new String[]{"a", "b", "buyer"})
            if (changedParty(latest, row.optInt(key, -1))) return true;
        JSONObject now = latest.recent(row.optInt("i"));
        // An older row outside this page is verified by the service under its write lock.
        return now != null && (!string(now, "id").equals(string(row, "id"))
                || now.optJSONArray("logs").length() != row.optJSONArray("logs").length());
    }

    private Review scoped(Review review) {
        if (!base.objectWrites) return review;
        JSONObject cmd = review.command;
        JSONObject entry = row == null ? cmd : row;
        JSONArray names = new JSONArray();
        for (String key : new String[]{"a", "b", "buyer"})
            if (!entry.isNull(key)) names.put(base.name(entry.optInt(key)));
        JSONObject conditions = obj("names", names);
        if (row != null) put(conditions, "changes", row.optJSONArray("logs").length());
        else if (type == 1 || type >= 3) put(conditions, "debit", base.balance(cmd.optInt(type == 1 ? "a" : "b")));
        if (mode().equals("approval") || mode().equals("review")) put(conditions, "mode", mode());
        cmd.remove("revision");
        put(cmd, "scope", conditions);
        return review;
    }

    Review review() {
        require(base.canWrite, "", "当前没有记账权限，请联系管理账本的人");
        if (row != null) require(row.isNull("voided"), "", "原单已经作废，不能继续修改");
        switch (kind) {
            case CREATE: return scoped(entry());
            case PAYMENT: return scoped(payment());
            case ATTACH: return scoped(attach());
            case VOID: return scoped(cancelEntry());
            case NEW_CARD: case NEW_PARTY: case EDIT: return directory();
            case OPENING: return opening();
            default: throw new IllegalStateException();
        }
    }

    private void delta(Review review, int card, long change) {
        long old = base.balance(card);
        long next = old + change;
        require(next <= SAFE_INTEGER && next >= -SAFE_INTEGER, "w", "修改后的结存超出范围");
        review.show(base.name(card) + (change > 0 ? " 增加 " : " 减少 ") + grams(Math.abs(change)),
                grams(old) + " → " + grams(next));
        if (next < 0) review.warn(base.name(card) + " 将为我方欠料 " + grams(-next) + "，请核实");
    }

    private Review entry() {
        Review review = new Review(this, "create");
        boolean priced = type == 0 || type == 5;
        int b = id("b"), party = id("party"), a = type == 0 ? party : type == 1 ? id("a") : b;
        if (priced) require(base.active(party) && base.party(party), "party",
                type == 0 ? "请选择向谁买料" : "请选择卖给谁");
        if (type == 1) require(base.active(a) && base.stock(a), "a", "请选择转出卡");
        require(base.active(b) && base.stock(b), "b", "请选择一张可用的存料卡");
        require(type != 1 || a != b, "b", "转入卡和转出卡不能相同");
        long w = weight(get("w"));
        review.field("t", type);
        review.field("a", a);
        review.field("b", b);
        review.field("w", w);
        if (type == 5) review.field("buyer", party);
        if (type == 0 && yes("direct")) {
            require(a != b, "b", "直送采购要选择不同的卖方与收料卡");
            review.field("direct", true);
        }
        review.show("业务", review.command.optBoolean("direct") ? "直送采购" : TYPE_NAMES[type]);
        if (priced) review.show(type == 5 ? "卖给" : "向谁买", base.name(party));
        if (type == 1) {
            delta(review, a, -w);
            delta(review, b, w);
            review.show("全账不变，只记一单", grams(base.net));
        } else {
            long delta = type >= 3 ? -w : w;
            delta(review, b, delta);
            require(Math.abs(base.net + delta) <= SAFE_INTEGER, "w", "全账结存超出范围");
            review.show("全账净结存", grams(base.net) + " → " + grams(base.net + delta));
        }
        if (priced) {
            if (!MATERIALS[0].equals(get("material"))) {
                require(Arrays.asList(MATERIALS).contains(get("material")), "material", "请选择料型");
                review.field("material", get("material"));
                review.show("料型", get("material"));
            }
            boolean manual = yes("manual");
            long units = trimmed(get("price")).isEmpty() ? 0 : price(get("price"));
            if (units != 0) {
                review.field("price", BigDecimal.valueOf(units, 4));
                review.show("每克单价", priceOf(review.command.opt("price")));
            }
            if (manual || units != 0) {
                String label = type == 5 ? "本单应收" : "本单应付";
                long cents = manual ? money("total", label, get("total")) : autoTotal(w, units);
                review.field("manual", manual);
                review.field("total", cents);
                review.show(label + (manual ? "（按单据手填）" : "（按单价计算）"), yuan(cents));
                if (manual && units > 0) {
                    try {
                        long estimate = autoTotal(w, units);
                        if (estimate != cents)
                            review.warn("按单价计算为 " + yuan(estimate) + "。将按手填金额 " + yuan(cents) + " 记账。");
                    } catch (Invalid invalid) {
                        review.warn("试算值超出范围，按手填金额记账。请再核对单价。");
                    }
                }
                review.warn(type == 5 ? "记账后再登记实际收款" : "记账后再登记实际付款");
            } else {
                require(type == 0, "price", "销售需要应收总额，请填单价或选择手填总额");
                review.warn("未定价采购，暂不计入待付金额");
            }
        }
        String day = date("d", get("d"));
        String note = text("note", type == 6 ? "自用用途" : "备注", get("note"), type == 6 ? 1 : 0, 120);
        review.field("d", day);
        review.field("note", note);
        for (int i = base.entries - 1; i >= base.before; i--) {
            JSONObject old = base.recent(i);
            if (old.isNull("voided") && old.optInt("t") == type && day.equals(string(old, "d"))
                    && old.optInt("a") == a && old.optInt("b") == b && old.optLong("w") == w
                    && (type != 5 || old.optInt("buyer") == party)
                    && old.optBoolean("direct") == review.command.optBoolean("direct")
                    && old.optLong("total", -1) == review.command.optLong("total", -1)) {
                review.similar = "可能已记过。相似单号 " + string(old, "id") + "。请核对原单，确实是另一笔再确认。";
                break;
            }
        }
        review.show("业务日期", day);
        review.show(type == 6 ? "用途" : "备注", note);
        if (base.entries == 0) review.warn("记下第一笔流水后，期初不能再改");
        return review;
    }

    private Review directory() {
        boolean editing = kind == Kind.EDIT;
        require(!editing || base.canManage, "", "当前没有修改已有档案的权限");
        String name = text("name", "名称", get("name"), 1, 48);
        int i = editing ? slot : base.names.length();
        for (int known : base.known) {
            if (known == i) continue;
            String normalized = normalize(base.name(known)).toLowerCase(Locale.ROOT);
            require(!normalized.equals(normalize(name).toLowerCase(Locale.ROOT)), "name",
                    base.active(known) ? "这个名称已有档案，请选择已有档案" : "这个名称已有停用档案，请先恢复");
        }
        String profile = get("profile");
        boolean stock = yes("stock");
        require(Arrays.asList(PROFILES).contains(profile) && (!profile.equals("本店") || stock),
                "profile", "本店库存需要存料卡");
        if (editing) {
            require(!base.name(i).isEmpty(), "", "原档案已经不存在");
            require(!base.stock(i) || stock, "stock", "已有存料卡不能取消");
            require(base.party(i) == !profile.equals("本店"), "profile", "本店和往来方不能互换");
            require(!base.name(i).equals(name) || !base.type(i).equals(profile) || base.stock(i) != stock
                            || base.active(i) == yes("inactive"), "", "档案内容没有变化，请核对");
        }
        boolean initial = !editing && stock && base.canManage && base.entries == 0;
        require(!stock || initial || get("opening").isEmpty(), "opening", "期初已经锁定，请核对原账");
        long mg = !initial || trimmed(get("opening")).isEmpty() ? 0 :
                scaled("opening", "期初", get("opening"), 3, MAX_WEIGHT, true);
        JSONObject dir = copy(base.directory);
        dir.remove("log");
        JSONArray opening = copy(base.opening);
        Values.set(dir.optJSONArray("names"), i, name);
        Values.set(dir.optJSONArray("profiles"), i, obj("type", profile, "stock", stock));
        if (!editing) {
            dir.optJSONArray("links").put(new JSONArray());
            opening.put(mg);
        }
        if (stock && (!editing || !base.stock(i)) && dir.optJSONArray("cardOrder") != null)
            dir.optJSONArray("cardOrder").put(i);
        if (editing && base.active(i) == yes("inactive")) {
            JSONArray archived = new JSONArray();
            for (int index = 0; index < base.archived.length(); index++) {
                int item = base.archived.optInt(index);
                if (item != i) archived.put(item);
            }
            if (yes("inactive")) archived.put(i);
            put(dir, "archived", archived);
        }
        Review review = new Review(this, "directory");
        review.field("directory", dir);
        review.field("opening", opening);
        review.show(editing ? "原名称" : "新档案", editing ? base.name(i) : name);
        if (editing) review.show("修改为", name);
        review.show("类型", profile.equals("本店") ? "本店库存" :
                profile + (stock ? "，也在这里存料" : "，只买卖不存料"));
        if (initial) review.show("期初存料", grams(mg));
        if (!stock && !get("opening").isEmpty()) review.warn("这次只添加往来方，之前填写的期初不会记入账本");
        if (editing && yes("inactive")) review.warn("停用后不能新记业务，原单和结存仍保留");
        if (editing && !yes("inactive") && !base.active(i)) review.warn("恢复后可以继续记账");
        return review;
    }

    private Review opening() {
        require(base.canManage && base.entries == 0 && base.stock(slot) && base.active(slot),
                "", "当前不能再修改期初");
        long mg = scaled("opening", "期初", get("opening"), 3, MAX_WEIGHT, true);
        require(mg != base.opening.optLong(slot), "opening", "新期初与原来相同，请核对");
        JSONArray amounts = copy(base.opening);
        Values.set(amounts, slot, mg);
        Review review = new Review(this, "opening");
        review.field("opening", amounts);
        review.show(base.name(slot) + " 期初", grams(base.opening.optLong(slot)) + " → " + grams(mg));
        review.warn("记下第一笔流水后，期初不能再改");
        return review;
    }

    private Review payment() {
        require(type == 0 || type == 5, "", "这张单没有收付款");
        boolean incoming = type == 5;
        String label = incoming ? "本次实收" : "本次实付";
        long previous = paid(row);
        long amount = money("amount", label, get("amount"));
        long total = row.optLong("total", 0);
        require(!incoming || amount <= total - previous, "amount", "本次实收超过剩余金额，请核对");
        require(previous + amount <= SAFE_INTEGER, "amount", "累计金额超出范围");
        String method = get("method");
        require(Arrays.asList(METHODS).contains(method), "method", "请选择收付款方式");
        String by = text("by", "经办人", get("by"), 1, 20);
        String date = date("d", get("d"));
        require(!incoming || date.compareTo(string(row, "d")) >= 0, "d", "收款日期不能早于销售日期");
        require(get("time").matches("(?:[01][0-9]|2[0-3]):[0-5][0-9]"), "time", "请选择时间");
        String time = date + " " + get("time");
        JSONObject pay = obj("amount", amount, "by", by, "time", time);
        if (incoming) put(pay, "to", method);
        else if (method.equals("银行转账")) {
            put(pay, "from", text("from", "付款账户说明", get("from"), 5, 70));
            put(pay, "to", text("to", "收款账户说明", get("to"), 5, 70));
        } else put(pay, "method", method);
        Review review = new Review(this, "payment");
        review.field("payment", pay);
        JSONArray pays = row.optJSONArray("pays");
        for (int i = 0; i < pays.length(); i++) {
            JSONObject prior = pays.optJSONObject(i);
            if (prior.optLong("amount") == amount && string(prior, "time").startsWith(date + " ")) {
                review.similar = "这张单当天已有一笔同额" + (incoming ? "收款" : "付款") + "。请核对，确实是另一笔再确认。";
                break;
            }
        }
        review.show("原单", string(row, "id") + "\n" + base.route(row));
        review.show(incoming ? "已收" : "已付", yuan(previous));
        review.show(label + " · " + method, yuan(amount));
        if (!pay.isNull("from")) review.show("转账标记", string(pay, "from") + " → " + string(pay, "to"));
        long remaining = total - previous - amount;
        if (row.isNull("total")) review.warn("本单未定价，暂不计算待付");
        else if (remaining < 0) review.warn("将多付 " + yuan(-remaining) + "，请核对后再登记");
        else review.show(incoming ? "登记后待收" : "登记后待付", yuan(remaining));
        review.show("经办人 · 时间", by + "\n" + time);
        review.warn("只登记实际款项，不改变克重");
        return review;
    }

    private Review attach() {
        require(!images.isEmpty() && images.size() <= 9, "", "请选 1 到 9 张凭证照片");
        require(payment >= -1 && payment < row.optJSONArray("pays").length(), "", "请选择原单或一笔收付款");
        Review review = new Review(this, "attach");
        review.field("payment", payment);
        review.show("原单", string(row, "id") + "\n" + base.route(row));
        review.show("补到", assetTitle());
        if (payment >= 0) {
            JSONObject record = row.optJSONArray("pays").optJSONObject(payment);
            review.show(type == 5 ? "该笔实收" : "该笔实付",
                    yuan(record.optLong("amount")) + "\n" + string(record, "time"));
        }
        review.show("凭证原图", images.size() + " 张");
        review.warn("将原图送到当前账本。请检查画面和拍摄信息，避开无关资料。");
        return review;
    }

    private Review cancelEntry() {
        require(base.canManage, "", "当前没有作废权限");
        String reason = text("reason", "作废原因", get("reason"), 1, 200);
        Review review = new Review(this, "void");
        review.field("reason", reason);
        review.show("原单", string(row, "id") + "\n" + base.route(row));
        long w = row.optLong("w");
        if (type == 1) delta(review, row.optInt("a"), w);
        delta(review, row.optInt("b"), type >= 3 ? w : -w);
        if (type == 1) review.show("全账不变", grams(base.net));
        if (type == 0 || type == 5) {
            review.show("原单款项", settlement(row) + "\n" + (type == 5 ? "已收 " : "已付 ") + yuan(paid(row)));
            review.warn("相关款项退出汇总，不会替你退回实际款项");
        }
        review.show("作废原因", reason);
        review.warn("作废不能撤回，仍保留原单和凭证");
        return review;
    }

    private boolean originalOpening() {
        try {
            return scaled("opening", "期初", get("opening"), 3, MAX_WEIGHT, true) == base.opening.optLong(slot);
        } catch (Invalid invalid) {
            return false;
        }
    }

    // An unchanged input must never revert another operator's concurrent directory edit.
    void rebase(Book latest, JSONObject fresh) {
        if (balanceChanged(latest)) {
            set("w", "");
            usedBalance = false;
        }
        if (kind == Kind.EDIT) {
            if (get("name").equals(base.name(slot))) set("name", latest.name(slot));
            if (get("profile").equals(base.type(slot))) set("profile", latest.type(slot));
            if (yes("stock") == base.stock(slot)) set("stock", latest.stock(slot));
            if (yes("inactive") == !base.active(slot)) set("inactive", !latest.active(slot));
        }
        if ((kind == Kind.NEW_CARD || kind == Kind.NEW_PARTY) && latest.entries > 0) set("opening", "");
        if (kind == Kind.OPENING && originalOpening()) set("opening", weightOf(latest.opening.optLong(slot)));
        if (kind == Kind.PAYMENT && usedRemaining && fresh != null && paid(row) != paid(fresh)) {
            set("amount", "");
            usedRemaining = false;
        }
        base = latest;
        if (fresh != null) row = fresh;
    }

    List<String> changes(Book latest, JSONObject fresh) {
        List<String> output = new ArrayList<>();
        LinkedHashSet<Integer> indices = new LinkedHashSet<>();
        indices.add(slot);
        for (String key : new String[]{"a", "b", "party"}) indices.add(id(key));
        if (row != null) {
            for (String key : new String[]{"a", "b", "buyer"}) indices.add(row.optInt(key, -1));
        }
        for (int i : indices) {
            if (i < 0) continue;
            String old = base.label(i, true), next = latest.label(i, true);
            if (!old.equals(next)) output.add(old + "\n现在为 " + next);
            if (!base.type(i).equals(latest.type(i)))
                output.add(base.name(i) + " 的类型从 " + base.type(i) + " 改为 " + latest.type(i));
        }
        if (balanceChanged(latest))
            output.add("原先填入的结存已变化，继续后将清空自动填入的重量，请核对后再填。");
        if (kind == Kind.EDIT && !base.name(slot).equals(latest.name(slot))
                && !get("name").equals(base.name(slot)) && !get("name").equals(latest.name(slot)))
            output.add("你和其他人都修改了名称。保留你的输入「" + get("name") + "」，请再次核对后决定是否改名。");
        if (kind == Kind.EDIT && !base.type(slot).equals(latest.type(slot))
                && !get("profile").equals(base.type(slot)) && !get("profile").equals(latest.type(slot)))
            output.add("你和其他人都修改了类型。保留你选择的「" + get("profile") + "」，请再次核对。");
        if (kind == Kind.OPENING && base.opening.optLong(slot) != latest.opening.optLong(slot)) {
            String amount = grams(latest.opening.optLong(slot));
            output.add(originalOpening() ? "其他人把期初改为 " + amount + "。继续后会显示新的期初。"
                    : "你和其他人都修改了期初。当前为 " + amount + "。请再次核对你填写的克重。");
        }
        if (row != null && fresh != null) {
            if (!fresh.isNull("voided")) output.add("这张原单已作废，不能继续");
            else if (!settlement(row).equals(settlement(fresh)) || paid(row) != paid(fresh)) {
                String paidLabel = type == 5 ? "已收 " : "已付 ";
                output.add("原单 " + settlement(row) + "，" + paidLabel + yuan(paid(row))
                        + "\n现在为 " + settlement(fresh) + "，" + paidLabel + yuan(paid(fresh)));
                if (kind == Kind.PAYMENT && usedRemaining && paid(row) != paid(fresh))
                    output.add("原先填入的剩余金额已变化，继续后将清空，请核对实际金额后再填。");
            }
            if (row.optJSONArray("files").length() != fresh.optJSONArray("files").length())
                output.add("原单的凭证已更新，请核对是否还需补图");
            if (payment >= 0) {
                JSONObject oldPayment = row.optJSONArray("pays").optJSONObject(payment);
                JSONObject current = fresh.optJSONArray("pays").optJSONObject(payment);
                if (oldPayment == null || current == null) output.add("收付款记录已变化，请重新选择");
                else if (oldPayment.optJSONArray("files").length() != current.optJSONArray("files").length())
                    output.add(assetTitle() + "的凭证已更新，请核对是否还需补图");
            }
        }
        if (base.entries == 0 && latest.entries > 0) output.add("已经有流水，期初不能再改");
        if (base.net != latest.net) output.add("全账净结存 " + grams(base.net) + "\n现在为 " + grams(latest.net));
        if (output.isEmpty()) output.add("账本的其他记录已更新，当前输入仍保留。");
        return output;
    }
}
