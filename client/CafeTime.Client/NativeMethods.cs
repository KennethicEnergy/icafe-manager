using System.Runtime.InteropServices;

namespace CafeTime.Client;

internal static class NativeMethods
{
    public const int WH_KEYBOARD_LL = 13;
    public const uint LLKHF_ALTDOWN = 0x20;

    public const uint VK_TAB = 0x09;
    public const uint VK_ESCAPE = 0x1B;
    public const uint VK_F4 = 0x73;
    public const uint VK_LWIN = 0x5B;
    public const uint VK_RWIN = 0x5C;
    public const int VK_CONTROL = 0x11;

    public const int GWL_EXSTYLE = -20;
    public const int WS_EX_TOOLWINDOW = 0x00000080;
    public const int WS_EX_NOACTIVATE = 0x08000000;

    public static readonly IntPtr HWND_TOPMOST = new(-1);
    public const uint SWP_NOSIZE = 0x0001;
    public const uint SWP_NOMOVE = 0x0002;
    public const uint SWP_NOACTIVATE = 0x0010;

    public const int SW_HIDE = 0;
    public const int SW_SHOW = 5;

    [StructLayout(LayoutKind.Sequential)]
    public struct KBDLLHOOKSTRUCT
    {
        public uint vkCode;
        public uint scanCode;
        public uint flags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    public delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll")]
    public static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr GetModuleHandle(string? lpModuleName);

    [DllImport("user32.dll")]
    public static extern short GetAsyncKeyState(int vKey);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string lpClassName, string? lpWindowName);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

    [DllImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int x, int y, int cx, int cy, uint uFlags);

    [DllImport("user32.dll")]
    public static extern int GetWindowLong(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll")]
    public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);

    [Flags]
    public enum ExecutionState : uint
    {
        Continuous = 0x80000000,
        SystemRequired = 0x00000001,
        DisplayRequired = 0x00000002,
    }

    [DllImport("kernel32.dll")]
    public static extern ExecutionState SetThreadExecutionState(ExecutionState esFlags);
}

/// <summary>Keeps the PC and its monitor awake the whole time CafeTime runs, so a logged-out PC never drops to standby.</summary>
internal static class KeepAwake
{
    public static void On()
    {
        try
        {
            NativeMethods.SetThreadExecutionState(
                NativeMethods.ExecutionState.Continuous
                | NativeMethods.ExecutionState.SystemRequired
                | NativeMethods.ExecutionState.DisplayRequired);
        }
        catch (Exception ex)
        {
            Log.Write("KeepAwake failed: " + ex.Message);
        }
    }

    public static void Off()
    {
        try { NativeMethods.SetThreadExecutionState(NativeMethods.ExecutionState.Continuous); }
        catch { /* shutting down anyway */ }
    }
}

/// <summary>Swallows Windows key, Alt+Tab, Alt+Esc, Ctrl+Esc and Alt+F4 while the PC is locked.</summary>
internal sealed class KeyboardBlocker : IDisposable
{
    private readonly NativeMethods.LowLevelKeyboardProc _proc; // kept in a field so the GC never collects it
    private IntPtr _hook;

    public bool Enabled { get; set; }

    public KeyboardBlocker()
    {
        _proc = HookCallback;
        _hook = NativeMethods.SetWindowsHookEx(NativeMethods.WH_KEYBOARD_LL, _proc, NativeMethods.GetModuleHandle(null), 0);
        if (_hook == IntPtr.Zero) Log.Write("Keyboard hook failed, error " + Marshal.GetLastWin32Error());
    }

    private IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0 && Enabled)
        {
            var key = Marshal.PtrToStructure<NativeMethods.KBDLLHOOKSTRUCT>(lParam);
            if (ShouldBlock(key)) return (IntPtr)1;
        }
        return NativeMethods.CallNextHookEx(_hook, nCode, wParam, lParam);
    }

    private static bool ShouldBlock(NativeMethods.KBDLLHOOKSTRUCT key)
    {
        var alt = (key.flags & NativeMethods.LLKHF_ALTDOWN) != 0;
        var ctrl = (NativeMethods.GetAsyncKeyState(NativeMethods.VK_CONTROL) & 0x8000) != 0;
        return key.vkCode switch
        {
            NativeMethods.VK_LWIN or NativeMethods.VK_RWIN => true,
            NativeMethods.VK_TAB => alt,
            NativeMethods.VK_ESCAPE => alt || ctrl,
            NativeMethods.VK_F4 => alt,
            _ => false,
        };
    }

    public void Dispose()
    {
        if (_hook != IntPtr.Zero)
        {
            NativeMethods.UnhookWindowsHookEx(_hook);
            _hook = IntPtr.Zero;
        }
    }
}
