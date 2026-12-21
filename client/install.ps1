<#
  Installs the CafeTime client on a gaming PC (or on the diskless image in CCBoot super mode).

  Easiest: fill in config.json next to this script once, then double-click install.cmd on each PC.
  Or run in PowerShell as Administrator, from the folder that has CafeTimeClient.exe:

    .\install.ps1 -ServerUrl ws://192.168.0.10:4000/ws/client -ClientKey "your-client-key" -LockDown

  Without -ServerUrl and -ClientKey, the values come from config.json in the same folder.

  -LockDown also turns off Task Manager, Lock, Switch user and Sign out for every account on this PC.
  Undo everything with uninstall.ps1.
#>
#Requires -RunAsAdministrator
param(
    [string] $ServerUrl,
    [string] $ClientKey,
    [string] $Source = $PSScriptRoot,
    [string] $InstallDir = 'C:\CafeTime',
    [switch] $LockDown
)
$ErrorActionPreference = 'Stop'

$exe = Join-Path $Source 'CafeTimeClient.exe'
if (-not (Test-Path $exe)) { throw "CafeTimeClient.exe not found in $Source" }

$sourceConfig = Join-Path $Source 'config.json'
if ((-not $ServerUrl -or -not $ClientKey) -and (Test-Path $sourceConfig)) {
    $fromFile = Get-Content $sourceConfig -Raw | ConvertFrom-Json
    if (-not $ServerUrl) { $ServerUrl = $fromFile.serverUrl }
    if (-not $ClientKey) { $ClientKey = $fromFile.clientKey }
}
if (-not $ServerUrl -or -not $ClientKey) {
    throw 'Set serverUrl and clientKey in config.json next to this script, or pass -ServerUrl and -ClientKey.'
}

Write-Host "Installing to $InstallDir"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
Get-Process CafeTimeClient -ErrorAction SilentlyContinue | Stop-Process -Force
Copy-Item $exe $InstallDir -Force

$config = [ordered]@{
    serverUrl      = $ServerUrl
    clientKey      = $ClientKey
    pcName         = ''        # empty = use the Windows computer name
    killAppsOnLock = $true
    testMode       = $false
}
$config | ConvertTo-Json | Set-Content -Path (Join-Path $InstallDir 'config.json') -Encoding UTF8

# Customers can run the client but not change or replace it.
icacls $InstallDir /inheritance:r /grant:r 'Administrators:(OI)(CI)F' 'SYSTEM:(OI)(CI)F' 'Users:(OI)(CI)RX' | Out-Null

# Start at every sign-in, and every minute after that. A second copy exits at once,
# so this only matters if someone manages to close the client.
$action = New-ScheduledTaskAction -Execute (Join-Path $InstallDir 'CafeTimeClient.exe')
$atLogon = New-ScheduledTaskTrigger -AtLogOn
$everyMinute = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 1)
$principal = New-ScheduledTaskPrincipal -GroupId 'S-1-5-32-545' -RunLevel Limited   # BUILTIN\Users
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'CafeTime Client' -Action $action -Trigger $atLogon, $everyMinute `
    -Principal $principal -Settings $settings -Force | Out-Null
Write-Host 'Scheduled task "CafeTime Client" created.'

function Set-Policy([string] $Path, [string] $Name) {
    # Create the key only if missing: New-Item -Force on an existing key would wipe its other values.
    if (-not (Test-Path $Path)) { New-Item -Path $Path | Out-Null }
    Set-ItemProperty -Path $Path -Name $Name -Value 1 -Type DWord
}

if ($LockDown) {
    $system = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
    $explorer = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'
    Set-Policy $system 'DisableTaskMgr'
    Set-Policy $system 'DisableLockWorkstation'
    Set-Policy $system 'DisableChangePassword'
    Set-Policy $system 'HideFastUserSwitching'
    Set-Policy $explorer 'NoLogoff'
    Write-Host 'Lock-down policies set. Press Ctrl+Alt+Del after a restart to check that Task Manager is gone.'
}

Write-Host 'Done. Sign out and back in (or restart) to start the client.'
