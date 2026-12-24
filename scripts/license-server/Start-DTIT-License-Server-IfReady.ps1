$ErrorActionPreference = 'Stop'
$DataRoot = Join-Path $env:ProgramData 'DTIT\License'
$Cert = Join-Path $DataRoot 'license-server.crt'
$TlsKey = Join-Path $DataRoot 'license-server-tls.key'
$SigningKey = Join-Path $DataRoot 'signing-private.key'
if (-not (Test-Path -LiteralPath $Cert) -or -not (Test-Path -LiteralPath $TlsKey) -or -not (Test-Path -LiteralPath $SigningKey)) {
  Write-Host 'License Server is not initialized yet. Use Start Menu > Initialize DTIT License Server.'
  exit 0
}
$script = Join-Path $PSScriptRoot 'Start-DTIT-License-Server.ps1'
if (-not (Test-Path -LiteralPath $script)) { throw 'License Server start script is missing.' }
& $script