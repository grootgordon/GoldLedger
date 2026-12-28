using System.IO;
using System.Windows;
using System.Windows.Automation.Peers;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Threading;
using GoldLedger.Core;
using static GoldLedger.Desktop.UI;

namespace GoldLedger.Desktop;

public partial class Shell : Window
{
    private sealed class Screen(string title, int tab, FrameworkElement content, Action? back = null)
    {
        public string Title { get; } = title;
        public int Tab { get; } = tab;
        public FrameworkElement Content { get; } = content;
        public Action? Back { get; } = back;
        public Action? Updated { get; set; }
        public bool Editing { get; init; }
        public bool Review { get; init; }
        public bool Scoped { get; init; }
        public bool Dirty { get; set; }
        public bool ParentDraft { get; init; }
        public Book? Baseline { get; init; }
        public double ScrollOffset { get; set; }
        public Action? Clean { get; set; }
    }
    private readonly IVault vault;
    private readonly Func<string,LedgerClient> client;
    private readonly DispatcherTimer heartbeat = new(DispatcherPriority.Background);
    private readonly CancellationTokenSource closing = new();
    private LedgerSession? session;
    private LedgerSession Session => session ?? throw new OperationCanceledException();
    private Book Book => Session.Book;
    private Screen? current;
    private bool compact, switchingTab, checking, offline, closed;
    private int failures, attempt, font = 18;
    private DateTime checkedAt;
    private CancellationTokenSource? operation;
    private bool canCancel;
    private bool covered;
    private int presentation;
    private FrameworkElement? previousFocus;
    private int generation;
    private bool busy => operation != null;

    private readonly Action<int>? saveSize;

    public Shell() : this(new Vault(), initialSize: ReadSize(), saveSize: RememberSize) { }
    internal Shell(IVault vault, Func<string,LedgerClient>? client = null, int initialSize=18, Action<int>? saveSize=null)
    {
        this.saveSize = saveSize;
        font = ReadingSizes.Contains(initialSize) ? initialSize : 18;
        Scale(font);
        this.vault = vault;
        this.client = client ?? (address => new LedgerClient(address));
        InitializeComponent();
        Width = Math.Min(Width, SystemParameters.WorkArea.Width);
        Height = Math.Min(Height, SystemParameters.WorkArea.Height);
        Loaded += (_, _) =>
        {
            Adapt(true);
            Access? saved;
            try { saved=vault.Read(); }
            catch (LedgerError error)
            {
                LoginPage(unreadable:true);
                Tell(error.Message,true);
                return;
            }
            LoginPage("",saved);
        };
        SizeChanged += (_, _) => Adapt(false);
        PreviewKeyDown += KeyPressed;
        heartbeat.Interval = TimeSpan.FromSeconds(1.2);
        heartbeat.Tick += (_, _) => Pulse();
        Activated += (_, _) => { if (session != null) Pulse(); };
        StateChanged += (_, _) =>
        {
            if (WindowState == WindowState.Minimized)
            {
                presentation++;
                if (!covered) previousFocus=Keyboard.FocusedElement as FrameworkElement;
                Cover();
            }
            else
            {
                if (session == null) Reveal();
                else Pulse();
            }
        };
        Closing += (_, args) =>
        {
            if (closed) return;
            if (busy && !canCancel)
            {
                args.Cancel = true;
                Tell("正在处理，请等结果确认后再关闭。", true);
                return;
            }
            if (!AllowLeave(true)) { args.Cancel = true; return; }
            closed = true;
            heartbeat.Stop();
            closing.Cancel();
            operation?.Cancel();
            current?.Clean?.Invoke();
            if (session?.Temporary == true) _ = session.Forget();
            session?.Dispose();
            session = null;
        };
    }

    private void Cover(bool unavailable=false)
    {
        covered=true;
        Frame.Visibility=Visibility.Hidden;
        Frame.IsEnabled=false;
        Privacy.Visibility=Visibility.Visible;
        if (!unavailable)
        {
            PrivacyContent.Content=Stack(Head("正在核对登录…"),Hint("核对通过后，回到刚才的页面。"));
            return;
        }
        var retry=Button("重新核对",Pulse,Tone.Primary);
        PrivacyContent.Content=Panel(Stack(Head("账本已遮挡"),
            Text("暂时无法核对登录。填写的内容还在这里，请连网后再试。"),
            Actions(retry,Button("退出这台设备",Logout))));
        retry.Focus();
    }

    private void Reveal()
    {
        if (!covered || WindowState==WindowState.Minimized) return;
        covered=false;
        PrivacyContent.Content=null;
        Privacy.Visibility=Visibility.Collapsed;
        Frame.Visibility=Visibility.Visible;
        Frame.IsEnabled=true;
        if (previousFocus is { IsVisible:true, IsEnabled:true } target && target.IsDescendantOf(Frame)) target.Focus();
        previousFocus=null;
    }

    private void KeyPressed(object sender, KeyEventArgs args)
    {
        if (covered) return;
        bool escape = args.Key == System.Windows.Input.Key.Escape;
        bool back = args.Key == System.Windows.Input.Key.System && args.SystemKey == System.Windows.Input.Key.Left &&
            Keyboard.Modifiers == ModifierKeys.Alt;
        if (Keyboard.FocusedElement is ComboBox { IsDropDownOpen:true } || args.ImeProcessedKey != System.Windows.Input.Key.None) return;
        if (escape || back)
        {
            if (busy && canCancel) CancelOperation();
            else if (!busy && current?.Back != null) GoBack();
            else return;
            args.Handled = true;
        }
        if (busy || session == null) return;
        if (args.Key == System.Windows.Input.Key.F5)
        {
            args.Handled = true;
            RefreshNow();
        }
        if (Keyboard.Modifiers == ModifierKeys.Control && args.Key == System.Windows.Input.Key.N && Book.CanWrite)
        {
            args.Handled = true;
            StartEntry();
        }
    }

    private void Adapt(bool force)
    {
        if (!IsLoaded || ActualWidth == 0) return;
        var next = ActualWidth < Math.Max(860, font * 42) || ActualHeight < 620 || font >= 28;
        double margin = ActualWidth < 620 ? 14 : 26;
        TopBar.Margin = new Thickness(margin,12,margin,0);
        BodyHost.Margin = new Thickness(margin,8,margin,22);
        TopScroll.MaxHeight = Math.Max(165, ActualHeight * .52);
        NoticeScroll.MaxHeight = Math.Clamp(ActualHeight * .24,90,260);
        if (force || compact != next)
        {
            compact = next;
            UpdateMenus();
        }
    }

    private void UpdateMenus()
    {
        Rail.Visibility = session == null || compact ? Visibility.Collapsed : Visibility.Visible;
        bool canAdd = session != null && Book.CanWrite && Session.Pending == null && Book.Directory.Cards().Any();
        NewHost.Content = canAdd ? Button("记一笔",StartEntry,Tone.Primary) : null;
        if (busy)
        {
            TopActions.Content = canCancel ? Button("取消",CancelOperation) : null;
            return;
        }
        var menu = Button(compact && session != null ? "菜单" : "字号", () => { });
        var choices = new ContextMenu { PlacementTarget=menu,Placement=PlacementMode.Bottom, FontSize=font };
        menu.ContextMenu=choices;
        void Item(string title, Action click, bool selected = false)
        {
            var item = new MenuItem { Header=title,MinHeight=44,IsChecked=selected };
            item.Click += (_,_)=>click();
            choices.Items.Add(item);
        }
        if (compact && session != null)
        {
            if (canAdd) Item("记一笔",StartEntry);
            string[] tabs = ["首页","流水","存料卡","我的"];
            for (int i = 0; i < tabs.Length; i++)
            {
                int index=i;
                Item(tabs[index],()=>Navigate(index),current?.Tab==index);
            }
            Item("刷新账本",RefreshNow);
            choices.Items.Add(new Separator());
        }
        foreach (var size in ReadingSizes)
        {
            Item("字号　"+size,()=>{ font=size; Scale(font); Adapt(true); saveSize?.Invoke(font); },size==font);
        }
        menu.Click += (_, _) => choices.IsOpen=true;
        TopActions.Content = session != null && !compact ? Actions(Button("刷新",RefreshNow),menu) : menu;
    }

    private void TabChanged(object sender, SelectionChangedEventArgs args)
    {
        if (switchingTab || current == null || session == null || Tabs.SelectedIndex < 0) return;
        int index = Tabs.SelectedIndex;
        if (busy || !AllowLeave())
        {
            Select(current.Tab);
            return;
        }
        Navigate(index,true);
    }
    private void Select(int index)
    {
        switchingTab = true;
        Tabs.SelectedIndex = index;
        switchingTab = false;
    }

    private void Navigate(int index, bool checkedLeave = false)
    {
        if (session == null || busy || covered || (!checkedLeave && !AllowLeave())) return;
        current?.Clean?.Invoke();
        switch (index)
        {
            case 1: Journal(); break;
            case 2: Cards(); break;
            case 3: Account(); break;
            default: Home(); break;
        }
    }

    private bool AllowLeave(bool closingWindow = false, bool returning = false)
    {
        if (session?.Pending != null && (closingWindow || current?.Review==true && !returning))
            return Confirm(this,"这笔结果还没确认",
                "离开后草稿和图片不会保留。请先核对原单，再决定是否记账。",
                closingWindow?"仍要关闭":"仍要离开","继续核对");
        if (current?.Dirty != true && (returning || current?.ParentDraft != true)) return true;
        return Confirm(this,"这笔还没保存","离开会放弃这次填写的内容。已经保存的账不受影响。",
            "放弃这笔","继续填写");
    }

    private void GoBack()
    {
        if (busy || current?.Back == null || (!current.Review && !AllowLeave(returning:true))) return;
        if (current.Review && session?.Pending!=null){ PendingNotice(); return; }
        current.Dirty=false;
        current.Clean?.Invoke();
        current.Back();
    }

    private void Display(Screen page, bool restore = false)
    {
        if (current != null && !ReferenceEquals(page,current)) current.ScrollOffset=Scroll.VerticalOffset;
        current = page;
        if (session != null) Select(page.Tab);
        Heading.Text = page.Title;
        BackHost.Content = page.Back != null ? Button("返回", GoBack) : null;
        BodyHost.Content = page.Content;
        if (session==null) Reveal();
        ClearNotice();
        TopScroll.ScrollToHome();
        UpdateMenus();
        HealthLine();
        if (session?.Pending != null) PendingNotice();
        Dispatcher.InvokeAsync(() =>
        {
            if (current != page) return;
            Scroll.ScrollToVerticalOffset(restore ? page.ScrollOffset : 0);
            if (!restore && !page.Editing) Heading.BringIntoView();
        },DispatcherPriority.Loaded);
    }

    private void ClearNotice()
    {
        Message.Text = "";
        Recovery.Content = null;
        Notice.Visibility = Visibility.Collapsed;
    }
    private void Tell(string text, bool caution = false, FrameworkElement? action = null)
    {
        if (closed) return;
        Message.Text=text;
        Message.SetResourceReference(TextBlock.ForegroundProperty,caution ? "Caution" : "Ink");
        Notice.SetResourceReference(Border.BackgroundProperty,caution ? "Warm" : "Tint");
        Recovery.Content=action;
        Notice.Visibility=Visibility.Visible;
        NoticeScroll.ScrollToTop();
        if (caution) Notice.BringIntoView();
        if (UIElementAutomationPeer.FromElement(Message) is { } peer)
            peer.RaiseAutomationEvent(AutomationEvents.LiveRegionChanged);
    }

    private void HealthLine()
    {
        if (session == null) { Health.Visibility=Visibility.Collapsed; return; }
        var account=Book.Username+" · "+Book.Access;
        UserLabel.Text=account;
        ServerLabel.Text=new Uri(Session.Client.Origin).Authority;
        var timestamp = checkedAt.Date == Ledger.Now.Date ? checkedAt.ToString("HH:mm:ss") : checkedAt.ToString("yyyy-MM-dd HH:mm");
        Health.Visibility=Visibility.Visible;
        Health.Text=(compact ? ServerLabel.Text+" · "+account+"　" : "")+
            (offline || Session.Stale ? "连接中断，上次核对 " : "已核对 ")+timestamp+
            (Session.Temporary ? "　仅本次登录" : "")+(Session.VaultWarning?"　请检查安全存储":"");
        Health.SetResourceReference(TextBlock.ForegroundProperty,offline || Session.Stale ? "Danger":"Muted");
    }

    private void CancelOperation()
    {
        if (!canCancel || operation == null) return;
        attempt++;
        operation.Cancel();
        Tell("已取消。");
    }

    private async void Run(string label, Func<CancellationToken,Task> work, bool cancellable = true)
    {
        if (busy || closed || session?.Busy==true) return;
        using var source=CancellationTokenSource.CreateLinkedTokenSource(closing.Token);
        operation=source;
        canCancel=cancellable;
        int epoch=generation;
        Working.Visibility=Visibility.Visible;
        Working.IsIndeterminate=true;
        BodyHost.IsEnabled=Rail.IsEnabled=BackHost.IsEnabled=Recovery.IsEnabled=false;
        UpdateMenus();
        Tell(label);
        try
        {
            await work(source.Token);
            if (Message.Text==label) ClearNotice();
        }
        catch (OperationCanceledException)
        {
            if (!closed && epoch==generation) Tell("已取消。");
        }
        catch (LedgerError error)
        {
            if (epoch==generation && !closed) Problem(error);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or NotSupportedException or
                                     FormatException or System.Security.SecurityException)
        {
            if (epoch==generation) Tell("文件无法读写，请检查文件格式、权限和可用空间。",true);
        }
        catch (Exception)
        {
            if (epoch==generation && !closed)
            {
                if (session?.Pending != null) PendingNotice();
                else Tell("未能完成，请重新核对。如仍有问题，请联系管理员。",true);
            }
        }
        finally
        {
            operation=null;
            if (!closed)
            {
                Working.IsIndeterminate=false;
                Working.Visibility=Visibility.Hidden;
                BodyHost.IsEnabled=Rail.IsEnabled=BackHost.IsEnabled=Recovery.IsEnabled=true;
                UpdateMenus();
                HealthLine();
                if (covered && session!=null) Pulse();
            }
        }
    }

    private void Problem(LedgerError error)
    {
        if (error.Status==401 && session!=null) { Expired(); return; }
        if (session?.Pending!=null) { PendingNotice(error.Status,error.Message); return; }
        if (error.Status==409 && session!=null)
        {
            Tell(error.Message,true,Button("核对最新账本",RefreshNow));
            return;
        }
        Tell(error.Message,true);
    }

    private void Expired()
    {
        if (session==null || closed) return;
        var origin=session.Client.Origin;
        bool pending=session.Pending!=null;
        generation++;
        heartbeat.Stop();
        afterSave=null;
        saving=null;
        UserLabel.Text=ServerLabel.Text=Health.Text="";
        current?.Clean?.Invoke();
        operation?.Cancel();
        var cleared=session.Forget();
        session.Dispose();
        session=null;
        foreach (Window window in OwnedWindows.Cast<Window>().ToArray()) window.Close();
        LoginPage(origin);
        Tell("此设备的登录已失效，请重新登录。"+(pending?"请先核对刚才的原单，避免重复记账。":"")+
            (cleared?"":"未能清除本机登录，请检查安全存储。"),true);
    }
}
