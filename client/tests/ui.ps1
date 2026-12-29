# Drives the real client window for windows-e2e.mjs: set <id> <value> | invoke <id> | exists <id> | shot <file> | click <x> <y>
param([string] $Action, [string] $A, [string] $B)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Mouse {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr FindWindow(string c, string t);
  delegate bool Each(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr p, Each f, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, System.Text.StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, string l);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  static string Class(IntPtr h) { var s = new System.Text.StringBuilder(100); GetClassName(h, s, 100); return s.ToString(); }
  // Types the path in "File name" and presses Open.
  public static string Pick(IntPtr dialog, string path) {
    IntPtr box = IntPtr.Zero; string seen = "";
    EnumChildWindows(dialog, delegate(IntPtr h, IntPtr l) {
      seen += Class(h) + " ";
      if (box == IntPtr.Zero && Class(h) == "Edit" && Class(GetParent(h)).StartsWith("ComboBox")) box = h;
      return true;
    }, IntPtr.Zero);
    if (box == IntPtr.Zero) return seen;
    SendMessage(box, 0x000C, IntPtr.Zero, path);
    PostMessage(dialog, 0x0111, (IntPtr)1, IntPtr.Zero);
    return "ok";
  }
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
}
'@
[Mouse]::SetProcessDPIAware() | Out-Null

function Find([string] $id) {
    $client = (Get-Process CafeTimeClient).Id
    $byPid = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ProcessIdProperty, $client)
    $byId = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::AutomationIdProperty, $id)
    foreach ($window in [Windows.Automation.AutomationElement]::RootElement.FindAll('Children', $byPid)) {
        $found = $window.FindFirst('Descendants', $byId)
        if ($found) { return $found }
    }
}
switch ($Action) {
    'set' { (Find $A).GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($B) }
    'count' { @(([Windows.Automation.AutomationElement]::RootElement.FindAll('Children', (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ProcessIdProperty, (Get-Process CafeTimeClient).Id)))) | ForEach-Object { $_.FindAll('Descendants', (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::NameProperty, $A))) }).Count }
    'value' { (Find $A).GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).Current.Value }
    'invoke' { (Find $A).GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
    'exists' { $e = Find $A; if ($e -and -not $e.Current.IsOffscreen) { "yes $($e.Current.Name)" } else { 'no' } }
    # The Windows file picker: is it open, and pick a file in it like a person would.
    'picker' { if ([Mouse]::FindWindow('#32770', $A) -ne [IntPtr]::Zero) { 'yes' } else { 'no' } }
    'pick' {
        foreach ($try in 1..20) {
            $result = [Mouse]::Pick([Mouse]::FindWindow('#32770', $A), $B)
            if ($result -eq 'ok') { return }
            Start-Sleep -Milliseconds 500
        }
        throw "No file name box in the picker. Windows in it: $result"
    }
    # The "+" button in the row whose text contains $A, in the order window.
    'clickplus' {
        $client = (Get-Process CafeTimeClient).Id
        $byPid = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::ProcessIdProperty, $client)
        foreach ($window in [Windows.Automation.AutomationElement]::RootElement.FindAll('Children', $byPid)) {
            $label = $window.FindFirst('Descendants', (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::NameProperty, $A)))
            if (-not $label) { continue }
            $row = [Windows.Automation.TreeWalker]::ControlViewWalker.GetParent([Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($label))
            $plus = $row.FindFirst('Descendants', (New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::NameProperty, '+')))
            $plus.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke(); return
        }
        throw "No + for $A"
    }
    'shot' {
        $area = [Windows.Forms.Screen]::PrimaryScreen.Bounds
        $bitmap = New-Object Drawing.Bitmap $area.Width, $area.Height
        [Drawing.Graphics]::FromImage($bitmap).CopyFromScreen($area.Location, [Drawing.Point]::Empty, $area.Size)
        $bitmap.Save($A)
    }
    'clicktop' {
        $area = [Windows.Forms.Screen]::PrimaryScreen.Bounds
        [Mouse]::SetCursorPos([int]($area.Width / 2), 14) | Out-Null
        [Mouse]::mouse_event(2, 0, 0, 0, [UIntPtr]::Zero); [Mouse]::mouse_event(4, 0, 0, 0, [UIntPtr]::Zero)
    }
}
