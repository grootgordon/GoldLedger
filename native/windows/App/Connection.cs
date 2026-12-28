using System.Windows;
using System.Reflection;
using System.Windows.Controls;
using System.Windows.Threading;
using GoldLedger.Core;
using static GoldLedger.Desktop.UI;

namespace GoldLedger.Desktop;

public partial class Shell
{
    private bool mayStop;
    private bool expiredReceipt;

    private void LoginPage(string last = "", Access? stored = null, bool unreadable = false)
    {
        string addressText=stored?.Origin ?? last;
        if(addressText.Length==0)
        {
            var preset=typeof(Shell).Assembly.GetCustomAttributes<AssemblyMetadataAttribute>()
                .FirstOrDefault(a=>a.Key=="GoldLedgerOrigin")?.Value;
            if(!string.IsNullOrEmpty(preset))
            {
                try { addressText=LedgerClient.Address(preset); }
                catch(LedgerError){ addressText=""; }
            }
        }
        var address = Input("账本地址",addressText,260);
        var username = Input("用户名","",48);
        var secret = Secret("密码");
        var code = Secret("加入码",14);
        var tabs = new TabControl { Margin=new Thickness(0,6,0,10) };
        tabs.SetResourceReference(Control.FontSizeProperty,"Body");
        var join = new TabItem { Header="用加入码", Padding=new Thickness(12,10,12,10),
            Content=Stack(Field("10 位加入码",code,"请管理账本的人在“我的”里添加设备。加入码只能用一次，5 分钟内有效。")) };
        var password = new TabItem { Header="用账号密码", Padding=new Thickness(12,10,12,10),
            Content=Stack(Field("用户名",username),Field("密码",secret)) };
        tabs.Items.Add(join);
        tabs.Items.Add(password);
        tabs.SelectedItem=stored==null && last=="" ? join : password;
        var remember = Check("这是个人设备，保持登录（最长 30 天）",stored!=null);
        Screen? page=null;
        var connect = Button("加入账本",()=>Connect(null),Tone.Primary);
        connect.IsDefault = true;
        var label = (TextBlock)connect.Content;
        void UpdateButton()
        {
            label.Text=tabs.SelectedItem==join?"加入账本":"登录";
            UI.Name(connect,label.Text);
        }
        tabs.SelectionChanged += (_,_)=>
        {
            if(tabs.SelectedItem==join)secret.Clear();
            else code.Clear();
            UpdateButton();
        };
        address.TextChanged+=(_,_)=>{
            using var oldCode=code.SecurePassword;
            using var oldPassword=secret.SecurePassword;
            if(oldCode.Length==0 && oldPassword.Length==0)return;
            secret.Clear();
            code.Clear();
            Tell("账本地址已改变。请核对新地址，重新填写加入码或密码。",true);
        };
        UpdateButton();
        var restore = stored == null ? null : Button("重试上次登录",()=>Connect(stored));
        var mark = new Image { Source=Icon, Width=60, Height=60, HorizontalAlignment=HorizontalAlignment.Left };
        var form = Stack(mark,Text("打开同一本账","TitleSize","Ink",true),
            Hint("请核对账本地址。登录不会上传或替换本机账本。"),
            Field("账本地址",address,"直接填域名即可，例如 ledger.example.org"),tabs,
            remember,Hint("共用电脑请勿勾选，用完后请退出登录。"),Actions(connect,restore));
        var column=Panel(form);
        column.MaxWidth=630;
        page = new Screen("黄金账户 · 联网版",0,column) { Clean=()=>{ secret.Clear(); code.Clear(); } };
        Display(page);

        void Connect(Access? prior)
        {
            if (busy || session!=null) return;
            var byCode=tabs.SelectedItem==join;
            if (unreadable && !Confirm(this,"本机核对记录无法读取",
                "登录后可能覆盖上次的核对标识。请先从其他设备核对原单。","已核对，继续登录","先不登录")) return;
            if (prior==null && stored?.Pending!=null && !Confirm(this,"还有一笔未核对",
                "换账号会移除上次的核对标识，请先重试上次登录核对。","仍要换账号","继续核对")) return;
            var number=++attempt;
            Run(prior!=null?"正在恢复登录…":byCode?"正在加入账本…":"正在登录…",async ct=>
            {
                LedgerClient? api = null;
                bool active=false;
                try
                {
                    api=client(prior?.Origin ?? address.Text);
                    LedgerSession opened;
                    if (prior!=null) opened=await LedgerSession.Restore(api,vault,prior,ct);
                    else
                    {
                        if (byCode) await api.Join(code.Password,ct);
                        else await api.Login(username.Text,secret.Password,ct);
                        ct.ThrowIfCancellationRequested();
                        opened=await LedgerSession.Open(api,vault,remember.IsChecked==true,ct);
                    }
                    if (closed || number!=attempt || page!=current || ct.IsCancellationRequested)
                        throw new OperationCanceledException();
                    active=true;
                    session=opened;
                    generation++;
                    var epoch=generation;
                    api.Revoked+=()=>Dispatcher.InvokeAsync(()=>
                    {
                        if (epoch==generation && session==opened) Expired();
                    });
                    secret.Clear(); code.Clear();
                    checkedAt=Ledger.Now;
                    offline=mayStop=expiredReceipt=false;
                    failures=0;
                    Home();
                    if (!Book.Receipts || Book.Role==null)
                        Tell("暂时无法核对保存结果，现在只能查账。请联系管理员。",true);
                    else if (opened.VaultWarning)
                        Tell(opened.Temporary?"无法清除旧登录。请在其他设备核对并撤销旧登录。":
                            "未能保留登录。保存前会再检查本机安全存储，未通过不会提交。",true);
                    heartbeat.Start();
                    _ = Dispatcher.InvokeAsync(Pulse,DispatcherPriority.Background);
                }
                catch (LedgerError error) when (error.Status==401 && prior!=null)
                {
                    var cleared=vault.Write(null);
                    LoginPage(prior.Origin);
                    Tell("上次登录已失效，请重新登录。"+(prior.Pending!=null?"请先查旧单，核对上笔结果。":"")+
                        (cleared?"":"未能清除本机登录，请检查安全存储。"),true);
                }
                finally
                {
                    if (!active && api!=null)
                    {
                        if (prior==null && api.Authenticated)
                        {
                            using var timeout=new CancellationTokenSource(TimeSpan.FromSeconds(2));
                            try { await api.Logout(timeout.Token); }
                            catch (Exception e) when (e is LedgerError or OperationCanceledException) { }
                        }
                        api.Dispose();
                    }
                }
            });
        }
        if (stored != null) Connect(stored);
        else address.Focus();
    }

    private async void Pulse()
    {
        if (session==null || busy || checking || session.Busy || closed || WindowState==WindowState.Minimized) return;
        var s=session;
        var epoch=generation;
        var view=presentation;
        bool Valid()=>session==s && epoch==generation && !busy && !closed;
        bool InFront()=>Valid() && view==presentation && WindowState!=WindowState.Minimized;
        var started=System.Diagnostics.Stopwatch.StartNew();
        checking=true;
        heartbeat.Stop();
        try
        {
            if (s.Pending!=null && !expiredReceipt)
            {
                try
                {
                    var saved=await s.Check(closing.Token);
                    if (!Valid()) return;
                    if (saved!=null)
                    {
                        ShowReceipt(saved);
                    }
                    else Stopped();
                }
                catch (LedgerError error) when (error.Status is 404 or 410)
                {
                    if (!Valid()) return;
                    if (error.Status==410 || !mayStop) PendingNotice(error.Status,error.Message);
                }
            }
            if (!InFront()) return;
            bool changed=await s.Synchronize(closing.Token,InFront,covered || offline);
            if (!InFront()) return;
            if (changed) Changed();
            if (!InFront()) return;
            checkedAt=Ledger.Now;
            failures=0;
            offline=false;
            Reveal();
        }
        catch (LedgerError error) when (error.Status==401)
        {
            if (session==s) Expired();
        }
        catch (OperationCanceledException) { }
        catch (Exception)
        {
            if (InFront())
            {
                offline=true;
                failures=Math.Min(failures+1,5);
                if (covered) Cover(true);
            }
        }
        finally
        {
            checking=false;
            if (session==s && !closed)
            {
                HealthLine();
                double delay=failures==0?Math.Max(.45,1.05+Random.Shared.NextDouble()*.23-started.Elapsed.TotalSeconds)
                    :Math.Min(29,Math.Pow(2,failures))+Random.Shared.NextDouble();
                heartbeat.Interval=TimeSpan.FromSeconds(delay);
                heartbeat.Start();
                if (covered && view!=presentation && WindowState!=WindowState.Minimized)
                    _=Dispatcher.InvokeAsync(Pulse,DispatcherPriority.Background);
            }
        }
    }

    private void Changed()
    {
        if (current == null || session==null) return;
        UpdateMenus();
        if (Session.Pending!=null) { PendingNotice(); return; }
        if (current.Editing)
        {
            var draft=current;
            var previous=draft.Baseline;
            if (!Book.Receipts)
            {
                Tell("现在不能核对保存结果，已暂停记账。填写内容保留在这里。",true,Button("重新核对",RefreshNow));
                return;
            }
            if(previous==null) return;
            if (previous.PostingMode!=Book.PostingMode && Book.PostingMode is string mode)
            {
                Tell("记账方式调整为"+Posting.Label(mode)+"。"+Posting.Help(mode)+"请重新核对。",true);
                return;
            }
            if (previous.Revision==Book.Revision && previous.Receipts==Book.Receipts && previous.ObjectWrites==Book.ObjectWrites) return;
            if (draft.Scoped)
            {
                Tell("其他人刚记了账。这笔可以继续，结存以保存结果为准。");
                return;
            }
            if (!draft.Review) draft.Updated?.Invoke();
            Tell(draft.Review?"账本有更新。请返回修改，再核对最新结存。":"账本有更新，填写内容已保留。确认前请核对最新原单和结存。",
                true,Button("查看变化",()=>
                {
                    if (current!=draft || session==null)return;
                    void Back()=>Display(draft,true);
                    var view=Stack(Differences(previous,Book),Actions(Button("返回核对",Back,Tone.Primary)));
                    Display(new Screen("查看变化",draft.Tab,view,Back) { ParentDraft=draft.Dirty||draft.ParentDraft });
                }));
            return;
        }
        var last=current;
        var offset=Scroll.VerticalOffset;
        last.Updated?.Invoke();
        var refreshed=current;
        Dispatcher.InvokeAsync(()=>
        {
            if (current==refreshed) Scroll.ScrollToVerticalOffset(offset);
        },DispatcherPriority.Loaded);
    }

    private void RefreshNow()
    {
        if (busy || session==null) return;
        if (session.Pending!=null) { CheckResult(false); return; }
        var s=session;
        Run("正在核对账本…", async ct=>
        {
            var changed=await s.Refresh(ct);
            if (s!=session) return;
            offline=false;
            checkedAt=Ledger.Now;
            failures=0;
            if (changed || !s.Stale && !current!.Editing)
                _ = Dispatcher.InvokeAsync(Changed,DispatcherPriority.Background);
            if (!changed) Tell("已核对，当前是最新账本。");
        });
    }

    private void PendingNotice(int status=0,string? text=null)
    {
        if (session?.Pending==null) return;
        if (status==404) mayStop=true;
        if (status==410) expiredReceipt=true;
        var buttons=Actions(expiredReceipt?Button("核对原单",()=>Navigate(1),Tone.Primary):
            Button("核对结果",()=>CheckResult(false),Tone.Primary),
            expiredReceipt?Button("退出登录",Logout):null,
            mayStop && !expiredReceipt ? Button("核对并停止这次保存",()=>CheckResult(true)) : null,
            mayStop && !expiredReceipt && Session.RetryAvailable ? Button("按原内容重试",Retry) : null);
        Tell(expiredReceipt?"回执已过期，请查原单和操作记录，切勿重复记账。":
            "结果待确认。"+(text??"先核对这笔结果，不要再记一遍。"),true,buttons);
    }

    private void CheckResult(bool stop)
    {
        if (session?.Pending==null || busy || Session.Busy) return;
        if (stop && !Confirm(this,"核对并停止这次保存",
            "已经保存的单据不会被作废。如果还没有保存，服务会停止这次请求。", "核对并停止","继续等待")) return;
        var s=Session;
        Run("正在核对这笔结果…",async ct=>
        {
            var result=await s.Check(ct,stop);
            if (s!=session) return;
            if (result!=null) await Finish(result,ct);
            else Stopped();
        },false);
    }

    private void Stopped()
    {
        mayStop=expiredReceipt=false;
        afterSave=null;
        saving=null;
        if (current?.Review==true) current.Back?.Invoke();
        Tell("已停止本次保存，没有新增单据。请核对后再继续。");
        UpdateMenus();
    }

    private void Retry()
    {
        if (session?.Pending==null || !session.RetryAvailable || busy || session.Busy) return;
        if (!Confirm(this,"按原内容重试","先核对结果，仍查不到时只重试上次提交的原始内容。不会采用后来改动的内容。",
            "按原内容重试","取消",false)) return;
        Run("正在核对并重试…", async ct=>await Finish(await Session.Retry(ct),ct),false);
    }

    private async Task Finish(Saved result,CancellationToken ct)
    {
        if (session==null || closed) return;
        var s=Session;
        ShowReceipt(result);
        bool unposted=result.Ticket?.Mode=="approval" && result.Ticket.State!="approved";
        string updating=unposted?"正在核对提交记录…":"已保存，正在更新结存…";
        Tell(updating);
        try
        {
            await s.AfterSave(result,ct);
            if (session!=s) return;
            offline=false;
            checkedAt=Ledger.Now;
            if (Message.Text==updating) ClearNotice();
        }
        catch (LedgerError error) when (error.Status!=401)
        {
            offline=true;
            Tell(unposted?"申请已提交，尚未入账。请查看处理记录，勿重复提交。":"这笔已经保存，结存尚未刷新。请重新核对，勿重复记账。",true,Button("刷新账本",RefreshNow));
        }
    }
}
