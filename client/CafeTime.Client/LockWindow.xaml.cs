using System.ComponentModel;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;

namespace CafeTime.Client;

/// <summary>The full-screen lock with log in and create account. Covers every monitor.</summary>
public partial class LockWindow : Window
{
    private static readonly Regex UsernamePattern = new("^[A-Za-z0-9_]{3,20}$");
    private static readonly Regex PinPattern = new("^[0-9]{4,6}$");
    private static readonly Brush OnlineBrush = new SolidColorBrush(Color.FromRgb(0x22, 0xC5, 0x5E));
    private static readonly Brush OfflineBrush = new SolidColorBrush(Color.FromRgb(0xF5, 0x9E, 0x0B));

    private readonly bool _testMode;
    private readonly DispatcherTimer _busyTimer = new() { Interval = TimeSpan.FromSeconds(8) };
    private bool _registerMode;
    private bool _connected;
    private bool _busy;
    private bool _allowClose;

    public event Action<string, string>? LoginRequested;
    public event Action<string, string>? RegisterRequested;
    public event Action? ExitRequested;

    public LockWindow(bool testMode)
    {
        InitializeComponent();
        _testMode = testMode;
        _busyTimer.Tick += (_, _) => SetBusy(false);
        PinBox.PreviewTextInput += DigitsOnly;
        ConfirmPinBox.PreviewTextInput += DigitsOnly;
        DataObject.AddPastingHandler(PinBox, BlockPaste);
        DataObject.AddPastingHandler(ConfirmPinBox, BlockPaste);
        PreviewKeyDown += OnPreviewKeyDown;
        Closing += OnClosing;
        SystemParameters.StaticPropertyChanged += (_, _) => Dispatcher.BeginInvoke(new Action(CoverAllScreens));
        CoverAllScreens();
        SetConnected(false);
    }

    private void CoverAllScreens()
    {
        Left = SystemParameters.VirtualScreenLeft;
        Top = SystemParameters.VirtualScreenTop;
        Width = SystemParameters.VirtualScreenWidth;
        Height = SystemParameters.VirtualScreenHeight;
        PrimaryArea.Margin = new Thickness(-Left, -Top, 0, 0);
        PrimaryArea.Width = SystemParameters.PrimaryScreenWidth;
        PrimaryArea.Height = SystemParameters.PrimaryScreenHeight;
    }

    public void SetShopInfo(string shopName, string pcName, double ratePerHour)
    {
        ShopNameText.Text = shopName;
        PcNameText.Text = pcName;
        RateText.Text = ratePerHour > 0
            ? $"₱{ratePerHour:0.##} per hour  ·  Pay at the counter to load time"
            : "Pay at the counter to load time";
    }

    /// <summary>Hides sign-up when the shop turned it off.</summary>
    public void SetRegistration(bool allowed)
    {
        SwitchModeButton.Visibility = allowed ? Visibility.Visible : Visibility.Collapsed;
        if (!allowed && _registerMode) SetMode(register: false);
    }

    /// <summary>Tells customers what staff can see before they log in. Same words as dashboard/src/format.ts.</summary>
    public void SetMonitoringNotice(bool websites, bool screen)
    {
        NoticeText.Text = (websites, screen) switch
        {
            (true, true) => "While you play, staff can see which websites are open and can view this screen. You will see a notice when they do.",
            (true, false) => "While you play, staff can see which websites are open.",
            (false, true) => "While you play, staff can view this screen. You will see a notice when they do.",
            _ => "",
        };
        NoticeText.Visibility = NoticeText.Text.Length > 0 ? Visibility.Visible : Visibility.Collapsed;
    }

    public void SetConnected(bool connected)
    {
        _connected = connected;
        StatusDot.Fill = connected ? OnlineBrush : OfflineBrush;
        SubtitleText.Text = connected
            ? (_registerMode ? "Pick a username and a 4 to 6 digit PIN" : "Use your username and PIN")
            : "Connecting to the server…";
        SubmitButton.IsEnabled = connected && !_busy;
    }

    public void SetBusy(bool busy)
    {
        _busy = busy;
        SubmitButton.IsEnabled = _connected && !busy;
        if (busy) _busyTimer.Start();
        else _busyTimer.Stop();
    }

    public void ShowError(string message) => ShowMessage(message, "ErrorText");

    public void ShowInfo(string message) => ShowMessage(message, "InfoText");

    private void ShowMessage(string message, string brushKey)
    {
        SetBusy(false);
        MessageText.Text = message;
        MessageText.SetResourceReference(ForegroundProperty, brushKey);
        MessageText.Visibility = Visibility.Visible;
    }

    public void OnRegisterOk(string username)
    {
        SetMode(register: false);
        UsernameBox.Text = username;
        PinBox.Clear();
        ShowInfo("Account created! Pay at the counter to load time, then log in.");
        PinBox.Focus();
    }

    /// <summary>Back to an empty log-in form.</summary>
    public void ResetForm()
    {
        SetMode(register: false);
        UsernameBox.Clear();
        PinBox.Clear();
        ConfirmPinBox.Clear();
        MessageText.Visibility = Visibility.Collapsed;
        SetBusy(false);
        ShowStatus(null);
    }

    /// <summary>A big message over the whole screen, e.g. while the PC restarts. Null hides it.</summary>
    public void ShowStatus(string? text)
    {
        StatusText.Text = text ?? "";
        StatusOverlay.Visibility = text is null ? Visibility.Collapsed : Visibility.Visible;
    }

    public void BringToFront()
    {
        if (!IsVisible) Show();
        if (IsActive) return;
        Topmost = false;
        Topmost = true;
        Activate();
        if (StatusOverlay.Visibility != Visibility.Visible && !IsKeyboardFocusWithin) UsernameBox.Focus();
    }

    public void AllowClose() => _allowClose = true;

    private void SetMode(bool register)
    {
        _registerMode = register;
        TitleText.Text = register ? "Create an account" : "Log in";
        SubmitButton.Content = register ? "Create account" : "Log in";
        SwitchModeButton.Content = register ? "I already have an account" : "New here? Create an account";
        ConfirmPanel.Visibility = register ? Visibility.Visible : Visibility.Collapsed;
        MessageText.Visibility = Visibility.Collapsed;
        SetConnected(_connected);
    }

    private void SwitchMode_Click(object sender, RoutedEventArgs e)
    {
        SetMode(!_registerMode);
        PinBox.Clear();
        ConfirmPinBox.Clear();
        UsernameBox.Focus();
    }

    private void Submit_Click(object sender, RoutedEventArgs e)
    {
        if (!_connected || _busy) return;
        var username = UsernameBox.Text.Trim();
        var pin = PinBox.Password;

        if (_registerMode)
        {
            if (!UsernamePattern.IsMatch(username)) { ShowError("Username: 3 to 20 letters, numbers or _"); return; }
            if (!PinPattern.IsMatch(pin)) { ShowError("PIN: 4 to 6 digits"); return; }
            if (pin != ConfirmPinBox.Password) { ShowError("The two PINs are different."); return; }
            SetBusy(true);
            RegisterRequested?.Invoke(username, pin);
        }
        else
        {
            if (username.Length == 0 || pin.Length == 0) { ShowError("Type your username and PIN."); return; }
            SetBusy(true);
            LoginRequested?.Invoke(username, pin);
            PinBox.Clear();
        }
    }

    private static void DigitsOnly(object sender, TextCompositionEventArgs e) => e.Handled = !e.Text.All(char.IsDigit);

    private static void BlockPaste(object sender, DataObjectPastingEventArgs e) => e.CancelCommand();

    private void OnPreviewKeyDown(object sender, KeyEventArgs e)
    {
        var mods = Keyboard.Modifiers;
        if (_testMode && e.Key == Key.F12 && mods.HasFlag(ModifierKeys.Control) && mods.HasFlag(ModifierKeys.Shift))
        {
            ExitRequested?.Invoke();
            e.Handled = true;
        }
        // Alt+F4 arrives as Key.System
        if (e.Key == Key.System && e.SystemKey == Key.F4) e.Handled = true;
    }

    private void OnClosing(object? sender, CancelEventArgs e)
    {
        if (!_allowClose) e.Cancel = true;
    }
}
