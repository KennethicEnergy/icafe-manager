using System.Windows;
using System.Windows.Threading;

namespace CafeTime.Client;

/// <summary>A message from the staff, on top of everything until the customer taps OK (or 60 seconds pass).</summary>
public partial class MessageWindow : Window
{
    private MessageWindow(string shopName, string text)
    {
        InitializeComponent();
        ShopText.Text = shopName;
        StaffMessageText.Text = text;
        var timer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(60) };
        timer.Tick += (_, _) => Close();
        Closed += (_, _) => timer.Stop();
        timer.Start();
    }

    public static void Pop(string shopName, string text)
    {
        if (!string.IsNullOrWhiteSpace(text)) new MessageWindow(shopName, text).Show();
    }

    private void Ok_Click(object sender, RoutedEventArgs e) => Close();
}
