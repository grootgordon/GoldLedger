using System.Security.Cryptography;
using System.Text.Json.Serialization;

namespace GoldLedger.Core;

public static class Posting
{
    public static bool ValidMode(string? mode) => mode is "direct" or "review" or "approval";
    public static string Label(string mode) => mode switch {
        "direct" => "直接记账", "review" => "事后复核", "approval" => "审核后记账",
        _ => throw LedgerError.Malformed()
    };
    public static string Help(string mode) => mode switch {
        "direct" => "提交就入账，无需审核。",
        "review" => "提交就入账，管理人稍后核对。",
        "approval" => "提交后先交给管理人，审核通过才会入账。",
        _ => throw LedgerError.Malformed()
    };
    public static string Status(string state) => state switch {
        "pending" => "已送审，尚未入账", "approved" => "已通过并入账",
        "reviewing" => "已入账，待复核", "reviewed" => "已复核",
        "withdrawn" => "已撤回，未入账", "rejected" => "已驳回，未入账",
        _ => throw LedgerError.Malformed()
    };
}

public sealed record SubmissionTicket(int Number, string Mode, string State);
public sealed record WorkMember(int Id, string Username, string Mode);
public sealed record WorkItem(int Number, string Member, string Mode, string State, bool Voided, string Submitted,
    string Action, int T, string[] Names, string D, long W, bool Direct, string? Reference = null,
    string? Decided = null, string? By = null, string? Reason = null, string? Note = null,
    decimal? Price = null, string? Material = null, long? Total = null, long? Amount = null,
    string? HandledBy = null, string? Method = null, string? From = null, string? To = null,
    long? AfterDebit = null, long? AfterDue = null, string? Blocked = null, long? Remaining = null)
{
    [JsonIgnore] public string Heading => Amount.HasValue ? (T == 5 ? "收款　" : "付款　") + Ledger.Money(Amount) :
        (Direct ? "直送采购" : Ledger.Kinds[T]) + "　" + Ledger.Grams(W);
    [JsonIgnore] public string Direction => Amount != null ?
        (T == 5 ? $"向 {Names[2]} 收款" : $"付给 {Names[0]}") + "，克重不变" : T switch {
        0 => $"向 {Names[0]} 采购，存入 {Names[1]}",
        1 => $"从 {Names[0]} 转到 {Names[1]}，全账克重不变",
        2 => $"存入 {Names[1]}",
        5 => $"卖给 {Names[2]}，从 {Names[1]} 扣料",
        _ => $"从 {Names[1]} 扣料"
    };

    [JsonIgnore] public bool CanApprove => State == "pending" && Blocked == null && !Voided;
    [JsonIgnore] public bool Warning => Blocked != null || Voided || AfterDebit < 0 || AfterDue < 0;
    [JsonIgnore] public string? Effect => Blocked switch {
        "member" => "提交人已不能记账，暂不能通过。",
        "party" => "涉及的档案已变化，请核对后重新提交。",
        "voided" => "原单已作废，不能再入账。",
        "changed" => "原单已变化，请核对后重新提交。",
        "weight" => "扣料卡的结存已变化，请核对后重新提交。",
        "remaining" => "收款超过余款。当前还可收 " + Ledger.Money(Remaining) + "。",
        null when Voided => "原单已作废。",
        null when AfterDebit is long stock => "通过后，" + Names[T == 1 ? 0 : 1] +
            (stock < 0 ? " 我方欠料 " + Ledger.Grams(-stock) : " 余料 " + Ledger.Grams(stock)) + "。",
        null when AfterDue is long left => "通过后" + (left == 0 ? (T == 5 ? "已收齐" : "已付清") :
            left < 0 ? "多付 " + Ledger.Money(-left) : (T == 5 ? "待收 " : "待付 ") + Ledger.Money(left)) + "。",
        null => null,
        _ => throw LedgerError.Malformed()
    };

    public string Summary(bool approve)
    {
        var value = Amount == null && Total != null ? " · " + Ledger.Money(Total) : "";
        var reference = Amount == null ? "" : "原单号 " + Reference + "\n";
        var effect = approve && Effect != null ? Effect + "\n" : "";
        return $"{Member} · 申请 {Number}\n{Heading}{value}\n{reference}{Direction}\n{effect}";
    }

    internal void Validate(bool manager)
    {
        if (Number <= 0 || T is < 0 or > 6 || string.IsNullOrWhiteSpace(Member) ||
            W is <= 0 or > Ledger.MaxSafe || Total is <= 0 or > Ledger.MaxSafe ||
            Names.Length != (T == 5 ? 3 : 2) || Names.Any(string.IsNullOrWhiteSpace) ||
            (!manager && (From != null || To != null)) ||
            (Action == "create" ? Amount != null :
                Action != "payment" || T is not (0 or 5) || Amount is null or <= 0 or > Ledger.MaxSafe || string.IsNullOrWhiteSpace(Reference)) ||
            (Blocked != null && (State != "pending" || Blocked is not ("member" or "party" or "voided" or "changed" or "weight" or "remaining"))) ||
            (Blocked == "remaining" ? T != 5 || Amount == null || Remaining is null or < 0 || Remaining >= Amount : Remaining != null) ||
            ((AfterDebit != null || AfterDue != null) && !CanApprove) ||
            (AfterDebit != null && (Amount != null || T is 0 or 2 || AfterDebit is < -Ledger.MaxSafe or > Ledger.MaxSafe)) ||
            (AfterDue != null && (Amount == null || Total == null || AfterDue is < -Ledger.MaxSafe or > Ledger.MaxSafe ||
                (T == 5 && AfterDue < 0) || AfterDue > Total - Amount)) ||
            (Mode == "approval" ? State is not ("pending" or "approved" or "withdrawn" or "rejected") :
                Mode != "review" || State is not ("reviewing" or "reviewed")) ||
            (State is "pending" or "reviewing") != (Decided == null && By == null))
            throw LedgerError.Malformed();
    }
}

public sealed record WorkList(string Mode, bool Manager, WorkMember[] Members, WorkItem[] Items, int? Next)
{
    internal void Validate(int before)
    {
        if (!Posting.ValidMode(Mode) || (!Manager && Members.Length != 0) || Items.Length > 40 ||
            Members.Any(x => x == null || x.Id <= 0 || string.IsNullOrWhiteSpace(x.Username) || !Posting.ValidMode(x.Mode)) ||
            Members.DistinctBy(x => x.Id).Count() != Members.Length ||
            Next != null && (Items.Length != 40 || Items[^1]?.Number != Next)) throw LedgerError.Malformed();
        foreach (var item in Items)
        {
            if (item == null || (before > 0 && item.Number >= before)) throw LedgerError.Malformed();
            item.Validate(Manager);
            before = item.Number;
        }
    }
}

public sealed record WorkAction(string Action, int? Number = null, string? Reason = null,
    int? Member = null, string? Mode = null, string? Previous = null)
{
    public string OperationId { get; } = RandomNumberGenerator.GetHexString(32, true);
    public static WorkAction Policy(WorkMember member, string mode) =>
        new("policy", Member: member.Id, Mode: mode, Previous: member.Mode);
}
