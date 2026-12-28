using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Threading;
using GoldLedger.Core;
using static GoldLedger.Desktop.UI;

namespace GoldLedger.Desktop;

public partial class Shell
{
    private bool ReadyToWrite()
    {
        if (session==null || busy) return false;
        if (session.Pending!=null) { PendingNotice(); return false; }
        if (session.Stale || offline)
        {
            Tell("当前显示上次核对的账本，请连接后再保存。",true,Button("核对最新账本",RefreshNow));
            return false;
        }
        if (!Book.CanWrite) { Tell("当前身份只能查账。",true); return false; }
        return true;
    }

    private void Return(Screen page)
    {
        Display(page,true);
        if (!page.Editing) page.Updated?.Invoke();
    }

    private Button EntryLine(Entry row)
    {
        var title = row.Type + "　" + Ledger.Grams(row.W) + "　" + row.Settlement;
        var direction = row.Direction(Book.Directory);
        var button = Button("查看原单",()=>OpenEntry(row.I),
            name:"查看原单 "+row.Id+"，"+title+"，"+direction);
        button.Content = Stack(Text(title,"Body",row.IsVoid?"Muted":"Ink",true),
            Text(direction),Hint(row.D+"　"+row.Id+(row.Total!=null?"　总额 "+Ledger.Money(row.Total):"")));
        button.HorizontalContentAlignment=HorizontalAlignment.Stretch;
        button.HorizontalAlignment=HorizontalAlignment.Stretch;
        button.Margin=new Thickness(0,0,0,9);
        button.Padding=new Thickness(16,10,16,10);
        return button;
    }

    private void Home()
    {
        if (session==null) return;
        var b=Book;
        bool any=b.Directory.Cards().Any();
        bool stopped=!any && b.Directory.Cards(true).Any();
        var actions=Actions(b.CanWrite?(any?Button("记一笔",StartEntry,Tone.Primary):
            Button(stopped?"添加存料卡":"添加第一张存料卡",()=>AddCard(),Tone.Primary)):null,
            Button("进销存汇总",Reports),Button("查看全部流水",()=>Journal()));
        var figure=Stack(Text("全账净结存","Subheading","Ink",true),
            Text(Ledger.Grams(b.Net),"Figure",b.Net<0?"Danger":"Accent",true),
            b.Net<0 ? Text(Ledger.Balance(b.Net),"Body","Danger",true):null,
            Hint($"{b.Entries} 张业务单　含停用卡结存"));
        var collect=Stack(Head("待收"),Text(Ledger.Money(b.DueIn),"TitleSize","Ink",true),
            Button("看待收单",()=>Journal(status:"dueIn")));
        var pay=Stack(Head("待付"),Text(Ledger.Money(b.DueOut),"TitleSize","Ink",true),
            Button("看待付单",()=>Journal(status:"dueOut")));
        var layout=Stack(
            Panel(figure,"Tint"),actions,
            b.WorkOpen==true && b.PostingMode != null ? Panel(Stack(
                Head(b.CanInvite?"有单据等你核对":Posting.Label(b.PostingMode)),
                Actions(Button(b.CanInvite?"查看待处理":"我的提交",()=>Work(history:!b.CanInvite)))),"Tint"):null,
            stopped?Panel(Stack(Head("存料卡都已停用"),Text("原有结存和流水仍在。"+
                (b.CanManage?"可以在编辑档案中恢复使用。":"")),Button("查看已停用卡",()=>Cards(true))),"Warm"):
            !any?Panel(Stack(Head(b.CanWrite?"从存料卡开始":"还没有存料卡"),
                Text(b.CanWrite?"料放自己这里，选“本店库存”。放在别人那里，添加对方的存料卡。":"当前只能查账，请管理者先建立存料卡。"),
                b.CanManage?Hint("请先核对原有存料。登记第一张单后，期初不能再改。"):null),"Warm"):null,
            Columns(2,Panel(collect),Panel(pay)));
        if (b.Unpriced>0 || b.Overpaid>0)
        {
            layout.Children.Add(Panel(Stack(Head("另需核对"),
                b.Unpriced>0?Button($"未定价采购 {b.Unpriced} 笔",()=>Journal(status:"unpriced")):null,
                b.Overpaid>0?Button("采购多付 "+Ledger.Money(b.Overpaid),()=>Journal(status:"overpaid")):null,
                Hint("未定价和多付另列，不抵销待收待付。")),"Warm"));
        }
        layout.Children.Add(Head("最近流水"));
        if (b.Rows.Length==0) layout.Children.Add(Hint(any && b.CanWrite?
            "还没有流水。点“记一笔”，先选要记的业务。":"还没有流水。"));
        else
        {
            foreach(var row in b.Rows.Reverse().Take(6))layout.Children.Add(EntryLine(row));
            layout.Children.Add(Actions(Button("查看全部流水",()=>Journal())));
        }
        Display(new Screen("首页",0,layout){Updated=Home});
    }

    private void Journal(int? card=null,string? status=null)
    {
        string?[] codes=[null,"valid","dueIn","dueOut","unpriced","overpaid","void"];
        var query=Input("单号、名称或备注","",64);
        var kind=Choice("业务",new[] { new Option(-1,"所有业务") }.Concat(
            Ledger.Kinds.Select((s,i)=>new Option(i,s))),-1);
        var state=Labels("状态",["全部状态","有效","待收","待付","未定价","多付","已作废"],
            Math.Max(0,Array.IndexOf(codes,status)));
        IEnumerable<Option> AllParties()
        {
            yield return new Option(-1,"所有档案");
            var dir=Book.Directory;
            for(int i=0;i<dir.Names.Length;i++)
                if(dir.Names[i]!=null)yield return new Option(i,dir.Name(i)+(dir.Active(i)?"":"（停用）"));
        }
        var party=Choice("存料卡或往来方",AllParties(),card??-1);
        var now=Ledger.Now.Date;
        var from=Date("开始日期",now.AddDays(1-now.Day));
        var to=Date("结束日期",now);
        var range=Check("只查所选日期");
        var dates=Columns(2,Field("开始日期",from),Field("结束日期",to));
        dates.Visibility=Visibility.Collapsed;
        range.Checked+=(_,_)=>dates.Visibility=Visibility.Visible;
        range.Unchecked+=(_,_)=>dates.Visibility=Visibility.Collapsed;
        var more=new Expander {
            Header="业务、状态和日期",IsExpanded=card!=null||status!=null,
            Content=Stack(Columns(2,Field("业务",kind),Field("状态",state)),
                Field("存料卡或往来方",party),range,dates) };
        more.SetResourceReference(Control.FontSizeProperty,"Body");
        var results=Stack();
        var intro=Hint("");
        var pages=new Stack<int?>();
        int? before=null;
        int loaded=-1;
        int queryNumber=0;
        var filters=new SearchFilter(Card:card, Status:status);
        Screen? screen=null;
        void Fetch(int? cursor, Action completed, bool keep=false)
        {
            if (current!=screen || session==null) return;
            var book=Book;
            var chosen=filters;
            var selectedSession=Session;
            var ticket=++queryNumber;
            bool Live()=>session==selectedSession && current==screen && ticket==queryNumber && !closed;
            async Task Read(CancellationToken ct)
            {
                var result=await selectedSession.Client.Search(book,chosen,cursor,ct);
                if (!Live()) return;
                if (Book.Revision!=result.Revision) throw new LedgerError("查账期间有更新，请重新查找。",409);
                var offset=Scroll.VerticalOffset;
                before=cursor;
                loaded=book.Revision;
                completed();
                results.Children.Clear();
                intro.Text=result.Rows.Length==0?"没有符合条件的流水。可以改一下名称、日期或状态。":
                    $"本页 {result.Rows.Length} 笔，按登记顺序从新到旧";
                foreach(var row in result.Rows.Reverse())results.Children.Add(EntryLine(row));
                var controls=Actions(
                    before!=null?Button("回到最新",()=>Fetch(null,pages.Clear)):null,
                    pages.Count>0?Button("较新一页",()=>Fetch(pages.Peek(),()=>pages.Pop())):null,
                    result.Before>0?Button("较早一页",()=>Fetch(result.Before,()=>pages.Push(cursor))):null);
                results.Children.Add(controls);
                _ = Dispatcher.InvokeAsync(()=>
                {
                    if (!Live()) return;
                    if (keep)Scroll.ScrollToVerticalOffset(offset);
                    else if (cursor!=null)intro.BringIntoView();
                    else Scroll.ScrollToTop();
                },DispatcherPriority.Loaded);
            }
            async Task RefreshList()
            {
                try { await Read(closing.Token); }
                catch(OperationCanceledException){}
                catch(LedgerError e) { if(Live()) Problem(e); }
                catch(Exception) { if(Live())Tell("流水未更新，请重新查找。",true); }
            }
            // A background update must not disable the user's search box or interrupt IME.
            if(keep)_=RefreshList();
            else Run("正在查找流水…",Read);
        }
        void Find()
        {
            if (busy) return;
            string? start=null,end=null;
            if (range.IsChecked==true)
            {
                if (from.SelectedDate==null || to.SelectedDate==null || from.SelectedDate>to.SelectedDate)
                { Tell("请核对起止日期，开始不能晚于结束。",true);return; }
                start=Ledger.Day(from.SelectedDate.Value);
                end=Ledger.Day(to.SelectedDate.Value);
            }
            var q=query.Text.Trim();
            var t=UI.Key(kind);
            var c=UI.Key(party);
            filters=new SearchFilter(q==""?null:q,t>=0?t:null,c>=0?c:null,start,end,codes[UI.Key(state)??0]);
            results.Children.Clear();
            intro.Text="";
            Fetch(null,pages.Clear);
        }
        void Reset()
        {
            query.Clear(); kind.SelectedValue=-1; state.SelectedValue=0; party.SelectedValue=-1;
            range.IsChecked=false; Find();
        }
        query.KeyDown+=(_,args)=>{ if(args.Key==System.Windows.Input.Key.Enter){args.Handled=true;Find();} };
        var content=Stack(Panel(Stack(Field("单号、名称或备注",query),more,
            Actions(Button("查找",Find,Tone.Primary),Button("清空筛选",Reset),Button("进销存汇总",Reports)))),
            intro,results);
        screen=new Screen("流水",1,content,Home);
        screen.Updated=()=>
        {
            var old=UI.Key(party);
            if (!party.IsDropDownOpen)Fill(party,AllParties(),old);
            if (loaded==Book.Revision && results.Children.Count>0) return;
            int? cursor=before<=Book.Entries?before:null;
            Fetch(cursor,pages.Clear,true);
        };
        Display(screen);
        Fetch(null,pages.Clear);
    }

    private void Cards(bool stopped=false)
    {
        var search=Input("查找名称","",48);
        var scope=Labels("分类",["存料卡","往来方","已停用"],stopped?2:0);
        var list=Stack();
        void Render()
        {
            list.Children.Clear();
            var dir=Book.Directory;
            IEnumerable<int> items=UI.Key(scope) switch {
                1=>dir.Parties(),2=>dir.Archived,_=>dir.Cards()
            };
            var filter=search.Text.Trim();
            foreach(int i in items.Where(i=>dir.Name(i).Contains(filter,StringComparison.OrdinalIgnoreCase)))
            {
                var p=dir.Profiles[i]!;
                var title=dir.Name(i)+"　"+(p.Stock?Ledger.Balance(Book.Balances[i]):"仅作往来方");
                var button=Button(title,()=>Card(i),name:"查看档案 "+title);
                button.Content=Stack(Head(dir.Name(i)),Text(p.Stock?Ledger.Balance(Book.Balances[i]):"仅作往来方",
                    "Subheading",Book.Balances[i]<0?"Danger":"Accent",true),
                    Hint($"编号 {i+1}　{p.Type}"+(dir.Active(i)?"":"　已停用")));
                button.HorizontalContentAlignment=HorizontalAlignment.Stretch;
                button.Margin=new Thickness(0,4,0,5);
                list.Children.Add(button);
            }
            if (list.Children.Count==0)list.Children.Add(Hint(filter!=""?"没有找到这个名称。":
                UI.Key(scope)==2?"没有停用的档案。":"还没有这类档案。"));
        }
        search.TextChanged+=(_,_)=>Render();
        scope.SelectionChanged+=(_,_)=>Render();
        var tools=Stack(Columns(2,Field("分类",scope),Field("查找名称",search)),
            Book.CanWrite?Actions(Button("添加存料卡",()=>AddCard(),Tone.Primary),
            Button("添加往来方",()=>AddCard(true))):null,
            Hint("存料卡记录料放在哪里。往来方记录和谁买卖，同一方可以兼有两种用途。"));
        var screen=new Screen("存料卡",2,Stack(Panel(tools),list),Home){ Updated=Render };
        Render();
        Display(screen);
    }

    private void Card(int id)
    {
        var parent=current!;
        void Paint()
        {
            var dir=Book.Directory;
            if (dir.Names.ElementAtOrDefault(id)==null) { Return(parent); return; }
            var profile=dir.Profiles[id]!;
            bool active=dir.Active(id);
            var info=Panel(Stack(Head(dir.Name(id)),Hint($"编号 {id+1}　{profile.Type}　"+(active?"启用":"已停用")),
                profile.Stock?Text(Ledger.Balance(Book.Balances[id]),"Figure","Accent",true):null,
                profile.Stock?Hint("期初　"+Ledger.Balance(Book.Opening[id])):Hint("仅登记买卖，不在这里存料。")),"Tint");
            var content=Stack(info,Actions(Button("查相关流水",()=>Journal(id),Tone.Primary),
                Book.CanManage?Button("编辑档案",()=>EditCard(id)):null,
                Book.CanManage&&active&&profile.Stock&&Book.Entries==0?Button("核对期初",()=>Opening(id)):null));
            Display(new Screen("档案详情",2,content,()=>Return(parent)){ Updated=Paint });
        }
        Paint();
    }
}
