<#
  Sets up (or updates) the CafeTime server on this PC. Double-click setup.cmd, or run this as Administrator.
  Needs Node.js 22.16 or newer. Asks for the super admin login the first time, and makes a random client key.
  Run it again after copying in a new version: accounts, sales and settings are kept.
#>
#Requires -RunAsAdministrator
param([string] $Username, [string] $Password, [string] $ServerIp)
$ErrorActionPreference = 'Stop'
$server = Join-Path $PSScriptRoot 'server'
$envFile = Join-Path $server '.env'

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { throw 'Node.js is not installed. Get the LTS version from nodejs.org, then run setup again.' }
if ([version]((& node --version).TrimStart('v')) -lt [version]'22.16.0') { throw 'Node.js is too old. Install the current LTS from nodejs.org.' }

function Invoke-Npm([string] $Folder, [string[]] $Arguments) {
    Push-Location $Folder
    try {
        & npm.cmd @Arguments
        if ($LASTEXITCODE -ne 0) { throw "npm $Arguments failed in $Folder" }
    }
    finally { Pop-Location }
}

# Extracted a new version into a different folder? Bring the accounts, sales and settings over from the old one,
# instead of quietly starting again with an empty shop.
$task = Get-ScheduledTask -TaskName 'CafeTime Server' -ErrorAction SilentlyContinue
$oldServer = if ($task) { [string] $task.Actions[0].WorkingDirectory }
if ($oldServer -and $oldServer.TrimEnd('\') -ne $server -and -not (Test-Path $envFile) -and (Test-Path (Join-Path $oldServer '.env'))) {
    Write-Host "`nFound your CafeTime in $oldServer. Bringing its accounts, sales and settings here..."
    Stop-ScheduledTask -TaskName 'CafeTime Server'
    foreach ($try in 1..20) {
        if (-not (Get-NetTCPConnection -LocalPort 4000 -State Listen -ErrorAction SilentlyContinue)) { break }
        Start-Sleep -Milliseconds 500
    }
    if (Test-Path (Join-Path $oldServer 'data')) { Copy-Item (Join-Path $oldServer 'data') $server -Recurse -Force }
    Copy-Item (Join-Path $oldServer '.env') $envFile
    Write-Host 'Done. The old folder is still there as a copy; delete it once everything looks right.'
}

if (-not (Test-Path $envFile)) {
    Write-Host "`nFirst-time setup: choose the super admin login (this is you, not your staff)."
    if (-not $Username) { $Username = Read-Host 'Username (3 to 20 letters, numbers or _)' }
    if ($Username -notmatch '^[A-Za-z0-9_]{3,20}$') { throw 'Username: 3 to 20 letters, numbers or _' }
    if (-not $Password) {
        $secure = Read-Host 'Password (at least 8 characters)' -AsSecureString
        $Password = (New-Object System.Net.NetworkCredential('', $secure)).Password
        $again = (New-Object System.Net.NetworkCredential('', (Read-Host 'Type it again' -AsSecureString))).Password
        if ($again -cne $Password) { throw 'The two passwords are different. Run setup again.' }
    }
    if ($Password.Length -lt 8 -or $Password -match "['\r\n]") { throw "Password: at least 8 characters, without the ' character." }
    $bytes = New-Object byte[] 24
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    $key = -join ($bytes | ForEach-Object { $_.ToString('x2') })
    @("PORT=4000", "CLIENT_KEY=$key", "DATA_DIR=./data", "TZ_OFFSET_HOURS=8", "OWNER_USERNAME=$Username",
        "OWNER_PASSWORD='$Password'", "DASHBOARD_DIR=../dashboard/dist") | Set-Content $envFile -Encoding ASCII
}

# CafeTime.zip comes already built. Only the source code from GitHub (which has server\src) is built here.
if (Test-Path (Join-Path $server 'src')) {
    Write-Host "`nBuilding the dashboard (this can take several minutes)..."
    Invoke-Npm (Join-Path $PSScriptRoot 'dashboard') @('install', '--no-fund', '--no-audit')
    Invoke-Npm (Join-Path $PSScriptRoot 'dashboard') @('run', 'build')
    Write-Host "`nBuilding the server..."
    # The running server can keep files open, so stop it before replacing them.
    Stop-ScheduledTask -TaskName 'CafeTime Server' -ErrorAction SilentlyContinue
    Invoke-Npm $server @('install', '--no-fund', '--no-audit')
    Invoke-Npm $server @('run', 'build')
}
Write-Host "`nStarting the server..."
& (Join-Path $server 'install-service.ps1')

# The first login is saved in the database now, so the password does not need to stay in a file.
(Get-Content $envFile) -replace '^OWNER_PASSWORD=.*', 'OWNER_PASSWORD=' | Set-Content $envFile -Encoding ASCII
icacls $envFile /inheritance:r /grant:r 'Administrators:F' 'SYSTEM:F' | Out-Null

$net = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway } | Select-Object -First 1
if (-not $ServerIp) { $ServerIp = $net.IPv4Address.IPAddress | Select-Object -First 1 }
if ($net -and (Get-NetIPInterface -InterfaceIndex $net.InterfaceIndex -AddressFamily IPv4).Dhcp -eq 'Enabled') {
    Write-Warning "This PC's address ($ServerIp) can change. Give it a fixed one in Windows network settings or reserve it in the router."
}

$key = ((Get-Content $envFile) -match '^CLIENT_KEY=')[0].Substring(11)
$clientConfig = Join-Path $PSScriptRoot 'config.json'
[ordered]@{ serverUrl = "ws://${ServerIp}:4000/ws/client"; clientKey = $key; pcName = ''; killAppsOnLock = $true; testMode = $false } |
    ConvertTo-Json | Set-Content $clientConfig -Encoding UTF8

# The one-ZIP download has the rental PC program next to this script: put the right settings straight into it.
$rental = Join-Path $PSScriptRoot 'RentalPC'
$rentalReady = Test-Path (Join-Path $rental 'CafeTimeClient.exe')
if ($rentalReady) { Copy-Item $clientConfig (Join-Path $rental 'config.json') -Force }

Write-Host "`nDone."
Write-Host "  Dashboard:  http://${ServerIp}:4000/"
if ($rentalReady) {
    Write-Host "  For the rental PCs: copy the folder $rental to each PC,"
    Write-Host "  then double-click install.cmd inside it. Its settings are already filled in."
}
else {
    Write-Host "  For the rental PCs: copy $clientConfig into the CafeTimeClient folder (replace the one there),"
    Write-Host "  then double-click install.cmd on each PC."
}
