using System.Windows;

namespace CafeTime.Client;

public partial class App : Application
{
    private Mutex? _mutex;
    private bool _ownsMutex;
    private AppController? _controller;

    private void OnStartup(object sender, StartupEventArgs e)
    {
        // Only one copy per Windows session. The watchdog task starts us every minute; extra copies just exit.
        _mutex = new Mutex(true, @"Local\CafeTimeClient", out _ownsMutex);
        if (!_ownsMutex)
        {
            Shutdown();
            return;
        }

        // Never crash into an unlocked PC: log the error and keep running.
        DispatcherUnhandledException += (_, args) =>
        {
            Log.Write("Unhandled UI error: " + args.Exception);
            args.Handled = true;
        };
        AppDomain.CurrentDomain.UnhandledException += (_, args) => Log.Write("Fatal error: " + args.ExceptionObject);
        TaskScheduler.UnobservedTaskException += (_, args) =>
        {
            Log.Write("Background task error: " + args.Exception);
            args.SetObserved();
        };

        var config = ClientConfig.Load();
        Log.Write($"Starting CafeTime client {AppInfo.Version} as {config.PcName}, server {config.ServerUrl}, testMode={config.TestMode}");
        Theme.Apply(null, null);
        if (!config.TestMode) KeepAwake.On(); // never let a logged-out PC drop to standby
        _controller = new AppController(config);
        _controller.Start();
    }

    private void OnExit(object sender, ExitEventArgs e)
    {
        if (_controller is not null)
        {
            _controller.Dispose();
            Taskbar.SetVisible(true); // only the copy that hid it shows it again
            KeepAwake.Off();
        }
        if (_ownsMutex) _mutex?.ReleaseMutex();
        _mutex?.Dispose();
    }
}
