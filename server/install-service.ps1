<#
  Makes the CafeTime server start with Windows and restart if it stops.
  Run in PowerShell as Administrator from the server folder, after "npm install" and "npm run build".
#>
#Requires -RunAsAdministrator
param([int] $Port = 4000)
$ErrorActionPreference = 'Stop'

$node = (Get-Command node -ErrorAction Stop).Source
if ([version]((& $node --version).TrimStart('v')) -lt [version]'22.16.0') { throw 'Node.js is too old. Install the current LTS from nodejs.org, then run this again.' }
if (-not (Test-Path (Join-Path $PSScriptRoot 'dist\index.js'))) { throw 'Run "npm run build" first.' }
if (-not (Test-Path (Join-Path $PSScriptRoot '.env'))) { throw 'Copy .env.example to .env and fill it in first.' }

$action = New-ScheduledTaskAction -Execute $node -Argument '--disable-warning=ExperimentalWarning dist\index.js' -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtStartup
$principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName 'CafeTime Server' -Action $action -Trigger $trigger -Principal $principal `
    -Settings $settings -Force | Out-Null

# Let the PCs on the shop network reach the server.
Get-NetFirewallRule -DisplayName 'CafeTime server' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName 'CafeTime server' -Direction Inbound -Protocol TCP -LocalPort $Port `
    -RemoteAddress LocalSubnet -Action Allow -Profile Any | Out-Null

Start-ScheduledTask -TaskName 'CafeTime Server'
Write-Host "CafeTime server started. Open http://localhost:$Port/ to check."
