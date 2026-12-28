<#
  Removes the CafeTime client and the lock-down policies. Run in PowerShell as Administrator.
#>
#Requires -RunAsAdministrator
param([string] $InstallDir = 'C:\CafeTime')
$ErrorActionPreference = 'Continue'

Unregister-ScheduledTask -TaskName 'CafeTime Client' -Confirm:$false -ErrorAction SilentlyContinue
$running = Get-Process CafeTimeClient -ErrorAction SilentlyContinue
if ($running) { $running | Stop-Process -Force; $running | Wait-Process -Timeout 15 -ErrorAction SilentlyContinue }

$system = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
$explorer = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'
foreach ($name in 'DisableTaskMgr', 'DisableLockWorkstation', 'DisableChangePassword', 'HideFastUserSwitching') {
    Remove-ItemProperty -Path $system -Name $name -ErrorAction SilentlyContinue
}
Remove-ItemProperty -Path $explorer -Name 'NoLogoff' -ErrorAction SilentlyContinue

# Windows can hold on to the .exe for a moment after it closes.
foreach ($try in 1..10) {
    if (-not (Test-Path $InstallDir)) { break }
    Remove-Item $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
    if (Test-Path $InstallDir) { Start-Sleep -Seconds 1 }
}
if (Test-Path $InstallDir) { Write-Warning "Could not remove $InstallDir. Restart the PC and delete it." }

# Bring the taskbar back in case the client hid it.
Stop-Process -Name explorer -Force -ErrorAction SilentlyContinue

Write-Host 'CafeTime client removed.'
