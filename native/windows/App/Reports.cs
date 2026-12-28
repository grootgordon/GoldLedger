using System.Windows;
using System.Windows.Controls;
using GoldLedger.Core;
using Microsoft.Win32;
using static GoldLedger.Desktop.UI;

namespace GoldLedger.Desktop;

public partial class Shell
{
    private void Reports()
    {
        var parent=current!;
        var today=Ledger.Now.Date;
        var first=today.AddDays(1-today.Day);
        var from=Date("开始日期",first);
        var to=Date("结束日期",today);
        var result=Stack();
        int loaded=-1;
        Report? preview=null;
        Screen? page=null;
        void Clear()
        {
            result.Children.Clear();
            preview=null;
        }
        void Download()
        {
            if (!Book.CanManage || preview==null || session==null || current!=page)return;
            var view=presentation;
            var range=preview;
            var book=Book;
            if (range.Revision!=book.Revision){ Tell("账本有更新，请先重新汇总。",true);return; }
            if (!Confirm(this,"导出这段时间的流水",range.From+" 至 "+range.To+
                "，按业务日期选单，金额截至期末。文件没有加密，请妥善保管。导出的流水不能代替整库备份。",
                "选择保存位置","取消",false) || session==null)return;
            var dialog=new SaveFileDialog { FileName="流水-"+range.From+"-"+range.To+".csv",
                AddExtension=true,Filter="CSV 流水|*.csv",OverwritePrompt=true,AddToRecent=false };
            if(dialog.ShowDialog(this)!=true || session==null || current!=page || view!=presentation || covered)return;
            var s=Session;
            Run("正在准备导出…",async ct=>
            {
                var progress=new Progress<int>(n=>
                {
                    if (current==page && busy && s==session && !ct.IsCancellationRequested)
                        Tell($"已核对第 {n} 页流水…");
                });
                var bytes=await s.Client.Export(book,range.From,range.To,progress,ct);
                if(s!=session || ct.IsCancellationRequested || covered || view!=presentation)return;
                await WriteComplete(dialog.FileName,bytes,ct);
                Tell("流水已保存。请妥善保管未加密的文件。");
            });
        }
        void Render(Report r)
        {
            Clear();
            preview=r;
            loaded=r.Revision;
            var weights=Stack(Head("收发料"),Hint(r.From+" 至 "+r.To),Text("期初　"+Ledger.Balance(r.OpeningMg)));
            foreach (int i in new[]{0,5,1,2,3,4,6})
                weights.Children.Add(Text($"{Ledger.Kinds[i]}　{r.Counts[i]} 笔　"+Ledger.Grams(r.Weights[i])));
            weights.Children.Add(Text("期末　"+Ledger.Balance(r.ClosingMg),"TitleSize","Accent",true));
            weights.Children.Add(Hint("转存只改变存放位置。作废 "+r.Voided+" 笔，已排除。"));
            var balance=Stack(Head("买卖和收付"),Text("采购应付　"+Ledger.Money(r.PurchaseTotal)),
                Text("销售应收　"+Ledger.Money(r.SaleTotal)),Hint("按业务日期，未定价采购 "+r.Unpriced+" 笔另列。"),
                Text("实际已付　"+Ledger.Money(r.Paid),"Subheading","Ink",true),
                Text("实际已收　"+Ledger.Money(r.Received),"Subheading","Ink",true),
                Hint("实际收付看收付款日期，可能包括以前的单。"));
            result.Children.Add(Columns(2,Panel(weights,"Tint"),Panel(balance)));
            if (Book.CanManage)result.Children.Add(Actions(Button("导出期间流水（CSV）",Download)));
        }
        void Load()
        {
            if (from.SelectedDate==null || to.SelectedDate==null || from.SelectedDate>to.SelectedDate)
            { Tell("请选择正确的日期范围。",true);return; }
            string start=Ledger.Day(from.SelectedDate.Value),end=Ledger.Day(to.SelectedDate.Value);
            var b=Book;
            Run("正在汇总全账…",async ct=>
            {
                var r=await Session.Client.Report(b.Revision,start,end,ct);
                if (current!=page || session==null)return;
                if (r.Revision!=Book.Revision)throw new LedgerError("账本已更新，请再核对一次。",409);
                Render(r);
            });
        }
        void SelectPeriod(DateTime start,DateTime end)
        {
            from.SelectedDate=start;to.SelectedDate=end;Load();
        }
        from.SelectedDateChanged+=(_,_)=>Clear();
        to.SelectedDateChanged+=(_,_)=>Clear();
        var controls=Stack(
            Actions(Button("今天",()=>SelectPeriod(today,today)),Button("本月",()=>SelectPeriod(first,today)),
                    Button("上月",()=>SelectPeriod(first.AddMonths(-1),first.AddDays(-1)))),
            Columns(2,Field("开始日期",from),Field("结束日期",to)),Actions(Button("核对这段时间",Load,Tone.Primary)));
        page=new Screen("进销存汇总",parent.Tab,Stack(Panel(controls),result),()=>Return(parent));
        page.Updated=()=>{ if(loaded!=Book.Revision && preview!=null) { Clear();Load(); } };
        Display(page);
        Load();
    }
}
