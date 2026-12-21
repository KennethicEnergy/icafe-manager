<#
  Removes the CafeTime client and the lock-down policies. Run in PowerShell as Administrator.
#>
#Requires -RunAsAdministrator
param([string] $InstallDir = 'C:\CafeTime')
$ErrorActionPreference = 'Continue'

Unregister-ScheduledTask -TaskName 'CafeTime Client' -Confirm:$false -ErrorAction SilentlyContinue
Get-Process CafeTimeClient -ErrorAction SilentlyContinue | Stop-Process -Force

$system = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
$explorer = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer'
foreach ($name in 'DisableTaskMgr', 'DisableLockWorkstation', 'DisableChangePassword', 'HideFastUserSwitching') {
    Remove-ItemProperty -Path $system -Name $name -ErrorAction SilentlyContinue
}
Remove-ItemProperty -Path $explorer -Name 'NoLogoff' -ErrorAction SilentlyContinue

if (Test-Path $InstallDir) { Remove-Item $InstallDir -Recurse -Force }

# Bring the taskbar back in case the client hid it.
Stop-Process -Name explorer -Force -ErrorAction SilentlyContinue

Write-Host 'CafeTime client removed.'
