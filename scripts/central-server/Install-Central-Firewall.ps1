$ErrorActionPreference = 'Stop'
$ruleName = 'DTIT Central LAN TCP 8787'

# Limit access to the directly connected LAN only. Apply on all Windows
# network profiles so a workstation classified as Public does not silently
# block the installer-managed server. RemoteAddress=LocalSubnet prevents
# this rule from opening TCP/8787 to arbitrary Internet hosts.
Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8787 -RemoteAddress LocalSubnet -Profile Any | Out-Null

$rule = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction Stop
if ($rule.Enabled -ne 'True' -or $rule.Direction -ne 'Inbound') {
    throw 'DTIT Central LAN firewall rule was not enabled correctly.'
}
Write-Host 'Firewall configured: TCP 8787 is allowed only from the directly connected local subnet.' -ForegroundColor Green
