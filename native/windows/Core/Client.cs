using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;

namespace GoldLedger.Core;

public sealed partial class LedgerClient : IDisposable
{
    private readonly HttpClient http;
    private readonly CancellationTokenSource lifetime = new();
    private string? token;
    public string Origin { get; }
    public bool Authenticated => token != null;
    public event Action? Revoked;

    internal static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        PropertyNameCaseInsensitive = false,
        MaxDepth = 48,
        RespectRequiredConstructorParameters = true,
        RespectNullableAnnotations = true
    };
    private sealed record LoginResult(string Token);
    private sealed record Head(int Revision);
    private sealed record Detail(int Revision, Entry Row);
    private sealed record Roster(Device[] Devices);
    private sealed record ExportChunk(int Revision, int Before, string Csv);
    private sealed record Asset(string Bytes);
    private sealed record OriginalFile(string Mime, byte[] Bytes);
    private sealed record Response(bool Ok);
    private sealed record StopResult(string State, Saved? Result = null);

    [GeneratedRegex(@"^[a-zA-Z0-9.-]+(?::[0-9]{1,5})?$", RegexOptions.CultureInvariant)]
    private static partial Regex Host();
    [GeneratedRegex("^[0-9a-f]{64}$", RegexOptions.CultureInvariant)]
    private static partial Regex Token();
    [GeneratedRegex("^[0-9a-f]{32}$", RegexOptions.CultureInvariant)]
    internal static partial Regex Identifier();

    public static string Address(string raw)
    {
        var name = raw.Trim();
        if (name.EndsWith('/')) name = name[..^1];
        if (name.StartsWith("https://", StringComparison.OrdinalIgnoreCase)) name = name[8..];
        if (name.Length > 260 || !Host().IsMatch(name) || name.Contains("..") ||
            !Uri.TryCreate("https://" + name, UriKind.Absolute, out var uri) ||
            uri.Port < 1 || uri.HostNameType is not (UriHostNameType.Dns or UriHostNameType.IPv4)
            || !string.Equals(uri.Host, name.Split(':')[0], StringComparison.OrdinalIgnoreCase))
            throw new LedgerError("只填可信的账本域名，可加端口。请勿输入网页路径、账号或密码。");
        return uri.GetLeftPart(UriPartial.Authority);
    }

    public static string Code(string text)
    {
        var code = text.Trim().Replace(" ", "");
        if (code.Length != 10 || code.Any(ch => ch is < '0' or > '9'))
            throw new LedgerError("请填 10 位加入码，开头的 0 也要填。");
        return code;
    }

    public LedgerClient(string address) : this(new Uri(Address(address)), new SocketsHttpHandler {
        AllowAutoRedirect = false, UseCookies = false,
        AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Brotli,
        ConnectTimeout = TimeSpan.FromSeconds(10), PooledConnectionLifetime = TimeSpan.FromMinutes(5),
        MaxConnectionsPerServer = 6
    }) { }

    // A separate assembly uses the internal constructor with an isolated HTTP fixture.
    internal LedgerClient(Uri origin, HttpMessageHandler handler)
    {
        Origin = origin.GetLeftPart(UriPartial.Authority);
        http = new HttpClient(handler) { BaseAddress = new Uri(Origin + "/api/"), Timeout = Timeout.InfiniteTimeSpan };
        http.DefaultRequestHeaders.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
    }

    static LedgerError Failure(int status, string path) => new(status switch {
        400 when path == "login" => "请核对用户名。密码需要 12 至 256 个字符。",
        400 => "请核对填写的内容，再试一次。",
        401 when path == "join" => "加入码无效或已过期，请核对账本地址，或请管理者重新授权。",
        401 when path == "login" => "用户名或密码不正确，或账号已停用。",
        401 => "此设备已退出登录，请重新加入或登录。",
        403 when path == "password" => "当前密码不正确，或此身份不能修改密码。",
        403 => "没有这项权限，请联系管理账本的人。",
        404 when path.StartsWith("operations/") => "还没查到这笔的保存结果，请稍后核对。",
        404 => "没找到这条记录，请再查看一次。若仍看不到，请核对账本地址或联系管理员。",
        409 when path == "invitations" => "已有同名身份，请确认名称和权限。",
        409 => "账本有更新，请先核对最新的原单和结存。",
        410 => "这笔回执已过期，请核对原单和操作记录，切勿重复录入。",
        413 => "图片过大，请减少张数，分次补图。",
        422 => "未保存。请核对日期、金额和存料卡。补图请确认图片完整。",
        429 => "操作较多，请稍后再试。",
        >= 300 and < 400 => "账本地址发生跳转。为保护登录，请核对地址后重新连接。",
        _ => "暂时连不上账本，请检查网络和服务地址。"
    }, status, status >= 500 || status is 408 or 504);

    sealed record Reason(string Issue, long? Remaining);
    static async Task<LedgerError> BusinessError(HttpContent content, CancellationToken ct)
    {
        var generic = Failure(409,"ledger");
        if (content.Headers.ContentLength > 512 || content.Headers.ContentType?.MediaType != "application/json")
            return generic;
        try
        {
            await using var stream = await content.ReadAsStreamAsync(ct).ConfigureAwait(false);
            byte[] bytes = new byte[513];
            var count = await stream.ReadAtLeastAsync(bytes,bytes.Length,false,ct).ConfigureAwait(false);
            if (count >= bytes.Length) return generic;
            var reason = JsonSerializer.Deserialize<Reason>(bytes.AsSpan(0,count),Json);
            string? message = reason?.Issue switch
            {
                "party" => "这张卡或往来方已改名或停用，请重新核对。",
                "weight" => "扣料卡的结存已变化，请核对实际要扣的重量。",
                "voided" => "这张单已作废或找不到了，请返回流水核对。",
                "changed" => "这张单上有新记录，请核对收付和凭证再继续。",
                "remaining" when reason.Remaining == 0 => "这张单已收清，请勿重复收款。",
                "remaining" when reason.Remaining is > 0 and <= Ledger.MaxSafe =>
                    "这张单还可收 " + Ledger.Money(reason.Remaining) + "，请核对金额。",
                "policy" => "记账方式已调整，请返回重新核对。",
                "member" => "这名成员的权限已变化，请先核对。",
                "decided" => "这张单已处理，请查看处理记录。",
                _ => null
            };
            return message == null ? generic : new LedgerError(message,409);
        }
        catch (Exception error) when (error is JsonException or IOException or HttpRequestException) { return generic; }
    }

    internal static byte[] Encode(object value) => JsonSerializer.SerializeToUtf8Bytes(value, Json);

    async Task<T> Call<T>(string path, CancellationToken ct, object? data = null, byte[]? encoded = null,
        bool anonymous = false, int limit = 16 * 1024 * 1024, int? knownRevision = null, string? work = null)
    {
        var body = encoded ?? (data == null ? null : Encode(data));
        if (body is { Length: > 32 * 1024 * 1024 }) throw Failure(413, path);
        using var request = new HttpRequestMessage(body == null ? HttpMethod.Get : HttpMethod.Post, path);
        if (!anonymous)
        {
            if (token == null) throw Failure(401, path);
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        }
        if (body != null)
        {
            request.Content = new ByteArrayContent(body);
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
            if (path == "ledger") request.Headers.Add("GoldLedger-Return", "summary");
        }
        if (knownRevision.HasValue && path == "revision")
        {
            request.Headers.Add("GoldLedger-Revision", knownRevision.Value.ToString(System.Globalization.CultureInfo.InvariantCulture));
            if (work != null) request.Headers.Add("GoldLedger-Work", work);
        }
        using var cancel = CancellationTokenSource.CreateLinkedTokenSource(ct, lifetime.Token);
        cancel.CancelAfter(TimeSpan.FromSeconds(path.StartsWith("originals/") || path == "ledger" ? 50 : 15));
        try
        {
            using var reply = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancel.Token)
                .ConfigureAwait(false);
            if (reply.StatusCode == HttpStatusCode.Unauthorized && !anonymous && path != "logout")
                Revoked?.Invoke();
            if (reply.StatusCode == HttpStatusCode.Conflict && path is "ledger" or "workflow")
                throw await BusinessError(reply.Content,cancel.Token).ConfigureAwait(false);
            if (!reply.IsSuccessStatusCode) throw Failure((int)reply.StatusCode, path);
            string? mime=reply.Content.Headers.ContentType?.MediaType;
            bool binary=typeof(T)==typeof(OriginalFile);
            if (reply.Content.Headers.ContentLength > limit ||
                (binary ? mime is not ("image/png" or "image/jpeg" or "image/webp") : mime != "application/json"))
                throw LedgerError.Malformed();
            await using var stream = await reply.Content.ReadAsStreamAsync(cancel.Token).ConfigureAwait(false);
            using var memory = new MemoryStream();
            var buffer = new byte[32 * 1024];
            while (true)
            {
                var count = await stream.ReadAsync(buffer, cancel.Token).ConfigureAwait(false);
                if (count == 0) break;
                if (memory.Length + count > limit) throw LedgerError.Malformed();
                memory.Write(buffer, 0, count);
            }
            cancel.Token.ThrowIfCancellationRequested();
            if (binary)
            {
                if (memory.Length==0 || (reply.Content.Headers.ContentLength is long size && size!=memory.Length))
                    throw LedgerError.Malformed();
                return (T)(object)new OriginalFile(mime!,memory.ToArray());
            }
            return JsonSerializer.Deserialize<T>(memory.GetBuffer().AsSpan(0, (int)memory.Length), Json)
                ?? throw LedgerError.Malformed();
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested && !lifetime.IsCancellationRequested)
        {
            throw new LedgerError("等待时间较长，请检查网络。", 0, true);
        }
        catch (Exception error) when (error is HttpRequestException or IOException)
        {
            throw new LedgerError("连接中断，请检查网络和账本地址。", 0, true);
        }
        catch (JsonException) { throw LedgerError.Malformed(); }
    }

    internal void Install(string value)
    {
        if (!Token().IsMatch(value) || token != null) throw LedgerError.Malformed();
        token = value;
    }
    internal string ActiveToken => token ?? throw Failure(401, "session");
    public async Task Login(string username, string password, CancellationToken ct)
    {
        username = username.Trim();
        if (username.Length == 0 || password.Length is < 12 or > 256)
            throw new LedgerError("请填用户名和 12 至 256 个字符的密码。");
        var result = await Call<LoginResult>("login", ct, new { username, password, device = "Windows" }, anonymous:true);
        Install(result.Token);
    }
    public async Task Join(string raw, CancellationToken ct)
    {
        var result = await Call<LoginResult>("join", ct, new { code = Code(raw), device = "Windows" }, anonymous:true);
        Install(result.Token);
    }
    public async Task<Book> Summary(CancellationToken ct,Book? expected=null)
    {
        var book = await Call<Book>("ledger/summary", ct);
        book.CheckIdentity(expected);
        book.Validate();
        return book;
    }
    public async Task<int> Revision(CancellationToken ct)
    {
        var head=await Call<Head>("revision", ct);
        return head.Revision>=0 ? head.Revision : throw LedgerError.Malformed();
    }
    public async Task<(int Revision,Book? Page)> Changes(int current, CancellationToken ct, string? work = null, Book? expected = null)
    {
        var response=await Call<JsonElement>("revision", ct, knownRevision: current, work: work);
        if (response.ValueKind!=JsonValueKind.Object ||
            !response.TryGetProperty("revision",out var number) || number.ValueKind!=JsonValueKind.Number ||
            !number.TryGetInt32(out var revision) || revision<current) throw LedgerError.Malformed();
        if ((revision==current && work==null) || !response.TryGetProperty("rows", out _)) return (revision,null);
        try
        {
            var page=response.Deserialize<Book>(Json)??throw LedgerError.Malformed();
            page.CheckIdentity(expected);
            page.Validate();
            if (page.Revision!=revision) throw LedgerError.Malformed();
            return (revision,page);
        }
        catch (JsonException) { throw LedgerError.Malformed(); }
    }
    public async Task<Entry> FetchEntry(Book book, int index, CancellationToken ct)
    {
        var result = await Call<Detail>($"ledger/entry/{book.Revision}/{index}", ct);
        if (result.Revision != book.Revision) throw LedgerError.Malformed();
        result.Row.Validate(index, book.Directory);
        return result.Row;
    }
    public async Task<Page> Search(Book book, SearchFilter filter, int? before, CancellationToken ct)
    {
        var p = await Call<Page>("search", ct, new { book.Revision, before, limit = 50, filter.Q,
            filter.T, filter.Card, filter.From, filter.To, filter.Status });
        int bound = before ?? book.Entries;
        if (p.Revision != book.Revision || p.Rows.Length > 50 || p.Before < 0 ||
            p.Before != 0 && (p.Rows.Length != 50 || p.Rows[0].I != p.Before))
            throw LedgerError.Malformed();
        int previous = -1;
        foreach (var row in p.Rows)
        {
            if (row.I <= previous || row.I >= bound) throw LedgerError.Malformed();
            row.Validate(row.I, book.Directory);
            previous = row.I;
        }
        return p;
    }
    public async Task<Report> Report(int revision, string from, string to, CancellationToken ct)
    {
        var report = await Call<Report>("report", ct, new { revision, from, to });
        if (report.Revision != revision || report.From != from || report.To != to ||
            report.Weights.Length != 7 || report.Counts.Length != 7) throw LedgerError.Malformed();
        return report;
    }

    public async Task<byte[]> Export(Book book, string from, string to, IProgress<int>? progress, CancellationToken ct)
    {
        if (!book.CanManage) throw Failure(403, "export");
        int? before = null;
        using var complete = new MemoryStream();
        var pages = 0;
        do
        {
            var page = await Call<ExportChunk>("export", ct, new { book.Revision, from, to, before });
            if (page.Revision != book.Revision || page.Before < 0 ||
                page.Before != 0 && page.Before >= (before ?? book.Entries) || ++pages > Math.Max(1, (book.Entries + 999L) / 1000))
                throw LedgerError.Malformed();
            var bytes = Encoding.UTF8.GetBytes(page.Csv);
            if (complete.Length + bytes.Length > 128 * 1024 * 1024)
                throw new LedgerError("所选期间的流水较多，请缩短日期范围，分次导出。");
            complete.Write(bytes);
            progress?.Report(pages);
            before = page.Before;
        } while (before > 0);
        if (await Revision(ct) != book.Revision) throw Failure(409, "export");
        return complete.ToArray();
    }

    public async Task<byte[]> Original(Proof proof, CancellationToken ct)
    {
        if (!Identifier().IsMatch(proof.Asset)||proof.Chars is < 1 or > 14_000_000) throw LedgerError.Malformed();
        string path="originals/"+proof.Asset;
        try
        {
            var file=await Call<OriginalFile>(path+"/bytes",ct,limit:Images.MaxBytes);
            if (("data:"+file.Mime+";base64,").Length + ((file.Bytes.Length+2)/3)*4 != proof.Chars ||
                "image/"+Images.Format(file.Bytes)!=file.Mime) throw LedgerError.Malformed();
            return file.Bytes;
        }
        catch (LedgerError e) when (e.Status==404) { }
        var original = await Call<Asset>(path, ct);
        var value = original.Bytes;
        var prefix = new[] { "data:image/png;base64,", "data:image/jpeg;base64,", "data:image/webp;base64," }
            .FirstOrDefault(p => value.StartsWith(p, StringComparison.Ordinal));
        if (value.Length != proof.Chars || prefix == null) throw LedgerError.Malformed();
        try
        {
            var raw=Convert.FromBase64String(value[prefix.Length..]);
            if ("data:image/"+Images.Format(raw)+";base64,"!=prefix) throw LedgerError.Malformed();
            return raw;
        }
        catch (FormatException) { throw LedgerError.Malformed(); }
    }
    public async Task<WorkList> Worklist(CancellationToken ct, bool history = false, int before = 0)
    {
        if (before < 0) throw LedgerError.Malformed();
        var page = await Call<WorkList>("workflow/" + (history ? "history/" : "open/") +
            before.ToString(System.Globalization.CultureInfo.InvariantCulture), ct, limit: 4 * 1024 * 1024);
        page.Validate(before);
        return page;
    }
    public async Task Decide(WorkAction command, CancellationToken ct)
    {
        var result = await Call<Response>("workflow", ct, command);
        if (!result.Ok) throw LedgerError.Malformed();
    }
    public async Task<Device[]> Devices(CancellationToken ct) => (await Call<Roster>("devices", ct)).Devices;
    public async Task<Invite> Invite(string username, string role, bool renew, CancellationToken ct)
    {
        var result = await Call<Invite>("invitations", ct, new { username, role, renew });
        _ = Code(result.Code);
        return result;
    }
    public Task CancelInvite(string code, CancellationToken ct) => Call<Response>("invitations/cancel", ct, new { code });
    public Task Revoke(int id, CancellationToken ct) => Call<Response>("devices/revoke", ct, new { id });
    public Task Password(string password, string nextPassword, CancellationToken ct) =>
        Call<Response>("password", ct, new { password, nextPassword });
    public Task Logout(CancellationToken ct) => Call<Response>("logout", ct, new { });

    internal Task<Saved> Save(byte[] body, CancellationToken ct) => Call<Saved>("ledger", ct, encoded:body);
    internal Task<Saved> Lookup(string id, CancellationToken ct) => Call<Saved>("operations/" + id, ct);
    internal async Task<Saved?> Resolve(string id, int revision, CancellationToken ct)
    {
        var result = await Call<StopResult>("operations/" + id + "/resolve", ct, new { revision });
        return result.State switch {
            "confirmed" when result.Result != null => result.Result,
            "cancelled" when result.Result == null => null,
            _ => throw LedgerError.Malformed()
        };
    }

    public void Dispose()
    {
        if (lifetime.IsCancellationRequested) return;
        token = null;
        lifetime.Cancel();
        http.Dispose();
        lifetime.Dispose();
    }
}
