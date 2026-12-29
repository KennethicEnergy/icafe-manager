using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Threading;

namespace CafeTime.Client;

/// <summary>The small bar at the top centre of the screen during a session: username and time left.</summary>
public partial class NotchWindow : Window
{
    private static readonly Brush WarnBrush = new SolidColorBrush(Color.FromArgb(0xF2, 0xB4, 0x53, 0x09));
    private static readonly Brush CriticalBrush = new SolidColorBrush(Color.FromArgb(0xF2, 0xB9, 0x1C, 0x1C));
    private const string LogoutLabel = "Log out (keeps your unused time)";

    private readonly DispatcherTimer _collapseTimer = new() { Interval = TimeSpan.FromSeconds(8) };
    private readonly DispatcherTimer _logoutConfirmTimer = new() { Interval = TimeSpan.FromSeconds(4) };
    private readonly DispatcherTimer _callStaffTimer = new() { Interval = TimeSpan.FromSeconds(30) };
    private bool _logoutArmed;
    private bool _allowClose;
    private bool _printing;
    private bool _store;
    private string _storeName = "Merienda";

    public event Action? LogoutRequested;
    public event Action? CallStaffRequested;
    public event Action? PrintRequested;
    public event Action? OrderRequested;

    public NotchWindow()
    {
        InitializeComponent();
        _collapseTimer.Tick += (_, _) => Collapse();
        _logoutConfirmTimer.Tick += (_, _) => DisarmLogout();
        _callStaffTimer.Tick += (_, _) =>
        {
            _callStaffTimer.Stop();
            CallStaffButton.IsEnabled = true;
            CallStaffButton.Content = "Call staff";
        };
        SourceInitialized += (_, _) => MakeNonActivating();
        SizeChanged += (_, _) => PlaceAtTopCentre();
        Closing += (_, e) => { if (!_allowClose) e.Cancel = true; };
    }

    private void MakeNonActivating()
    {
        // Clicking the notch must not take focus away from the game, and it stays out of Alt+Tab.
        var handle = new WindowInteropHelper(this).Handle;
        var style = NativeMethods.GetWindowLong(handle, NativeMethods.GWL_EXSTYLE);
        NativeMethods.SetWindowLong(handle, NativeMethods.GWL_EXSTYLE, style | NativeMethods.WS_EX_NOACTIVATE | NativeMethods.WS_EX_TOOLWINDOW);
    }

    private void PlaceAtTopCentre()
    {
        Left = (SystemParameters.PrimaryScreenWidth - ActualWidth) / 2;
        Top = 0;
    }

    /// <summary>Re-asserts always-on-top, for games that push their own window up.</summary>
    public void KeepOnTop()
    {
        if (!IsVisible) return;
        var handle = new WindowInteropHelper(this).Handle;
        NativeMethods.SetWindowPos(handle, NativeMethods.HWND_TOPMOST, 0, 0, 0, 0,
            NativeMethods.SWP_NOMOVE | NativeMethods.SWP_NOSIZE | NativeMethods.SWP_NOACTIVATE);
    }

    public void ShowSession(string username, string pcName)
    {
        UserText.Text = username;
        PcText.Text = pcName;
        Separator.Visibility = Visibility.Visible;
        TimeText.Visibility = Visibility.Visible;
        LogoutButton.Visibility = Visibility.Visible;
        CallStaffButton.Visibility = Visibility.Visible;
        PrintButton.Visibility = _printing ? Visibility.Visible : Visibility.Collapsed;
        OrderButton.Visibility = _store ? Visibility.Visible : Visibility.Collapsed;
        OrderButton.Content = _storeName;
        DisarmLogout();
        NoticeText.Visibility = Visibility.Collapsed;
        SetShell(null);
        SetViewing(false);
        Collapse();
        Show();
        PlaceAtTopCentre();
    }

    public void ShowMaintenance(string pcName)
    {
        UserText.Text = $"{pcName}  ·  Maintenance mode";
        Separator.Visibility = Visibility.Collapsed;
        TimeText.Visibility = Visibility.Collapsed;
        LogoutButton.Visibility = Visibility.Collapsed;
        CallStaffButton.Visibility = Visibility.Collapsed;
        PrintButton.Visibility = Visibility.Collapsed;
        OrderButton.Visibility = Visibility.Collapsed;
        SetShell(WarnBrush);
        SetViewing(false);
        Collapse();
        Show();
        PlaceAtTopCentre();
    }

    public void UpdateRemaining(TimeSpan remaining)
    {
        if (remaining < TimeSpan.Zero) remaining = TimeSpan.Zero;
        var text = $"{(int)remaining.TotalHours}:{remaining.Minutes:00}:{remaining.Seconds:00}";
        TimeText.Text = text;
        TimeLeftText.Text = text;
        SetShell(remaining.TotalSeconds <= 60 ? CriticalBrush : remaining.TotalSeconds <= 300 ? WarnBrush : null);
    }

    /// <summary>A warning color, or null for the theme's own notch.</summary>
    private void SetShell(Brush? warning)
    {
        if (warning is null) Shell.SetResourceReference(System.Windows.Controls.Border.BackgroundProperty, "NotchBg");
        else Shell.Background = warning;
    }

    /// <summary>Stays on the notch, open or closed, for as long as staff have the live view open.</summary>
    public void SetViewing(bool viewing) => ViewingText.Visibility = viewing ? Visibility.Visible : Visibility.Collapsed;

    /// <summary>Opens the notch with a notice for a few seconds, e.g. "5 minutes left".</summary>
    public void Notify(string text)
    {
        NoticeText.Text = text;
        NoticeText.Visibility = Visibility.Visible;
        Expand();
        _collapseTimer.Stop();
        _collapseTimer.Start();
    }

    private void Expand() => ExpandedPanel.Visibility = Visibility.Visible;

    private void Collapse()
    {
        _collapseTimer.Stop();
        ExpandedPanel.Visibility = Visibility.Collapsed;
        NoticeText.Visibility = Visibility.Collapsed;
        DisarmLogout();
    }

    private void Shell_Click(object sender, MouseButtonEventArgs e)
    {
        if (TimeText.Visibility != Visibility.Visible) return; // maintenance: nothing to open
        if (ExpandedPanel.Visibility == Visibility.Visible) Collapse();
        else Expand();
    }

    private void Logout_Click(object sender, RoutedEventArgs e)
    {
        if (!_logoutArmed)
        {
            _logoutArmed = true;
            LogoutButton.Content = "Tap again to log out";
            _logoutConfirmTimer.Start();
            return;
        }
        DisarmLogout();
        LogoutRequested?.Invoke();
    }

    private void DisarmLogout()
    {
        _logoutArmed = false;
        _logoutConfirmTimer.Stop();
        LogoutButton.Content = LogoutLabel;
    }

    /// <summary>Shows or hides "Print a file", as set on the dashboard.</summary>
    public void SetPrinting(bool on)
    {
        _printing = on;
        if (LogoutButton.Visibility == Visibility.Visible) PrintButton.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
    }

    private void Print_Click(object sender, RoutedEventArgs e)
    {
        Collapse();
        PrintRequested?.Invoke();
    }

    /// <summary>Shows or hides the merienda button, with its name from the dashboard.</summary>
    public void SetStore(bool on, string name)
    {
        _store = on;
        _storeName = string.IsNullOrWhiteSpace(name) ? "Merienda" : name;
        if (LogoutButton.Visibility == Visibility.Visible)
        {
            OrderButton.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
            OrderButton.Content = _storeName;
        }
    }

    private void Order_Click(object sender, RoutedEventArgs e)
    {
        Collapse();
        OrderRequested?.Invoke();
    }

    private void CallStaff_Click(object sender, RoutedEventArgs e)
    {
        CallStaffRequested?.Invoke();
        CallStaffButton.IsEnabled = false;
        CallStaffButton.Content = "Staff called";
        _callStaffTimer.Start();
    }

    public void AllowClose() => _allowClose = true;
}
