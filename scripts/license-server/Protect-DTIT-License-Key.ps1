param([string]$KeyPath = (Join-Path $env:ProgramData 'DTIT\License\signing-private.key'))
$ErrorActionPreference = 'Stop'
if (-not (Test-Path $KeyPath)) { throw "Signing key not found: $KeyPath" }
$acl = New-Object System.Security.AccessControl.FileSecurity
$acl.SetOwner([System.Security.Principal.NTAccount]'BUILTIN\Administrators')
$acl.SetAccessRuleProtection($true,$false)
$inherit = [System.Security.AccessControl.InheritanceFlags]::None
$prop = [System.Security.AccessControl.PropagationFlags]::None
$allow = [System.Security.AccessControl.AccessControlType]::Allow
foreach ($identity in @('NT AUTHORITY\SYSTEM','BUILTIN\Administrators')) {
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($identity,'FullControl',$inherit,$prop,$allow)
    $acl.AddAccessRule($rule)
}
Set-Acl -LiteralPath $KeyPath -AclObject $acl
Write-Host 'Signing key ACL restricted to SYSTEM and local Administrators.' -ForegroundColor Green
