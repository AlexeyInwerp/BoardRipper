param([string]$ServerIPv4 = '')
$ErrorActionPreference = 'Stop'
$InstallRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$DataRoot = Join-Path $env:ProgramData 'DTIT\License'
$Keygen = Join-Path $InstallRoot 'license-keygen.exe'
$CertGen = Join-Path $InstallRoot 'license-certgen.exe'
$PrivateKey = Join-Path $DataRoot 'signing-private.key'
$PublicKey = Join-Path $DataRoot 'signing-public.der.b64'
$Cert = Join-Path $DataRoot 'license-server.crt'
$TlsKey = Join-Path $DataRoot 'license-server-tls.key'
New-Item -ItemType Directory -Force -Path $DataRoot | Out-Null
if (-not (Test-Path $Keygen) -or -not (Test-Path $CertGen)) { throw 'License provisioning utilities are missing. Reinstall the current DTIT Central Server package.' }
if ([string]::IsNullOrWhiteSpace($ServerIPv4)) { $ServerIPv4 = Read-Host 'Enter the stable Main Server LAN IPv4 address (example: 192.168.1.105)' }
$parsed = $null
if (-not [System.Net.IPAddress]::TryParse($ServerIPv4,[ref]$parsed) -or $parsed.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork -or $parsed.ToString().StartsWith('127.') -or $parsed.ToString().StartsWith('169.254.')) {
    throw 'A valid stable private LAN IPv4 address is required.'
}
if (-not (Test-Path $PrivateKey) -and -not (Test-Path $PublicKey)) {
    & $Keygen -private $PrivateKey -public $PublicKey
    if ($LASTEXITCODE -ne 0) { throw 'Ed25519 key generation failed.' }
} elseif (-not (Test-Path $PrivateKey) -or -not (Test-Path $PublicKey)) {
    throw 'Only one Ed25519 key file exists. Stop and investigate; do not overwrite key material.'
}
if (-not (Test-Path $Cert) -and -not (Test-Path $TlsKey)) {
    & $CertGen -ip $parsed.ToString() -cert $Cert -key $TlsKey
    if ($LASTEXITCODE -ne 0) { throw 'TLS certificate generation failed.' }
} elseif (-not (Test-Path $Cert) -or -not (Test-Path $TlsKey)) {
    throw 'Only one TLS file exists. Stop and investigate; do not overwrite TLS material.'
}
$protect = Join-Path $MyInvocation.MyCommand.Path '..\Protect-DTIT-License-Key.ps1'
$protect = [System.IO.Path]::GetFullPath($protect)
& $protect -KeyPath $PrivateKey
if ($LASTEXITCODE -ne 0) { throw 'Could not protect signing private key.' }
& $protect -KeyPath $TlsKey
if ($LASTEXITCODE -ne 0) { throw 'Could not protect TLS private key.' }
$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $Cert).Hash
Write-Host ''
Write-Host 'DTIT License Server cryptographic material is provisioned.' -ForegroundColor Green
Write-Host "LAN address: https://$($parsed.ToString()):8788"
Write-Host "Public signing key (send only to build administrator): $PublicKey"
Write-Host "Public TLS certificate: $Cert"
Write-Host "TLS certificate SHA-256: $hash"
Write-Host 'Never copy signing-private.key or license-server-tls.key to any client.'
