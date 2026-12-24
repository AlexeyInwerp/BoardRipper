$ErrorActionPreference = 'Stop'
$InstallRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$DataRoot = Join-Path $env:ProgramData 'DTIT\License'
$LogRoot = Join-Path $DataRoot 'Logs'
$PidFile = Join-Path $DataRoot 'license-server.pid'
$Exe = Join-Path $InstallRoot 'license-server.exe'
$PrivateKey = Join-Path $DataRoot 'signing-private.key'
$Cert = Join-Path $DataRoot 'license-server.crt'
$TlsKey = Join-Path $DataRoot 'license-server-tls.key'
New-Item -ItemType Directory -Force -Path $DataRoot,$LogRoot | Out-Null
if (-not (Test-Path $Exe)) { throw "License Server executable missing: $Exe" }
if (-not (Test-Path $PrivateKey)) { throw "Signing key missing. Run the License Server first-time setup." }
if (-not (Test-Path $Cert) -or -not (Test-Path $TlsKey)) { throw "TLS certificate/key missing. Complete certificate setup before starting." }
foreach ($secretPath in @($PrivateKey,$TlsKey)) {
    $acl = Get-Acl $secretPath
    $allowed = @($acl.Access | Where-Object { $_.AccessControlType -eq 'Allow' } | ForEach-Object { $_.IdentityReference.Value })
    if (-not ($allowed -match 'SYSTEM') -or -not ($allowed -match 'BUILTIN\\Administrators')) {
        throw "Private key ACL is not restricted: $secretPath. Run Initialize-DTIT-License-Server.ps1 as Administrator."
    }
}
if (Test-Path $PidFile) {
    $old = 0; [void][int]::TryParse((Get-Content -Raw $PidFile),[ref]$old)
    if ($old -gt 0 -and (Get-Process -Id $old -ErrorAction SilentlyContinue)) { throw "License Server already appears to be running (PID $old)." }
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
}
$env:DTIT_LICENSE_ADDR = '0.0.0.0:8788'
$env:DTIT_LICENSE_DB = Join-Path $DataRoot 'dtit-licenses.db'
$env:DTIT_LICENSE_SIGNING_KEY_FILE = $PrivateKey
$env:DTIT_LICENSE_TLS_CERT = $Cert
$env:DTIT_LICENSE_TLS_KEY = $TlsKey
$stdout = Join-Path $LogRoot 'license-server.log'
$stderr = Join-Path $LogRoot 'license-server-error.log'
$p = Start-Process -FilePath $Exe -WorkingDirectory $InstallRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
Set-Content -Path $PidFile -Value $p.Id -NoNewline
$ok = $false
for ($i=0; $i -lt 20; $i++) {
    Start-Sleep -Seconds 1
    if (-not (Get-Process -Id $p.Id -ErrorAction SilentlyContinue)) { break }
    $health = & curl.exe --silent --show-error --max-time 2 --cacert $Cert 'https://127.0.0.1:8788/health' 2>$null
    if ($LASTEXITCODE -eq 0 -and $health -match '"status"\s*:\s*"ok"') { $ok=$true; break }
}
if (-not $ok) {
    if (Get-Process -Id $p.Id -ErrorAction SilentlyContinue) { Stop-Process -Id $p.Id -Force }
    Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
    throw "License Server HTTPS health check failed. Review $stderr"
}
Write-Host "DTIT License Server is healthy on HTTPS port 8788 (PID $($p.Id))." -ForegroundColor Green
