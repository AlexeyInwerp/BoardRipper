$ErrorActionPreference = 'Stop'
$ServerName = $env:COMPUTERNAME
$DataRoot = Join-Path $env:ProgramData 'DTIT\Central'
$Certificate = Join-Path $DataRoot 'central-server.crt'

Write-Host ''
Write-Host 'DTIT CENTRAL SERVER - NETWORK STATUS' -ForegroundColor Cyan
Write-Host "Computer name: $ServerName"
Write-Host "Recommended Client URL: https://$($ServerName):8787"
Write-Host "Recommended License URL: https://$($ServerName):8788"
Write-Host ''
Write-Host 'Active LAN IPv4 addresses (may change when DHCP renews):' -ForegroundColor Yellow
$addresses = @(Get-NetIPAddress -AddressFamily IPv4 -AddressState Preferred -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
    Sort-Object InterfaceIndex |
    Select-Object InterfaceAlias,IPAddress,PrefixLength)
if ($addresses.Count -eq 0) { Write-Warning 'No active LAN IPv4 address was detected.' }
else { $addresses | Format-Table -AutoSize }
Write-Host 'Hostname resolution on this PC:' -ForegroundColor Yellow
try { [System.Net.Dns]::GetHostAddresses($ServerName) | ForEach-Object { Write-Host "  $($_.IPAddressToString)" } }
catch { Write-Warning "Hostname lookup failed: $($_.Exception.Message)" }
Write-Host ''
foreach ($port in @(8787,8788)) {
    $listener = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue
    if ($listener) { Write-Host "TCP $port : LISTENING" -ForegroundColor Green }
    else { Write-Host "TCP $port : NOT LISTENING" -ForegroundColor Red }
}
if (Test-Path $Certificate) {
    $fingerprint = (Get-FileHash -Algorithm SHA256 -LiteralPath $Certificate).Hash
    Write-Host ''
    Write-Host "Central public certificate SHA-256: $fingerprint"
    Write-Host "Public certificate: $Certificate"
} else { Write-Warning "Central TLS certificate not found: $Certificate" }
Write-Host ''
Write-Host 'Important: Clients should use the hostname URL above, not a DHCP address.'
Write-Host 'If the hostname does not resolve on client PCs, fix LAN name resolution or use a trusted DNS name.'
Write-Host 'The server listens on all interfaces; a DHCP address change does not require changing BIND_HOST.'
