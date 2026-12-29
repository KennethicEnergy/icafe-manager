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
if (-not (Test-Path $exe)) { throw "CafeTimeClient.exe is not in $Source. This looks like the source code. Download CafeTime.zip from the Releases page on GitHub, run setup.cmd on the server PC, then use install.cmd in its RentalPC folder." }

$sourceConfig = Join-Path $Source 'config.json'
if ((-not $ServerUrl -or -not $ClientKey) -and (Test-Path $sourceConfig)) {
    $fromFile = Get-Content $sourceConfig -Raw | ConvertFrom-Json
    if (-not $ServerUrl) { $ServerUrl = $fromFile.serverUrl }
    if (-not $ClientKey) { $ClientKey = $fromFile.clientKey }
}
if (-not $ServerUrl -or -not $ClientKey) {
    throw 'Set serverUrl and clientKey in config.json next to this script, or pass -ServerUrl and -ClientKey.'
}

if ($ClientKey -like 'same value as*') { throw 'Put the real clientKey in config.json first (setup.ps1 on the server makes this file for you).' }

Write-Host "Installing to $InstallDir as $env:COMPUTERNAME"
New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
# Stop the old copy and its watchdog first, or it could start again while the files are being replaced.
Unregister-ScheduledTask -TaskName 'CafeTime Client' -Confirm:$false -ErrorAction SilentlyContinue
# Windows or an antivirus can hold on to the old files for a few seconds after the app closes, so keep trying.
foreach ($try in 1..30) {
    Get-Process CafeTimeClient -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    try {
        Copy-Item $exe, (Join-Path $Source '*.dll') $InstallDir -Force -ErrorAction Stop
        break
    }
    catch {
        if ($try -eq 30) { throw "Could not replace the files in $InstallDir. Restart this PC and run the installer again. ($($_.Exception.Message))" }
        Start-Sleep -Seconds 1
    }
}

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
    -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -MultipleInstances IgnoreNew -Priority 4   # the default (7) starts slowly
Register-ScheduledTask -TaskName 'CafeTime Client' -Action $action -Trigger $atLogon, $everyMinute `
    -Principal $principal -Settings $settings -Force | Out-Null
Write-Host 'Scheduled task "CafeTime Client" created.'

# Never sleep or turn the monitor off: a rental PC must stay awake between customers.
# CafeTime also enforces this while it runs; this covers the moments before it loads.
foreach ($pc in 'powercfg /change standby-timeout-ac 0', 'powercfg /change monitor-timeout-ac 0',
    'powercfg /change disk-timeout-ac 0', 'powercfg /change hibernate-timeout-ac 0', 'powercfg /hibernate off') {
    cmd /c $pc 2>$null | Out-Null
}
Write-Host 'Sleep and monitor timeout turned off.'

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

$server = [Uri] $ServerUrl
if (Test-NetConnection $server.Host -Port $server.Port -InformationLevel Quiet -WarningAction SilentlyContinue) {
    Write-Host "Server reached at $($server.Host):$($server.Port)."
}
else {
    Write-Warning "Cannot reach the server at $($server.Host):$($server.Port). Check that it is on, then check the address in $InstallDir\config.json."
}
Write-Host "Done. This PC will show as $env:COMPUTERNAME. Restart it to see the lock screen."
