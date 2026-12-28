using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace GoldLedger.Core;

public sealed class LedgerError(string message, int status = 0, bool uncertain = false) : Exception(message)
{
    public int Status { get; } = status;
    public bool Uncertain { get; } = uncertain;
    public static LedgerError Malformed() => new("服务返回的账本不完整，请重新核对。", 0, true);
}

public sealed record EntryInput(int Kind, int? Party, int? Source, int? Card,
    string Weight, string Price, string Amount, bool Manual, DateTime Date,
    string Note, string? Material = null, bool Direct = false);

public static partial class Ledger
{
    public const long WeightMax = 99_999_999_000;
    internal const long MaxSafe = (1L << 53) - 1;
    public const long AmountMax = 99_999_999_900;
    public static readonly string[] Kinds = ["采购", "转存", "存入", "取出", "兑换", "销售", "自用"];
    public static readonly string[] Choices = ["采购（买入）", "转存（换地方）", "存入（账外转入）",
        "取出（转到账外）", "兑换", "销售（卖出）", "自用"];
    public static readonly string[] Methods = ["现金", "微信", "支付宝", "其他"];
    public static DateTime Now => DateTimeOffset.UtcNow.ToOffset(TimeSpan.FromHours(8)).DateTime;
    public static string Day(DateTime d) => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
    public static bool ValidDate(string? day) => DateTime.TryParseExact(day,"yyyy-MM-dd",
        CultureInfo.InvariantCulture, DateTimeStyles.None, out var d) && d.Year >= 2000;
    public static string RoleName(string? role) => role switch {
        "owner" => "管理账本", "legacy" => "原有成员", "editor" => "记账", _ => "只读"
    };
    public static string Grams(long n) => (n / 1000m).ToString("N3", CultureInfo.InvariantCulture) + " 克";
    public static string Balance(long n) => n < 0 ? "我方欠料 " + Grams(-n) : Grams(n);
    public static string Money(long? n) => n is null ? "暂无法汇总" :
        (n.Value / 100m).ToString("N2", CultureInfo.InvariantCulture) + " 元";
    public static string EditWeight(long n) => (n / 1000m).ToString("0.000", CultureInfo.InvariantCulture);
    public static string EditMoney(long n) => (n / 100m).ToString("0.00", CultureInfo.InvariantCulture);
    public static string Price(decimal n) => n.ToString("0.00##", CultureInfo.InvariantCulture) + " 元/克";

    [GeneratedRegex(@"^-?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$", RegexOptions.CultureInvariant)]
    private static partial Regex Numeric();

    static long Parse(string raw, int places, long max, string label, bool signed = false)
    {
        var s = raw.Trim().Normalize(NormalizationForm.FormKC);
        if (s == "") throw new LedgerError("请填写" + label + "。");
        if (s.Length > 24 || !Numeric().IsMatch(s) || (!signed && s.StartsWith('-')))
            throw new LedgerError(label + "请填写数字和小数点。");
        var point = s.IndexOf('.');
        if (point >= 0 && s.Length - point - 1 > places)
            throw new LedgerError($"{label}最多填 {places} 位小数，请核对。");
        decimal scale = places switch { 2 => 100m, 3 => 1000m, _ => 10000m };
        if (!decimal.TryParse(s, NumberStyles.AllowDecimalPoint | NumberStyles.AllowLeadingSign,
                CultureInfo.InvariantCulture, out var value) || Math.Abs(value) > max / scale)
            throw new LedgerError(label + "太大，请检查小数点。");
        if (!signed && value <= 0) throw new LedgerError(label + "要大于零。");
        return decimal.ToInt64(value * scale);
    }

    public static long Weight(string raw) => Parse(raw, 3, WeightMax, "重量");
    public static long Opening(string raw) => string.IsNullOrWhiteSpace(raw) ? 0 :
        Parse(raw, 3, WeightMax, "期初重量", true);
    public static long Amount(string raw) => Parse(raw, 2, AmountMax, "金额");
    public static decimal UnitPrice(string raw) => Parse(raw, 4, 9_999_990_000, "单价") / 10000m;
    public static long Calculate(long mg, decimal price)
    {
        var cents = decimal.Round(mg * price / 10m, 0, MidpointRounding.AwayFromZero);
        if (cents is <= 0 or > AmountMax) throw new LedgerError("计算出的总额超出范围，请检查重量和单价。");
        return decimal.ToInt64(cents);
    }

    static void Writable(Book book)
    {
        if (!book.Receipts) throw new LedgerError("现在无法核对保存结果，已暂停记账。请联系管理员。");
        if (!book.CanWrite) throw new LedgerError("当前身份只能查账，请联系管理账本的人。");
    }

    static string Date(DateTime date)
    {
        if (date.Year < 2000 || date.Date > Now.Date) throw new LedgerError("业务日期请选择 2000 年至今天的日期。");
        return Day(date);
    }

    public static string Change(Book book, int card, long delta)
    {
        var start = book.Balances[card];
        return book.Directory.Name(card) + "　" + Balance(start) + " → " + Balance(checked(start + delta));
    }

    public static Prepared PrepareEntry(Book book, EntryInput draft)
    {
        Writable(book);
        int kind = draft.Kind;
        if (kind is < 0 or > 6) throw new LedgerError("请选择记哪种业务。");
        int card = draft.Card ?? -1, party = draft.Party ?? -1;
        var dir = book.Directory;
        if (!dir.IsCard(card)) throw new LedgerError("请选择当前可用的存料卡。");
        if (kind is 0 or 5 && !dir.IsParty(party)) throw new LedgerError("请先选交易对方。");
        if (kind == 1 && !dir.IsCard(draft.Source ?? -1)) throw new LedgerError("请选择转出卡。");
        int a = kind switch { 0 => party, 1 => draft.Source!.Value, _ => card };
        if (kind == 1 && a == card) throw new LedgerError("转出和转入不能是同一张卡。");
        var note = draft.Note.Trim();
        if (note.Length > 120 || note.Contains('\0')) throw new LedgerError("备注请控制在 120 字以内。");
        if (kind == 6 && note == "") throw new LedgerError("请填这次自用的用途。");
        long w = Weight(draft.Weight);
        var d = Date(draft.Date);
        decimal? price = null;
        long? total = null;
        string? material = null;
        var lines = new List<string> { "业务日期　" + d, "重量　" + Grams(w) };
        if (draft.Direct)
        {
            if (kind != 0 || a == card) throw new LedgerError("直送采购时，卖方和收料方要不同。");
            lines.Add("直送采购　仅增加收料卡，不另记转存。");
        }
        if (kind is 0 or 5)
        {
            lines.Add((kind == 0 ? "向谁买　" : "卖给谁　") + dir.Name(party));
            if (!string.IsNullOrWhiteSpace(draft.Price))
            {
                price = UnitPrice(draft.Price);
                lines.Add("单价　" + Price(price.Value));
            }
            if (draft.Manual) total = Amount(draft.Amount);
            else if (price.HasValue) total = Calculate(w, price.Value);
            if (total == null && kind == 5) throw new LedgerError("销售要填单价，或选择按单据填写总额。");
            lines.Add(total == null ? "未定价采购，不计待付" :
                (kind == 0 ? "应付　" : "应收　") + Money(total) + (draft.Manual ? "（按单据填写）" : ""));
            if (draft.Material is "板料" or "旧料" or "散料")
            {
                material = draft.Material;
                lines.Add("料型　" + material);
            }
        }
        if (kind == 1) lines.Add("转出　" + Change(book, a, -w));
        lines.Add((kind == 1 ? "转入　" : kind >= 3 ? "扣料　" : "存入　") + Change(book, card, kind >= 3 ? -w : w));
        if (kind == 1) lines.Add("全账克重不变，只记一张转存单。");
        if (note != "") lines.Add("备注　" + note);
        if (book.Entries == 0) lines.Add("这是第一张单，保存后期初不能再改。");
        int? buyer = kind == 5 ? party : null;
        bool? direct = draft.Direct ? true : null;
        var other = book.Rows.LastOrDefault(row => !row.IsVoid && row.T == kind && row.D == d &&
            row.A == a && row.B == card && (kind != 5 || row.Buyer == buyer) &&
            row.W == w && row.Total == total && row.Direct == draft.Direct);
        return new(new { action = "create", t = kind, a, b = card, buyer, w, d, note, price,
            total, manual = draft.Manual && kind is 0 or 5, material, direct },
            "核对这笔" + (draft.Direct ? "直送采购" : Kinds[kind]), [..lines],
            Similar: other == null ? null : $"可能已记过。相似单号 {other.Id}。请核对原单，确实是另一笔再确认。", Reviewed:book);
    }

    public static Prepared Payment(Book book, Entry row, string input, DateTime date, string method,
        string payer = "", string payee = "", string? agent = null)
    {
        Writable(book);
        if (row.IsVoid || row.T is not (0 or 5)) throw new LedgerError("这张单不能登记收付款。");
        var amount = Amount(input);
        bool sale = row.T == 5;
        if (sale && amount > row.Gap) throw new LedgerError("本次实收超过待收的 " + Money(row.Gap) + "，请核对。");
        var day = Date(date);
        if (sale && string.CompareOrdinal(day, row.D) < 0) throw new LedgerError("收款日期不能早于销售日期。");
        var time = day + date.ToString(" HH:mm", CultureInfo.InvariantCulture);
        if (method != "银行转账" && !Methods.Contains(method)) throw new LedgerError("请选择收付款方式。");
        var by = (agent ?? book.Username).Trim();
        if (by.Length is < 1 or > 20 || by.Contains('\0')) throw new LedgerError("请填写 1 至 20 字的经办人简称。");
        object payment;
        var lines = new List<string> { "原单　" + row.Id, row.Direction(book.Directory),
            (sale ? "本次实收　" : "本次实付　") + Money(amount), method + "　" + time, "经办人　" + by };
        if (sale) payment = new { amount, by, time, to = method };
        else if (method == "银行转账")
        {
            if (payer.Trim().Length is < 5 or > 70 || payee.Trim().Length is < 5 or > 70)
                throw new LedgerError("请分别填写 5 至 70 字的付款和收款账户说明。");
            payment = new { amount, by, time, from = payer.Trim(), to = payee.Trim() };
            lines.Add(payer.Trim() + " → " + payee.Trim());
        }
        else payment = new { amount, by, time, method };
        long? gap = row.Gap - amount;
        lines.Add(gap switch {
            null => "原单尚未定价。", < 0 => "这笔记完会多付 " + Money(-gap.Value) + "，请再次核对。",
            0 => "这笔记完已结清。", _ => (sale ? "剩余待收　" : "剩余待付　") + Money(gap)
        });
        lines.Add("只记收付款，不改变存料克重。");
        var similar = row.Pays.Any(p => p.Amount == amount && p.Time?.StartsWith(day + " ", StringComparison.Ordinal) == true);
        return new(new { action = "payment", reference = row.Id, payment }, sale ? "核对收款" : "核对付款",
            [..lines], sale ? ChangeKind.Receive : ChangeKind.Pay,
            similar ? "这张单当天已有一笔同额" + (sale ? "收款" : "付款") + "。请核对，确实是另一笔再确认。" : null, Reviewed:book, Target:row);
    }

    public static Prepared Void(Book book, Entry row, string reason)
    {
        if (!book.CanManage || row.IsVoid) throw new LedgerError("当前不能作废这张单。");
        reason = reason.Trim();
        if (reason.Length is < 1 or > 200) throw new LedgerError("请填写 1 至 200 字的作废原因。");
        var lines = new List<string> { row.Type + "　" + row.Id, row.Direction(book.Directory), "原单重量　" + Grams(row.W) };
        if (row.T == 1) lines.Add(Change(book, row.A, row.W));
        lines.Add(Change(book, row.B, row.T >= 3 ? row.W : -row.W));
        if (row.T is 0 or 5) lines.Add("原单总额 " + (row.Total == null ? "未定价" : Money(row.Total)) + "，已收付 " + Money(row.Paid));
        lines.Add("作废原因　" + reason);
        lines.Add("原单和凭证保留，相关收付款不再计入汇总。作废不会退回实际款项。");
        return new(new { action = "void", reference = row.Id, reason }, "确认作废这张单", [..lines], ChangeKind.Void, Reviewed:book, Target:row);
    }

    public static Prepared AddCard(Book book, string name, string type, bool stock, string opening)
    {
        Writable(book);
        name = name.Trim();
        if (name.Length is < 1 or > 48 || name.Contains('\0')) throw new LedgerError("名称请填写 1 至 48 字。");
        var dir = book.Directory;
        if (dir.Names.Any(n => string.Equals(n?.Trim().Normalize(NormalizationForm.FormKC),
            name.Normalize(NormalizationForm.FormKC), StringComparison.OrdinalIgnoreCase)))
            throw new LedgerError("已有相同名称，请检查是否可直接选用。");
        if (type is not ("本店" or "个人" or "公司")) throw new LedgerError("请选择本店、公司或个人。");
        stock |= type == "本店";
        var weight = Opening(opening);
        if (weight != 0 && (!stock || !book.CanManage || book.Entries != 0))
            throw new LedgerError("这次新增档案的期初重量只能为零。");
        int index = dir.Names.Length;
        var next = dir with {
            Names = [..dir.Names, name], Profiles = [..dir.Profiles, new Profile(type, stock)],
            Links = [..dir.Links, Array.Empty<int>()],
            CardOrder = stock && dir.CardOrder != null ? [..dir.CardOrder, index] : dir.CardOrder
        };
        long[] initial = [..book.Opening, weight];
        return new(new { action = "directory", directory = next, opening = initial },
            stock ? "核对新存料卡" : "核对新往来方",
            [$"名称　{name}", $"类型　{type}", stock ? "原有存料　" + Balance(weight) : "只登记买卖，不用来存料"], ChangeKind.Directory);
    }

    static void Unchanged(Book initial, Book book, int index)
    {
        var before = initial.Directory;
        var after = book.Directory;
        if (before.Name(index) != after.Name(index) || before.Profiles[index] != after.Profiles[index] ||
            before.Active(index) != after.Active(index) || initial.Opening[index] != book.Opening[index])
            throw new LedgerError("这个档案已变化，请返回档案详情核对后再修改。");
    }

    public static Prepared EditCard(Book initial, Book book, int index, string name, bool archive, bool stock)
    {
        if (!book.CanManage) throw new LedgerError("当前不能修改档案。");
        Unchanged(initial,book,index);
        var dir = book.Directory;
        var original = dir.Name(index);
        name = name.Trim();
        if (name.Length is < 1 or > 48 || name.Contains('\0')) throw new LedgerError("名称请填写 1 至 48 字。");
        if (dir.Names.Where((_, i) => i != index).Any(n => string.Equals(n?.Trim().Normalize(NormalizationForm.FormKC),
                name.Normalize(NormalizationForm.FormKC), StringComparison.OrdinalIgnoreCase)))
            throw new LedgerError("已有相同名称，请核对。");
        var profile = dir.Profiles[index]!;
        var next = dir with { Names = [..dir.Names], Profiles = [..dir.Profiles],
            Archived = archive ? [..dir.Archived.Append(index).Distinct()] : [..dir.Archived.Where(i => i != index)] };
        next.Names[index] = name;
        if (stock && !profile.Stock)
        {
            next.Profiles[index] = profile with { Stock = true };
            if (dir.CardOrder != null) next = next with { CardOrder = [..dir.CardOrder, index] };
        }
        return new(new { action = "directory", directory = next, opening = book.Opening }, "核对档案",
            [original == name ? name : original + " → " + name, archive ? "停用后不再录入新单，原单和结存仍保留。" : "状态　启用",
             next.Profiles[index]!.Stock ? "可存料" : "仅作往来方"], ChangeKind.Directory);
    }

    public static Prepared SetOpening(Book book, int index, string raw, Book? initial=null)
    {
        if (!book.CanManage || book.Entries != 0 || !book.Directory.IsCard(index))
            throw new LedgerError("已有流水或没有修改权限，不能设置期初。");
        if (initial!=null)Unchanged(initial,book,index);
        if (string.IsNullOrWhiteSpace(raw)) throw new LedgerError("请填写期初重量，没有请填 0。");
        var values = book.Opening.ToArray();
        values[index] = Opening(raw);
        return new(new { action = "opening", opening = values }, "核对期初存料",
            [book.Directory.Name(index), Balance(book.Opening[index]) + " → " + Balance(values[index]),
            "记下第一张单后，期初不能再改。"], ChangeKind.Opening);
    }
}
