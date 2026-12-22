using System.IO;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media.Imaging;

namespace CafeTime.Client;

/// <summary>
/// Sends about one picture of the main screen per second while staff have the live view open.
/// AppController shows the notice in the notch before starting this. Nothing is saved.
/// </summary>
internal sealed class ScreenCapture
{
    private const int MaxWidth = 1280;
    private readonly Func<byte[], Task> _send;
    private CancellationTokenSource? _cts;

    public ScreenCapture(Func<byte[], Task> send) => _send = send;

    public void Start()
    {
        if (_cts is not null) return;
        _cts = new CancellationTokenSource();
        var token = _cts.Token;
        _ = Task.Run(() => LoopAsync(token));
    }

    public void Stop()
    {
        _cts?.Cancel();
        _cts = null;
    }

    private async Task LoopAsync(CancellationToken token)
    {
        while (!token.IsCancellationRequested)
        {
            try
            {
                var frame = Capture();
                if (token.IsCancellationRequested) return;
                await _send(frame);
            }
            catch (Exception ex)
            {
                Log.Write("Screen capture failed: " + ex.Message);
            }
            try { await Task.Delay(1000, token); }
            catch (OperationCanceledException) { return; }
        }
    }

    private static byte[] Capture()
    {
        var width = GetSystemMetrics(0);
        var height = GetSystemMetrics(1);
        var scale = Math.Min(1.0, (double)MaxWidth / width);
        int w = (int)(width * scale), h = (int)(height * scale);

        var screen = GetDC(IntPtr.Zero);
        var memory = CreateCompatibleDC(screen);
        var bitmap = CreateCompatibleBitmap(screen, w, h);
        var previous = SelectObject(memory, bitmap);
        try
        {
            SetStretchBltMode(memory, 4); // HALFTONE: smooth when shrinking
            if (!StretchBlt(memory, 0, 0, w, h, screen, 0, 0, width, height, 0x00CC0020))
                throw new InvalidOperationException("StretchBlt returned false");
            SelectObject(memory, previous);

            var source = Imaging.CreateBitmapSourceFromHBitmap(bitmap, IntPtr.Zero, Int32Rect.Empty, BitmapSizeOptions.FromEmptyOptions());
            var encoder = new JpegBitmapEncoder { QualityLevel = 55 };
            encoder.Frames.Add(BitmapFrame.Create(source));
            using var stream = new MemoryStream();
            encoder.Save(stream);
            return stream.ToArray();
        }
        finally
        {
            DeleteDC(memory);
            DeleteObject(bitmap);
            ReleaseDC(IntPtr.Zero, screen);
        }
    }

    [DllImport("user32.dll")] private static extern int GetSystemMetrics(int index);
    [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr dc);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleBitmap(IntPtr dc, int width, int height);
    [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
    [DllImport("gdi32.dll")] private static extern int SetStretchBltMode(IntPtr dc, int mode);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr dc);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr obj);
    [DllImport("gdi32.dll")]
    private static extern bool StretchBlt(IntPtr dest, int x, int y, int w, int h, IntPtr src, int sx, int sy, int sw, int sh, uint rop);
}
