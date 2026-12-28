using System.Text.Json;

namespace GoldLedger.Core;

// The in-memory command and snapshot describe the exact effect being confirmed.
// After a restart only the marker survives, so validate the shape and version
// without trying to infer the old command from newer balances.
internal static class Receipts
{
    static void Check(bool ok)
    {
        if (!ok) throw LedgerError.Malformed();
    }

    internal static void RequireMatch(Saved result, Marker pending, Book? baseline, byte[]? body)
    {
        try
        {
            if (result.Ticket is { } ticket)
            {
                Check(ticket.Number > 0 && result.OperationId == pending.Id);
                if (body != null)
                {
                    using var decoded = JsonDocument.Parse(body);
                    var source = decoded.RootElement;
                    Check(source.GetProperty("operationId").GetString() == pending.Id &&
                        source.GetProperty("action").GetString() is "create" or "payment" &&
                        source.GetProperty("scope").GetProperty("mode").GetString() == ticket.Mode &&
                        baseline?.PostingMode == ticket.Mode && baseline?.Revision == pending.Revision);
                }
                if (ticket.Mode == "approval" && ticket.State is "pending" or "withdrawn" or "rejected")
                {
                    Check(result.Revision >= pending.Revision && result.Balances is { Length: 0 } && result.Row == null &&
                        result.Directory == null && result.Opening == null && result.Summary == null && result.Before == null);
                    return;
                }
                Check((ticket.Mode == "approval" && ticket.State == "approved") ||
                    (ticket.Mode == "review" && ticket.State == "reviewing"));
            }
            bool scoped = result.Before != null || result.OperationId != null;
            if (pending.Revision == int.MaxValue || result.Revision <= pending.Revision ||
                (!scoped && result.Revision != pending.Revision + 1) ||
                result.Balances == null || result.Balances.Any(n => n is < -Ledger.MaxSafe or > Ledger.MaxSafe))
                throw LedgerError.Malformed();
            var row = result.Row;
            if (row != null)
            {
                row.Validate(row.I,baseline?.Directory);
                Check(row.I >= 0 && row.A >= 0 && row.B >= 0 &&
                    row.A < result.Balances.Length && row.B < result.Balances.Length &&
                    result.Directory == null && result.Opening == null && row.Logs.Length > 0);
            }
            else
            {
                if (result.Directory == null || result.Opening == null) throw LedgerError.Malformed();
                result.Directory.Validate(result.Opening,result.Balances);
            }
            if (scoped)
            {
                if (result.Before is not { } prior || prior.Balances == null || row == null) throw LedgerError.Malformed();
                Check(result.OperationId == pending.Id && prior.Revision == result.Revision - 1 &&
                    prior.Entries >= 0 && prior.Entries <= prior.Revision && prior.Balances.Length == result.Balances.Length &&
                    prior.Balances.All(n => n is >= -Ledger.MaxSafe and <= Ledger.MaxSafe));
                if (baseline != null)
                {
                    Check(prior.Entries >= baseline.Entries && prior.Balances.Length >= baseline.Balances.Length);
                    if (prior.Revision == baseline.Revision)
                        Check(prior.Entries == baseline.Entries && prior.Balances.SequenceEqual(baseline.Balances));
                }
                bool creating = row.Logs.Length == 1;
                Check(creating ? row.I == prior.Entries && !row.IsVoid : row.I < prior.Entries);
                var effect = (long[])prior.Balances.Clone();
                long delta = creating ? row.W : row.IsVoid ? -row.W : 0;
                if (row.T == 1) effect[row.A] -= delta;
                effect[row.B] += row.T >= 3 ? -delta : delta;
                Check(result.Balances.SequenceEqual(effect));
            }
            if (body == null && baseline == null) return;
            if (body == null || baseline == null) throw LedgerError.Malformed();
            using var message = JsonDocument.Parse(body);
            var cmd = message.RootElement;
            Check(cmd.GetProperty("operationId").GetString() == pending.Id &&
                baseline.Revision == pending.Revision && cmd.TryGetProperty("scope",out _) == scoped);
            if (scoped)
            {
                var scope = cmd.GetProperty("scope");
                Check(!cmd.TryGetProperty("revision",out _));
                if (scope.TryGetProperty("mode",out var mode))
                    Check(mode.GetString() == (result.Ticket?.Mode ?? "direct"));
                if (scope.TryGetProperty("debit",out var debit))
                    Check(result.Before!.Balances[row!.T == 1 ? row.A : row.B] == debit.GetInt64());
                if (scope.TryGetProperty("changes",out var changes))
                    Check(row!.Logs.Length == changes.GetInt32() + 1);
            }
            else Check(cmd.GetProperty("revision").GetInt32() == pending.Revision);
            string? action = cmd.GetProperty("action").GetString();
            var expected = (long[])(result.Before?.Balances ?? baseline.Balances).Clone();
            if (action is "opening" or "directory")
            {
                if (row != null || result.Directory == null || result.Opening == null) throw LedgerError.Malformed();
                Check(result.Opening.SequenceEqual(cmd.GetProperty("opening").EnumerateArray().Select(e=>e.GetInt64())));
                var directory = JsonSerializer.SerializeToElement(result.Directory,LedgerClient.Json);
                if (action == "opening")
                {
                    Check(JsonElement.DeepEquals(directory,JsonSerializer.SerializeToElement(baseline.Directory,LedgerClient.Json)));
                    expected = result.Opening;
                }
                else
                {
                    Check(JsonElement.DeepEquals(directory,cmd.GetProperty("directory")));
                    if (expected.Length < result.Opening.Length) expected = [..expected,result.Opening[^1]];
                }
            }
            else
            {
                if (row == null) throw LedgerError.Malformed();
                if (action == "create")
                {
                    Check(row.I == (result.Before?.Entries ?? baseline.Entries) && !row.IsVoid && row.Files.Length == 0 && row.Pays.Length == 0 &&
                        row.T == cmd.GetProperty("t").GetInt32() && row.W == cmd.GetProperty("w").GetInt64() &&
                        row.A == cmd.GetProperty("a").GetInt32() && row.B == cmd.GetProperty("b").GetInt32() &&
                        row.D == cmd.GetProperty("d").GetString() && row.Note == cmd.GetProperty("note").GetString() &&
                        row.Buyer == (cmd.TryGetProperty("buyer",out var buyer) ? buyer.GetInt32() : (int?)null) &&
                        row.Direct == (cmd.TryGetProperty("direct",out var direct) && direct.GetBoolean()) &&
                        row.Price == (cmd.TryGetProperty("price",out var price) ? price.GetDecimal() : (decimal?)null) &&
                        row.Material == (cmd.TryGetProperty("material",out var type) ? type.GetString() : null) &&
                        row.Total == (cmd.TryGetProperty("total",out var cost) ? cost.GetInt64() : (long?)null));
                }
                else
                {
                    Check(row.Id == cmd.GetProperty("reference").GetString() && row.I < baseline.Entries);
                    var before = baseline.Rows.FirstOrDefault(item=>item.I == row.I);
                    if (before != null)
                        Check(before.Id == row.Id && before.D == row.D && before.T == row.T && before.W == row.W &&
                            before.A == row.A && before.B == row.B && before.Buyer == row.Buyer &&
                            before.Total == row.Total && before.Price == row.Price && before.Note == row.Note &&
                            before.Material == row.Material && before.Direct == row.Direct && before.Logs.Length + 1 == row.Logs.Length);
                    if (action == "void") Check(row.IsVoid && row.Voided == cmd.GetProperty("reason").GetString());
                    else if (action == "payment") CheckPayment(row,before,cmd.GetProperty("payment"),baseline.CanManage);
                    else if (action == "attach") CheckFiles(row,before,cmd);
                    else throw LedgerError.Malformed();
                }
                if (action is "void" or "create")
                {
                    long weight = action == "void" ? -row.W : row.W;
                    if (row.T == 1) expected[row.A] -= weight;
                    expected[row.B] += row.T >= 3 ? -weight : weight;
                }
            }
            Check(result.Balances.SequenceEqual(expected));
        }
        catch (Exception e) when (e is JsonException or FormatException or InvalidOperationException or
            KeyNotFoundException or IndexOutOfRangeException or NullReferenceException or OverflowException or LedgerError)
        {
            throw LedgerError.Malformed();
        }
    }

    static void CheckPayment(Entry row, Entry? before, JsonElement payment, bool canManage)
    {
        Check(!row.IsVoid && row.Pays.Length > 0 && (before == null || before.Pays.Length + 1 == row.Pays.Length));
        var actual = row.Pays[^1];
        Check(actual.Amount == payment.GetProperty("amount").GetInt64() && actual.Time == payment.GetProperty("time").GetString() &&
            actual.By == payment.GetProperty("by").GetString() && actual.Files.Length == 0);
        if (row.T == 5) Check(actual.To == payment.GetProperty("to").GetString());
        else if (payment.TryGetProperty("method",out var method)) Check(actual.Method == method.GetString());
        else
        {
            Check(actual.Method == null);
            if (canManage) Check(actual.From == payment.GetProperty("from").GetString() && actual.To == payment.GetProperty("to").GetString());
            else Check(actual.From == null && actual.To == null);
        }
    }

    static void CheckFiles(Entry row, Entry? before, JsonElement command)
    {
        int target = command.GetProperty("payment").GetInt32();
        Proof[] Select(Entry entry) => target == -1 ? entry.Files : entry.Pays[target].Files;
        var added = command.GetProperty("files");
        var actual = Select(row);
        int first = actual.Length - added.GetArrayLength();
        Check(!row.IsVoid && first >= 0 && added.GetArrayLength() > 0 && (before == null || first == Select(before).Length));
        for (int i = first; i < actual.Length; i++)
        {
            var file = added[i-first];
            var meta = actual[i];
            Check(LedgerClient.Identifier().IsMatch(meta.Asset) && meta.Chars == file.GetProperty("bytes").GetString()?.Length &&
                meta.Type == file.GetProperty("type").GetString() && meta.Src == file.GetProperty("src").GetString());
        }
    }
}
