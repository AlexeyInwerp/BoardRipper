$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$DataRoot = Join-Path $env:ProgramData 'DTIT\Central'
$VaultRoot = Join-Path $DataRoot 'Vault'
$LogRoot = Join-Path $DataRoot 'Logs'
$PidFile = Join-Path $DataRoot 'central-server.pid'
$ServerExe = Join-Path (Split-Path -Parent $Root) 'server.exe'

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
        Write-Host "DTIT Central Server is already running (PID $oldPid)." -ForegroundColor Green
        exit 0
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
Start-Sleep -Seconds 2
$check = Get-Process -Id $process.Id -ErrorAction SilentlyContinue
if (-not $check) {
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
    throw "Central Server stopped during startup. Review $stderr"
}
Write-Host "DTIT Central Server process started (PID $($process.Id))." -ForegroundColor Green
Write-Host "HTTPS endpoint: https://<server-ip>:8787"
Write-Host "Data and Vault: $DataRoot"
Write-Host "First-run setup token: $(Join-Path $DataRoot 'central-bootstrap.token')"
Write-Host "TLS certificate: $(Join-Path $DataRoot 'central-server.crt')"
