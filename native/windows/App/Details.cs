using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using GoldLedger.Core;
using Microsoft.Win32;
using static GoldLedger.Desktop.UI;

namespace GoldLedger.Desktop;

public partial class Shell
{
    private void OpenEntry(int index)
    {
        var parent=current!;
        Screen? page=null;
        int loaded=-1;
        void Fetch()
        {
            if (busy || session==null || loaded==Book.Revision) return;
            var book=Book;
            Run("正在打开原单…",async ct=>
            {
                var row=await Session.Client.FetchEntry(book,index,ct);
                if (Book.Revision!=book.Revision) throw new LedgerError("原单有更新，请再打开一次。",409);
                loaded=book.Revision;
                var contents=DetailLayout(book,row);
                double oldOffset=page==null?0:Scroll.VerticalOffset;
                page=new Screen("原单详情",1,contents,()=>Return(parent)){Updated=Fetch,ScrollOffset=oldOffset};
                Display(page,oldOffset>0);
            });
        }
        Fetch();
    }

    private FrameworkElement DetailLayout(Book book, Entry row)
    {
        var heading=Stack(Head(row.Type+"　"+row.D),Hint(row.Id),Text(Ledger.Grams(row.W),"Figure","Accent",true),
            Text(row.Direction(book.Directory)),Text(row.Settlement,"Subheading",row.IsVoid?"Danger":"Ink",true));
        if (row.IsVoid)heading.Children.Add(Text("作废原因　"+row.Voided,"Body","Danger"));
        if (!string.IsNullOrWhiteSpace(row.Material))heading.Children.Add(Text("料型　"+row.Material));
        if (!string.IsNullOrWhiteSpace(row.Note))heading.Children.Add(Text("备注　"+row.Note));
        var contents=Stack(Panel(heading,"Tint"));
        bool writable=book.CanWrite && !row.IsVoid && Session.Pending==null;
        bool sell=row.T==5;
        string verb=sell?"收款":"付款";
        if (row.T is 0 or 5)
        {
            var money=Stack(Head(sell?"销售款":"采购款"),
                row.Price==null?null:Text("单价　"+Ledger.Price(row.Price.Value)),
                Text((sell?"应收　":"应付　")+(row.Total==null?"未定价":Ledger.Money(row.Total))),
                Text((sell?"已收　":"已付　")+Ledger.Money(row.Paid)),
                writable&&(!sell||row.Gap>0)?Actions(Button("登记"+verb,()=>Pay(row),Tone.Primary)):null);
            for (int i=0;i<row.Pays.Length;i++)
            {
                var p=row.Pays[i];
                string method=sell?p.To??"":p.Method??"银行转账";
                money.Children.Add(Head($"第 {i+1} 笔{verb}　"+Ledger.Money(p.Amount)));
                money.Children.Add(Hint(p.Time+"　"+method+"　"+p.By));
                if (!sell && p.Method==null && book.CanManage)
                    money.Children.Add(Hint(p.From+" → "+p.To));
                money.Children.Add(ProofLinks(row,p.Files,i,writable));
            }
            contents.Children.Add(Panel(money));
        }
        contents.Children.Add(Panel(Stack(Head("业务凭证"),ProofLinks(row,row.Files,-1,writable))));
        if (row.Logs.Length!=0)
        {
            var log=Stack(Head("操作记录"));
            foreach(var entry in row.Logs)log.Children.Add(Text(string.Join("　",entry)));
            contents.Children.Add(Panel(log));
        }
        if (writable && book.CanManage)
            contents.Children.Add(Panel(Stack(Head("记错了这笔"),Hint("原单与凭证保留。只缺付款或图片，请在上方补记。"),
                Actions(Button("作废这张单",()=>VoidEntry(row),Tone.Danger)))));
        else if (writable)contents.Children.Add(Hint("如需作废，请联系管理账本的人。"));
        return contents;
    }

    private FrameworkElement ProofLinks(Entry row,Proof[] files,int payment,bool writable)
    {
        string subject=payment<0?"业务单":$"第 {payment+1} 笔"+(row.T==5?"收款":"付款");
        var list=Stack();
        if (files.Length==0)list.Children.Add(Hint("还没有凭证。"));
        else if (Book.Role=="viewer")list.Children.Add(Hint($"{files.Length} 张凭证，当前身份不能查看原图。"));
        else
        {
            for(int i=0;i<files.Length;i++)
            {
                var proof=files[i];
                var title=$"查看原图 {i+1}　"+proof.Type;
                list.Children.Add(Actions(Button(title,()=>SeeImage(row,proof,subject),name:row.Id+" "+subject+" "+title)));
            }
        }
        if (writable)
            list.Children.Add(Actions(Button("添加"+subject+"凭证",()=>Attach(row,payment),name:row.Id+" 添加"+subject+"凭证")));
        return list;
    }

    private void ReviewExisting(Screen form,Book original,Entry old,Func<Book,Entry,Prepared> prepare)
    {
        if(!ReadyToWrite())return;
        var book=Book;
        Run("正在核对原单…",async ct=>
        {
            var now=await Session.Client.FetchEntry(book,old.I,ct);
            if (now.Id!=old.Id || now.IsVoid)
                throw new LedgerError("这张单已变更或作废，无法继续。请返回流水重新核对。");
            var prepared=prepare(book,now);
            if (now.Pays.Length!=old.Pays.Length || now.Paid!=old.Paid ||
                now.Files.Length!=old.Files.Length || now.Logs.Length!=old.Logs.Length)
            {
                var change=$"原单已更新。收付款 {old.Pays.Length} 笔 → {now.Pays.Length} 笔，已收付 "+
                    Ledger.Money(old.Paid)+" → "+Ledger.Money(now.Paid)+"。";
                prepared=prepared with { Summary=[change,..prepared.Summary] };
            }
            Review(form,original,book,prepared);
        });
    }

    private void Pay(Entry row)
    {
        if (!ReadyToWrite())return;
        var original=Book;
        var parent=current!;
        bool sale=row.T==5;
        var amount=Input("金额","",16,true);
        var time=Ledger.Now;
        var date=Date(sale?"收款日期":"付款日期",time);
        var hour=Labels("时",Enumerable.Range(0,24).Select(n=>n+" 时"),time.Hour);
        var minute=Labels("分",Enumerable.Range(0,60).Select(n=>n+" 分"),time.Minute);
        string[] methods=[..Ledger.Methods,"银行转账"];
        var method=Labels("方式",methods);
        var payer=Input("付款账户说明","",70);
        var payee=Input("收款账户说明","",70);
        var agent=Input("经办人",original.Username.Length<=20?original.Username:"",20);
        var bank=Stack(Field("付款账户说明",payer),Field("收款账户说明",payee),
            Hint("各填 5 至 70 字，请用能区分账户的简称，避免填写完整账号。"));
        bank.Visibility=Visibility.Collapsed;
        string verb=sale?"收款":"付款";
        var due=Panel(Stack(Head(row.Id),Text(row.Direction(original.Directory)),
            Text((sale?"应收　":"应付　")+(row.Total==null?"未定价":Ledger.Money(row.Total))),
            Text(row.Settlement,"TitleSize","Accent",true),Text("已"+verb+"　"+Ledger.Money(row.Paid))),"Tint");
        var fields=Stack(Field(sale?"本次实收（元）":"本次实付（元）",amount),
            row.Gap>0?Actions(Button("填入剩余 "+Ledger.Money(row.Gap),()=>amount.Text=Ledger.EditMoney(row.Gap.Value))):null,
            Field(verb+"方式",method),bank,Field(verb+"日期",date),
            Columns(2,Field("小时",hour),Field("分钟",minute)),Hint("采用账本时间，收付款不改变克重。"),
            Field("经办人",agent,"填写 1 至 20 字的简称。操作记录会另记登录身份。"));
        var root=Stack(due,Panel(fields));
        var form=new Screen("登记"+verb,1,root,()=>Return(parent)){ Editing=true,Baseline=original };
        foreach (var box in new[]{amount,payer,payee,agent})box.TextChanged+=(_,_)=>form.Dirty=true;
        hour.SelectionChanged+=(_,_)=>form.Dirty=true;
        minute.SelectionChanged+=(_,_)=>form.Dirty=true;
        date.SelectedDateChanged+=(_,_)=>form.Dirty=true;
        method.SelectionChanged+=(_,_)=>
        {
            form.Dirty=true;
            bank.Visibility=!sale&&UI.Key(method)==4?Visibility.Visible:Visibility.Collapsed;
        };
        void Next()=>ReviewExisting(form,original,row,(book,updated)=>Ledger.Payment(book,updated,amount.Text,
            Chosen(date).AddHours(UI.Key(hour)??0).AddMinutes(UI.Key(minute)??0),methods[UI.Key(method)??0],
            payer.Text,payee.Text,agent.Text));
        root.Children.Add(Actions(Button("核对"+verb,Next,Tone.Primary),Button("取消",GoBack)));
        Display(form);
        amount.Focus();
    }

    private void VoidEntry(Entry row)
    {
        if (!ReadyToWrite()||!Book.CanManage)return;
        var initial=Book;
        var parent=current!;
        var reason=Input("作废原因","",200);
        reason.TextWrapping=TextWrapping.Wrap;
        reason.MinLines=3;
        var root=Stack(Panel(Stack(Head(row.Id),Text(row.Type+"　"+Ledger.Grams(row.W)),Text(row.Direction(Book.Directory)),
            Text("作废后退出汇总。不会退回真实款项，也不会删除原单和凭证。","Body","Danger")),"Warm"),
            Panel(Field("作废原因（必填）",reason)));
        var form=new Screen("作废这张单",1,root,()=>Return(parent)){ Editing=true,Baseline=initial };
        reason.TextChanged+=(_,_)=>form.Dirty=true;
        void Next()=>ReviewExisting(form,initial,row,(book,updated)=>Ledger.Void(book,updated,reason.Text));
        root.Children.Add(Actions(Button("取消",GoBack),Button("核对作废影响",Next,Tone.Danger)));
        Display(form);
        reason.Focus();
    }

    private static BitmapSource? Thumbnail(byte[] bytes,int max)
    {
        try
        {
            using var stream = new MemoryStream(bytes,false);
            var decoder=BitmapDecoder.Create(stream,BitmapCreateOptions.DelayCreation,BitmapCacheOption.None);
            var frame=decoder.Frames[0];
            int width=frame.PixelWidth,height=frame.PixelHeight;
            if (decoder.Frames.Count!=1 || width<=0 || height<=0 || width>8192 || height>8192 ||
                (long)width*height>32_000_000)
                throw new LedgerError("图片尺寸过大或含有动态帧，请选择静态图片。");
            using var copy=new MemoryStream(bytes,false);
            var result=new BitmapImage();
            result.BeginInit();
            result.CacheOption=BitmapCacheOption.OnLoad;
            result.StreamSource=copy;
            if(width>=height)result.DecodePixelWidth=Math.Min(width,max);
            else result.DecodePixelHeight=Math.Min(height,max);
            result.EndInit();
            result.Freeze();
            return result;
        }
        catch (Exception error) when (error is NotSupportedException or FileFormatException or ArgumentException or IOException)
        {
            if (Images.Format(bytes)=="webp")return null;
            throw new LedgerError("图片无法打开，请重新选择完整的静态原图。");
        }
    }

    private void Attach(Entry row,int payment)
    {
        if (!ReadyToWrite())return;
        var parent=current!;
        var initial=Book;
        var images=new List<(byte[] Data,BitmapSource? Preview)>();
        var list=Stack();
        var target=payment<0?"业务单":$"第 {payment+1} 笔"+(row.T==5?"收款":"付款");
        var root=Stack(Panel(Stack(Head(row.Id),Text("给"+target+"补图"),Text(row.Direction(Book.Directory)),
            Hint("每次最多 9 张。支持 PNG、JPEG 和静态 WebP，每张不超过 10 MB。确认前请检查原图中的敏感信息。"))),list);
        var form=new Screen("添加凭证",1,root,()=>Return(parent)){Editing=true,Baseline=initial};
        void Render()
        {
            list.Children.Clear();
            for(int i=0;i<images.Count;i++)
            {
                int index=i;
                var file=images[i];
                var heading=Head($"第 {i+1} 张　{file.Data.Length/1024d:N1} KB");
                var photo=new Image { Source=file.Preview,MaxHeight=220,Stretch=Stretch.Uniform,HorizontalAlignment=HorizontalAlignment.Left };
                UI.Name(photo,$"第 {i+1} 张凭证预览");
                list.Children.Add(Panel(Stack(heading,
                    file.Preview==null?Hint("系统缺少 WebP 预览能力，请核对原件后再添加。"):photo,
                    Actions(Button("移除这张",()=>{images.RemoveAt(index);Render();},name:$"移除第 {i+1} 张")))));
            }
            form.Dirty=images.Count>0;
        }
        void Pick()
        {
            var picker=new OpenFileDialog { Title="选择凭证原图",Filter="图片|*.png;*.jpg;*.jpeg;*.webp",
                CheckFileExists=true, Multiselect=true, AddToRecent=false };
            if(picker.ShowDialog(this)!=true || form!=current || session==null)return;
            var paths=picker.FileNames;
            if(images.Count+paths.Length>9) { Tell("最多选 9 张，请分次补图。",true);return; }
            Run("正在读取图片…",async ct=>
            {
                var buffer=new List<(byte[] Data,BitmapSource? Preview)>();
                long total=images.Sum(x=>x.Data.LongLength);
                foreach(var path in paths)
                {
                    await using var stream = new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read,81920,true);
                    if(stream.Length is < 12 or > Images.MaxBytes)throw new LedgerError("图片过大或文件为空，每张最多 10 MB。");
                    if((total+=stream.Length)>24*1024*1024)throw new LedgerError("图片总量过大，请分次添加。");
                    var bytes=new byte[(int)stream.Length];
                    await stream.ReadExactlyAsync(bytes,ct);
                    _=Images.Format(bytes);
                    var thumb=await Task.Run(()=>Thumbnail(bytes,520),ct);
                    buffer.Add((bytes,thumb));
                }
                ct.ThrowIfCancellationRequested();
                if(current==form) { images.AddRange(buffer);Render(); }
            });
        }
        void Next()=>ReviewExisting(form,initial,row,(book,updated)=>
            Images.Attach(book,updated,payment,images.Select(p=>p.Data).ToArray()));
        root.Children.Add(Actions(Button("选择图片",Pick),Button("核对凭证",Next,Tone.Primary),Button("取消",GoBack)));
        Display(form);
    }

    private void SeeImage(Entry row,Proof proof,string subject)
    {
        var parent=current!;
        var view=presentation;
        var s=Session;
        Run("正在读取原图…",async ct=>
        {
            var bytes=await s.Client.Original(proof,ct);
            BitmapSource? preview=null;
            try { preview=await Task.Run(()=>Thumbnail(bytes,2200),ct); }
            catch (LedgerError) { /* Keep the authorized original available for older attachments. */ }
            ct.ThrowIfCancellationRequested();
            if (session!=s || current!=parent || covered || presentation!=view) return;
            var revision=await s.Client.Revision(ct);
            ct.ThrowIfCancellationRequested();
            if (session!=s || current!=parent || covered || presentation!=view) return;
            if (revision<s.Book.Revision) throw new LedgerError("取到的账本比刚才的旧，请先核对账本。");
            var title=subject+" · "+proof.Type;
            var photo=new Image { Source=preview,Stretch=Stretch.Uniform,MaxHeight=650,HorizontalAlignment=HorizontalAlignment.Center };
            UI.Name(photo,title);
            var zoom=new Slider { Minimum=1,Maximum=4,Value=1,TickFrequency=.25,MinWidth=140,MinHeight=44 };
            UI.Name(zoom,"预览放大倍数");
            var viewer=new ScrollViewer { Content=photo,MaxHeight=670,HorizontalScrollBarVisibility=ScrollBarVisibility.Auto,
                VerticalScrollBarVisibility=ScrollBarVisibility.Auto,PanningMode=PanningMode.Both };
            void Resize()
            {
                photo.Width=Math.Max(240,viewer.ActualWidth-24)*zoom.Value;
                photo.MaxHeight=650*zoom.Value;
            }
            zoom.ValueChanged+=(_,_)=>Resize();
            viewer.SizeChanged+=(_,_)=>Resize();
            var panel=Stack(Head(title),Hint(row.Id+"　"+proof.Time+"　"+proof.Who),
                preview!=null?viewer:Text("此系统无法预览该原图。可以将原件另存后查看。"),
                preview!=null?Field("放大预览",zoom):null,
                Actions(Button("另存原图",()=>SaveOriginal(bytes,row.Id)),Button("返回原单",GoBack)));
            Display(new Screen("凭证原图",1,Panel(panel),()=>Return(parent)));
        });
    }

    private static async Task WriteComplete(string path,byte[] bytes,CancellationToken ct)
    {
        string staging=Path.Combine(Path.GetDirectoryName(path)!,Guid.NewGuid().ToString("N")+".tmp");
        try
        {
            await using (var stream=new FileStream(staging,FileMode.CreateNew,FileAccess.Write,FileShare.None,81920,true))
            {
                await stream.WriteAsync(bytes,ct);
                await stream.FlushAsync(ct);
            }
            ct.ThrowIfCancellationRequested();
            File.Move(staging,path,true);
        }
        finally { if (File.Exists(staging)) File.Delete(staging); }
    }

    private void SaveOriginal(byte[] bytes,string reference)
    {
        if (session==null || Book.Role=="viewer")return;
        var view=presentation;
        var s=session;
        if (!Confirm(this,"另存原图","另存的文件没有加密，请保管好原件。","选择位置","取消",false))return;
        if (session!=s || covered || presentation!=view) return;
        Run("正在保存原图…",async ct=>
        {
            string format=Images.Format(bytes);
            var target=new SaveFileDialog { Title="原图保存位置", FileName=reference+"."+format,
                Filter="原图|*."+format,AddExtension=true,OverwritePrompt=true,AddToRecent=false };
            if (target.ShowDialog(this)!=true)return;
            if (session!=s || covered || presentation!=view) return;
            var revision=await s.Client.Revision(ct);
            if (session!=s || covered || presentation!=view) return;
            if (revision<s.Book.Revision) throw new LedgerError("取到的账本比刚才的旧，请先核对账本。");
            await WriteComplete(target.FileName,bytes,ct);
            Tell("已保存原图。");
        });
    }
}
