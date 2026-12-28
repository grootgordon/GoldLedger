using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using GoldLedger.Core;
using GoldLedger.Desktop;

// The harness owns its Application, storage and handler. No real user profile or display capture.
internal sealed class Probe : App
{
    private string step="加载本机控件";
    private Shell shell = null!;
    private readonly TestApi service=new();
    private readonly TestVault vault=new();
    private static void Assert(bool value)
    {
        if (!value) throw new InvalidOperationException();
    }

    [STAThread]
    public new static int Main()
    {
        ResourceAssembly=typeof(Shell).Assembly;
        var app=new Probe();
        app.InitializeComponent();
        app.ShutdownMode=ShutdownMode.OnExplicitShutdown;
        return app.Run();
    }

    protected override async void OnStartup(StartupEventArgs e)
    {
        try
        {
            CultureInfo.CurrentCulture=CultureInfo.GetCultureInfo("zh-CN");
            CultureInfo.CurrentUICulture=CultureInfo.GetCultureInfo("zh-CN");
            UI.Palette();
            UI.Scale(18);
            await Exercise();
            Console.WriteLine("Windows 原生控件、窄窗、大字、编辑、回执、审核和撤销通过");
            Shutdown(0);
        }
        catch(Exception error)
        {
            Console.Error.WriteLine("控件检查未通过　"+step+"　"+error.GetType().Name);
            Environment.Exit(1);
        }
    }

    private static IEnumerable<T> All<T>(DependencyObject parent) where T:FrameworkElement
    {
        for (var i=0;i<VisualTreeHelper.GetChildrenCount(parent);i++)
        {
            var child=VisualTreeHelper.GetChild(parent,i);
            if (child is T element && element.IsVisible)yield return element;
            foreach(var item in All<T>(child))yield return item;
        }
    }
    private T Find<T>(string name) where T:FrameworkElement =>
        All<T>(shell).First(el=>AutomationProperties.GetName(el)==name);
    private bool Has(string label)=>All<TextBlock>(shell).Any(t=>t.Text.Contains(label));
    private async Task Ready(Func<bool>? predicate=null)
    {
        var timer=Stopwatch.StartNew();
        do
        {
            await Dispatcher.Yield(DispatcherPriority.ApplicationIdle);
            shell.UpdateLayout();
            if (predicate?.Invoke() != false) return;
            await Task.Delay(25);
        } while(timer.Elapsed<TimeSpan.FromSeconds(9));
        throw new TimeoutException();
    }
    private Button Action(string label)
    {
        var button=Find<Button>(label);
        Assert(button.IsEnabled && button.ActualWidth>24 && button.ActualHeight>=44);
        button.BringIntoView();
        shell.UpdateLayout();
        return button;
    }
    private static void Fire(Button button)=>button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent));
    private async Task Click(string label)
    {
        Fire(Action(label));
        await Ready();
    }
    private void Paint()
    {
        shell.UpdateLayout();
        Assert(shell.Scroll.ViewportHeight>=110 && shell.Scroll.ScrollableWidth<1);
        var view=new RenderTargetBitmap((int)shell.ActualWidth,(int)shell.ActualHeight,96,96,PixelFormats.Pbgra32);
        view.Render(shell.Frame);
        var stride=view.PixelWidth*4;
        var pixels=new byte[stride*view.PixelHeight];
        view.CopyPixels(pixels,stride,0);
        Assert(pixels.Distinct().Take(12).Count()>=12);
    }
    private async Task Respond(string label,string choice,string detail)
    {
        // ShowDialog runs a nested message loop. Select the actual button on the owned window.
        var trigger=Action(label);
        var answered=false;
        var choose=Dispatcher.InvokeAsync(()=>
        {
            var window=shell.OwnedWindows.OfType<Window>().FirstOrDefault(x=>x.IsVisible);
            if (window==null) return;
            try
            {
                window.UpdateLayout();
                Assert(All<TextBlock>(window).Any(x=>x.Text.Contains(detail)));
                var target=All<Button>(window).Single(x=>AutomationProperties.GetName(x)==choice);
                Assert(target.IsEnabled && target.ActualHeight>=44);
                Fire(target);
                answered=true;
            }
            finally { if (window.IsVisible) window.Close(); }
        },DispatcherPriority.ContextIdle);
        Fire(trigger);
        await choose;
        Assert(answered);
        await Ready();
    }

    private async Task Workflow(int font)
    {
        step="窄窗下用管理身份查看待处理";
        var manager=new TestApi { Manager=true };
        var storage=new TestVault();
        storage.Write(new Access(LedgerClient.Address("ledger.example.org"),
            Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32)),null));
        shell=new Shell(storage,address=>new LedgerClient(new Uri(LedgerClient.Address(address)),manager),
            initialSize:font) {Width=420,Height=570,ShowInTaskbar=false};
        MainWindow=shell;
        shell.Show();
        await Ready(()=>shell.Heading.Text=="首页" && shell.BodyHost.IsEnabled);
        await Click("查看待处理");
        await Ready(()=>Has("已送审，尚未入账") && shell.BodyHost.IsEnabled);
        Paint();
        step="调整记账方式前取消";
        await Click("成员记账方式");
        await Ready(()=>shell.Heading.Text=="成员记账方式" && shell.BodyHost.IsEnabled);
        var picker=Find<ComboBox>("经办甲 的记账方式");
        Assert(picker.SelectedIndex==2);
        picker.SelectedIndex=1;
        await Ready();
        Assert(Has("管理人稍后核对"));
        await Respond("确认调整 经办甲 的记账方式","取消","事后复核");
        Assert(manager.Decisions==0);
        Paint();
        await Click("返回待处理");
        await Ready(()=>Has("已送审，尚未入账") && shell.BodyHost.IsEnabled);
        var request=All<Button>(shell).Single(b=>AutomationProperties.GetName(b).Contains("申请 27"));
        Fire(request);
        await Ready(()=>shell.Heading.Text=="核对申请");
        step="取消通过，填写驳回原因时不能误通过";
        Assert(Has("我方欠料 "+Ledger.Grams(1500)) && Has("本单金额"));
        await Respond("通过并入账","取消",Ledger.Money(120000));
        await Respond("通过并入账","取消","我方欠料 "+Ledger.Grams(1500));
        await Click("驳回申请");
        Assert(Has("请填写") && manager.Decisions==0);
        var reason=Find<TextBox>("需要驳回时填写原因");
        reason.Text="请核对重量";
        await Ready();
        Assert(!Find<Button>("通过并入账").IsEnabled);
        await Respond("驳回申请","取消","请核对重量");
        Assert(reason.Text=="请核对重量" && manager.Decisions==0);
        Paint();
        step="驳回后只写一条处理记录";
        await Respond("驳回申请","驳回申请","请核对重量");
        await Ready(()=>shell.Heading.Text=="处理结果" && shell.BodyHost.IsEnabled);
        Assert(Has("已驳回，未入账") && manager.Decisions==1 && manager.Writes==0);
        await Click("返回待处理");
        await Ready(()=>Has("没有待处理的单据") && shell.BodyHost.IsEnabled);
        await Click("处理记录");
        await Ready(()=>Has("已驳回，未入账") && shell.BodyHost.IsEnabled);
        Fire(All<Button>(shell).Single(b=>AutomationProperties.GetName(b).Contains("申请 27")));
        await Ready(()=>Has("请核对重量"));
        Assert(!Has("通过并入账") && !Has("驳回申请"));
        shell.Close();
    }

    private async Task Exercise()
    {
        var size=18;
        shell=new Shell(vault, address => new LedgerClient(new Uri(LedgerClient.Address(address)),service),
            saveSize:value=>size=value)
            {Width=420,Height=570,ShowInTaskbar=false};
        MainWindow=shell;
        shell.Show();
        await Ready();
        step="小窗加入账本";
        Assert(shell.Heading.Text.Contains("联网版") && Has("打开同一本账"));
        Paint();
        var address=Find<TextBox>("账本地址");
        Assert(address.Text=="");
        var code=Find<PasswordBox>("10 位加入码");
        Assert(AutomationProperties.GetLabeledBy(code)!=null);
        code.Password=new string('0',10);
        address.Text="http://ledger.example.org";
        Assert(code.Password.Length==0);
        await Click("加入账本");
        Assert(service.Joins==0 && Has("可信"));
        address.Text="ledger.example.org";
        code.Password=new string('0',10);
        await Click("加入账本");
        await Ready(()=>shell.Heading.Text=="首页" && shell.BodyHost.IsEnabled);
        Assert(service.Joins==1 && vault.Stored==null && code.Password.Length==0);
        Assert(Has("全账净结存") && Has("待付") && Has("待收"));
        step="200% 字号和最小高度";
        var menu=Action("菜单");
        Fire(menu);
        await Ready();
        Assert(shell.TopActions.Content==menu && menu.ContextMenu.IsOpen);
        // Use the native popup item rather than editing global settings.
        var popup=menu.ContextMenu.Items.OfType<MenuItem>().First(i=>Equals(i.Header,"字号　36"));
        popup.RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
        menu.ContextMenu.IsOpen=false;
        shell.Height=440;
        await Ready();
        Assert(shell.FontSize==36 && size==36);
        var enlarged=size;
        Paint();
        step="宽窗与全部业务入口";
        shell.Width=1120;
        shell.Height=780;
        Action("菜单").ContextMenu.Items.OfType<MenuItem>().First(i=>Equals(i.Header,"字号　18"))
            .RaiseEvent(new RoutedEventArgs(MenuItem.ClickEvent));
        await Ready();
        Assert(shell.Rail.IsVisible && shell.FontSize==18);
        await Click("记一笔");
        foreach(var choice in Ledger.Choices)_=Action(choice);
        step="精度拦截与中文标签";
        await Click(Ledger.Choices[0]);
        Assert(Find<DatePicker>("业务日期").SelectedDate==Ledger.Now.Date);
        var weight=Find<TextBox>("重量（克）");
        var price=Find<TextBox>("单价（元/克）");
        Find<ComboBox>("存到哪里").SelectedIndex=0;
        weight.Text="10.1234";
        price.Text="100";
        await Click("核对这一笔");
        Assert(Has("最多填 3 位") && service.Writes==0);
        step="预览并返回修改";
        weight.Text="10.125";
        await Click("核对这一笔");
        Assert(Has(Ledger.Money(101250)) && service.Writes==0);
        await Click("返回修改");
        Assert(weight.Text=="10.125" && price.Text=="100");
        step="最小化后断网保持遮挡，联网后保留输入";
        shell.WindowState=WindowState.Minimized;
        await Ready(()=>shell.Frame.Visibility==Visibility.Hidden);
        service.Offline=true;
        shell.WindowState=WindowState.Normal;
        await Ready(()=>Has("账本已遮挡"));
        Assert(!shell.Frame.IsEnabled && !weight.IsVisible);
        service.Offline=false;
        await Click("重新核对");
        await Ready(()=>shell.Frame.IsVisible && shell.Frame.IsEnabled);
        Assert(Find<TextBox>("重量（克）")==weight && weight.Text=="10.125");
        step="编辑时收到其他设备更新";
        service.Revision++;
        await Ready(()=>Has("账本有更新"));
        Assert(Find<TextBox>("重量（克）")==weight && weight.Text=="10.125");
        await Click("核对这一笔");
        Assert(Has("填写期间账本有更新"));
        step="双击只发一次并展示回执";
        var save=Action("确认记账");
        Fire(save);
        Assert(!shell.BodyHost.IsEnabled);
        Fire(save);
        await Ready(()=>shell.Heading.Text=="保存结果" && shell.BodyHost.IsEnabled);
        Assert(Has("已记账") && Has("GL-SAMPLE-01") && service.Writes==1 && vault.Stored==null);
        Paint();
        step="原图发出后撤销会话，显示前再次核对";
        await Click("查看原单");
        await Ready(()=>shell.Heading.Text=="原单详情" && shell.BodyHost.IsEnabled);
        await Click("GL-SAMPLE-01 业务单 查看原图 1　示例凭证");
        await Ready(()=>Has("登录已失效"));
        Assert(service.Pictures==1 && service.Expired);
        Assert(!Has("GL-SAMPLE-01") && !Has("全账净结存") && shell.UserLabel.Text=="" && vault.Stored==null);
        shell.Close();
        await Workflow(enlarged);
        step="本机核对记录无法读取";
        vault.Unreadable=true;
        shell=new Shell(vault,initialSize:enlarged) {Width=420,Height=570,ShowInTaskbar=false};
        MainWindow=shell;
        shell.Show();
        await Ready(()=>Has("无法读取本机登录"));
        Assert(shell.FontSize==36);
        Assert(Has("打开同一本账") && !Has("全账净结存"));
        shell.Close();
    }
}

internal sealed class TestVault : IVault
{
    public Access? Stored { get; private set; }
    public bool Unreadable { get; set; }
    public Access? Read()=>Unreadable ? throw new LedgerError("无法读取本机登录和核对记录。") : Stored;
    public bool Write(Access? access){Stored=access;return true;}
}

internal sealed class TestApi : HttpMessageHandler
{
    public int Joins, Writes, Revision;
    public bool Expired, Offline;
    public int Pictures, Decisions;
    public bool Manager;
    private string? rejected;
    private const string SamplePng="iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    private Entry? row;
    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken ct)
    {
        var path=request.RequestUri!.AbsolutePath;
        HttpResponseMessage Ok(object value)=>new(HttpStatusCode.OK){Content=JsonContent.Create(value)};
        if (path=="/api/join")
        {
            Joins++;
            return Ok(new {token=Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32))});
        }
        if (request.Headers.Authorization?.Scheme!="Bearer" || Expired)return new(HttpStatusCode.Unauthorized);
        if (Offline) return new(HttpStatusCode.ServiceUnavailable);
        if (path=="/api/revision")return Ok(new {revision=Revision});
        if (path==$"/api/ledger/entry/{Revision}/0" && row!=null)
        {
            var file=new Proof(new string('a',32),"示例凭证","文件",null,Ledger.Day(Ledger.Now),"演示设备",
                "data:image/png;base64,".Length+SamplePng.Length);
            return Ok(new {revision=Revision,row=row with {Files=[file]}});
        }
        if (path=="/api/originals/"+new string('a',32)+"/bytes")
        {
            Pictures++;
            Expired=true;
            var content=new ByteArrayContent(Convert.FromBase64String(SamplePng));
            content.Headers.ContentType=new("image/png");
            return new(HttpStatusCode.OK){Content=content};
        }
        if (Manager && (path=="/api/workflow/open/0" || path=="/api/workflow/history/0"))
        {
            var example=new WorkItem(27,"经办甲","approval",rejected==null?"pending":"rejected",false,
                "2026-01-02 12:30","create",5,["库位甲","库位甲","原料乙"],"2026-01-02",1500,false,
                Decided:rejected==null?null:"2026-01-02 13:00",By:rejected==null?null:"管理员",
                Reason:rejected,Price:800,Total:120000,AfterDebit:rejected==null?-1500:null);
            return Ok(new WorkList("direct",true,[new WorkMember(2,"经办甲","approval")],
                rejected==null || path.Contains("history") ? [example] : [],null));
        }
        if (Manager && path=="/api/workflow")
        {
            Decisions++;
            var input=await request.Content!.ReadFromJsonAsync<JsonElement>(ct);
            if (input.GetProperty("action").GetString()!="reject" || input.GetProperty("number").GetInt32()!=27 ||
                input.GetProperty("operationId").GetString()?.Length!=32 || rejected!=null)
                return new(HttpStatusCode.UnprocessableEntity);
            rejected=input.GetProperty("reason").GetString();
            return Ok(new {ok=true});
        }
        if (path=="/api/ledger/summary")
        {
            var directory=new DirectoryData(["库位甲","原料乙"],[new("本店",true),new("公司",true)],
                [[],[]],[],[]);
            if (Manager) return Ok(new Book(Revision,0,0,"管理员",[0,0],[0,0],directory,[],true,
                "owner",false,0,0,0,0,true,"direct",rejected==null));
            return Ok(new Book(Revision,row==null?0:1,0,"演示设备",[0,0],[row?.W??0,0],directory,
                row==null?[]:[row],true,"editor",true,0,row?.Total??0,0,0));
        }
        if (path=="/api/ledger")
        {
            Writes++;
            var input=await request.Content!.ReadFromJsonAsync<JsonElement>(ct);
            await Task.Delay(100,ct);
            if(input.GetProperty("w").GetInt64()!=10125 || input.GetProperty("total").GetInt64()!=101250 ||
                input.GetProperty("revision").GetInt32()!=Revision || input.GetProperty("operationId").GetString()?.Length!=32)
                return new(HttpStatusCode.UnprocessableEntity);
            row=new Entry("GL-SAMPLE-01",0,0,1,0,Ledger.Day(Ledger.Now),10125,"",100,101250,[],[],
                [["演示设备",Ledger.Day(Ledger.Now)+" 10:00","登记采购"]]);
            return Ok(new Saved(++Revision,[row.W,0],row));
        }
        return new(HttpStatusCode.NotFound);
    }
}
