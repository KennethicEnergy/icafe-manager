# Drives the real client window for windows-e2e.mjs: set <id> <value> | invoke <id> | exists <id> | shot <file> | click <x> <y>
param([string] $Action, [string] $A, [string] $B)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Drawing, System.Windows.Forms
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class Mouse {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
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
    'invoke' { (Find $A).GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke() }
    'exists' { $e = Find $A; if ($e -and -not $e.Current.IsOffscreen) { "yes $($e.Current.Name)" } else { 'no' } }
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
