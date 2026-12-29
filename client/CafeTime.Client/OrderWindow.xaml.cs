using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;

namespace CafeTime.Client;

/// <summary>Lets a customer order from the shop's merienda list. Prices come from the server.</summary>
public partial class OrderWindow : Window
{
    public sealed record Item(int Id, string Name, double Price);
    public sealed record Line(int Id, int Qty);

    private readonly Dictionary<int, int> _qty = new();
    private readonly Dictionary<int, double> _price = new();
    private bool _sent;

    public event Action<IReadOnlyList<Line>, string>? Submitted;

    public OrderWindow(string storeName, IReadOnlyList<Item> items)
    {
        InitializeComponent();
        TitleText.Text = storeName;
        Title = storeName;
        if (items.Count == 0) EmptyText.Visibility = Visibility.Visible;
        foreach (var item in items) AddRow(item);
        UpdateTotal();
    }

    private void AddRow(Item item)
    {
        _price[item.Id] = item.Price;
        var qtyText = new TextBlock { Text = "0", MinWidth = 24, TextAlignment = TextAlignment.Center, VerticalAlignment = VerticalAlignment.Center, FontSize = 16 };
        Button Step(string glyph, int delta) => StepButton(glyph, () =>
        {
            var next = Math.Clamp((_qty.GetValueOrDefault(item.Id)) + delta, 0, 20);
            _qty[item.Id] = next;
            qtyText.Text = next.ToString();
            UpdateTotal();
        });

        var row = new Grid { Margin = new Thickness(0, 5, 0, 5) };
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var label = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
        label.Children.Add(new TextBlock { Text = item.Name, FontSize = 16, TextTrimming = TextTrimming.CharacterEllipsis });
        label.Children.Add(new TextBlock { Text = Peso(item.Price), FontSize = 13, Foreground = (Brush)FindResource("TextSecondary") });
        Grid.SetColumn(label, 0);
        var stepper = new StackPanel { Orientation = Orientation.Horizontal };
        stepper.Children.Add(Step("\u2212", -1));
        stepper.Children.Add(qtyText);
        stepper.Children.Add(Step("+", 1));
        Grid.SetColumn(stepper, 1);
        row.Children.Add(label);
        row.Children.Add(stepper);
        ItemsPanel.Children.Add(row);
    }

    private Button StepButton(string glyph, Action onClick)
    {
        var button = new Button
        {
            Content = glyph,
            Width = 34,
            Height = 34,
            Margin = new Thickness(3, 0, 3, 0),
            FontSize = 18,
            Foreground = (Brush)FindResource("TextPrimary"),
            Background = (Brush)FindResource("InputBg"),
            BorderThickness = new Thickness(0),
            Cursor = Cursors.Hand,
        };
        button.Click += (_, _) => onClick();
        return button;
    }

    private void UpdateTotal()
    {
        var total = _qty.Sum(pair => pair.Value * _price.GetValueOrDefault(pair.Key));
        TotalText.Text = Peso(total);
        if (!_sent) SendButton.IsEnabled = total > 0;
    }

    private void Send_Click(object sender, RoutedEventArgs e)
    {
        if (_sent) return;
        var lines = _qty.Where(pair => pair.Value > 0).Select(pair => new Line(pair.Key, pair.Value)).ToList();
        if (lines.Count == 0) return;
        _sent = true;
        SendButton.IsEnabled = false;
        SendButton.Content = "Sending…";
        Submitted?.Invoke(lines, NoteBox.Text);
    }

    /// <summary>The server's reply. Null means it went through.</summary>
    public void ShowResult(string? error)
    {
        if (error is null)
        {
            Say($"Order sent! Total {TotalText.Text}. The staff will bring it over.", ok: true);
            SendButton.Visibility = Visibility.Collapsed;
        }
        else
        {
            _sent = false;
            SendButton.Content = "Send order";
            SendButton.IsEnabled = true;
            Say(error, ok: false);
        }
    }

    private void Say(string text, bool ok)
    {
        ResultText.Text = text;
        ResultText.SetResourceReference(TextBlock.ForegroundProperty, ok ? "InfoText" : "ErrorText");
        ResultText.Visibility = Visibility.Visible;
    }

    private static string Peso(double value) => "₱" + value.ToString(value % 1 == 0 ? "0" : "0.##", CultureInfo.InvariantCulture);
    private void Drag(object sender, MouseButtonEventArgs e) { if (e.LeftButton == MouseButtonState.Pressed) DragMove(); }
    private void Close_Click(object sender, RoutedEventArgs e) => Close();
}
