$ErrorActionPreference = 'Stop'
$ruleName = 'DTIT Central LAN TCP 8787'
Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8787 -RemoteAddress LocalSubnet -Profile Private | Out-Null
Write-Host 'Firewall rule installed: TCP 8787 from the local subnet on Private networks.' -ForegroundColor Green
