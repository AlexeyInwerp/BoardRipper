$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$DataRoot = Join-Path $env:ProgramData 'DTIT\Central'
$VaultRoot = Join-Path $DataRoot 'Vault'
$LogRoot = Join-Path $DataRoot 'Logs'
$PidFile = Join-Path $DataRoot 'central-server.pid'

# This script is installed in <Program Files>\DTIT Central Server\scripts.
$InstallRoot = Split-Path -Parent $Root
$ServerExe = Join-Path $InstallRoot 'server.exe'
$StaticRoot = Join-Path $InstallRoot 'static'
$BoardDB = Join-Path $InstallRoot 'boards.db'

New-Item -ItemType Directory -Force -Path $DataRoot,$VaultRoot,$LogRoot | Out-Null
if (Test-Path $PidFile) {
    $oldPid = 0
    [void][int]::TryParse((Get-Content -Raw $PidFile),[ref]$oldPid)
    if ($oldPid -gt 0 -and (Get-Process -Id $oldPid -ErrorAction SilentlyContinue)) {
        $health = & curl.exe -k -sS --max-time 3 'https://127.0.0.1:8787/api/health' 2>$null
        if ($LASTEXITCODE -eq 0 -and $health -match '"status"\s*:\s*"ok"') {
            Write-Host "DTIT Central Server is already running and healthy (PID $oldPid)." -ForegroundColor Green
            exit 0
        }
        throw "A process recorded as the Central Server (PID $oldPid) is running but its health check failed. Review $LogRoot\central-server-error.log before stopping it."
    }
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
}
if (-not (Test-Path $ServerExe)) { throw "Server executable not found: $ServerExe" }
if (-not (Test-Path (Join-Path $StaticRoot 'index.html'))) { throw "Server web UI is missing: $StaticRoot" }

$env:CENTRAL_SERVER_MODE = '1'
$env:BIND_HOST = '0.0.0.0'
$env:PORT = '8787'
$env:DATA_DIR = $DataRoot
$env:LIBRARY_DIR = $VaultRoot
$env:STATIC_DIR = $StaticRoot
$env:BOARDDB_PATH = $BoardDB
$env:DTIT_LICENSE_PUBLIC_CONFIG = Join-Path $InstallRoot 'licensing-public-config.json'

$stdout = Join-Path $LogRoot 'central-server.log'
$stderr = Join-Path $LogRoot 'central-server-error.log'
$process = Start-Process -FilePath $ServerExe -WorkingDirectory $InstallRoot -PassThru -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr
Set-Content -Path $PidFile -Value $process.Id -NoNewline

# Wait for the HTTPS listener to become ready instead of reporting success
# merely because Windows created the process.
$healthy = $false
for ($attempt = 0; $attempt -lt 30; $attempt++) {
    Start-Sleep -Seconds 1
    $check = Get-Process -Id $process.Id -ErrorAction SilentlyContinue
    if (-not $check) { break }
    $health = & curl.exe -k -sS --max-time 3 'https://127.0.0.1:8787/api/health' 2>$null
    if ($LASTEXITCODE -eq 0 -and $health -match '"status"\s*:\s*"ok"') {
        $healthy = $true
        break
    }
}
if (-not $healthy) {
    $check = Get-Process -Id $process.Id -ErrorAction SilentlyContinue
    if (-not $check) { Remove-Item $PidFile -Force -ErrorAction SilentlyContinue }
    throw "Central Server did not pass its HTTPS health check. Review $stderr and $stdout"
}

Write-Host "DTIT Central Server is HEALTHY (PID $($process.Id))." -ForegroundColor Green
# Trust the locally generated public certificate for this Windows user so the
# Server PC can open its own Manager UI without a browser certificate warning.
try {
    $certPath = Join-Path $DataRoot 'central-server.crt'
    if (Test-Path -LiteralPath $certPath) {
        $cert = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($certPath)
        if ($cert.HasPrivateKey -or $cert.Subject -ne $cert.Issuer -or $cert.NotAfter -le (Get-Date)) { throw 'Central TLS certificate failed local trust validation.' }
        $san = $cert.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.17' }
        if (-not $san -or $san.Format($false) -notmatch 'localhost') { throw 'Central TLS certificate SAN does not include localhost.' }
        $store = [System.Security.Cryptography.X509Certificates.X509Store]::new('Root','CurrentUser')
        $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
        try {
            $existing = $store.Certificates | Where-Object { $_.Thumbprint -eq $cert.Thumbprint }
            if (-not $existing) { $store.Add($cert) }
        } finally { $store.Close() }
        Write-Host 'Central Server certificate trusted for this Windows user.' -ForegroundColor Green
    }
} catch { Write-Warning ('Could not add local Central Server certificate trust: ' + $_.Exception.Message) }
try { $serverName = [System.Net.Dns]::GetHostName() } catch { $serverName = $env:COMPUTERNAME }
Write-Host "Stable server hostname: $serverName" -ForegroundColor Cyan
Write-Host "Recommended client URL: https://$serverName`:8787" -ForegroundColor Green
Write-Host 'Detected LAN IPv4 addresses (fallback only; these may change):'
Get-NetIPAddress -AddressFamily IPv4 -AddressState Preferred -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
    ForEach-Object { Write-Host "  https://$($_.IPAddress):8787" }
Write-Host "Local health check: https://127.0.0.1:8787/api/health"
Write-Host "Data and Vault: $DataRoot"
Write-Host "First-run setup token: $DataRoot\central-bootstrap.token (server PC only; do not share)"
Write-Host "TLS certificate: $DataRoot\central-server.crt"
