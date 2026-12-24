param(
    [Parameter(Mandatory = $true)]
    [string]$DestinationPath
)
$ErrorActionPreference = 'Stop'
$source = Join-Path $env:ProgramData 'DTIT\Central\central-server.crt'
if (-not (Test-Path -LiteralPath $source)) { throw "Central public certificate not found: $source. Start the Central Server once first." }
$cert = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($source)
if ($cert.HasPrivateKey -or $cert.Subject -ne $cert.Issuer -or $cert.NotAfter -le (Get-Date)) {
    throw 'Central certificate is invalid, expired, or unexpectedly contains a private key.'
}
$parent = Split-Path -Parent $DestinationPath
if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
Copy-Item -LiteralPath $source -Destination $DestinationPath -Force
$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $DestinationPath).Hash
Write-Host 'Public DTIT Central certificate exported.' -ForegroundColor Green
Write-Host "File: $DestinationPath"
Write-Host "SHA-256: $hash"
Write-Host 'Share only this public .crt file. Never share central-server.key.'
Write-Host 'Verify this fingerprint with each client administrator using a separate trusted channel.'
