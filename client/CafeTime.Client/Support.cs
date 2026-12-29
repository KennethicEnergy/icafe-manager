using System.Diagnostics;
using System.IO;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace CafeTime.Client;

internal static class AppInfo
{
    public const string Version = "1.3.3";
}

/// <summary>Settings read from config.json next to CafeTimeClient.exe.</summary>
public sealed class ClientConfig
{
    public string ServerUrl { get; set; } = "ws://192.168.0.10:4000/ws/client";
    public string ClientKey { get; set; } = "";
    /// <summary>Leave empty to use the Windows computer name (CCBoot gives each client its own).</summary>
    public string PcName { get; set; } = "";
    /// <summary>Close games and apps when a session ends without a restart.</summary>
    public bool KillAppsOnLock { get; set; } = true;
    /// <summary>For trying the client on your own PC: no restarts, no closing apps, no hidden taskbar, Ctrl+Shift+F12 exits.</summary>
    public bool TestMode { get; set; }

    public static ClientConfig Load()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "config.json");
        var config = new ClientConfig();
        try
        {
            if (File.Exists(path))
            {
                var options = new JsonSerializerOptions
                {
                    PropertyNameCaseInsensitive = true,
                    ReadCommentHandling = JsonCommentHandling.Skip,
                    AllowTrailingCommas = true,
                };
                config = JsonSerializer.Deserialize<ClientConfig>(File.ReadAllText(path), options) ?? new ClientConfig();
            }
            else
            {
                Log.Write($"No config.json at {path}; using defaults.");
            }
        }
        catch (Exception ex)
        {
            Log.Write("Could not read config.json: " + ex.Message);
        }

        if (string.IsNullOrWhiteSpace(config.PcName)) config.PcName = Environment.MachineName;
        config.PcName = Regex.Replace(config.PcName, "[^A-Za-z0-9_-]", "");
        if (config.PcName.Length > 32) config.PcName = config.PcName[..32];
        if (config.PcName.Length == 0) config.PcName = "PC";
        return config;
    }
}

internal static class Log
{
    private static readonly object Gate = new();
    private static readonly string FilePath = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "CafeTime", "client.log");

    public static void Write(string message)
    {
        try
        {
            lock (Gate)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(FilePath)!);
                var info = new FileInfo(FilePath);
                if (info.Exists && info.Length > 2_000_000) info.Delete();
                File.AppendAllText(FilePath, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss} {message}{Environment.NewLine}");
            }
        }
        catch
        {
            // Logging must never break the client.
        }
    }
}

internal static class Taskbar
{
    public static void SetVisible(bool visible)
    {
        foreach (var className in new[] { "Shell_TrayWnd", "Shell_SecondaryTrayWnd" })
        {
            var handle = NativeMethods.FindWindow(className, null);
            if (handle != IntPtr.Zero) NativeMethods.ShowWindow(handle, visible ? NativeMethods.SW_SHOW : NativeMethods.SW_HIDE);
        }
    }
}

internal static class Power
{
    public static void Restart(int delaySeconds) => Run($"/r /t {delaySeconds} /f");

    public static void Shutdown(int delaySeconds) => Run($"/s /t {delaySeconds} /f");

    private static void Run(string arguments)
    {
        try
        {
            Process.Start(new ProcessStartInfo("shutdown.exe", arguments) { CreateNoWindow = true, UseShellExecute = false });
        }
        catch (Exception ex)
        {
            Log.Write($"shutdown {arguments} failed: {ex.Message}");
        }
    }
}

/// <summary>Closes games and apps the last customer left open.</summary>
internal static class AppCloser
{
    private static readonly HashSet<string> Keep = new(StringComparer.OrdinalIgnoreCase)
    {
        "explorer", "CafeTimeClient", "ShellExperienceHost", "StartMenuExperienceHost", "SearchHost", "SearchApp",
        "TextInputHost", "ApplicationFrameHost", "SystemSettings", "LockApp", "dwm", "sihost", "ctfmon", "RuntimeBroker",
    };

    public static void CloseUserApps()
    {
        Task.Run(() =>
        {
            using var me = Process.GetCurrentProcess();
            foreach (var process in Process.GetProcesses())
            {
                try
                {
                    if (process.SessionId != me.SessionId || process.Id == me.Id || Keep.Contains(process.ProcessName)) continue;
                    if (process.MainWindowHandle == IntPtr.Zero) continue;
                    process.CloseMainWindow();
                    if (!process.WaitForExit(3000)) process.Kill(entireProcessTree: true);
                }
                catch (Exception ex)
                {
                    Log.Write($"Could not close {SafeName(process)}: {ex.Message}");
                }
                finally
                {
                    process.Dispose();
                }
            }
        });
    }

    private static string SafeName(Process process)
    {
        try { return process.ProcessName; } catch { return "?"; }
    }
}
