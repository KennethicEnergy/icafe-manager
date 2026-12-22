using System.Globalization;
using System.Windows;
using System.Windows.Media;

namespace CafeTime.Client;

/// <summary>
/// Fills the resources the lock screen and notch read (DynamicResource), so a theme change from the
/// dashboard shows at once. Keep the ids the same as in server/src/db.ts and dashboard/src/theme.ts.
/// </summary>
internal static class Theme
{
    private static string? _applied;

    public static void Apply(string? theme, string? accent)
    {
        theme ??= "classic";
        var key = theme + accent;
        if (_applied == key) return;
        _applied = key;

        switch (theme)
        {
            case "liquid-glass": LiquidGlass(Parse(accent) ?? Hex("#0A6CFF")); break;
            case "material": Material(Parse(accent) ?? Hex("#00696D")); break;
            default: Classic(Parse(accent)); break;
        }
    }

    private static void Classic(Color? accent)
    {
        Set("ScreenBg", Solid("#0E0E11"));
        Set("CardBg", Solid("#18181B"));
        Set("CardLine", Solid("#27272A"));
        Set("CardRadius", new CornerRadius(16));
        Text(Colors.White, Hex("#A1A1AA"), Hex("#F87171"), Hex("#86EFAC"));
        Input(Hex("#27272A"), Hex("#3F3F46"), accent ?? Hex("#A1A1AA"), 8);
        Buttons(accent ?? Hex("#FAFAFA"), 8);
        Set("OverlayBg", Solid("#F20E0E11"));
        Notch(Solid("#F218181B"), Brushes.Transparent, 16, 8);
    }

    private static void LiquidGlass(Color accent)
    {
        // Soft color blobs behind a clear card: they are already blurred, so the card needs no live blur.
        var scene = new DrawingGroup();
        var area = new RectangleGeometry(new Rect(0, 0, 160, 90));
        scene.Children.Add(new GeometryDrawing(new SolidColorBrush(Mix(Hex("#0B1230"), accent, 0.18)), null, area));
        foreach (var (color, x, y, size) in new[]
        {
            (accent, 0.15, 0.15, 0.65),
            (Hex("#FF6FAE"), 0.92, 0.25, 0.55),
            (Hex("#2FD6C3"), 0.35, 1.0, 0.6),
            (Hex("#8B6CFF"), 0.8, 0.95, 0.5),
        })
        {
            var blob = new RadialGradientBrush(WithAlpha(color, 0xC8), WithAlpha(color, 0))
            {
                Center = new Point(x, y),
                GradientOrigin = new Point(x, y),
                RadiusX = size,
                RadiusY = size * 1.3,
            };
            scene.Children.Add(new GeometryDrawing(blob, null, area));
        }
        Set("ScreenBg", Freeze(new DrawingBrush(scene) { Stretch = Stretch.Fill }));

        Set("CardBg", Gradient("#66101A38", "#8C0A1128"));
        Set("CardLine", Gradient("#CCFFFFFF", "#26FFFFFF"));
        Set("CardRadius", new CornerRadius(32));
        Text(Colors.White, Hex("#DCE4F5"), Hex("#FFB4B4"), Hex("#B5F5CF"));
        Input(Hex("#2EFFFFFF"), Hex("#59FFFFFF"), Colors.White, 18);
        Buttons(accent, 22);
        Set("OverlayBg", Solid("#D90B1230"));
        Notch(Gradient("#B3202A48", "#CC0C1226"), Gradient("#33FFFFFF", "#B3FFFFFF"), 22, 16);
    }

    private static void Material(Color accent)
    {
        var paper = Hex("#FDFCFB");
        var ink = Mix(Hex("#1A1C1C"), accent, 0.08);
        Set("ScreenBg", Freeze(new SolidColorBrush(Mix(paper, accent, 0.08))));
        Set("CardBg", Freeze(new SolidColorBrush(Mix(paper, accent, 0.15))));
        Set("CardLine", Brushes.Transparent);
        Set("CardRadius", new CornerRadius(28));
        Text(ink, Mix(ink, paper, 0.25), Hex("#B3261E"), Hex("#0B6B32"));
        Input(paper, Mix(Hex("#747775"), accent, 0.3), accent, 10);
        Buttons(accent, 24);
        Set("OverlayBg", Freeze(new SolidColorBrush(Mix(paper, accent, 0.08))));
        Notch(Freeze(new SolidColorBrush(Mix(Hex("#1A1C1C"), accent, 0.35))), Brushes.Transparent, 24, 18);
    }

    private static void Text(Color primary, Color secondary, Color error, Color info)
    {
        Set("TextPrimary", Freeze(new SolidColorBrush(primary)));
        Set("TextSecondary", Freeze(new SolidColorBrush(secondary)));
        Set("ErrorText", Freeze(new SolidColorBrush(error)));
        Set("InfoText", Freeze(new SolidColorBrush(info)));
    }

    private static void Input(Color background, Color line, Color focus, double radius)
    {
        Set("InputBg", Freeze(new SolidColorBrush(background)));
        Set("InputLine", Freeze(new SolidColorBrush(line)));
        Set("InputFocus", Freeze(new SolidColorBrush(focus)));
        Set("InputRadius", new CornerRadius(radius));
    }

    private static void Buttons(Color background, double radius)
    {
        var text = TextOn(background);
        Set("ButtonBg", Freeze(new SolidColorBrush(background)));
        Set("ButtonHover", Freeze(new SolidColorBrush(Mix(background, text, 0.14))));
        Set("ButtonText", Freeze(new SolidColorBrush(text)));
        Set("ButtonRadius", new CornerRadius(radius));
    }

    private static void Notch(Brush background, Brush line, double radius, double buttonRadius)
    {
        Set("NotchBg", background);
        Set("NotchLine", line);
        Set("NotchRadius", new CornerRadius(0, 0, radius, radius));
        Set("NotchButtonRadius", new CornerRadius(buttonRadius));
    }

    private static void Set(string key, object value) => Application.Current.Resources[key] = value;

    private static Color? Parse(string? hex)
    {
        if (hex is null || hex.Length != 7 || hex[0] != '#') return null;
        return uint.TryParse(hex.AsSpan(1), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var v)
            ? Color.FromRgb((byte)(v >> 16), (byte)(v >> 8), (byte)v)
            : null;
    }

    private static Color Hex(string hex) => (Color)ColorConverter.ConvertFromString(hex);
    private static Color WithAlpha(Color c, byte a) => Color.FromArgb(a, c.R, c.G, c.B);
    private static Brush Solid(string hex) => Freeze(new SolidColorBrush(Hex(hex)));
    private static Brush Gradient(string from, string to) => Freeze(new LinearGradientBrush(Hex(from), Hex(to), 60));

    private static Brush Freeze(Brush brush)
    {
        brush.Freeze();
        return brush;
    }

    private static Color Mix(Color a, Color b, double amount)
    {
        byte Channel(byte x, byte y) => (byte)Math.Round(x + (y - x) * amount);
        return Color.FromRgb(Channel(a.R, b.R), Channel(a.G, b.G), Channel(a.B, b.B));
    }

    /// <summary>Black or white, whichever reads better on the color.</summary>
    private static Color TextOn(Color c)
    {
        static double Lin(byte v)
        {
            var s = v / 255.0;
            return s <= 0.03928 ? s / 12.92 : Math.Pow((s + 0.055) / 1.055, 2.4);
        }
        var lum = 0.2126 * Lin(c.R) + 0.7152 * Lin(c.G) + 0.0722 * Lin(c.B);
        return 1.05 / (lum + 0.05) >= (lum + 0.05) / 0.05 ? Colors.White : Colors.Black;
    }
}
