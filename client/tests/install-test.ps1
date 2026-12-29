# Does what the shop does on install day, for real, on a throwaway Windows PC (GitHub Actions). Do not run on your own PC.
param([Parameter(Mandatory = $true)] [string] $Bundle)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path $Bundle).Path # the extracted CafeTime.zip
function Assert($Condition, [string] $What) { if (-not $Condition) { throw "FAILED: $What" } Write-Host "ok $What" }
function WaitFor([scriptblock] $Check, [int] $Seconds, [string] $What) {
    $start = Get-Date
    while (((Get-Date) - $start).TotalSeconds -lt $Seconds) {
        $value = try { & $Check } catch { $null }
        if ($value) { Write-Host "ok $What ($([int]((Get-Date) - $start).TotalSeconds) s)"; return $value }
        Start-Sleep -Milliseconds 500
    }
    throw "FAILED: $What"
}

# --- server
Assert (-not (Test-Path "$root\server\src")) 'the ZIP comes already built'
$start = Get-Date
& "$root\setup.ps1" -Username 'ken' -Password 'install-day-1#x'
$took = [int]((Get-Date) - $start).TotalSeconds
Assert ($took -lt 60) "setup has nothing to download or build ($took s)"
$login = @{ username = 'ken'; password = 'install-day-1#x' } | ConvertTo-Json
Invoke-RestMethod http://127.0.0.1:4000/api/auth/login -Method Post -Body $login -ContentType application/json -SessionVariable web | Out-Null
Assert ((Invoke-WebRequest http://127.0.0.1:4000/ -UseBasicParsing).Content -match '<div id="root">') 'dashboard is served'
Assert (-not (Select-String "$root\server\.env" -Pattern 'install-day' -Quiet)) 'password is not left in .env'
& "$root\setup.ps1"
Invoke-RestMethod http://127.0.0.1:4000/api/auth/login -Method Post -Body $login -ContentType application/json | Out-Null
Write-Host 'ok running setup again keeps the account'

# --- rental PC
$usb = "$env:TEMP\usb"
Copy-Item "$root\RentalPC" $usb -Recurse -Force
Assert ((Get-Content "$usb\config.json" -Raw) -eq (Get-Content "$root\config.json" -Raw)) 'setup fills in the settings for the rental PCs'
& "$usb\install.ps1" -LockDown
function ThisPc { (Invoke-RestMethod http://127.0.0.1:4000/api/pcs -WebSession $web) | Where-Object { $_.name -eq $env:COMPUTERNAME } }
Start-ScheduledTask -TaskName 'CafeTime Client'
WaitFor { (ThisPc).online } 60 'installed client connects under its computer name' | Out-Null
$policy = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
Assert ((Get-ItemProperty $policy).DisableTaskMgr -eq 1) 'Task Manager is turned off'
Get-Process CafeTimeClient | Stop-Process -Force
WaitFor { Get-Process CafeTimeClient -ErrorAction SilentlyContinue } 90 'a closed client comes back by itself' | Out-Null
# Several times, and once with the file held open, because Windows does not always let go of it at once.
foreach ($round in 1..3) {
    & "$usb\install.ps1" -LockDown
    Start-ScheduledTask -TaskName 'CafeTime Client'
    WaitFor { Get-Process CafeTimeClient -ErrorAction SilentlyContinue } 30 "installing over a running copy, round $round" | Out-Null
}
Unregister-ScheduledTask -TaskName 'CafeTime Client' -Confirm:$false
Get-Process CafeTimeClient | Stop-Process -Force
Start-Sleep -Seconds 3
$holder = Start-Job { $f = [IO.File]::Open('C:\CafeTime\CafeTimeClient.exe', 'Open', 'Read', 'None'); Start-Sleep -Seconds 8; $f.Close() }
WaitFor { $holder.State -eq 'Running' } 20 'holding the file open' | Out-Null
Start-Sleep -Seconds 2
& "$usb\install.ps1" -LockDown
WaitFor { (ThisPc).online } 90 'installing works while the file is held for a few seconds' | Out-Null

& "$usb\uninstall.ps1"
Assert (-not (Test-Path C:\CafeTime)) 'uninstall removes the client'
Assert (-not (Get-ItemProperty $policy).DisableTaskMgr) 'uninstall brings Task Manager back'
# --- a new version extracted into another folder keeps the accounts
$customer = @{ username = 'suki'; pin = '1234'; fullName = 'Suki Santos'; birthDate = '2009-06-01' } | ConvertTo-Json
Invoke-RestMethod http://127.0.0.1:4000/api/customers -Method Post -Body $customer -ContentType application/json -WebSession $web | Out-Null
$next = "$env:TEMP\next version"
New-Item -ItemType Directory $next | Out-Null
Copy-Item "$root\*" $next -Recurse -Exclude config.json
Remove-Item "$next\server\.env", "$next\server\data" -Recurse -Force
& "$next\setup.ps1"
Invoke-RestMethod http://127.0.0.1:4000/api/auth/login -Method Post -Body $login -ContentType application/json -SessionVariable web | Out-Null
$found = @(Invoke-RestMethod 'http://127.0.0.1:4000/api/customers?q=suki' -WebSession $web)
Assert ($found.Count -eq 1 -and $found[0].fullName -eq 'Suki Santos') 'a new version in another folder keeps the customers'
Assert ((Get-ScheduledTask -TaskName 'CafeTime Server').Actions[0].WorkingDirectory -like '*\next version\server') 'and runs from the new folder'
Assert ((Get-Content "$next\config.json" -Raw) -eq (Get-Content "$root\config.json" -Raw)) 'and the rental PCs keep the same key'

Unregister-ScheduledTask -TaskName 'CafeTime Server' -Confirm:$false
