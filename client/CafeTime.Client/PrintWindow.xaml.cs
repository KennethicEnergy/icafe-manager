using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using Microsoft.Win32;

namespace CafeTime.Client;

/// <summary>Lets a customer send a file to the staff to print. Only open during a session.</summary>
public partial class PrintWindow : Window
{
    private const long MaxBytes = 50 * 1024 * 1024;

    private readonly PrintSender _sender;
    private string? _path;
    private bool _sending;
    private bool _sent;

    internal PrintWindow(PrintSender sender, string email)
    {
        InitializeComponent();
        _sender = sender;
        CopiesBox.PreviewTextInput += (_, e) => e.Handled = !e.Text.All(char.IsDigit);
        if (email.Length > 0)
        {
            EmailText.Text = $"Or email your file to {email}, then tell the staff.";
            EmailText.Visibility = Visibility.Visible;
        }
    }

    private void Choose_Click(object sender, RoutedEventArgs e)
    {
        if (_sent) Reset();
        var dialog = new OpenFileDialog
        {
            Title = "Choose a file to print",
            Filter = "Files we can print|*.pdf;*.doc;*.docx;*.xls;*.xlsx;*.ppt;*.pptx;*.jpg;*.jpeg;*.png;*.txt",
        };
        if (dialog.ShowDialog(this) != true) return;
        var info = new FileInfo(dialog.FileName);
        if (!info.Exists) return;
        if (info.Length > MaxBytes)
        {
            Say("That file is over 50 MB. Make it smaller or ask the staff.", error: true);
            return;
        }
        _path = info.FullName;
        FileText.Text = info.Name;
        FileText.SetResourceReference(ForegroundProperty, "TextPrimary");
        ChooseButton.Content = "Choose a different file";
        ResultText.Visibility = Visibility.Collapsed;
        SendButton.IsEnabled = true;
    }

    private async void Send_Click(object sender, RoutedEventArgs e)
    {
        if (_path is null || _sending) return;
        if (!int.TryParse(CopiesBox.Text, out var copies) || copies < 1 || copies > 50)
        {
            Say("Copies: 1 to 50.", error: true);
            return;
        }
        _sending = true;
        SendButton.IsEnabled = false;
        ChooseButton.IsEnabled = false;
        SendButton.Content = "Sending…";
        var problem = await _sender.SendAsync(_path, copies, ColorBox.IsChecked == true, NoteBox.Text);
        _sending = false;
        ChooseButton.IsEnabled = true;
        SendButton.Content = "Send to the staff";
        if (problem is null)
        {
            _sent = true;
            Say($"Sent! {FileText.Text} is with the staff. You get a message here when it is printed.", error: false);
            ChooseButton.Content = "Send another file";
        }
        else
        {
            SendButton.IsEnabled = true;
            Say(problem, error: true);
        }
    }

    private void Reset()
    {
        _sent = false;
        _path = null;
        CopiesBox.Text = "1";
        ColorBox.IsChecked = false;
        NoteBox.Clear();
        ResultText.Visibility = Visibility.Collapsed;
        SendButton.IsEnabled = false;
    }

    private void Say(string text, bool error)
    {
        ResultText.Text = text;
        ResultText.SetResourceReference(TextBlock.ForegroundProperty, error ? "ErrorText" : "InfoText");
        ResultText.Visibility = Visibility.Visible;
    }

    private void Drag(object sender, MouseButtonEventArgs e)
    {
        if (e.LeftButton == MouseButtonState.Pressed) DragMove();
    }

    private void Close_Click(object sender, RoutedEventArgs e) => Close();

    /// <summary>For when the PC locks. The Windows file picker must not stay open: it can browse the PC.</summary>
    public void CloseNow()
    {
        var handle = new WindowInteropHelper(this).Handle;
        var picker = handle == IntPtr.Zero ? IntPtr.Zero : NativeMethods.GetWindow(handle, NativeMethods.GW_ENABLEDPOPUP);
        if (picker != IntPtr.Zero && picker != handle) NativeMethods.PostMessage(picker, NativeMethods.WM_CLOSE, IntPtr.Zero, IntPtr.Zero);
        Hide();
        Dispatcher.BeginInvoke(new Action(Close), System.Windows.Threading.DispatcherPriority.Background);
    }
}
