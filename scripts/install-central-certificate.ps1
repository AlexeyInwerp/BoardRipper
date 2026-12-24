param(
    [Parameter(Mandatory = $true)]
    [string]$CertificatePath,
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[A-Fa-f0-9]{64}$')]
    [string]$ExpectedSha256
)

$ErrorActionPreference = 'Stop'
$resolved = (Resolve-Path -LiteralPath $CertificatePath).Path
$actualHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $resolved).Hash
if ($actualHash -ne $ExpectedSha256.ToUpperInvariant()) {
    throw "Certificate fingerprint mismatch. Expected $($ExpectedSha256.ToUpperInvariant()); received $actualHash. Nothing was trusted."
}
$cert = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($resolved)
if ($cert.HasPrivateKey) {
    throw "Refusing to trust a certificate file that contains a private key. Use the public central-server.crt only."
}
if ($cert.Subject -ne $cert.Issuer) {
    throw "Expected the self-signed DTIT Central LAN server certificate."
}
if ($cert.NotAfter -le (Get-Date) -or $cert.NotBefore -gt (Get-Date)) {
    throw "The certificate is not currently valid."
}
$san = $cert.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.17' }
if (-not $san) { throw "Certificate has no Subject Alternative Name; refusing installation." }

Write-Host ""
Write-Host "DTIT Central LAN certificate trust installation" -ForegroundColor Cyan
Write-Host "Subject:    $($cert.Subject)"
Write-Host "Thumbprint: $($cert.Thumbprint)"
Write-Host "SHA-256:    $actualHash"
Write-Host "Valid to:   $($cert.NotAfter)"
Write-Host ""
Write-Host "This trusts this exact certificate for the CURRENT WINDOWS USER only." -ForegroundColor Yellow
Write-Host "Verify the SHA-256 fingerprint with the server administrator using a separate trusted channel."
$answer = Read-Host "Type TRUST to continue"
if ($answer -cne 'TRUST') {
    Write-Host "No changes made."
    exit 1
}

$existing = Get-ChildItem Cert:\CurrentUser\Root | Where-Object Thumbprint -eq $cert.Thumbprint
if (-not $existing) {
    Import-Certificate -FilePath $resolved -CertStoreLocation Cert:\CurrentUser\Root | Out-Null
}
Write-Host "Certificate trusted for the current Windows user." -ForegroundColor Green
Write-Host "Restart DTIT AI REPAIR Client and connect using the matching server hostname."
