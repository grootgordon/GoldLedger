using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using GoldLedger.Core;

static void Require(bool value, string scenario)
{
    if (!value) throw new Exception("核对未通过 · " + scenario);
}
static void Invalid(Action command)
{
    try { command(); }
    catch (LedgerError) { return; }
    throw new Exception("错误输入未拦截");
}
static async Task Failed(Func<Task> command, int? status = null)
{
    try { await command(); }
    catch (LedgerError e) when (status == null || e.Status == status) { return; }
    throw new Exception("未拒绝不可执行的操作");
}
var ct = CancellationToken.None;
var day = new DateTime(2026, 1, 2, 12, 15, 0);
var purchase = new EntryInput(0,1,null,1,"10.125","736.1250","",false,day,"模拟采购","旧料");
var sale = new EntryInput(5,1,null,0,"1.005","799","",false,day,"");
var transfer = new EntryInput(1,null,1,0,"3.005","","",false,day,"");
var use = new EntryInput(6,null,null,0,"0.100","","",false,day,"店内自用");
var directory = new DirectoryData(["本店库存","合成甲"],[new Profile("本店",true),new Profile("公司",true)],
    [[],[]],[],[]);
var book = new Book(2,0,0,"示例",[2000,0],[2000,0],directory,[],true,"owner",false,0,0,0,0);
book.Validate();
var requestPreview=new WorkItem(1,"模拟经办","approval","pending",false,"2026-01-02 10:00",
    "payment",5,["本店库存","本店库存","合成甲"],"2026-01-02 09:00",400,false,
    Reference:"测试原单",Total:5000,Amount:4000,AfterDue:1000);
requestPreview.Validate(true);
Require(requestPreview.CanApprove && requestPreview.Direction=="向 合成甲 收款，克重不变" &&
    requestPreview.Summary(true).Contains("原单号 测试原单") &&
    requestPreview.Summary(true).Contains("通过后待收 "+Ledger.Money(1000)),"收款核对通过后余款");
var stoppedPreview=requestPreview with {AfterDue=null,Blocked="remaining",Remaining=200};
stoppedPreview.Validate(false);
Require(!stoppedPreview.CanApprove && stoppedPreview.Effect!.Contains(Ledger.Money(200)),"余款不足阻止通过");
var debtPreview=requestPreview with {Action="create",Reference=null,Amount=null,AfterDue=null,AfterDebit=-200};
debtPreview.Validate(true);
Require(debtPreview.CanApprove && debtPreview.Warning && debtPreview.Effect!.Contains("我方欠料"),"明确欠料");
Invalid(()=>(requestPreview with {AfterDue=-1}).Validate(true));
Invalid(()=>(requestPreview with {AfterDue=1001}).Validate(true));
Invalid(()=>(requestPreview with {Blocked="weight"}).Validate(true));
Invalid(()=>(debtPreview with {AfterDebit=long.MinValue}).Validate(true));
Invalid(()=>(stoppedPreview with {Remaining=null}).Validate(false));
(book with {Role="legacy"}).Validate();
foreach (var grant in new[]{"editor","viewer"}) (book with {Role=grant,Paired=true}).Validate();
foreach (var bad in new[]{ book with {Paired=null}, book with {Role=null}, book with {Role="other"},
    book with {Role="owner",Paired=true}, book with {Role="legacy",Paired=true} }) {
    Invalid(bad.Validate);
    Require(!bad.CanManage && !bad.CanWrite && !bad.CanInvite,"无效授权禁止操作");
}
Require(Ledger.Weight(".001") == 1 && Ledger.Weight("１０.１２５") == 10125,"毫克");
Require(Ledger.Calculate(10125,736.1250m) == 745327 && Ledger.Calculate(1005,799) == 80300,"半分进一分");
Require(Ledger.Calculate(99_999_999_000, 0.0001m) == 1_000_000,"大数");
Require(Ledger.Opening("-0.001") == -1 && Ledger.Amount("0.01") == 1,"最小单位");
foreach (var s in new[]{"0","","00.0001","234,567","-1","5e3","0x01","1.0.1","100000000"})
    Invalid(() => Ledger.Weight(s));
Invalid(() => Ledger.UnitPrice("1.12345"));
Invalid(() => Ledger.Calculate(99_999_999_000,999999));
Invalid(() => Ledger.PrepareEntry(book,transfer with { Source=0 }));
Invalid(() => Ledger.PrepareEntry(book,purchase with { Direct=true }));
Invalid(() => Ledger.PrepareEntry(book,sale with { Direct=true }));
var direct=Ledger.PrepareEntry(book,purchase with { Direct=true,Card=0 });
Require(direct.Heading=="核对这笔直送采购" && direct.Summary.Any(s=>s.Contains("不另记转存")),"直送采购");
Invalid(() => Ledger.PrepareEntry(book,use with { Note=" " }));
Invalid(() => Ledger.PrepareEntry(book,sale with { Price="" }));
Invalid(() => Ledger.PrepareEntry(book with { Role="viewer" },purchase));
Invalid(() => Ledger.PrepareEntry(book,purchase with { Date=Ledger.Now.AddDays(1) }));
Invalid(() => Ledger.AddCard(book,"合成甲","公司",true,""));
Invalid(() => Ledger.SetOpening(book with { Entries=1 },0,"1"));
Invalid(() => Ledger.SetOpening(book,0,""));
Invalid(() => Ledger.SetOpening(book with { Opening=[3000,0] },0,"1",book));
Invalid(() => Ledger.EditCard(book,book with {Directory=directory with {Archived=[1]}},1,"模拟乙",false,true));
Invalid(() => Ledger.EditCard(book,book with {Directory=directory with {Profiles=[directory.Profiles[0],new Profile("个人",true)]}},1,"模拟乙",false,true));
Require(Ledger.EditCard(book,book with { Revision=3 },1,"模拟乙",false,true).Kind==ChangeKind.Directory,"无关版本允许重新核对");
Require(Ledger.PrepareEntry(book,sale with { Weight="3",Manual=true,Amount="8.01" })
    .Summary.Any(s=>s.Contains("我方欠料")),"负结存");
foreach (var value in new[]{"http://example.org","https://example.org/a","a@b","https://a.b#1",
    "example.org?q=1","https://example.org:0","https://a..org","https://a.b//",""})
    Invalid(() => LedgerClient.Address(value));
Require(LedgerClient.Address(" ledger.example.org:444 ") == "https://ledger.example.org:444","地址规范");
Require(LedgerClient.Code("01234 56789")=="0123456789","加入码的前导零");
Invalid(() => LedgerClient.Code("12345"));
for(int kind=0;kind<7;kind++)
{
    var cmd=kind switch { 0=>purchase,1=>transfer,5=>sale,_=>use with {Kind=kind} };
    Require(Ledger.PrepareEntry(book,cmd).Summary.Length>=3,"七类记账");
}
var like = new Entry("S-01",0,5,0,0,Ledger.Day(day),1005,"",799,80300,
    [new Payment(1800,"经办甲",Ledger.Day(day)+" 10:05",[],"","现金")],[],[],1);
var recent = book with { Entries=2, Rows=[like,like with { Id="S-02",I=1 }] };
Require(Ledger.PrepareEntry(recent,sale with { Note="单据备注" }).Similar?.Contains("S-02")==true,"提示最新相似单号");
foreach (var change in new[]{like with {Voided="已作废"}, like with {Buyer=2}, like with {W=1004},
    like with {Total=80301}, like with {D="2025-10-10"}, like with {A=1}, like with {B=1}})
    Require(Ledger.PrepareEntry(book with {Entries=1,Rows=[change]},sale).Similar==null,"排除不同单或作废单");
Require(Ledger.Payment(recent,like,"18.00",day,"微信").Similar?.Contains("同额收款")==true,"同一原单同日同额");
Require(Ledger.Payment(recent,like,"18.00",day.AddDays(1),"现金").Similar==null,"次日");
Require(Ledger.Payment(recent,like,"18.01",day,"现金").Similar==null,"相差一分");
Console.WriteLine("金额、日期、权限、输入、七类记账和相似单提醒通过");

var sample = new Prepared(new {action="opening",opening=new[]{2000,0}},"核对",[]);
foreach (var remember in new[]{true,false})
{
    var broken = new MemoryVault { Fail = true };
    var storageFault = new FakeHandler(book);
    using var blockedClient = new LedgerClient(new Uri("https://example.org"),storageFault);
    blockedClient.Install(new string('f',64));
    using var login = await LedgerSession.Open(blockedClient,broken,remember,ct);
    Require(login.Temporary==!remember && login.VaultWarning,"区分本次登录和存储故障");
    await Failed(()=>login.Submit(2,sample,ct));
    Require(storageFault.Posts==0 && login.Pending==null && broken.Saved==null,"登录时保护失败不能放弃提交前核对");
    broken.Fail=false;
    var retry=login.Submit(2,sample,ct);
    await storageFault.Started.Task.WaitAsync(TimeSpan.FromSeconds(5));
    Require(!login.VaultWarning && (remember ? broken.Saved?.Pending!=null : broken.Saved==null),"恢复后按原选择存储");
    storageFault.Resume.SetResult();
    await Failed(()=>retry,404);
    Require(login.Pending!=null && storageFault.Posts==1,"只提交一次");
}
{
    var current=book with {Role="editor",Paired=true,PostingMode="approval",WorkOpen=true,ObjectWrites=true};
    var accessChange=new FakeHandler(current);
    using var api=new LedgerClient(new Uri("https://example.org"),accessChange);
    api.Install(System.Security.Cryptography.RandomNumberGenerator.GetHexString(64,true));
    using var verified=await LedgerSession.Open(api,new MemoryVault(),false,ct);
    accessChange.Book=current with {Receipts=false};
    Require(await verified.Refresh(ct) && !verified.Book.CanWrite,"缺少回执时暂停写入");
    await Failed(()=>verified.Submit(2,sample,ct));
    accessChange.Book=current with {Role="viewer"};
    await Failed(()=>verified.Refresh(ct),401);
    await Failed(()=>verified.Synchronize(ct,()=>true,true),401);
    Require(accessChange.Posts==0,"旧模式不能掩盖身份变化");
}
var state = new MemoryVault();
var handler = new FakeHandler(book);
using (var api = new LedgerClient(new Uri("https://example.org"), handler))
{
    api.Install(new string('a',64));
    using var session = await LedgerSession.Open(api,state,true,ct);
    state.Fail = true;
    await Failed(()=>session.Submit(2,sample,ct));
    Require(handler.Posts == 0 && session.Pending == null,"无法保护标识时不提交");
    state.Fail = false;
    var pending = session.Submit(2,sample,ct);
    await handler.Started.Task;
    await Failed(()=>session.Submit(2,sample,ct));
    handler.Resume.SetResult();
    await Failed(()=>pending,404);
    Require(handler.Posts==1 && session.Pending!=null && state.Saved?.Pending!=null,"丢响应与防双击");
    var marker=session.Pending;
    foreach(int status in new[]{400,403,409,413,422,429})
    {
        handler.Denied=status;
        await Failed(()=>session.Retry(ct),status);
        Require(session.Pending==marker && state.Saved?.Pending==marker,"手动重试被拒仍保留原标识");
    }
    handler.Malformed=true;
    await Failed(()=>session.Check(ct));
    Require(session.Pending==marker && state.Saved?.Pending==marker,"回执字段不完整时不解锁");
    handler.Malformed=false;
    handler.Book = book with { Revision=3 };
    try
    {
        await session.Refresh(ct,()=>false);
        throw new Exception("不应接受迟到的快照");
    }
    catch(OperationCanceledException){}
    Require(session.Book.Revision==2,"旧画面发起的读取不得改变新状态");
    Require(await session.Synchronize(ct,()=>true,false),"旧服务只返回版本，自动补取首页");
    Require(!await session.Synchronize(ct,()=>true,false),"相同版本保持页面");
    Require(session.Pending != null,"其他人推进版本不会清除待核对");
}
var delayedRestore = new FakeHandler(book) { HoldSummary=true };
using (var api = new LedgerClient(new Uri("https://example.org"), delayedRestore))
using (var cancel = new CancellationTokenSource())
{
    var savedMarker=state.Saved;
    var restoring=LedgerSession.Restore(api,state,savedMarker!,cancel.Token);
    await delayedRestore.Started.Task.WaitAsync(TimeSpan.FromSeconds(5));
    cancel.Cancel();
    delayedRestore.Resume.SetResult();
    try
    {
        using var unexpected=await restoring;
        throw new Exception("不应接纳已经取消的恢复结果");
    }
    catch (OperationCanceledException) {}
    Require(savedMarker?.Pending!=null && state.Saved==savedMarker && delayedRestore.Posts==0,
        "取消恢复仍可核对上笔结果");
}
var reconnected = new FakeHandler(book with { Revision=3 });
using (var api = new LedgerClient(new Uri("https://example.org"), reconnected))
{
    using var session = await LedgerSession.Restore(api,state,state.Saved!,ct);
    await Failed(()=>session.Check(ct),404);
    Require(!session.RetryAvailable && reconnected.Posts==0,"重启不重发");
    reconnected.Committed = true;
    var result = await session.Check(ct,true);
    Require(result?.Revision==3 && session.Pending==null && state.Saved?.Pending==null,"已提交回执");
}
Console.WriteLine("核对标识、迟到响应和会话恢复通过");

if (args.Contains("--cross-native"))
{
    using var shared=JsonDocument.Parse(await Console.In.ReadToEndAsync());
    var localUrl=new Uri(shared.RootElement.GetProperty("origin").GetString()!);
    Require(localUrl.Scheme=="http" && localUrl.Host=="127.0.0.1", "隔离回环服务");
    using var until=new CancellationTokenSource(TimeSpan.FromSeconds(120));
    var limit=until.Token;
    using var peer=new LedgerClient(localUrl,new HttpClientHandler{ AllowAutoRedirect=false,UseCookies=false });
    await peer.Join(shared.RootElement.GetProperty("code").GetString()!,limit);
    using var desk=await LedgerSession.Open(peer,new MemoryVault(),false,limit);
    Require(desk.Book.Paired==true && desk.Book.Role=="editor" && !desk.Book.CanManage,"使用独立加入码");
    while(desk.Book.Revision<3)
    {
        await Task.Delay(350,limit);
        await desk.Synchronize(limit,()=>true,false);
    }
    Require(desk.Book.Revision==3 && desk.Book.Entries==1 && desk.Book.Net==12125 &&
        desk.Book.Rows[0].Total==745327,"手机采购");
    var record=Ledger.Payment(desk.Book,desk.Book.Rows[0],"5000.01",Ledger.Now,"现金");
    var paid=await desk.Submit(3,record,limit);
    await desk.AfterSave(paid,limit);
    Require(paid.Revision==4 && desk.Book.DueOut==245326,"付款后核账");
    var stale=Ledger.PrepareEntry(desk.Book,transfer with {Date=Ledger.Now});
    while((await peer.Changes(4,limit)).Revision<5) await Task.Delay(350,limit);
    // Keep the previous local page so the stale request reaches the service.
    await Failed(()=>desk.Submit(4,stale,limit),409);
    Require(desk.Pending==null,"过期操作已拒绝");
    while(desk.Book.Revision<7)
    {
        await Task.Delay(350,limit);
        await desk.Synchronize(limit,()=>true,false);
    }
    Require(desk.Book.Revision==7 && desk.Book.Entries==3 && desk.Book.Net==11120 &&
        desk.Book.Balances.SequenceEqual(new long[]{4000,7120}) &&
        desk.Book.DueIn==30300 && desk.Book.DueOut==245326,"跨端核对");
    while (desk.Book.PostingMode!="approval")
    {
        await Task.Delay(350,limit);
        await desk.Synchronize(limit,()=>true,false);
    }
    Require(desk.Book.Revision==7 && desk.Book.WorkOpen==true,"同一账面收到新记账方式");
    var extra=Ledger.Payment(desk.Book,desk.Book.Rows[0],"53.26",Ledger.Now,"现金");
    var request=await desk.Submit(7,extra,limit);
    Require(request.Revision==7 && request.Row==null && request.Ticket?.State=="pending" &&
        request.Balances.Length==0 && desk.Pending==null,"付款待审不记账");
    await desk.AfterSave(request,limit);
    var queue = (await peer.Worklist(limit)).Items.Single();
    Require(queue.AfterDue==240000 && queue.AfterDebit==null && queue.Reference==desk.Book.Rows[0].Id &&
        queue.Direction.Contains("克重不变") && queue.Effect!.Contains(Ledger.Money(240000)),"可核对待审核付款");
    while (desk.Book.Revision<9)
    {
        await Task.Delay(350,limit);
        await desk.Synchronize(limit,()=>true,false);
        if (desk.Book.Revision==8) Require(desk.Book.DueOut==245326,"未批准不能冲减应付");
    }
    var resolved=await peer.Lookup(request.OperationId!,limit);
    Require(resolved.Revision==9 && resolved.Row?.Pays.Length==2 &&
        resolved.Ticket?.Number==request.Ticket!.Number && resolved.Ticket?.State=="approved",
        "另一个设备批准后核对原付款回执");
    var past=(await peer.Worklist(limit,true)).Items.Single();
    Require(past.State=="approved" && past.Amount==5326 && past.Number==request.Ticket!.Number &&
        desk.Book.DueIn==30000 && desk.Book.DueOut==240000 && desk.Book.Net==11120 &&
        desk.Book.Entries==3,"只看到自己的申请且账面一致");
    Console.WriteLine("Windows core cross-native passed");
    return;
}
if (!args.Contains("--postgres")) return;
using var context = JsonDocument.Parse(await Console.In.ReadToEndAsync());
var data = context.RootElement;
var origin = new Uri(data.GetProperty("origin").GetString()!);
Require(origin.Scheme=="http"&&origin.Host=="127.0.0.1","隔离回环测试服务");
var username = data.GetProperty("username").GetString()!;
var password = data.GetProperty("password").GetString()!;
LedgerClient Local() => new(origin,new HttpClientHandler{ AllowAutoRedirect=false,UseCookies=false });
using var ownerApi = Local();
await ownerApi.Login(username,password,ct);
using var a = await LedgerSession.Open(ownerApi,new MemoryVault(),true,ct);
var ticket = await ownerApi.Invite("模拟入账","editor",false,ct);
using var writer = Local();
await writer.Join(ticket.Code,ct);
using var b = await LedgerSession.Open(writer,new MemoryVault(),false,ct);
using var reader = Local();
await reader.Join((await ownerApi.Invite("模拟查账","viewer",false,ct)).Code,ct);
using var c = await LedgerSession.Open(reader,new MemoryVault(),false,ct);
Require(a.Book.CanManage&&b.Book.CanWrite&&!b.Book.CanManage&&!c.Book.CanWrite,"权限");
async Task<Saved> Save(LedgerSession s, Prepared input)
{
    var result=await s.Submit(s.Book.Revision,input,ct);
    Require(result.Summary?.Revision==result.Revision && result.Summary.Balances.SequenceEqual(result.Balances),
        "新回执带回同版结存");
    await s.AfterSave(result,ct);
    Require(ReferenceEquals(s.Book,result.Summary),"同版附页不再重复请求");
    return result;
}
await Save(a,Ledger.AddCard(a.Book,"本店库存","本店",true,"2.000"));
await Save(a,Ledger.AddCard(a.Book,"模拟甲","公司",true,""));
var changedHead=await writer.Changes(b.Book.Revision,ct);
Require(changedHead.Page?.Revision==a.Book.Revision,"条件读直接获得最新摘要");
Require(await b.Synchronize(ct,()=>true,false),"同步初始档案");
Require((await writer.Changes(b.Book.Revision,ct)).Page==null,"未变化时只返回版本");
await b.AfterSave(new Saved(b.Book.Revision,[1],Summary:b.Book with {Username="虚构身份"}),ct);
Require(b.Book.Username=="模拟入账","异常附页独立重新读取");
var buy=(await Save(a,Ledger.PrepareEntry(a.Book,purchase))).Row!;
Require(buy.Total==745327,"采购金额");
Invalid(()=>Ledger.Payment(a.Book,buy,"12",day,"现金",agent:" "));
Invalid(()=>Ledger.Payment(a.Book,buy,"12",day,"现金",agent:new string('甲',21)));
Require(b.Book.ObjectWrites,"业务条件协商");
var independentlyPrepared=Ledger.PrepareEntry(b.Book,use with {Kind=2,Weight="0.001",Note=""});
await Failed(()=>b.Submit(b.Book.Revision,Ledger.PrepareEntry(b.Book,transfer),ct),409);
await b.Refresh(ct);
await Save(b,Ledger.Payment(b.Book,buy,"5000.01",day,"现金"));
await a.Refresh(ct);
await Save(a,Ledger.PrepareEntry(a.Book,transfer));
await b.Refresh(ct);
var sold=(await Save(b,Ledger.PrepareEntry(b.Book,sale))).Row!;
await a.Refresh(ct);
var settled=(await Save(a,Ledger.Payment(a.Book,sold,"500",day,"现金"))).Row!;
Invalid(()=>Ledger.Payment(a.Book,settled,"303.01",day,"现金"));
await b.Refresh(ct);
var used=(await Save(b,Ledger.PrepareEntry(b.Book,use))).Row!;
var png = Convert.FromBase64String(data.GetProperty("png").GetString()!);
var attached=(await Save(b,Images.Attach(b.Book,used,-1,[png]))).Row!;
await a.Refresh(ct);
await Save(a,Ledger.Void(a.Book,attached,"模拟误记"));
Require((await ownerApi.Original(attached.Files[0],ct)).SequenceEqual(png),"作废后凭证回读");
await Failed(()=>reader.Original(attached.Files[0],ct),403);
for(int i=0;i<50;i++){
    var draft=use with { Kind=2+i%2, Weight="0.001",Note="" };
    await Save(a,Ledger.PrepareEntry(a.Book,draft));
}
await b.Refresh(ct);
await c.Refresh(ct);
foreach(var bookState in new[]{a.Book,b.Book,c.Book})
{
    Require(bookState.Entries==54 && bookState.Rows.Length==50 && bookState.Net==11120,"跨端全账");
    Require(bookState.DueIn==30300 && bookState.DueOut==245326,"全账欠款");
}
var page=await ownerApi.Search(a.Book,new SearchFilter("模拟甲",Status:"dueOut"),null,ct);
Require(page.Rows.Single().Id==buy.Id,"历史搜索");
var older=await writer.Search(b.Book,new SearchFilter(),50,ct);
Require(older.Rows[0].Id==buy.Id && older.Before==0,"稳定分页");
Require((await writer.FetchEntry(b.Book,used.I,ct)).IsVoid,"作废单据");
var report=await reader.Report(c.Book.Revision,Ledger.Day(day),Ledger.Day(day),ct);
Require(report.ClosingMg==11120 && report.Paid==500001 && report.Received==50000 && report.Voided==1,"汇总");
var export=await ownerApi.Export(a.Book,Ledger.Day(day),Ledger.Day(day),null,ct);
Require(Encoding.UTF8.GetString(export).Contains(buy.Id),"安全导出");
var delivered=(await Save(b,Ledger.PrepareEntry(b.Book,purchase with { Card=0, Direct=true }))).Row!;
Require(delivered.Direct && delivered.Type=="直送采购" && b.Book.Net==21245,"直送采购只增加收料卡");
var bank=(await Save(b,Ledger.Payment(b.Book,delivered,"100",day,"银行转账","模拟付款账户","模拟收款账户","经办甲"))).Row!;
Require(bank.Pays.Single().From==null && bank.Pays[0].To==null && bank.Pays[0].By=="经办甲","转账说明与经办身份");
var file=Images.Attach(b.Book,bank,0,[png]);
Require(file.Summary.Any(s=>s.Contains("100.00 元") && s.Contains("12:15")),"补图显示收付金额和时间");
var linked=(await Save(b,file)).Row!;
Require(linked.Pays[0].Files.Length==1 && linked.Pays[0].From==null,"受限身份补付款凭证");
await a.Refresh(ct);
await c.Refresh(ct);
var owned=await ownerApi.FetchEntry(a.Book,delivered.I,ct);
Require(owned.Pays[0].From=="模拟付款账户" && owned.Pays[0].To=="模拟收款账户","管理者保留原始转账说明");
Require((await reader.FetchEntry(c.Book,delivered.I,ct)).Pays[0].From==null,"只读不含账户说明");
var independent=await b.Submit(independentlyPrepared.Reviewed!.Revision,independentlyPrepared,ct);
Require(independent.Before?.Revision==63 && independent.Revision==64 && independent.Row?.I==55 &&
    independent.Balances.Sum()==21246 && independent.OperationId!=null,"跨多次记账独立提交并回读");
await b.AfterSave(independent,ct);
async Task SetMode(string mode)
{
    var member = (await ownerApi.Worklist(ct)).Members.Single(m => m.Username == b.Book.Username);
    var adjustment = WorkAction.Policy(member,mode);
    await ownerApi.Decide(adjustment,ct);
    await ownerApi.Decide(adjustment,ct);
    int revision = b.Book.Revision;
    Require(await b.Synchronize(ct,()=>true,false) && b.Book.PostingMode == mode &&
        b.Book.Revision == revision,"同步方式变化，无需另记账");
}
Prepared NewOrder() => Ledger.PrepareEntry(b.Book,use with {Kind=2,Weight="0.003",Note=""});
await SetMode("approval");
var waiting = await b.Submit(b.Book.Revision,NewOrder(),ct);
Require(waiting.Ticket?.State=="pending" && waiting.Row==null && waiting.Revision==64 &&
    waiting.Balances.Length==0 && b.Pending==null,"已送审、未入账");
await b.AfterSave(waiting,ct);
await a.Refresh(ct);
Require(a.Book.WorkOpen==true && a.Book.Net==21246 && b.Book.Entries==56,"待审不影响结存");
var open = (await ownerApi.Worklist(ct)).Items.Single();
Require(open.Number==waiting.Ticket!.Number && open.W==3 && open.State=="pending","管理人核对申请");
var approval = new WorkAction("approve", open.Number);
await ownerApi.Decide(approval,ct);
await ownerApi.Decide(approval,ct);
var replay = await writer.Lookup(waiting.OperationId!,ct);
Require(replay.Ticket?.State=="approved" && replay.Revision==65 && replay.Row?.W==3,"重复批准只入账一次");
await b.Refresh(ct);
foreach (var verb in new[]{"reject","withdraw"})
{
    var sent = await b.Submit(b.Book.Revision,NewOrder(),ct);
    string? note = verb=="reject" ? "请核对重量" : null;
    await (verb=="reject"?ownerApi:writer).Decide(new WorkAction(verb,sent.Ticket!.Number,note),ct);
    var latest = (await writer.Worklist(ct,true)).Items.First();
    Require(latest.State==(verb=="reject"?"rejected":"withdrawn") && latest.Reason==note &&
        latest.Number==sent.Ticket.Number,"撤回和驳回保留原因");
}
await SetMode("review");
var effective = await Save(b,NewOrder());
Require(effective.Ticket?.State=="reviewing" && b.Book.Net==21252,"事后复核先入账");
await ownerApi.Decide(new WorkAction("review",effective.Ticket!.Number),ct);
await a.Refresh(ct);
Require((await writer.Worklist(ct,true)).Items.First().State=="reviewed" &&
    a.Book.Net==b.Book.Net && a.Book.Revision==66 && a.Book.Entries==58,"复核无重复入账");
await SetMode("direct");
var roster=await ownerApi.Devices(ct);
Require(roster.Length==3 && roster.All(d=>d.DeviceName=="Windows"),"已登录设备");
await ownerApi.Revoke(roster.Single(d=>d.Role=="editor").Id,ct);
await Failed(()=>b.Refresh(ct),401);
await ownerApi.Password(password,Guid.NewGuid().ToString("N"),ct);
await Failed(()=>a.Refresh(ct),401);
await reader.Logout(ct);
Console.WriteLine("真实服务与 Windows 网络代码联调通过，58 张单、66 次变动");

sealed class MemoryVault : IVault
{
    public Access? Saved { get; private set; }
    public bool Fail { get; set; }
    public Access? Read() => Saved;
    public bool Write(Access? access)
    {
        if (Fail) return false;
        Saved = access;
        return true;
    }
}

sealed class FakeHandler(Book book) : HttpMessageHandler
{
    public Book Book { get; set; } = book;
    public bool Committed { get; set; }
    public int Denied { get; set; }
    public bool Malformed { get; set; }
    public bool HoldSummary { get; init; }
    public int Posts { get; private set; }
    public TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    public TaskCompletionSource Resume { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
    {
        var path=request.RequestUri!.AbsolutePath;
        HttpResponseMessage Ok(object value)=>new(HttpStatusCode.OK){
            Content=JsonContent.Create(value,options:LedgerClient.Json)
        };
        if (path=="/api/ledger/summary")
        {
            if (HoldSummary)
            {
                Started.SetResult();
                await Resume.Task.WaitAsync(TimeSpan.FromSeconds(5));
            }
            return Ok(Book);
        }
        if (path=="/api/revision") return Ok(new { revision=Book.Revision });
        if (path=="/api/ledger")
        {
            Posts++;
            if (Denied>0) return new HttpResponseMessage((HttpStatusCode)Denied);
            Started.SetResult();
            await Resume.Task.WaitAsync(ct);
            throw new HttpRequestException();
        }
        var saved=new Saved(3,Book.Balances,null,Book.Directory,Book.Opening);
        if (Malformed) return Ok(saved with { Balances=[] });
        if (path.EndsWith("/resolve")) return Ok(new {state="confirmed",result=saved});
        if (path.StartsWith("/api/operations/"))
            return Committed?Ok(saved):new HttpResponseMessage(HttpStatusCode.NotFound);
        throw new Exception("意外请求");
    }
}
