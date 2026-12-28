using System.Globalization;
using System.Security.Principal;
using System.Windows;
using Microsoft.Win32;

namespace GoldLedger.Desktop;

public partial class App : Application
{
    private Mutex? instance;
    private EventWaitHandle? show;
    private RegisteredWaitHandle? wake;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        // Keep one active writer to the current profile's protected session.
        using var identity = WindowsIdentity.GetCurrent();
        var scope = @"Local\GoldLedger.Native." + identity.User?.Value;
        instance = new Mutex(true, scope, out var first);
        show = new EventWaitHandle(false, EventResetMode.AutoReset, scope + ".show");
        if (!first)
        {
            show.Set();
            instance.Dispose();
            instance = null;
            Shutdown();
            return;
        }
        CultureInfo.DefaultThreadCurrentCulture = CultureInfo.GetCultureInfo("zh-CN");
        CultureInfo.DefaultThreadCurrentUICulture = CultureInfo.GetCultureInfo("zh-CN");
        UI.Palette();
        UI.Scale(18);
        SystemEvents.UserPreferenceChanged += PreferenceChanged;
        MainWindow = new Shell();
        MainWindow.Show();
        wake = ThreadPool.RegisterWaitForSingleObject(show, (_, _) => Dispatcher.InvokeAsync(() =>
        {
            if (MainWindow.WindowState == WindowState.Minimized) MainWindow.WindowState = WindowState.Normal;
            MainWindow.Activate();
        }), null, Timeout.Infinite, false);
    }

    private void PreferenceChanged(object sender, UserPreferenceChangedEventArgs e) =>
        Dispatcher.InvokeAsync(UI.Palette);

    protected override void OnExit(ExitEventArgs e)
    {
        SystemEvents.UserPreferenceChanged -= PreferenceChanged;
        wake?.Unregister(null);
        show?.Dispose();
        instance?.ReleaseMutex();
        instance?.Dispose();
        base.OnExit(e);
    }
}
