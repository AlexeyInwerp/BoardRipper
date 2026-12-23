param(
    [Parameter(Mandatory = $true)]
    [string]$CertificatePath
)

$ErrorActionPreference = 'Stop'
$resolved = (Resolve-Path -LiteralPath $CertificatePath).Path
$cert = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($resolved)

if (-not $cert.HasPrivateKey -and $cert.Subject -ne $cert.Issuer) {
    throw "The supplied certificate is not self-signed. Verify the file came from your DTIT Central Server administrator."
}
if ($cert.Subject -ne $cert.Issuer) {
    throw "Expected the self-signed DTIT Central LAN server certificate."
}
if ($cert.NotAfter -le (Get-Date)) {
    throw "The certificate has expired."
}

Write-Host ""
Write-Host "DTIT Central LAN certificate trust installation" -ForegroundColor Cyan
Write-Host "Subject:    $($cert.Subject)"
Write-Host "Thumbprint: $($cert.Thumbprint)"
Write-Host "Valid to:   $($cert.NotAfter)"
Write-Host ""
Write-Host "This trusts this certificate for the CURRENT WINDOWS USER only." -ForegroundColor Yellow
Write-Host "Only continue if you received this certificate directly from your server administrator."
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
Write-Host "Restart DTIT AI REPAIR Client and connect using the server IP or hostname listed in the certificate."
