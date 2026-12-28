using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using GoldLedger.Core;
using Microsoft.Win32;

namespace GoldLedger.Desktop;

internal sealed record Option(int Key, string Label)
{
    public override string ToString() => Label;
}
internal enum Tone { Normal, Primary, Danger }

internal static class UI
{
    public static void Palette()
    {
        bool high = SystemParameters.HighContrast;
        bool dark = false;
        try
        {
            dark = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                "AppsUseLightTheme", 1) is 0;
        }
        catch (Exception error) when (error is System.Security.SecurityException or UnauthorizedAccessException) { }
        void Add(string key, string light, string night, Brush contrast)
        {
            Brush brush = high ? contrast :
                new SolidColorBrush((Color)ColorConverter.ConvertFromString(dark ? night : light));
            if (!brush.IsFrozen && brush.CanFreeze) brush.Freeze();
            Application.Current.Resources[key] = brush;
        }
        Add("Surface", "#FAF9F6", "#1B1D1D", SystemColors.WindowBrush);
        Add("Card", "#FFFFFF", "#252827", SystemColors.WindowBrush);
        Add("Ink", "#162622", "#F1F5F4", SystemColors.WindowTextBrush);
        Add("Muted", "#505F5C", "#BCC9C6", SystemColors.WindowTextBrush);
        Add("Line", "#D7E2DD", "#4C5755", SystemColors.WindowTextBrush);
        Add("Accent", "#00695C", "#87E4CF", SystemColors.HotTrackBrush);
        Add("Solid", "#00695C", "#00695C", SystemColors.HighlightBrush);
        Add("OnSolid", "#FFFFFF", "#FFFFFF", SystemColors.HighlightTextBrush);
        Add("Tint", "#E2F2EB", "#143C35", SystemColors.WindowBrush);
        Add("Warm", "#FFF0CB", "#432F19", SystemColors.WindowBrush);
        Add("Caution", "#7A4A00", "#FFDB9C", SystemColors.WindowTextBrush);
        Add("Danger", "#A12A21", "#FFB5AD", SystemColors.WindowTextBrush);
        Add("DangerSolid", "#A12A21", "#A12A21", SystemColors.HighlightBrush);
    }

    public static readonly int[] ReadingSizes = [18,22,26,32,36];
    private const string DisplayKey = @"HKEY_CURRENT_USER\Software\GoldLedger\Native";
    public static int ReadSize()
    {
        try { return Registry.GetValue(DisplayKey,"ReadingSize",18) is int size && ReadingSizes.Contains(size) ? size : 18; }
        catch (Exception e) when (e is System.Security.SecurityException or UnauthorizedAccessException or System.IO.IOException)
        { return 18; }
    }
    public static void RememberSize(int size)
    {
        if (!ReadingSizes.Contains(size)) return;
        try { Registry.SetValue(DisplayKey,"ReadingSize",size,RegistryValueKind.DWord); }
        catch (Exception e) when (e is System.Security.SecurityException or UnauthorizedAccessException or System.IO.IOException)
        { /* Keep the selected size in this window even on a managed profile. */ }
    }

    public static void Scale(int size)
    {
        var resources = Application.Current.Resources;
        resources["Body"] = (double)size;
        resources["Caption"] = Math.Max(16d, size * .9);
        resources["Subheading"] = Math.Round(size * 1.14);
        resources["TitleSize"] = Math.Round(size * 1.45);
        resources["Figure"] = Math.Round(size * 1.9);
    }

    public static void Name(DependencyObject element, string text) => AutomationProperties.SetName(element,text);

    public static TextBlock Text(string value, string size = "Body", string brush = "Ink", bool bold = false)
    {
        var label = new TextBlock {
            Text = value, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0,3,0,4),
            FontWeight = bold ? FontWeights.SemiBold : FontWeights.Normal, LineStackingStrategy = LineStackingStrategy.MaxHeight
        };
        label.SetResourceReference(TextBlock.FontSizeProperty,size);
        label.SetResourceReference(TextBlock.ForegroundProperty,brush);
        return label;
    }
    public static TextBlock Head(string value) => Text(value,"Subheading","Ink",true);
    public static TextBlock Hint(string value) => Text(value,"Caption","Muted");
    public static StackPanel Stack(params UIElement?[] elements)
    {
        var result = new StackPanel();
        foreach (var item in elements) if (item != null) result.Children.Add(item);
        return result;
    }
    public static WrapPanel Actions(params UIElement?[] elements)
    {
        var row = new WrapPanel { Margin = new Thickness(0,4,0,4) };
        foreach (var child in elements) if (child != null) row.Children.Add(child);
        row.SizeChanged += (_, _) =>
        {
            foreach (FrameworkElement item in row.Children)
                item.MaxWidth = Math.Max(120,row.ActualWidth - item.Margin.Left - item.Margin.Right);
        };
        return row;
    }
    public static UniformGrid Columns(int max, params UIElement[] elements)
    {
        var row = new UniformGrid { Columns = 1, Margin = new Thickness(-5,0,-5,0) };
        foreach (var child in elements)
        {
            var cell = new Border { Padding = new Thickness(5,0,5,0), Child = child };
            row.Children.Add(cell);
        }
        row.SizeChanged += (_, _) =>
        {
            double min = (double)Application.Current.Resources["Body"] * 16;
            row.Columns = Math.Max(1,Math.Min(max,(int)(row.ActualWidth / min)));
        };
        return row;
    }
    public static Border Panel(UIElement content, string color = "Card", int inset = 20)
    {
        var panel = new Border { Margin = new Thickness(0,0,0,14), CornerRadius = new CornerRadius(14),
            BorderThickness = new Thickness(1), Padding = new Thickness(inset), Child = content };
        panel.SetResourceReference(Border.BackgroundProperty,color);
        panel.SetResourceReference(Border.BorderBrushProperty,"Line");
        return panel;
    }

    public static Button Button(string text, Action click, Tone tone = Tone.Normal, string? name = null)
    {
        var result = new Button {
            Content = new TextBlock { Text = text, TextWrapping = TextWrapping.Wrap, TextAlignment = TextAlignment.Center },
            MinHeight = 46, Padding = new Thickness(16,8,16,8), Margin = new Thickness(0,4,10,4),
            HorizontalContentAlignment = HorizontalAlignment.Center, VerticalContentAlignment = VerticalAlignment.Center,
            FontWeight = tone == Tone.Normal ? FontWeights.Normal : FontWeights.SemiBold
        };
        if (tone != Tone.Normal)
        {
            var color = tone == Tone.Primary ? "Solid" : "DangerSolid";
            result.SetResourceReference(Control.BackgroundProperty,color);
            result.SetResourceReference(Control.BorderBrushProperty,color);
            result.SetResourceReference(Control.ForegroundProperty,"OnSolid");
        }
        result.SetResourceReference(Control.FontSizeProperty,"Body");
        result.Click += (_, _) => click();
        Name(result,name ?? text);
        return result;
    }

    public static TextBox Input(string name, string value = "", int max = 120, bool numeric = false)
    {
        var box = new TextBox {
            Text = value, MaxLength = numeric ? Math.Max(32,max) : max, Padding = new Thickness(12,8,12,8), MinHeight = 46,
            VerticalContentAlignment = VerticalAlignment.Center, SpellCheck = { IsEnabled = false }
        };
        box.SetResourceReference(Control.FontSizeProperty,"Body");
        if (numeric)
        {
            InputMethod.SetIsInputMethodEnabled(box,false);
            box.InputScope = new InputScope { Names = { new InputScopeName(InputScopeNameValue.Number) } };
        }
        Name(box,name);
        return box;
    }
    public static PasswordBox Secret(string name, int max = 256)
    {
        var box = new PasswordBox { MaxLength = max, MinHeight = 46, Padding = new Thickness(12,8,12,8) };
        box.SetResourceReference(Control.FontSizeProperty,"Body");
        Name(box,name);
        return box;
    }

    public static StackPanel Field(string text, FrameworkElement control, string? tip = null)
    {
        var label = new Label { Content = new TextBlock { Text=text, TextWrapping=TextWrapping.Wrap }, Target=control,
            Padding = new Thickness(0,3,0,6), FontWeight = FontWeights.SemiBold };
        label.SetResourceReference(Control.ForegroundProperty,"Ink");
        label.SetResourceReference(Control.FontSizeProperty,"Body");
        AutomationProperties.SetLabeledBy(control,label);
        Name(control,text);
        var panel = Stack(label,control,tip == null ? null : Hint(tip));
        panel.Margin = new Thickness(0,3,0,12);
        return panel;
    }

    public static CheckBox Check(string label, bool value = false)
    {
        var check = new CheckBox { IsChecked = value, Content = new TextBlock { Text=label, TextWrapping=TextWrapping.Wrap },
            MinHeight = 42, Padding=new Thickness(6,4,2,4), VerticalContentAlignment=VerticalAlignment.Center };
        check.SetResourceReference(Control.FontSizeProperty,"Body");
        Name(check,label);
        return check;
    }

    public static ComboBox Choice(string name, IEnumerable<Option> options, int? selected = null)
    {
        var box = new ComboBox {
            Padding=new Thickness(12,7,10,7), MinHeight=46, SelectedValuePath=nameof(Option.Key),
            DisplayMemberPath=nameof(Option.Label), IsTextSearchEnabled=true, MaxDropDownHeight=360,
            HorizontalContentAlignment=HorizontalAlignment.Stretch
        };
        box.SetResourceReference(Control.FontSizeProperty,"Body");
        Name(box,name);
        Fill(box,options,selected);
        return box;
    }
    public static void Fill(ComboBox box, IEnumerable<Option> options, int? selected)
    {
        var items = options.ToArray();
        box.ItemsSource = items;
        box.SelectedIndex = selected != null ? Array.FindIndex(items, x=>x.Key == selected)
            : items.Length == 1 ? 0 : -1;
    }
    public static int? Key(ComboBox box) => (box.SelectedItem as Option)?.Key;
    public static ComboBox Labels(string name, IEnumerable<string> names, int selected = 0) =>
        Choice(name,names.Select((s,i)=>new Option(i,s)),selected);

    public static DatePicker Date(string label, DateTime date)
    {
        var picker = new DatePicker { DisplayDateStart = new DateTime(2000,1,1), DisplayDateEnd=Ledger.Now.Date,
            SelectedDate = date.Date, MinHeight=46, VerticalContentAlignment=VerticalAlignment.Center,
            SelectedDateFormat=DatePickerFormat.Short, FirstDayOfWeek=DayOfWeek.Monday };
        picker.SetResourceReference(Control.FontSizeProperty,"Body");
        picker.DateValidationError += (_,args) =>
        {
            args.ThrowException = false;
            picker.Dispatcher.InvokeAsync(() => picker.SelectedDate = null);
        };
        Name(picker,label);
        return picker;
    }
    public static DateTime Chosen(DatePicker date) =>
        date.SelectedDate ?? throw new LedgerError("请选择正确的日期。");

    public static bool Confirm(Window owner, string title, string detail, string action, string cancel,
                               bool dangerous = true)
    {
        var dialog = new Window {
            Title=title, Owner=owner, WindowStartupLocation=WindowStartupLocation.CenterOwner,
            ShowInTaskbar=false, ResizeMode=ResizeMode.CanResizeWithGrip, SizeToContent=SizeToContent.Height,
            Width=Math.Min(560, SystemParameters.WorkArea.Width - 24), MinWidth=310,
            MaxHeight=Math.Max(330,SystemParameters.WorkArea.Height - 64)
        };
        var stay = Button(cancel,()=>dialog.DialogResult=false);
        stay.IsCancel = true;
        var accept = Button(action,()=>dialog.DialogResult=true, dangerous?Tone.Danger:Tone.Primary);
        var buttons=Actions(stay,accept);
        DockPanel.SetDock(buttons,Dock.Bottom);
        var layout=new DockPanel { Margin=new Thickness(22) };
        layout.Children.Add(buttons);
        layout.Children.Add(new ScrollViewer {
            VerticalScrollBarVisibility=ScrollBarVisibility.Auto,
            Content=Stack(Head(title),Text(detail)), Margin=new Thickness(0,0,0,14)
        });
        dialog.Content = layout;
        dialog.ContentRendered += (_,_)=>stay.Focus();
        return dialog.ShowDialog()==true;
    }

    public static void FocusFirst(FrameworkElement element)
    {
        element.Dispatcher.InvokeAsync(() =>
        {
            if (element.IsVisible) element.MoveFocus(new TraversalRequest(FocusNavigationDirection.First));
        }, System.Windows.Threading.DispatcherPriority.Input);
    }
}
