using System.Windows;
using System.Windows.Controls;
using GoldLedger.Core;
using static GoldLedger.Desktop.UI;

namespace GoldLedger.Desktop;

public partial class Shell
{
    private void Work(bool history=false, bool members=false, int before=0, Action? back=null)
    {
        if (session == null || busy || Book.PostingMode == null) return;
        if (Session.Pending!=null) { PendingNotice();return; }
        var who = Session;
        var owner = Book.CanInvite;
        var title = members ? "成员记账方式" : owner ? "审核与复核" : "我的提交";
        var list = Stack();
        var page = new Screen(title,3,list,back ?? Account);
        void Return() => Display(page,true);
        void First() => Work();
        void Retry() => Work(history,members,before,back);
        void Render(WorkList data)
        {
            if (who!=session || current!=page) return;
            if (owner!=data.Manager) throw LedgerError.Malformed();
            list.Children.Clear();
            if (members)
            {
                list.Children.Add(Panel(Stack(Head("确认后，新的记账和收付款按所选方式处理"),
                    Hint("已经提交的申请仍按原方式处理。"),Actions(Button("返回待处理",First))),"Tint"));
                if (data.Members.Length==0) list.Children.Add(Text("还没有可设置的记账成员。"));
                foreach (var user in data.Members) list.Children.Add(WorkPolicy(user));
            }
            else
            {
                list.Children.Add(Panel(Stack(
                    owner?Hint("待审核的单据还没入账。复核只核对已经入账的单据。"):
                        Text("当前方式为"+Posting.Label(data.Mode)+"。"+Posting.Help(data.Mode)),
                    Actions(Button(history?"返回待处理":"处理记录",()=>Work(!history)),
                        owner?Button("成员记账方式",()=>Work(members:true,back:Return)):null,
                        Button("刷新列表",Retry))),"Tint"));
                list.Children.Add(Head(history?"处理记录":"待处理"));
                if (data.Items.Length==0) list.Children.Add(Hint(history?"还没有处理记录":"没有待处理的单据"));
                foreach (var item in data.Items)
                {
                    var label = item.Voided ? "原单已作废" : Posting.Status(item.State);
                    string actor = $"{item.Member} · 申请 {item.Number} · {item.Submitted}";
                    var link=Button("核对申请",()=>WorkDetail(item,history,Return),
                        name:actor+"，"+item.Heading+"，"+item.Direction+"，"+label);
                    link.Content=Stack(Head(item.Heading),Text(label),Text(item.Direction),Hint(actor));
                    link.HorizontalAlignment=HorizontalAlignment.Stretch;
                    link.HorizontalContentAlignment=HorizontalAlignment.Stretch;
                    list.Children.Add(link);
                }
                list.Children.Add(Actions(before>0?Button("上一页",GoBack):null,
                    data.Next is int next ? Button("下一页",()=>Work(history,false,next,Return)):null));
            }
        }
        list.Children.Add(Button("重新读取",Retry));
        Display(page);
        Run("正在读取单据…",async ct=>Render(await who.Client.Worklist(ct,history,before)));
    }

    private FrameworkElement WorkPolicy(WorkMember member)
    {
        string[] modes=["direct","review","approval"];
        var picker=Labels(member.Username+" 的记账方式",modes.Select(Posting.Label),Array.IndexOf(modes,member.Mode));
        var help=Hint(Posting.Help(member.Mode));
        var apply=Button("确认调整",()=>
        {
            if (Key(picker) is not int i || modes[i]==member.Mode) return;
            var next=modes[i];
            var detail=member.Username+"\n从"+Posting.Label(member.Mode)+"改为"+Posting.Label(next)+"。\n"+
                Posting.Help(next)+"已提交的申请仍按原方式处理。";
            ApplyWork(WorkAction.Policy(member,next),detail,"调整记账方式","记账方式已调整");
        },Tone.Primary,"确认调整 "+member.Username+" 的记账方式");
        apply.IsEnabled=false;
        picker.SelectionChanged+=(_,_)=>{
            if (Key(picker) is not int i) return;
            help.Text=Posting.Help(modes[i]);
            apply.IsEnabled=modes[i]!=member.Mode;
        };
        return Panel(Stack(Field(member.Username+" 的记账方式",picker),help,Actions(apply)));
    }

    private void WorkDetail(WorkItem item,bool history,Action back)
    {
        if (session==null || busy) return;
        var facts=Stack(Head(item.Heading),Text(Posting.Status(item.State),"Body","Accent",true),
            item.Effect is string effect?Text(effect,"Body",item.Warning?"Danger":"Accent",true):null,
            Text(item.Direction),Hint($"申请 {item.Number} · {item.Member}"),
            Text("提交时间　"+item.Submitted),Text("业务时间　"+item.D));
        void Line(string title,string? value)
        {
            if (!string.IsNullOrWhiteSpace(value)) facts.Children.Add(Text(title+"　"+value));
        }
        Line("原单号",item.Reference);
        if (item.Amount!=null) Line("原单重量",Ledger.Grams(item.W));
        if (item.Price is decimal price) Line("单价",Ledger.Price(price));
        if (item.Total!=null) Line(item.Amount==null?"本单金额":"原单金额",Ledger.Money(item.Total));
        Line("料型",item.Material);
        Line("收付方式",item.Method);
        Line("经办人",item.HandledBy);
        Line("从",item.From);
        Line("到",item.To);
        Line("备注",item.Note);
        Line("处理人",item.By);
        Line("处理时间",item.Decided);
        Line("驳回原因",item.Reason);
        var content=Stack(Panel(facts));
        var page=new Screen("核对申请",3,content,back);
        string summary=item.Summary(false);
        if ((!history || !Book.CanInvite) && item.State=="pending")
        {
            if (Book.CanInvite)
            {
                var reason=Input("驳回原因",max:200);
                var approve=Button("通过并入账",()=>
                {
                    if (page.Dirty || !item.CanApprove) return;
                    ApplyWork(new("approve",item.Number),item.Summary(true)+"确认后立即记入正式账本。","通过并入账","已通过并入账");
                },Tone.Primary);
                if (item.CanApprove) content.Children.Add(Actions(approve));
                reason.TextChanged+=(_,_)=>{
                    page.Dirty=!string.IsNullOrWhiteSpace(reason.Text);
                    approve.IsEnabled=!page.Dirty;
                };
                var reject=Button("驳回申请",()=>{
                    string note=reason.Text.Trim();
                    if (note.Length==0 || note.Any(char.IsControl))
                    {
                        Tell("请填写 1 至 200 字的驳回原因。",true);
                        reason.Focus();
                        return;
                    }
                    ApplyWork(new("reject",item.Number,note),summary+"本次申请不会入账。原因会告诉提交人。\n"+note,
                        "驳回申请","已驳回，未入账");
                },Tone.Danger);
                content.Children.Add(Panel(Stack(Field("需要驳回时填写原因",reason,item.CanApprove?"提交人能看到原因。清空原因后才能通过。":"提交人能看到驳回原因。"),Actions(reject))));
            }
            else content.Children.Add(Actions(Button("撤回申请",()=>
                ApplyWork(new("withdraw",item.Number),summary+"本次申请不会入账。","撤回申请","已撤回，未入账"),Tone.Danger)));
        }
        else if (!history && item.State=="reviewing" && Book.CanInvite && !item.Voided)
            content.Children.Add(Actions(Button("确认已复核",()=>
                ApplyWork(new("review",item.Number),summary+"已经入账，这次只做复核。","确认复核","已复核，结存不变"),Tone.Primary)));
        content.Children.Add(Actions(Button("返回列表",GoBack)));
        Display(page);
    }

    private void ApplyWork(WorkAction action,string summary,string label,string done)
    {
        if (!ReadyToWrite()) return;
        var who=Session;
        var source=current;
        int view=presentation;
        if (!Confirm(this,label,summary,label,"取消",action.Action is "reject" or "withdraw") ||
            session!=who || current!=source || covered || view!=presentation) return;
        Run("正在核对处理结果…",async ct=>{
            try { await who.Client.Decide(action,ct); }
            catch (LedgerError error) when (error.Uncertain && error.Status!=401)
            {
                if (session==who && current==source)
                    Tell("结果还未确认。请先核对处理记录，勿重复操作。",true,
                        Button(action.Action=="policy"?"核对成员记账方式":"查看处理记录",
                            ()=>Work(history:action.Action!="policy",members:action.Action=="policy")));
                return;
            }
            if (session!=who || current!=source) return;
            Display(new Screen("处理结果",3,Stack(Panel(Head(done),"Tint"),
                Actions(Button(action.Action=="policy"?"成员记账方式":"返回待处理",
                    ()=>Work(members:action.Action=="policy"),Tone.Primary),Button("回首页",Home))),Account));
            try
            {
                await who.Refresh(ct);
                if (session==who) { offline=false; checkedAt=Ledger.Now; }
            }
            catch (LedgerError error) when (error.Status!=401)
            {
                offline=true;
                Tell(done+"，账本显示尚未更新。",true,Button("刷新账本",RefreshNow));
            }
        },false);
    }
}
