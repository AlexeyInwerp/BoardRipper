param([string]$CertificatePath = '')
$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($CertificatePath)) { $CertificatePath = Read-Host 'Path to the public license-server.crt copied from the trusted Main Server PC' }
if (-not (Test-Path -LiteralPath $CertificatePath)) { throw "Certificate not found: $CertificatePath" }
$cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($CertificatePath)
$fingerprint = (Get-FileHash -Algorithm SHA256 -LiteralPath $CertificatePath).Hash
Write-Host "Subject: $($cert.Subject)"
Write-Host "Valid until: $($cert.NotAfter.ToUniversalTime().ToString('u'))"
Write-Host "SHA-256: $fingerprint"
Write-Host 'Compare this fingerprint with the value shown on the Main Server PC before trusting.'
$answer = Read-Host 'Type TRUST only if the fingerprint matches exactly'
if ($answer -cne 'TRUST') { throw 'Certificate trust cancelled.' }
$store = New-Object System.Security.Cryptography.X509Certificates.X509Store('Root','CurrentUser')
$store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
try {
    $existing = $store.Certificates | Where-Object { $_.Thumbprint -eq $cert.Thumbprint }
    if (-not $existing) { $store.Add($cert) }
} finally { $store.Close() }
Write-Host 'License Server certificate trusted for this Windows user.' -ForegroundColor Green
