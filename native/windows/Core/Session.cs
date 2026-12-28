using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace GoldLedger.Core;

public sealed record Marker(string Id, int Revision);
public sealed record Access(string Origin, string Token, Marker? Pending = null)
{
    public override string ToString() => "已保护的登录";
}
public interface IVault
{
    Access? Read();
    bool Write(Access? access);
}

public sealed class LedgerSession : IDisposable
{
    private readonly IVault vault;
    private readonly bool remember;
    private bool disposed;
    private int writing;
    private int floor;
    private byte[]? originalBody;
    private Book? originalBook;
    public LedgerClient Client { get; }
    public Book Book { get; private set; }
    public Marker? Pending { get; private set; }
    public bool Busy => Volatile.Read(ref writing) != 0;
    public bool RetryAvailable => Pending != null && originalBody != null;
    public bool Temporary => !remember;
    public bool VaultWarning { get; private set; }
    public bool Stale => Book.Revision < floor;

    private LedgerSession(LedgerClient api, IVault storage, Book book, bool persist, Marker? pending)
    {
        Client = api;
        vault = storage;
        Book = book;
        floor = book.Revision;
        Pending = pending;
        remember = persist;
    }

    public static async Task<LedgerSession> Open(LedgerClient api, IVault storage, bool persist, CancellationToken ct)
    {
        var book = await api.Summary(ct);
        ct.ThrowIfCancellationRequested();
        bool stored = storage.Write(persist ? new Access(api.Origin, api.ActiveToken) : null);
        // Do not silently convert a failed storage request into a deliberate temporary session.
        return new LedgerSession(api, storage, book, persist, null) { VaultWarning = !stored };
    }

    public static async Task<LedgerSession> Restore(LedgerClient api, IVault storage, Access saved, CancellationToken ct)
    {
        if (api.Origin != saved.Origin || saved.Pending != null &&
            (!LedgerClient.Identifier().IsMatch(saved.Pending.Id) || saved.Pending.Revision < 0))
            throw new LedgerError("本设备的登录信息已失效，请重新登录。");
        api.Install(saved.Token);
        var book = await api.Summary(ct);
        ct.ThrowIfCancellationRequested();
        return new LedgerSession(api, storage, book, true, saved.Pending);
    }

    public async Task<bool> Refresh(CancellationToken ct, Func<bool>? stillCurrent=null)
    {
        var next = await Client.Summary(ct,Book);
        return Adopt(next,ct,stillCurrent);
    }

    public async Task<bool> Synchronize(CancellationToken ct, Func<bool> stillCurrent, bool verifyIdentity)
    {
        var change = await Client.Changes(Book.Revision,ct,Book.WorkHeader,Book);
        ct.ThrowIfCancellationRequested();
        if (disposed || !stillCurrent()) throw new OperationCanceledException();
        floor = Math.Max(floor,change.Revision);
        if (change.Page!=null) return Adopt(change.Page,ct,stillCurrent);
        if (Stale || verifyIdentity) return await Refresh(ct,stillCurrent);
        return false;
    }

    public Task<bool> AfterSave(Saved saved, CancellationToken ct)
    {
        if (saved.Summary is Book page && page.Revision==saved.Revision && page.Revision>=floor &&
            page.Receipts && page.Balances!=null && saved.Balances.SequenceEqual(page.Balances))
        {
            try { page.Validate(); }
            catch (Exception e) when (e is LedgerError or OverflowException) { return Refresh(ct); }
            return Task.FromResult(Adopt(page,ct));
        }
        return Refresh(ct);
    }

    bool Adopt(Book next,CancellationToken ct,Func<bool>? stillCurrent=null)
    {
        ct.ThrowIfCancellationRequested();
        if (disposed || stillCurrent?.Invoke()==false) throw new OperationCanceledException();
        next.CheckIdentity(Book);
        if (next.Revision < floor) throw new LedgerError("还没有取到最新账本，请再试一次。");
        bool changed = Book.Revision != next.Revision || Book.WorkHeader != next.WorkHeader ||
            Book.Receipts != next.Receipts || Book.ObjectWrites != next.ObjectWrites;
        floor = next.Revision;
        Book = next;
        return changed;
    }

    void Begin()
    {
        if (disposed) throw new OperationCanceledException();
        if (Interlocked.CompareExchange(ref writing, 1, 0) != 0) throw new LedgerError("正在核对上一笔，请稍候。");
    }

    bool Persist(Marker? marker)
    {
        if (disposed) return false;
        if (!remember)
        {
            if (VaultWarning) VaultWarning = !vault.Write(null);
            return !VaultWarning;
        }
        bool stored = vault.Write(new Access(Client.Origin, Client.ActiveToken, marker));
        VaultWarning = !stored;
        return stored;
    }

    void ClearPending()
    {
        originalBook = null;
        Pending = null;
        if (originalBody != null) CryptographicOperations.ZeroMemory(originalBody);
        originalBody = null;
        _ = Persist(null);
    }

    Saved Confirmed(Saved result)
    {
        if (disposed) throw new OperationCanceledException();
        if (Pending == null) throw LedgerError.Malformed();
        Receipts.RequireMatch(result, Pending, originalBook, originalBody);
        floor = Math.Max(floor, result.Revision);
        ClearPending();
        return result;
    }

    // A durable pending marker contains no draft, prices, file data or business text.
    // Save the marker before crossing the network boundary when secure storage is on.
    public async Task<Saved> Submit(int revision, Prepared prepared, CancellationToken ct)
    {
        Begin();
        try
        {
            if (Pending != null) throw new LedgerError("上一笔结果待确认，请先核对。", 0, true);
            if (!Book.CanWrite) throw new LedgerError("当前只能查账，请检查权限或升级账本服务。");
            var reviewed = prepared.Reviewed ?? Book;
            if (Stale || revision != reviewed.Revision || revision > Book.Revision ||
                reviewed.Role != Book.Role || reviewed.Username != Book.Username || reviewed.Paired != Book.Paired ||
                reviewed.ObjectWrites != Book.ObjectWrites || (!prepared.Scoped && revision != Book.Revision))
                throw new LedgerError("相关记录有变化，请先核对。", 409);
            if (prepared.Mode != null && reviewed.PostingMode != Book.PostingMode)
                throw new LedgerError("记账方式已调整，请返回重新核对。", 409);
            var op = new Marker(RandomNumberGenerator.GetHexString(32, true), revision);
            var input = JsonSerializer.SerializeToNode(prepared.Command, LedgerClient.Json)!.AsObject();
            if (prepared.Scoped) input["scope"] = JsonSerializer.SerializeToNode(prepared.Scope(input), LedgerClient.Json);
            else input["revision"] = revision;
            input["operationId"] = op.Id;
            var bytes = LedgerClient.Encode(input);
            if (bytes.Length > 32 * 1024 * 1024) throw new LedgerError("图片总量过大，请分次补图。", 413);
            ct.ThrowIfCancellationRequested();
            if (!Persist(op)) throw new LedgerError("无法安全记录核对标识，本次还没提交。请检查磁盘空间。");
            Pending = op;
            originalBook = reviewed;
            originalBody = bytes;
            try { return Confirmed(await Client.Save(bytes, ct)); }
            catch (LedgerError error) when (!error.Uncertain && error.Status is 400 or 401 or 403 or 409 or 413 or 422 or 429)
            {
                if (!disposed) ClearPending();
                throw;
            }
            catch (LedgerError)
            {
                // A failed response does not establish whether the write committed.
                return await CheckCore(ct) ?? throw new LedgerError("本次已停止，不会再保存。");
            }
        }
        finally { Volatile.Write(ref writing, 0); }
    }

    async Task<Saved?> CheckCore(CancellationToken ct)
    {
        var marker = Pending ?? throw new LedgerError("没有待核对的记录。");
        try { return Confirmed(await Client.Lookup(marker.Id, ct)); }
        catch (LedgerError e) when (e.Status == 409) { ClearPending(); return null; }
        catch (LedgerError e) when (e.Status is not (401 or 403 or 410))
        {
            throw new LedgerError("结果待确认。请先核对，暂时不要再记这笔。", e.Status, true);
        }
    }

    public async Task<Saved?> Check(CancellationToken ct, bool stop = false)
    {
        Begin();
        try
        {
            if (!stop) return await CheckCore(ct);
            var op = Pending ?? throw new LedgerError("没有待核对的记录。");
            var result = await Client.Resolve(op.Id, op.Revision, ct);
            if (result != null) return Confirmed(result);
            ClearPending();
            return null;
        }
        finally { Volatile.Write(ref writing, 0); }
    }

    public async Task<Saved> Retry(CancellationToken ct)
    {
        Begin();
        try
        {
            if (!RetryAvailable) throw new LedgerError("请先核对旧单，不要重新填写。");
            try { return await CheckCore(ct) ?? throw new LedgerError("本次已停止，不会再保存。"); }
            catch (LedgerError e) when (e.Status == 404)
            {
                return Confirmed(await Client.Save(originalBody!, ct));
            }
        }
        finally { Volatile.Write(ref writing, 0); }
    }

    public bool Forget() => vault.Write(null);
    public void Dispose()
    {
        disposed = true;
        originalBook = null;
        if (originalBody != null) CryptographicOperations.ZeroMemory(originalBody);
        originalBody = null;
        Client.Dispose();
    }
}
