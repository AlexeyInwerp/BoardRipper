$ErrorActionPreference = 'Stop'
$ruleName = 'DTIT License LAN TCP 8788'
Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8788 -RemoteAddress LocalSubnet -Profile Private -Enabled True | Out-Null
Write-Host 'Restricted private-LAN firewall rule created for TCP 8788.' -ForegroundColor Green
