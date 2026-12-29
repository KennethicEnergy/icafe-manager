using System.Text.Json;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

namespace CafeTime.Client;

internal enum ClientState
{
    Locked,
    Session,
    Maintenance,
}

/// <summary>
/// Ties the lock screen, the notch and the server connection together.
/// The server decides; this class follows its messages and locks on its own only as a safety net.
/// </summary>
internal sealed class AppController : IDisposable
{
    /// <summary>Lock if the server has been silent this long during a session (it sends the time every 5 s).</summary>
    private static readonly TimeSpan ServerSilenceLimit = TimeSpan.FromSeconds(60);
    /// <summary>Lock if the countdown is this far past zero and the server still has not locked us.</summary>
    private static readonly TimeSpan TimeUpGrace = TimeSpan.FromSeconds(15);

    private readonly ClientConfig _config;
    private readonly ServerConnection _connection;
    private readonly KeyboardBlocker _keyboard = new();
    private readonly LockWindow _lock;
    private readonly NotchWindow _notch = new();
    private readonly DispatcherTimer _ticker = new() { Interval = TimeSpan.FromSeconds(1) };

    private readonly ScreenCapture _screen;
    private readonly WebActivity _web;

    private ClientState _state = ClientState.Locked;
    private bool _webActivityOn;
    private DateTime _endsAtUtc;
    private bool _warned5;
    private bool _warned1;
    private bool _restarting;
    private DateTime _restartDeadlineUtc;
    private string _pcName;
    private int _tick;

    public AppController(ClientConfig config)
    {
        _config = config;
        _pcName = config.PcName;
        _connection = new ServerConnection(config);
        _lock = new LockWindow(config.TestMode);

        _screen = new ScreenCapture(_connection.SendFrameAsync);
        _web = new WebActivity(site => _connection.Send(new { type = "web", site }));

        _connection.ConnectionChanged += OnConnectionChanged;
        _connection.MessageReceived += OnMessage;
        _lock.LoginRequested += (username, pin) => _connection.Send(new { type = "login", username, pin });
        _lock.RegisterRequested += (username, pin) => _connection.Send(new { type = "register", username, pin });
        _lock.ExitRequested += ExitForTesting;
        _notch.LogoutRequested += OnLogoutRequested;
        _notch.CallStaffRequested += () => _connection.Send(new { type = "callStaff" });
        _ticker.Tick += (_, _) => OnTick();
    }

    public void Start()
    {
        _lock.SetShopInfo("CafeTime", _pcName, 0);
        if (!_config.TestMode)
            NativeMethods.SetThreadExecutionState(NativeMethods.ES_CONTINUOUS | NativeMethods.ES_SYSTEM_REQUIRED | NativeMethods.ES_DISPLAY_REQUIRED);
        EnterLocked(message: null, reboot: false, closeApps: false);
        if (string.IsNullOrWhiteSpace(_config.ClientKey)) _lock.ShowError("Setup needed: clientKey is missing in config.json.");
        _connection.Start();
        _ticker.Start();
    }

    // -----------------------------------------------------------------------
    // States
    // -----------------------------------------------------------------------

    private void EnterLocked(string? message, bool reboot, bool closeApps)
    {
        var wasSession = _state == ClientState.Session;
        _state = ClientState.Locked;
        _connection.CurrentUser = null;
        StopMonitoring();
        _notch.Hide();
        _keyboard.Enabled = !_config.TestMode;
        if (!_config.TestMode) Taskbar.SetVisible(false);
        _lock.ResetForm();
        _lock.Show();
        _lock.BringToFront();
        if (message is not null) _lock.ShowInfo(message);

        if (reboot)
        {
            BeginRestart();
            _lock.ShowStatus("Restarting to clean up this PC…");
            if (_config.TestMode) _lock.ShowStatus("Test mode: the PC would restart now.");
            else Power.Restart(5);
        }
        else if (closeApps && wasSession && _config.KillAppsOnLock && !_config.TestMode)
        {
            AppCloser.CloseUserApps();
        }
    }

    private void BeginRestart()
    {
        _restarting = true;
        _restartDeadlineUtc = DateTime.UtcNow.AddSeconds(_config.RestartTimeoutSec);
    }

    /// <summary>Windows did not restart. Do not leave the PC stuck: clean up as well as we can and let people log in.</summary>
    private void GiveUpRestart()
    {
        _restarting = false;
        var problem = Power.LastProblem.Length > 0 ? Power.LastProblem : "Windows did not restart in time";
        Log.Write($"Restart failed: {problem}. Back to the log-in screen.");
        if (!_config.TestMode)
        {
            Power.Cancel();
            AppCloser.CloseUserApps();
        }
        _lock.ShowStatus(null);
        _lock.ShowInfo("This PC did not restart, but you can use it.");
        _connection.Send(new { type = "restartFailed", problem });
    }

    private void EnterSession(string username, int remainingSec)
    {
        _restarting = false;
        _state = ClientState.Session;
        _connection.CurrentUser = username;
        SetRemaining(remainingSec);
        _warned5 = false;
        _warned1 = false;
        _keyboard.Enabled = false;
        Taskbar.SetVisible(true);
        _lock.Hide();
        _notch.ShowSession(username, _pcName);
        _notch.UpdateRemaining(_endsAtUtc - DateTime.UtcNow);
        if (_webActivityOn) _web.Start();
    }

    private void EnterMaintenance()
    {
        _state = ClientState.Maintenance;
        StopMonitoring();
        _keyboard.Enabled = false;
        Taskbar.SetVisible(true);
        _lock.Hide();
        _notch.ShowMaintenance(_pcName);
    }

    private void ApplyShopSettings(JsonElement msg)
    {
        Theme.Apply(Str(msg, "theme"), Str(msg, "accent"));
        _lock.SetShopInfo(Str(msg, "shopName") ?? "CafeTime", _pcName, Num(msg, "ratePerHour"));
        // A v1.0 server does not send this; sign-up was always on there.
        _lock.SetRegistration(!msg.TryGetProperty("allowRegistration", out _) || Bool(msg, "allowRegistration"));
        _webActivityOn = Bool(msg, "webActivity");
        _lock.SetMonitoringNotice(_webActivityOn, Bool(msg, "liveView"));
        if (_webActivityOn && _state == ClientState.Session) _web.Start();
        else _web.Stop();
    }

    /// <summary>The notice goes up before the first picture is taken and comes down after the last.</summary>
    private void SetViewing(bool on)
    {
        if (on && _state == ClientState.Session)
        {
            _notch.SetViewing(true);
            _screen.Start();
        }
        else
        {
            _screen.Stop();
            _notch.SetViewing(false);
        }
    }

    private void StopMonitoring()
    {
        _web.Stop();
        SetViewing(false);
    }

    private void SetRemaining(int remainingSec) => _endsAtUtc = DateTime.UtcNow.AddSeconds(Math.Max(0, remainingSec));

    // -----------------------------------------------------------------------
    // Server messages
    // -----------------------------------------------------------------------

    private void OnConnectionChanged(bool connected)
    {
        _lock.SetConnected(connected);
        if (!connected) StopMonitoring(); // the welcome message turns site names back on
    }

    private void OnMessage(string type, JsonElement msg)
    {
        switch (type)
        {
            case "welcome":
                _pcName = Str(msg, "pcName") ?? _pcName;
                ApplyShopSettings(msg);
                if (msg.TryGetProperty("session", out var session) && session.ValueKind == JsonValueKind.Object)
                {
                    if (_state == ClientState.Session) SetRemaining(Int(session, "remainingSec"));
                    else EnterSession(Str(session, "username") ?? "", Int(session, "remainingSec"));
                }
                else if (_state != ClientState.Locked)
                {
                    EnterLocked("Your session has ended.", reboot: false, closeApps: true);
                }
                break;

            case "settings":
                ApplyShopSettings(msg);
                break;

            case "watch":
                SetViewing(Bool(msg, "on"));
                break;

            case "loginOk":
                EnterSession(Str(msg, "username") ?? "", Int(msg, "remainingSec"));
                break;

            case "loginError":
            case "registerError":
            case "error":
                if (_state == ClientState.Locked) _lock.ShowError(Str(msg, "message") ?? "Something went wrong.");
                break;

            case "registerOk":
                _lock.OnRegisterOk(Str(msg, "username") ?? "");
                break;

            case "time":
                if (_state == ClientState.Session)
                {
                    var remaining = Int(msg, "remainingSec");
                    SetRemaining(remaining);
                    if (remaining > 300) _warned5 = false;
                    if (remaining > 60) _warned1 = false;
                }
                break;

            case "lock":
                EnterLocked(Str(msg, "message") ?? LockText(Str(msg, "reason")), Bool(msg, "reboot"), closeApps: true);
                break;

            case "maintenance":
                if (Bool(msg, "on")) EnterMaintenance();
                else EnterLocked(message: null, reboot: false, closeApps: false);
                break;

            case "message":
                MessageWindow.Show(Str(msg, "text") ?? "");
                break;

            case "command":
                var action = Str(msg, "action");
                if (action is "restart" or "shutdown")
                {
                    EnterLocked(message: null, reboot: false, closeApps: false);
                    BeginRestart();
                    _lock.ShowStatus(action == "restart" ? "Restarting…" : "Shutting down…");
                    if (_config.TestMode) _lock.ShowStatus($"Test mode: the PC would {action} now.");
                    else if (action == "restart") Power.Restart(3);
                    else Power.Shutdown(3);
                }
                break;
        }
    }

    private static string LockText(string? reason) => reason switch
    {
        "logout" => "Logged out. Your unused time is saved.",
        "time_up" => "Your time is up. Thanks for playing!",
        "staff" => "Your session was ended by the staff. Unused time is saved.",
        "banned" => "This account was banned by the staff.",
        _ => "This PC is locked.",
    };

    // -----------------------------------------------------------------------
    // Every second
    // -----------------------------------------------------------------------

    private void OnTick()
    {
        _tick++;
        switch (_state)
        {
            case ClientState.Session:
                var remaining = _endsAtUtc - DateTime.UtcNow;
                _notch.UpdateRemaining(remaining);
                if (remaining.TotalSeconds <= 300 && !_warned5)
                {
                    _warned5 = true;
                    if (remaining.TotalSeconds > 60) _notch.Notify("5 minutes left");
                }
                if (remaining.TotalSeconds <= 60 && !_warned1)
                {
                    _warned1 = true;
                    _notch.Notify("1 minute left. Save your game!");
                }
                if (remaining < -TimeUpGrace)
                {
                    EnterLocked(LockText("time_up"), reboot: false, closeApps: true);
                }
                else if (DateTime.UtcNow - _connection.LastMessageUtc > ServerSilenceLimit)
                {
                    Log.Write("Server silent for 60 s during a session: locking.");
                    EnterLocked("Lost connection to the server. Please call the staff.", reboot: false, closeApps: true);
                }
                else if (_tick % 2 == 0)
                {
                    _notch.KeepOnTop();
                }
                break;

            case ClientState.Maintenance:
                // The server pings an unlocked PC every 5 s, so pulling the cable does not keep it open.
                if (DateTime.UtcNow - _connection.LastMessageUtc > ServerSilenceLimit)
                {
                    Log.Write("Server silent for 60 s during maintenance: locking.");
                    EnterLocked("Lost connection to the server. Please call the staff.", reboot: false, closeApps: false);
                }
                break;

            case ClientState.Locked:
                if (_restarting && DateTime.UtcNow > _restartDeadlineUtc) GiveUpRestart();
                // Keep the lock in front, unless one of our own windows (a staff message) has focus.
                var ownWindowActive = Application.Current.Windows.OfType<Window>().Any(w => w.IsActive);
                if (!_restarting && !ownWindowActive) _lock.BringToFront();
                break;
        }
    }

    private void OnLogoutRequested()
    {
        if (_connection.IsConnected) _connection.Send(new { type = "logout" });
        else EnterLocked(LockText("logout"), reboot: false, closeApps: true);
    }

    private void ExitForTesting()
    {
        Log.Write("Test mode exit (Ctrl+Shift+F12).");
        _lock.AllowClose();
        _notch.AllowClose();
        Application.Current.Shutdown();
    }

    // -----------------------------------------------------------------------
    // JSON helpers
    // -----------------------------------------------------------------------

    private static string? Str(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    private static int Int(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? (int)Math.Floor(v.GetDouble()) : 0;

    private static double Num(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number ? v.GetDouble() : 0;

    private static bool Bool(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.True;

    public void Dispose()
    {
        _ticker.Stop();
        StopMonitoring();
        _connection.Dispose();
        _keyboard.Dispose();
    }
}

/// <summary>A message from the staff, shown on top of everything until the customer taps OK (or 60 seconds pass).</summary>
internal static class MessageWindow
{
    public static void Show(string text)
    {
        if (string.IsNullOrWhiteSpace(text)) return;
        var ok = new Button
        {
            Content = "OK",
            Padding = new Thickness(28, 8, 28, 8),
            HorizontalAlignment = HorizontalAlignment.Right,
            Margin = new Thickness(0, 18, 0, 0),
            IsDefault = true,
        };
        var window = new Window
        {
            Title = "Message from the staff",
            WindowStyle = WindowStyle.ToolWindow,
            ResizeMode = ResizeMode.NoResize,
            SizeToContent = SizeToContent.WidthAndHeight,
            WindowStartupLocation = WindowStartupLocation.CenterScreen,
            Topmost = true,
            ShowInTaskbar = false,
            Content = new StackPanel
            {
                Margin = new Thickness(24),
                Children =
                {
                    new TextBlock { Text = "Message from the staff", FontWeight = FontWeights.SemiBold, FontSize = 16, Margin = new Thickness(0, 0, 0, 8) },
                    new TextBlock { Text = text, FontSize = 15, TextWrapping = TextWrapping.Wrap, MaxWidth = 420, Foreground = Brushes.Black },
                    ok,
                },
            },
        };
        ok.Click += (_, _) => window.Close();
        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(60) };
        timer.Tick += (_, _) =>
        {
            timer.Stop();
            window.Close();
        };
        window.Closed += (_, _) => timer.Stop();
        timer.Start();
        window.Show();
    }
}
