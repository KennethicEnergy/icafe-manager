using System.ComponentModel;
using System.Globalization;
using System.Text.RegularExpressions;
using System.Windows;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;

namespace CafeTime.Client;

/// <summary>What someone typed to sign up or to ask for a new PIN. BirthDate is yyyy-MM-dd.</summary>
public sealed record SignUp(string Username, string Pin, string FullName, string BirthDate);

/// <summary>The full-screen lock with log in and create account. Covers every monitor.</summary>
public partial class LockWindow : Window
{
    private enum Mode { Login, Register, ForgotPin }

    private static readonly Regex UsernamePattern = new("^[A-Za-z0-9_]{3,20}$");
    private static readonly Regex PinPattern = new("^[0-9]{4,6}$");
    private static readonly Brush OnlineBrush = new SolidColorBrush(Color.FromRgb(0x22, 0xC5, 0x5E));
    private static readonly Brush OfflineBrush = new SolidColorBrush(Color.FromRgb(0xF5, 0x9E, 0x0B));

    private readonly bool _testMode;
    private readonly DispatcherTimer _busyTimer = new() { Interval = TimeSpan.FromSeconds(8) };
    private Mode _mode = Mode.Login;
    private bool _canRegister = true;
    private bool _canAskPin;
    private bool _connected;
    private bool _busy;
    private bool _allowClose;

    public event Action<string, string>? LoginRequested;
    public event Action<SignUp>? RegisterRequested;
    public event Action<SignUp>? NewPinRequested;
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
        BirthDateBox.PreviewTextInput += DigitsAndSlash;
        BirthDateBox.TextChanged += (_, _) => FormatBirthDate();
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
        _canRegister = allowed;
        if (!allowed && _mode == Mode.Register) SetMode(Mode.Login);
        ShowLinks();
    }

    /// <summary>A server before 1.4 cannot take these requests.</summary>
    public void SetForgotPin(bool available)
    {
        _canAskPin = available;
        if (!available && _mode == Mode.ForgotPin) SetMode(Mode.Login);
        ShowLinks();
    }

    private void ShowLinks()
    {
        SwitchModeButton.Visibility = _mode != Mode.Login || _canRegister ? Visibility.Visible : Visibility.Collapsed;
        ForgotButton.Visibility = _mode == Mode.Login && _canAskPin ? Visibility.Visible : Visibility.Collapsed;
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
            ? _mode switch
            {
                Mode.Register => "Pick a username and a 4 to 6 digit PIN",
                Mode.ForgotPin => "Use the same name and birth date as when you signed up",
                _ => "Use your username and PIN",
            }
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
        SetMode(Mode.Login);
        UsernameBox.Text = username;
        PinBox.Clear();
        ShowInfo("Account created! Pay at the counter to load time, then log in.");
        PinBox.Focus();
    }

    public void OnNewPinRequested()
    {
        SetMode(Mode.Login);
        PinBox.Clear();
        ShowInfo("Request sent. Go to the counter so the staff can approve your new PIN.");
    }

    /// <summary>Back to an empty log-in form.</summary>
    public void ResetForm()
    {
        SetMode(Mode.Login);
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

    private void SetMode(Mode mode)
    {
        _mode = mode;
        var login = mode == Mode.Login;
        TitleText.Text = mode switch { Mode.Register => "Create an account", Mode.ForgotPin => "Ask for a new PIN", _ => "Log in" };
        SubmitButton.Content = mode switch { Mode.Register => "Create account", Mode.ForgotPin => "Send to the staff", _ => "Log in" };
        SwitchModeButton.Content = login ? "New here? Create an account" : "Back to log in";
        PinLabel.Text = mode == Mode.ForgotPin ? "New PIN" : "PIN";
        WhyText.Text = mode == Mode.Register ? "Only the staff see your name and birth date. They use them to check it is you if you forget your PIN." : "";
        WhyText.Visibility = mode == Mode.Register ? Visibility.Visible : Visibility.Collapsed;
        DetailsPanel.Visibility = login ? Visibility.Collapsed : Visibility.Visible;
        ConfirmPanel.Visibility = DetailsPanel.Visibility;
        ConfirmColumn.Width = login ? new GridLength(0) : new GridLength(1, GridUnitType.Star);
        FullNameBox.Clear();
        BirthDateBox.Clear();
        ConfirmPinBox.Clear();
        MessageText.Visibility = Visibility.Collapsed;
        ShowLinks();
        SetConnected(_connected);
    }

    private void SwitchMode_Click(object sender, RoutedEventArgs e)
    {
        SetMode(_mode == Mode.Login ? Mode.Register : Mode.Login);
        PinBox.Clear();
        UsernameBox.Focus();
    }

    private void Forgot_Click(object sender, RoutedEventArgs e)
    {
        SetMode(Mode.ForgotPin);
        PinBox.Clear();
        UsernameBox.Focus();
    }

    private void Submit_Click(object sender, RoutedEventArgs e)
    {
        if (!_connected || _busy) return;
        var username = UsernameBox.Text.Trim();
        var pin = PinBox.Password;

        if (_mode != Mode.Login)
        {
            if (!UsernamePattern.IsMatch(username)) { ShowError("Username: 3 to 20 letters, numbers or _"); return; }
            var fullName = Regex.Replace(FullNameBox.Text.Trim(), @"\s+", " ");
            if (!fullName.Contains(' ')) { ShowError("Type your first and last name."); return; }
            if (!DateTime.TryParseExact(BirthDateBox.Text, "MM/dd/yyyy", CultureInfo.InvariantCulture, DateTimeStyles.None, out var born))
            {
                ShowError("Birth date: month/day/year, like 01/31/2010.");
                return;
            }
            if (!PinPattern.IsMatch(pin)) { ShowError("PIN: 4 to 6 digits"); return; }
            if (pin != ConfirmPinBox.Password) { ShowError("The two PINs are different."); return; }
            SetBusy(true);
            var form = new SignUp(username, pin, fullName, born.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture));
            if (_mode == Mode.Register) RegisterRequested?.Invoke(form);
            else NewPinRequested?.Invoke(form);
        }
        else
        {
            if (username.Length == 0 || pin.Length == 0) { ShowError("Type your username and PIN."); return; }
            SetBusy(true);
            LoginRequested?.Invoke(username, pin);
            PinBox.Clear();
        }
    }

    private static void DigitsAndSlash(object sender, TextCompositionEventArgs e) => e.Handled = !e.Text.All(c => char.IsDigit(c) || c == '/');

    /// <summary>Adds the slashes while someone types, and turns 1/5/2010 into 01/05/2010.</summary>
    private void FormatBirthDate()
    {
        var text = BirthDateBox.Text;
        var parts = text.Split('/');
        for (var i = 0; i < parts.Length - 1 && i < 2; i++) parts[i] = parts[i].PadLeft(2, '0');
        var digits = string.Concat(string.Concat(parts).Where(char.IsDigit).Take(8));
        var result = digits.Length > 4 ? $"{digits[..2]}/{digits[2..4]}/{digits[4..]}" : digits.Length > 2 ? $"{digits[..2]}/{digits[2..]}" : digits;
        // Keep a slash the person typed themselves; never add one at the end, so Backspace works.
        if (text.EndsWith('/') && digits.Length is 2 or 4 && !result.EndsWith('/')) result += "/";
        if (result == text) return;
        BirthDateBox.Text = result;
        BirthDateBox.CaretIndex = result.Length;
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
