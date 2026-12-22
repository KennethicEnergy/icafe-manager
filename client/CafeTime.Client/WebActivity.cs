using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Automation;

namespace CafeTime.Client;

/// <summary>
/// Reports which website is open in the browser window in front, every 5 seconds during a session.
/// Only the site name (youtube.com) leaves this class: never the page, the search words or what is typed.
/// </summary>
internal sealed class WebActivity
{
    private static readonly HashSet<string> Browsers = new(StringComparer.OrdinalIgnoreCase)
    {
        "chrome", "msedge", "firefox", "brave", "opera", "vivaldi",
    };

    private readonly Action<string?> _report;
    private CancellationTokenSource? _cts;

    public WebActivity(Action<string?> report) => _report = report;

    public void Start()
    {
        if (_cts is not null) return;
        _cts = new CancellationTokenSource();
        var token = _cts.Token;
        // Its own thread: a slow or frozen browser must never freeze the notch.
        new Thread(() => Loop(token)) { IsBackground = true, Name = "WebActivity" }.Start();
    }

    public void Stop()
    {
        _cts?.Cancel();
        _cts = null;
    }

    private void Loop(CancellationToken token)
    {
        string? last = null;
        while (!token.IsCancellationRequested)
        {
            var (known, site) = Read();
            if (known && site != last && !token.IsCancellationRequested)
            {
                last = site;
                _report(site);
            }
            token.WaitHandle.WaitOne(5000);
        }
    }

    /// <summary>Known is false when we cannot tell right now (typing in the address bar), so the last site stays.</summary>
    private static (bool Known, string? Site) Read()
    {
        try
        {
            var window = GetForegroundWindow();
            if (window == IntPtr.Zero) return (true, null);
            GetWindowThreadProcessId(window, out var pid);
            using var process = Process.GetProcessById((int)pid);
            if (!Browsers.Contains(process.ProcessName)) return (true, null);

            var bar = FindAddressBar(AutomationElement.FromHandle(window));
            if (bar is null || bar.Current.HasKeyboardFocus) return (false, null);
            var value = ((ValuePattern)bar.GetCurrentPattern(ValuePattern.Pattern)).Current.Value;
            return (true, SiteName(value));
        }
        catch (Exception ex) when (ex is ElementNotAvailableException or ArgumentException or InvalidOperationException or COMException)
        {
            return (false, null);
        }
        catch (Exception ex)
        {
            Log.Write("Web activity: " + ex.Message);
            return (false, null);
        }
    }

    /// <summary>First text box in the browser's own toolbar. Web pages (Document) are skipped, so page fields are never read.</summary>
    private static AutomationElement? FindAddressBar(AutomationElement root)
    {
        var walker = TreeWalker.ControlViewWalker;
        var queue = new Queue<AutomationElement>();
        queue.Enqueue(root);
        for (var seen = 0; queue.Count > 0 && seen < 400; seen++)
        {
            var element = queue.Dequeue();
            var type = element.Current.ControlType;
            if (type == ControlType.Document) continue;
            if (type == ControlType.Edit && element.TryGetCurrentPattern(ValuePattern.Pattern, out _)) return element;
            for (var child = walker.GetFirstChild(element); child is not null; child = walker.GetNextSibling(child))
                queue.Enqueue(child);
        }
        return null;
    }

    internal static string? SiteName(string? address)
    {
        address = address?.Trim();
        if (string.IsNullOrEmpty(address) || address.Contains(' ')) return null;
        if (!address.Contains("://")) address = "https://" + address;
        if (!Uri.TryCreate(address, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https")) return null;
        var host = uri.IdnHost.ToLowerInvariant();
        if (host.StartsWith("www.")) host = host[4..];
        return host.Contains('.') ? host : null;
    }

    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
}
