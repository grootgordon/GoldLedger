using System.Windows;
using System.Windows.Controls;
using GoldLedger.Core;
using static GoldLedger.Desktop.UI;

namespace GoldLedger.Desktop;

public partial class Shell
{
    private Action<Saved>? afterSave;
    private ChangeKind? saving;

    private static FrameworkElement? Differences(Book initial, Book latest)
    {
        if (initial.Revision==latest.Revision && initial.PostingMode==latest.PostingMode) return null;
        var lines=Stack(Head("填写期间账本有更新"),Hint("请按当前结存和最新原单重新核对。"));
        if (latest.PostingMode is string mode && mode!=initial.PostingMode)
            lines.Children.Add(Text("记账方式调整为"+Posting.Label(mode)+"。"+Posting.Help(mode)));
        int changes=0;
        for (int i=0;i<latest.Balances.Length;i++)
        {
            var prior=initial.Directory.Names.ElementAtOrDefault(i);
            if (prior==latest.Directory.Names[i] && initial.Balances.ElementAtOrDefault(i)==latest.Balances[i] &&
                initial.Directory.Active(i)==latest.Directory.Active(i))continue;
            if (++changes>8)continue;
            string old=prior==null?"无":prior+" "+Ledger.Balance(initial.Balances[i]);
            string next=latest.Directory.Names[i]==null?"已删除":latest.Directory.Name(i)+" "+Ledger.Balance(latest.Balances[i])+
                (latest.Directory.Active(i)?"":"（停用）");
            lines.Children.Add(Text(old+" → "+next));
        }
        if (changes>8)lines.Children.Add(Hint($"另有 {changes-8} 个档案发生变化。"));
        if (initial.DueIn!=latest.DueIn)lines.Children.Add(Text("待收　"+Ledger.Money(initial.DueIn)+" → "+Ledger.Money(latest.DueIn)));
        if (initial.DueOut!=latest.DueOut)lines.Children.Add(Text("待付　"+Ledger.Money(initial.DueOut)+" → "+Ledger.Money(latest.DueOut)));
        return Panel(lines,"Warm");
    }

    private void Preview(Screen form, Book initial, Func<Book,Prepared> prepare, Action<Saved>? next = null)
    {
        if (!ReadyToWrite())return;
        try { Review(form,initial,Book,prepare(Book),next); }
        catch (LedgerError error) { Problem(error); }
    }

    private void Review(Screen form, Book initial, Book version, Prepared prepared, Action<Saved>? next = null)
    {
        if (current!=form || session==null) return;
        var lines=Stack(Head(prepared.Heading));
        if (prepared.Similar is { } similar) lines.Children.Add(Panel(Text(similar,"Body","Danger"),"Warm"));
        foreach(var line in prepared.Summary)
            lines.Children.Add(Text(line,"Body",line.Contains("我方欠料")||line.Contains("多付")?"Danger":"Ink"));
        bool danger=prepared.Kind==ChangeKind.Void;
        var label=prepared.Kind switch {
            ChangeKind.Directory=>"确认保存档案",ChangeKind.Opening=>"确认期初",
            ChangeKind.Pay=>"确认登记付款",ChangeKind.Receive=>"确认登记收款",
            ChangeKind.Attach=>"确认添加凭证",ChangeKind.Void=>"确认作废",_=>"确认记账"
        };
        if (prepared.Mode=="approval") label="提交审核";
        var submit=Button(label,()=>
        {
            if (!ReadyToWrite())return;
            if (!prepared.Scoped && Book.Revision!=version.Revision)
            {
                Tell("账本已有新内容，请返回核对后再保存。",true,Button("返回修改",Edit));
                return;
            }
            var s=Session;
            Run("正在保存…",async ct=>
            {
                afterSave=next;
                saving=prepared.Kind;
                mayStop=expiredReceipt=false;
                var saved=await s.Submit(version.Revision,prepared,ct);
                if (session==s) await Finish(saved,ct);
            },false);
        },danger?Tone.Danger:Tone.Primary);
        void Edit()
        {
            if (session?.Pending!=null) { PendingNotice();return; }
            form.Updated?.Invoke();
            Display(form,true);
        }
        var edit=Button("返回修改",Edit);
        var page=new Screen(prepared.Kind==ChangeKind.Create?"核对这一笔":prepared.Heading,form.Tab,Stack(Differences(initial,version),Panel(lines),
            prepared.Mode is "review" or "approval" ? Panel(Text(Posting.Help(prepared.Mode)),"Warm") :
                Hint("请核对方向、数字和原单。确认后会在同一本账上登记。"),Actions(edit,submit)),
            Edit){Editing=true,Review=true,Scoped=prepared.Scoped,Dirty=true,Baseline=version};
        Display(page);
        edit.Focus();
    }

    private void ShowReceipt(Saved result)
    {
        var row=result.Row;
        var continuation=afterSave;
        afterSave=null;
        expiredReceipt=mayStop=false;
        var message=saving switch {
            ChangeKind.Directory=>"档案已保存",ChangeKind.Opening=>"期初已保存",
            ChangeKind.Pay=>"已登记付款",ChangeKind.Receive=>"已登记收款",
            ChangeKind.Attach=>"已添加凭证",ChangeKind.Void=>"原单已作废",
            ChangeKind.Create=>"已记账",_=>"已保存"
        };
        if (result.Ticket!=null) message=Posting.Status(result.Ticket.State);
        saving=null;
        var lines=Stack(Text(message,"TitleSize","Accent",true),
            row==null?null:Text("单号　"+row.Id,"Subheading","Ink",true),
            row==null?null:Text(row.Type+"　"+Ledger.Grams(row.W)+"　"+row.Settlement),
            result.Ticket is { } ticket?Text("申请　"+ticket.Number):Hint("服务端已确认这笔操作。"));
        var actions=Actions(
            continuation==null?null:Button("回到正在填写的单",()=>
            {
                if (Session.Stale) { Tell("请先刷新账本，再继续填写。",true,Button("刷新账本",RefreshNow));return; }
                continuation(result);
            },Tone.Primary),
            result.Ticket!=null?Button("我的提交",()=>Work(history:true),Tone.Primary):null,
            row!=null?Button("查看原单",()=>OpenEntry(row.I),Tone.Primary):null,
            continuation==null&&Book.CanWrite?Button(row==null?"记一笔":"再记一笔",StartEntry):null,
            continuation==null?Button("回首页",Home):null);
        Display(new Screen("保存结果",0,Stack(Panel(lines,"Tint"),actions),continuation==null?Home:null)
            { ParentDraft=continuation!=null });
    }

    private void StartEntry()
    {
        if (!ReadyToWrite() || !AllowLeave())return;
        current?.Clean?.Invoke();
        if (!Book.Directory.Cards().Any()) { AddCard();return; }
        string[] tips=["买入金料，记重量与应付","只换存放位置，全账不变","把账外的金料存进来",
            "从账内转到账外","拿金料去兑换，工费另记","卖出金料，记扣料与应收","记录本次实际消耗"];
        Button Type(int kind)
        {
            var b=Button(Ledger.Choices[kind],()=>EntryForm(kind));
            b.Content=Stack(Text(Ledger.Choices[kind],"Subheading","Accent",true),Hint(tips[kind]));
            b.Margin=new Thickness(0,0,0,10);b.Padding=new Thickness(16,14,16,14);
            b.HorizontalContentAlignment=HorizontalAlignment.Stretch;
            return b;
        }
        Display(new Screen("记一笔",0,Stack(Head("这笔是什么业务？"),
            Columns(3,Type(0),Type(5),Type(1)),Head("其他业务"),Columns(2,Type(2),Type(3),Type(4),Type(6)),
            Hint("补记已付或已收的钱，请在流水中找到原单，选择登记付款或登记收款。"),
            Actions(Button("去流水找原单",()=>Journal()))),Home));
    }

    private IEnumerable<Option> StockOptions(bool parties)
    {
        var book=Book;
        var ids=parties?book.Directory.Parties():book.Directory.Cards();
        return ids.Select(i=>new Option(i,book.Directory.Name(i)+(parties?"":"　"+Ledger.Balance(book.Balances[i]))));
    }

    private void EntryForm(int kind)
    {
        bool trade=kind is 0 or 5;
        var initial=Book;
        var party=Choice("交易对方",StockOptions(true));
        var source=Choice("转出卡",StockOptions(false));
        var card=Choice("存料卡",StockOptions(false));
        var weight=Input("重量","",16,true);
        var price=Input("单价","",14,true);
        var amount=Input("总额","",16,true);
        var manual=Check("按单据填写总额");
        var direct=Check("直送采购，卖方直接交给收料方");
        var material=Labels("料型",["不指定","板料","旧料","散料"]);
        var day=Date("业务日期",Ledger.Now);
        var note=Input("备注");
        var estimate=Text("","Subheading","Accent",true);
        var form=new Screen("记"+Ledger.Kinds[kind],0,Stack(),StartEntry){Editing=true,Baseline=initial};
        var root=(StackPanel)form.Content;
        void Calculate()
        {
            amount.IsEnabled=manual.IsChecked==true;
            if (amount.IsEnabled) { estimate.Text="总额以按单据填写的数字为准。";return; }
            if (weight.Text.Trim()=="" || price.Text.Trim()=="")
            {
                estimate.Text=kind==0?"不填单价或总额时，记为未定价采购。":"请填单价或按单据填写总额。";
                return;
            }
            try
            {
                long total=Ledger.Calculate(Ledger.Weight(weight.Text),Ledger.UnitPrice(price.Text));
                estimate.Text=(kind==0?"应付　":"应收　")+Ledger.Money(total);
            }
            catch (LedgerError error) { estimate.Text=error.Message; }
        }
        void Updated(object? _,RoutedEventArgs __)
        {
            form.Dirty=true;
            if (trade)Calculate();
        }
        foreach(var field in new[]{weight,price,amount,note})field.TextChanged+=Updated;
        foreach(var list in new[]{party,source,card,material})list.SelectionChanged+=Updated;
        day.SelectedDateChanged+=Updated;
        manual.Checked+=Updated; manual.Unchecked+=Updated;
        direct.Checked+=Updated; direct.Unchecked+=Updated;
        int optionsVersion=initial.Revision;
        void RefreshOptions()
        {
            if (optionsVersion==Book.Revision || party.IsDropDownOpen || source.IsDropDownOpen || card.IsDropDownOpen) return;
            bool dirty=form.Dirty;
            Fill(party,StockOptions(true),UI.Key(party)??-1);
            Fill(card,StockOptions(false),UI.Key(card)??-1);
            Fill(source,StockOptions(false),UI.Key(source)??-1);
            optionsVersion=Book.Revision;
            form.Dirty=dirty;
        }
        form.Updated=RefreshOptions;
        foreach (var selector in new[]{party,source,card})
            selector.DropDownClosed+=(_,_)=> { if (form==current && session!=null)RefreshOptions(); };
        void Add(bool asParty,ComboBox box)
        {
            AddCard(asParty, index=>
            {
                Fill(party,StockOptions(true),box==party?index:UI.Key(party));
                Fill(card,StockOptions(false),box==card?index:UI.Key(card));
                Fill(source,StockOptions(false),box==source?index:UI.Key(source));
                optionsVersion=Book.Revision;
                Display(form,true);
                form.Dirty=true;
            });
        }
        FrameworkElement SelectField(string text,ComboBox box,bool asParty)
        {
            var selected=Hint("");
            void Description()
            {
                var id=UI.Key(box);
                selected.Text=id==null?"未选择": "已选　"+(box.SelectedItem as Option)?.Label;
            }
            box.SelectionChanged+=(_,_)=>Description();
            Description();
            return Stack(Field(text,box),selected,Actions(Button(asParty?"新建往来方":"新建存料卡",()=>Add(asParty,box))));
        }
        var route=Stack();
        if(trade)route.Children.Add(SelectField(kind==0?"向谁买":"卖给谁",party,true));
        if(kind==1)route.Children.Add(SelectField("从哪张卡转出",source,false));
        string target=kind switch {0=>"存到哪里",1=>"转入哪张卡",2=>"存入哪张卡",_=>"从哪张卡扣料"};
        route.Children.Add(SelectField(target,card,false));
        if(kind==0)route.Children.Add(direct);
        if(kind==1)route.Children.Add(Hint("同一次转存只记一张单，转出和转入的克重相同。"));
        root.Children.Add(Panel(route));
        var quantities=Stack(Field("重量（克）",weight,"最多 3 位小数，例如 10.125"));
        if(trade)
        {
            quantities.Children.Add(Field("单价（元/克）",price,"最多 4 位小数"));
            quantities.Children.Add(estimate);
            quantities.Children.Add(manual);
            quantities.Children.Add(Field("按单据填写总额（元）",amount,"取消勾选即可恢复自动计算。"));
            quantities.Children.Add(Field("料型（选填）",material));
            Calculate();
        }
        quantities.Children.Add(Field("业务日期",day));
        quantities.Children.Add(Field(kind==6?"自用用途（必填）":"备注（选填）",note));
        root.Children.Add(Panel(quantities));
        void Next()=>Preview(form,initial,book=>Ledger.PrepareEntry(book,new EntryInput(kind,UI.Key(party),
            UI.Key(source),UI.Key(card),weight.Text,price.Text,amount.Text,manual.IsChecked==true,Chosen(day),
            note.Text,(material.SelectedItem as Option)?.Label,direct.IsChecked==true)));
        root.Children.Add(Actions(Button("核对这一笔",Next,Tone.Primary),Button("取消",GoBack)));
        if (!trade && kind!=1 && UI.Key(card)!=null || trade&&UI.Key(party)!=null&&UI.Key(card)!=null)
            weight.Loaded+=(_,_)=>weight.Focus();
        Display(form);
    }

    private void AddCard(bool partyOnly=false, Action<int>? added=null)
    {
        if (!ReadyToWrite())return;
        var parent=current!;
        var initial=Book;
        var name=Input("名称","",48);
        var type=partyOnly ? Labels("档案类型",["公司","个人"]) :
            Labels("档案类型",["本店","公司","个人"],initial.Directory.Profiles.Any(p=>p?.Type=="本店")?1:0);
        var holds=Check("也在这里存料",!partyOnly);
        var weight=Input("期初重量","",18,true);
        var start=Field("原有存料（克）",weight,"没有就留空。我方欠料时，请在数字前加负号。");
        var title=partyOnly?"添加往来方":"添加存料卡";
        var fields=Stack(Hint("本店库存只用来存料。公司或个人可以和店里买卖，也可以帮忙存料。"),
            Field("名称",name),Field("这是哪里",type),holds,start);
        if (initial.Entries!=0||!initial.CanManage)fields.Children.Add(Hint("新档案从零开始，不改变已有存料。"));
        var root=Stack(Panel(fields));
        var form=new Screen(title,2,root,()=>Display(parent,true))
            {Editing=true,ParentDraft=parent.Dirty&&added!=null,Baseline=initial};
        void Adjust()
        {
            bool store=!partyOnly&&UI.Key(type)==0;
            holds.IsEnabled=!store && partyOnly;
            if (store||!partyOnly)holds.IsChecked=true;
            start.Visibility=holds.IsChecked==true&&initial.Entries==0&&initial.CanManage?Visibility.Visible:Visibility.Collapsed;
        }
        type.SelectionChanged+=(_,_)=>{form.Dirty=true;Adjust();};
        holds.Click+=(_,_)=>{form.Dirty=true;Adjust();};
        name.TextChanged+=(_,_)=>form.Dirty=true;
        weight.TextChanged+=(_,_)=>form.Dirty=true;
        Adjust();
        void Next()
        {
            int index=Book.Directory.Names.Length;
            Preview(form,initial,book=>Ledger.AddCard(book,name.Text,(type.SelectedItem as Option)!.Label,
                holds.IsChecked==true,start.Visibility==Visibility.Visible?weight.Text:""),
                added!=null?_=>added(index):null);
        }
        root.Children.Add(Actions(Button("核对档案",Next,Tone.Primary),Button("取消",GoBack)));
        Display(form);
        name.Focus();
    }

    private void EditCard(int index)
    {
        if (!ReadyToWrite()||!Book.CanManage)return;
        var parent=current!;
        var initial=Book;
        var dir=initial.Directory;
        var name=Input("名称",dir.Name(index),48);
        var archive=Check("停用这个档案",!dir.Active(index));
        var stock=Check("开通存料卡",dir.Profiles[index]!.Stock);
        stock.IsEnabled=!dir.Profiles[index]!.Stock;
        var root=Stack(Panel(Stack(Field("名称",name),stock,archive,Hint("停用后不再录入新业务，原单、编号和结存不变。"))));
        var form=new Screen("编辑档案",2,root,()=>Return(parent)){ Editing=true,Baseline=initial };
        name.TextChanged+=(_,_)=>form.Dirty=true;
        archive.Click+=(_,_)=>form.Dirty=true; stock.Click+=(_,_)=>form.Dirty=true;
        void Next()=>Preview(form,initial,book=>Ledger.EditCard(initial,book,index,name.Text,archive.IsChecked==true,stock.IsChecked==true));
        root.Children.Add(Actions(Button("核对更改",Next,Tone.Primary),Button("取消",GoBack)));
        Display(form);
    }

    private void Opening(int index)
    {
        var initial=Book;
        var parent=current!;
        var input=Input("期初重量",Ledger.EditWeight(initial.Opening[index]),18,true);
        var root=Stack(Panel(Stack(Head(initial.Directory.Name(index)),Field("期初重量（克）",input),
            Hint("这是记第一张单前的原有存料。我方欠料时，请在数字前加负号。"))));
        var form=new Screen("设置期初",2,root,()=>Return(parent)){ Editing=true,Baseline=initial };
        input.TextChanged+=(_,_)=>form.Dirty=true;
        void Next()=>Preview(form,initial,book=>Ledger.SetOpening(book,index,input.Text,initial));
        root.Children.Add(Actions(Button("核对期初",Next,Tone.Primary),Button("取消",GoBack)));
        Display(form);
    }
}
