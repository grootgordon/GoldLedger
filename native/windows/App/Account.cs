using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using GoldLedger.Core;
using static GoldLedger.Desktop.UI;

namespace GoldLedger.Desktop;

public partial class Shell
{
    private void Account()
    {
        if (session==null)return;
        var header=Stack(Text(Book.Username,"TitleSize","Ink",true),Text(Book.Access),
            Hint("账本地址"),Text(Session.Client.Origin),Hint(Session.VaultWarning?"请检查此电脑的安全存储，并在其他设备核对登录状态。":
                Session.Temporary?"本次仅临时登录。请核对保存结果，离开前退出。":
                "登录信息由当前 Windows 用户保护，共用电脑请记得退出。"));
        var actions=Stack(Head("登录和设备"),Actions(
            Book.CanInvite?Button("添加设备",NewDevice,Tone.Primary):null,
            Button("已登录设备",Devices),
            Book.Paired==false?Button("修改密码",ChangePassword):null),
            Book.Paired==true?Hint("使用加入码授权。换机或到期时，请管理者用同一名称和权限重新授权。"):null);
        if (Book.PostingMode!=null && (Book.CanInvite || Book.WorkOpen==true))
            actions.Children.Add(Actions(Button(Book.CanInvite?"审核与复核":"我的提交",()=>Work(history:!Book.CanInvite))));
        var report=Stack(Head("对账"),Text("查看采购、销售和收付款。"+(Book.CanManage?"可将所选期间的流水导出到电脑。":"")),
            Actions(Button("进销存汇总",Reports)));
        var signOut=Stack(Head("离开这台电脑"),
            Hint("退出后回到登录页。换账本或账号前，请先完成结果核对。"),
            Actions(Button("退出登录",Logout,Tone.Danger)));
        var page=new Screen("我的",3,Stack(Panel(header,"Tint"),Panel(actions),Panel(report),Panel(signOut),
            Hint("黄金账户 · 联网版　1.0.0 RC 2")),Home);
        Display(page);
    }

    private void Logout()
    {
        if (session==null || busy)return;
        string warning=Session.Pending==null?"本设备将清除登录信息和未保存的草稿，账本中的记录不受影响。":
            "这笔结果仍未确认，退出后会失去核对标识和草稿。重新登录后请先核对原单。";
        if (!Confirm(this,"退出登录",warning,"确认退出","继续使用"))return;
        if (session==null)return;
        var s=Session;
        Run("正在退出…",async ct=>
        {
            bool revoked=false;
            try { await s.Client.Logout(ct); revoked=true; }
            catch (LedgerError) { }
            bool cleared=s.Forget();
            if (s!=session)return;
            EndSession(s);
            if (!revoked && !cleared)
            {
                Tell("已关闭账本。本机仍有已保留的登录，服务也未确认退出。请立即从另一台设备撤销此登录。",true);
                return;
            }
            Tell(!revoked?"本机已退出。服务尚未确认，请让管理者核对已登录设备。":
                !cleared?"服务端已退出，本机安全存储没有清理成功。":"已退出登录。",!revoked||!cleared);
        },false);
    }

    private void EndSession(LedgerSession s)
    {
        string origin=s.Client.Origin;
        generation++;
        current?.Clean?.Invoke();
        heartbeat.Stop();
        afterSave=null;
        saving=null;
        s.Dispose();
        session=null;
        UserLabel.Text=ServerLabel.Text=Health.Text="";
        RailScroll.ScrollToTop();
        LoginPage(origin);
    }

    private void Devices()
    {
        if(session==null)return;
        var list=Stack();
        var page=new Screen("已登录设备",3,list,Account);
        void Render(Device[] devices)
        {
            list.Children.Clear();
            list.Children.Add(Hint(Book.CanInvite?"核对设备名称、系统和登录时间。撤销后这台设备将不能继续查看或记账。":
                "这里只显示自己的登录。要退出本机，请回到“我的”。"));
            foreach (var device in devices.OrderByDescending(d=>d.Current))
            {
                bool allowed=!device.Current && (device.Username==Book.Username || Book.CanInvite&&device.Role!="owner");
                var info=Stack(Head(device.Username+" · "+device.DeviceName+(device.Current?" · 本机":"")),
                    Text(Ledger.RoleName(device.Role)),
                    Hint("登录　"+device.Created.ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss")),
                    Hint("到期　"+device.Expires.ToLocalTime().ToString("yyyy-MM-dd HH:mm")),
                    allowed?Actions(Button("撤销这台设备",()=>Revoke(device),Tone.Danger,"撤销 "+device.Username+" "+device.DeviceName+
                        " 登录于 "+device.Created.ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss"))):null);
                list.Children.Add(Panel(info));
            }
            list.Children.Add(Actions(Button("重新核对设备",Load),Button("完成",Account)));
        }
        void Revoke(Device target)
        {
            if (!Confirm(this,"撤销这台设备",target.Username+" · "+target.DeviceName+"，登录于 "+
                target.Created.ToLocalTime().ToString("yyyy-MM-dd HH:mm:ss")+"。撤销后将退出登录。已保存的账不变，已导出的文件无法收回。",
                "确认撤销","取消") || session==null)return;
            Run("正在撤销…", async ct=>
            {
                await Session.Client.Revoke(target.Id,ct);
                var devices=await Session.Client.Devices(ct);
                if (current==page)
                {
                    Render(devices);
                    Tell("已撤销这台设备。");
                }
            },false);
        }
        void Load()=>Run("正在核对设备…",async ct=>
        {
            var devices=await Session.Client.Devices(ct);
            if (current==page)Render(devices);
        });
        list.Children.Add(Hint("核对当前有效的登录。"));
        list.Children.Add(Button("重新核对设备",Load));
        Display(page);
        Load();
    }

    private void NewDevice()
    {
        if(!Book.CanInvite)return;
        var name=Input("设备或成员名称","",48);
        var role=Labels("权限",["只读 · 只查账","记账 · 录单、收付款和补图"]);
        var info=Stack(Head("让另一台设备加入"),Text("核对名称和权限。新设备只需填写账本地址和加入码，不需要你的密码。"),
            Field("设备或成员名称",name,"例如柜台平板。可用汉字、字母、数字或 - _ ."),
            Field("权限",role,"默认只读。记账身份不能作废、改期初或邀请其他设备。"));
        var root=Stack(Panel(info));
        var page=new Screen("添加设备",3,root,Account){Editing=true};
        void Generate(bool renew)
        {
            if (name.Text.Trim()=="") { Tell("请给新设备起个容易认的名称。",true);name.Focus();return; }
            string username=name.Text.Trim();
            string permission=UI.Key(role)==1?"editor":"viewer";
            string selected=username+"　"+Ledger.RoleName(permission);
            if (!Confirm(this,renew?"重新授权同名设备":"核对新设备",selected+"。"+
                (renew?"新设备加入成功后，之前的同名受邀设备会退出。原有未用加入码会立即失效。":"加入码只能使用一次，请只给准备授权的设备。"),
                renew?"重新授权":"生成加入码","返回核对",renew) || session==null)return;
            Run("正在生成加入码…",async ct=>
            {
                try
                {
                    var ticket=await Session.Client.Invite(username,permission,renew,ct);
                    var revision=await Session.Client.Revision(ct);
                    if (revision<Book.Revision) throw new LedgerError("取到的账本比刚才的旧，请先核对账本。");
                    if(current==page)ShowCode(ticket,selected);
                }
                catch (LedgerError e) when(e.Status==409 && !renew)
                {
                    Tell("名称已使用。换机时请核对名称与原权限，再重新授权。",true,
                        Button("重新授权同名设备",()=>Generate(true)));
                }
            },false);
        }
        root.Children.Add(Actions(Button("生成加入码",()=>Generate(false),Tone.Primary),Button("取消",GoBack)));
        Display(page);
    }

    private void ShowCode(Invite ticket,string selected)
    {
        var code=Text(ticket.Code[..5]+" "+ticket.Code[5..],"Figure","Accent",true);
        var expiry=Hint("");
        var timer=new DispatcherTimer { Interval=TimeSpan.FromSeconds(1) };
        var stop=Button("取消这个加入码",()=>
        {
            if (!Confirm(this,"取消加入码","取消后，这个码不能再用于加入。已经登录的设备请在设备列表中撤销。","确认取消","继续显示"))return;
            if (session==null)return;
            Run("正在取消…",async ct=>
            {
                try { await Session.Client.CancelInvite(ticket.Code,ct); }
                catch (LedgerError error) when(error.Status==404)
                {
                    timer.Stop();code.Text="已失效";
                    Tell("加入码已使用或已失效，请核对已登录设备。",true);
                    return;
                }
                timer.Stop();
                Account();
                Tell("已取消这个加入码。");
            },false);
        });
        void HideCode()
        {
            code.Text="";
            timer.Stop();
        }
        void Tick()
        {
            int seconds=Math.Max(0,(int)(ticket.Expires-DateTimeOffset.UtcNow).TotalSeconds);
            expiry.Text=$"有效时间还剩 {seconds/60} 分 {seconds%60:00} 秒，只能使用一次。";
            if (seconds==0)
            {
                code.Text="已过期"; stop.IsEnabled=false;
                expiry.Text="请重新授权后再使用。"; timer.Stop();
            }
        }
        var info=Stack(Head(selected),Text("在新设备选择“用加入码”，填下面的地址和数字。"),
            Hint("账本地址"),Text(Session.Client.Origin,"Subheading","Ink",true),
            Hint("10 位加入码"),code,expiry,Text("请勿把加入码放进截图、消息或网址。","Body","Caution"));
        var root=Stack(Panel(info),Actions(Button("核对已登录设备",()=>{ HideCode(); Devices(); },Tone.Primary),stop));
        var page=new Screen("使用加入码",3,root,Account){Clean=HideCode};
        timer.Tick+=(_,_)=>Tick();
        timer.Start();
        Tick();
        Display(page);
    }

    private void ChangePassword()
    {
        if (Book.Paired!=false)return;
        var old=Secret("当前密码");
        var next=Secret("新密码");
        var repeat=Secret("再次输入新密码");
        var fields=Stack(Field("当前密码",old),Field("新密码",next,"请填写 12 至 256 个字符，避免和其他服务共用密码。"),
            Field("再次输入新密码",repeat),Text("修改后，包括本机在内的所有登录设备都要重新登录。","Body","Caution"));
        void Save()
        {
            if (Session.Pending!=null){PendingNotice();return;}
            if (old.Password.Length<12 || next.Password.Length<12 || string.IsNullOrWhiteSpace(next.Password) ||
                next.Password==old.Password){Tell("请填写当前密码和不同的新密码，密码至少 12 个字符。",true);return;}
            if (next.Password!=repeat.Password){ Tell("两次输入的新密码不同，请重新核对。",true);return;}
            if (!Confirm(this,"修改密码并退出","其他设备也将退出登录。","确认修改","取消")||session==null)return;
            var s=Session;
            Run("正在修改密码…",async ct=>
            {
                await s.Client.Password(old.Password,next.Password,ct);
                if (s!=session)return;
                var cleared=s.Forget();
                EndSession(s);
                Tell("密码已修改，请用新密码登录。"+(cleared?"":"未能清除本机登录，请检查安全存储。"),!cleared);
            },false);
        }
        var page=new Screen("修改密码",3,Stack(Panel(fields),
            Actions(Button("确认修改",Save,Tone.Primary),Button("取消",GoBack))),Account)
            { Editing=true,Clean=()=>{old.Clear();next.Clear();repeat.Clear();} };
        Display(page);
    }
}
