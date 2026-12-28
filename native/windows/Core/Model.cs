using System.Text.Json.Serialization;

namespace GoldLedger.Core;

public sealed record Profile(string Type, bool Stock);

public sealed record DirectoryData(
    string?[] Names, Profile?[] Profiles, int[][] Links, string?[] Labels,
    int[] Archived, int[]? CardOrder = null)
{
    public string Name(int i) => i >= 0 && i < Names.Length && Names[i] is { } name
        ? name : throw new LedgerError("档案信息不完整，请重新核对。");

    public bool Active(int i) =>
        i >= 0 && i < Names.Length && Names[i] != null && Profiles[i] != null && !Archived.Contains(i);
    public bool IsCard(int i) => Active(i) && Profiles[i]!.Stock;
    public bool IsParty(int i) => Active(i) && Profiles[i]!.Type != "本店";

    public IEnumerable<int> Cards(bool all = false) =>
        (CardOrder ?? Enumerable.Range(0, Names.Length).Where(i => Profiles[i]?.Stock == true))
        .Where(i => all || Active(i));

    public IEnumerable<int> Parties(bool all = false) =>
        Enumerable.Range(0, Names.Length).Where(i => Profiles[i] is { Type: not "本店" } && (all || Active(i)));

    public void Validate(long[] opening, long[] balances)
    {
        if (Names is null || Profiles is null || Labels is null || Archived is null || Links is null ||
            Names.Length != Profiles.Length || Names.Length != Links.Length ||
            Names.Length != opening.Length || Names.Length != balances.Length ||
            Archived.Any(i => i < 0 || i >= Names.Length || Names[i] is null)) throw LedgerError.Malformed();
        for (int i = 0; i < Names.Length; i++)
        {
            if ((Names[i] is null) != (Profiles[i] is null) ||
                Names[i] is { } name && (string.IsNullOrWhiteSpace(name) || name.Length > 48) ||
                (balances[i] != 0 || opening[i] != 0) && Profiles[i]?.Stock != true ||
                Links[i] is null || Links[i].Any(k => k < 0 || k >= Labels.Length || Labels[k] == null))
                throw LedgerError.Malformed();
        }
        if (CardOrder != null && !CardOrder.Order().SequenceEqual(
                Enumerable.Range(0, Names.Length).Where(i => Profiles[i]?.Stock == true)))
            throw LedgerError.Malformed();
    }
}

public sealed record Proof(string Asset, string Type, string Src, string? Note, string Time, string Who, int Chars);

public sealed record Payment(long Amount, string By, string Time, Proof[] Files, string? From = null, string? To = null,
    string? Method = null);

public sealed record Entry(
    string Id, int I, int T, int A, int B, string D, long W, string Note,
    decimal? Price, long? Total, Payment[] Pays, Proof[] Files, string[][] Logs, int? Buyer = null,
    string? Voided = null, string? Material = null, bool Direct = false)
{
    [JsonIgnore] public bool IsVoid => !string.IsNullOrEmpty(Voided);
    [JsonIgnore] public string Type => Direct ? "直送采购" : Ledger.Kinds[T];
    [JsonIgnore] public long Paid => Pays.Sum(item => item.Amount);
    [JsonIgnore] public long? Gap => Total - Paid;
    [JsonIgnore] public string Settlement => IsVoid ? "已作废" : T is not (0 or 5) ? "有效" :
        Gap switch {
            null => "未定价",
            0 => "已结清",
            < 0 => "多付 " + Ledger.Money(-Gap.Value),
            _ => (T == 0 ? "待付 " : "待收 ") + Ledger.Money(Gap.Value)
        };

    public string Direction(DirectoryData dir) => T switch {
        0 => "向 " + dir.Name(A) + " 买入，存到 " + dir.Name(B),
        1 => dir.Name(A) + " 转到 " + dir.Name(B),
        5 => "卖给 " + dir.Name(Buyer ?? -1) + "，从 " + dir.Name(B) + " 扣料",
        2 => "存入 " + dir.Name(B),
        _ => "从 " + dir.Name(B) + " 扣料"
    };

    public void Validate(int index, DirectoryData? directory = null)
    {
        if (I != index || T is < 0 or > 6 || string.IsNullOrWhiteSpace(Id) || Id.Length > 64 ||
            W <= 0 || W > Ledger.WeightMax || !Ledger.ValidDate(D) || Note == null ||
            Pays == null || Files == null || Logs == null || Pays.Any(p => p.Amount <= 0 || p.Files == null) ||
            T == 5 && (Buyer == null || Total == null || Gap < 0) ||
            T == 1 && A == B) throw LedgerError.Malformed();
        if (directory != null) _ = Direction(directory);
    }
}

public sealed record Book(
    int Revision, int Entries, int Before, string Username, long[] Opening,
    long[] Balances, DirectoryData Directory, Entry[] Rows, bool Receipts,
    string? Role = null, bool? Paired = null, long? DueIn = null, long? DueOut = null,
    long? Overpaid = null, int? Unpriced = null, bool ObjectWrites = false,
    string? PostingMode = null, bool? WorkOpen = null)
{
    [JsonIgnore] public string? WorkHeader => PostingMode == null ? null : PostingMode + (WorkOpen == true ? ".1" : ".0");
    private bool KnownAccess => Paired.HasValue && (Role is "editor" or "viewer" ||
        (Paired == false && Role is "owner" or "legacy"));
    [JsonIgnore] public bool CanWrite => Receipts && KnownAccess && Role != "viewer";
    [JsonIgnore] public bool CanManage => CanWrite && Role is "owner" or "legacy";
    [JsonIgnore] public bool CanInvite => CanManage && Role == "owner";
    [JsonIgnore] public long Net => Balances.Sum();
    [JsonIgnore] public string Access => Ledger.RoleName(Role);
    internal void CheckIdentity(Book? previous)
    {
        if (previous != null && (Username != previous.Username || Role != previous.Role || Paired != previous.Paired))
            throw new LedgerError("身份或权限已变化，请重新登录。",401);
    }
    public void Validate()
    {
        if (PostingMode == null && WorkOpen != null) throw LedgerError.Malformed();
        if (PostingMode != null && (!Posting.ValidMode(PostingMode) || !ObjectWrites || !WorkOpen.HasValue ||
            (Role != "editor" && (Role != "owner" || PostingMode != "direct")))) throw LedgerError.Malformed();
        if (!KnownAccess || Revision < 0 || Entries < 0 || Before != Math.Max(0, Entries - 50) ||
            string.IsNullOrWhiteSpace(Username) || Rows == null || Rows.Length != Entries - Before ||
            Directory == null || Opening == null || Balances == null || DueIn < 0 || DueOut < 0 ||
            Unpriced < 0 || Overpaid < 0) throw LedgerError.Malformed();
        Directory.Validate(Opening, Balances);
        for (int i = 0; i < Rows.Length; i++) Rows[i].Validate(Before + i, Directory);
        _ = Net;
    }
}

public sealed record BeforePosting(int Revision, int Entries, long[] Balances);
public sealed record Saved(int Revision, long[] Balances, Entry? Row = null,
    DirectoryData? Directory = null, long[]? Opening = null, Book? Summary = null, string? OperationId = null, BeforePosting? Before = null,
    SubmissionTicket? Ticket = null);
public sealed record Device(int Id, string Username, [property: JsonPropertyName("device")] string DeviceName, string Role, bool Current,
    DateTimeOffset Created, DateTimeOffset Expires);
public sealed record Invite(string Code, DateTimeOffset Expires);
public sealed record Page(int Revision, Entry[] Rows, int Before);
public sealed record SearchFilter(string? Q = null, int? T = null, int? Card = null,
    string? From = null, string? To = null, string? Status = null);
public sealed record Report(int Revision, string From, string To, long OpeningMg, long ClosingMg,
    long[] Weights, int[] Counts, long PurchaseTotal, long SaleTotal, long Received,
    long Paid, int Unpriced, int Voided);
public enum ChangeKind { Create, Directory, Opening, Receive, Pay, Void, Attach }
public sealed record Prepared(object Command, string Heading, string[] Summary, ChangeKind Kind=ChangeKind.Create,
    string? Similar=null, Book? Reviewed=null, Entry? Target=null)
{
    public bool Scoped => Reviewed?.ObjectWrites == true;
    public string? Mode => Kind is ChangeKind.Create or ChangeKind.Pay or ChangeKind.Receive ? Reviewed?.PostingMode : null;
    internal object Scope(System.Text.Json.Nodes.JsonObject command)
    {
        var current = Reviewed ?? throw LedgerError.Malformed();
        var a = Target?.A ?? command["a"]!.GetValue<int>();
        var b = Target?.B ?? command["b"]!.GetValue<int>();
        var kind = Target?.T ?? command["t"]!.GetValue<int>();
        var names = new List<string>{ current.Directory.Name(a), current.Directory.Name(b) };
        if (kind == 5) names.Add(current.Directory.Name(Target?.Buyer ?? command["buyer"]!.GetValue<int>()));
        long? debit = Target != null ? null : kind == 1 ? current.Balances[a] : kind >= 3 ? current.Balances[b] : null;
        return new { names, debit, changes = Target?.Logs.Length, mode = Mode };
    }
}
public sealed record Picture(string Type, string Src, string Bytes);
