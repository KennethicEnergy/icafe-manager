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

if (Select-String -Path (Join-Path $PSScriptRoot '.env') -Pattern 'change-me-to-a-long-random-string', 'change-this-password' -SimpleMatch -Quiet) {
    throw 'The .env file still has the example key or password. Run setup.cmd, or set your own.'
}

Stop-ScheduledTask -TaskName 'CafeTime Server' -ErrorAction SilentlyContinue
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
# 127.0.0.1, not localhost: Windows tries IPv6 first for localhost, which can use up the whole timeout.
$up = $false
foreach ($try in 1..30) {
    Start-Sleep -Seconds 1
    try { Invoke-RestMethod "http://127.0.0.1:$Port/api/health" -TimeoutSec 5 | Out-Null; $up = $true; break } catch { $lastError = $_.Exception.Message }
}
if (-not $up) {
    $info = Get-ScheduledTaskInfo -TaskName 'CafeTime Server'
    Write-Host "Last error: $lastError"
    Write-Host "Task state: $((Get-ScheduledTask -TaskName 'CafeTime Server').State), result: $($info.LastTaskResult)"
    Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Format-Table LocalAddress, OwningProcess | Out-Host
    throw "The server did not start. To see why, run 'npm start' in $PSScriptRoot."
}
Write-Host "CafeTime server is running. Open http://localhost:$Port/"
