param(
    [Parameter(Mandatory=$true)][string]$DestinationPath
)
$ErrorActionPreference = 'Stop'
$DataRoot = Join-Path $env:ProgramData 'DTIT\Central'
$ScriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$StopScript = Join-Path $ScriptRoot 'Stop-DTIT-Central-Server.ps1'
$StartScript = Join-Path $ScriptRoot 'Start-DTIT-Central-Server.ps1'
if (-not (Test-Path $DataRoot)) { throw "Central data root not found: $DataRoot" }
$dest = [IO.Path]::GetFullPath($DestinationPath)
$root = [IO.Path]::GetFullPath($DataRoot).TrimEnd('\') + '\'
if ($dest.StartsWith($root,[StringComparison]::OrdinalIgnoreCase)) { throw 'Backup destination must be outside the live Central data directory.' }
$parent = Split-Path -Parent $dest
if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
$work = Join-Path $env:TEMP ("DTIT-Central-Backup-" + [guid]::NewGuid().ToString('N'))
$stopped = $false
try {
    if (Test-Path $StopScript) { & $StopScript; $stopped = $true }
    New-Item -ItemType Directory -Force -Path $work | Out-Null
    $payload = Join-Path $work 'Central'
    New-Item -ItemType Directory -Force -Path $payload | Out-Null
    Get-ChildItem -LiteralPath $DataRoot -Force | Where-Object { $_.Name -ne 'central-server.pid' } | ForEach-Object {
        Copy-Item -LiteralPath $_.FullName -Destination $payload -Recurse -Force
    }
    $entries = @(Get-ChildItem -LiteralPath $payload -File -Recurse | ForEach-Object {
        [pscustomobject]@{ path=$_.FullName.Substring($payload.Length).TrimStart('\').Replace('\','/'); sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash; length=$_.Length }
    })
    $manifest = [pscustomobject]@{ format='DTIT-CENTRAL-BACKUP'; version=1; created_utc=[DateTime]::UtcNow.ToString('o'); files=$entries }
    $manifest | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $payload 'backup-manifest.json') -Encoding UTF8
    if (Test-Path $dest) { throw "Backup destination already exists: $dest" }
    Compress-Archive -LiteralPath $payload -DestinationPath $dest -CompressionLevel Optimal
    $acl = Get-Acl -LiteralPath $dest
    $acl.SetAccessRuleProtection($true,$false)
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $acl.SetOwner([Security.Principal.NTAccount]$identity)
    $rule = New-Object Security.AccessControl.FileSystemAccessRule($identity,'FullControl','Allow')
    $acl.AddAccessRule($rule)
    $admins = New-Object Security.AccessControl.FileSystemAccessRule('BUILTIN\Administrators','FullControl','Allow')
    $acl.AddAccessRule($admins)
    Set-Acl -LiteralPath $dest -AclObject $acl
    Get-FileHash -LiteralPath $dest -Algorithm SHA256 | Format-List
    Write-Host "Verified backup archive created: $dest" -ForegroundColor Green
}
finally {
    if (Test-Path $work) { Remove-Item -LiteralPath $work -Recurse -Force }
    if ($stopped -and (Test-Path $StartScript)) { & $StartScript }
}
