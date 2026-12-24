param(
    [Parameter(Mandatory=$true)][string]$DestinationPath
)
$ErrorActionPreference = 'Stop'
$DataRoot = Join-Path $env:ProgramData 'DTIT\Central'
$ScriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$StopScript = Join-Path $ScriptRoot 'Stop-DTIT-Central-Server.ps1'
$StartScript = Join-Path $ScriptRoot 'Start-DTIT-Central-Server.ps1'
if (-not (Test-Path -LiteralPath $DataRoot)) { throw "Central data root not found: $DataRoot" }
if (-not (Test-Path -LiteralPath $StopScript) -or -not (Test-Path -LiteralPath $StartScript)) { throw 'Central Server start/stop scripts are missing; backup was not started.' }
$dest = [IO.Path]::GetFullPath($DestinationPath)
$root = [IO.Path]::GetFullPath($DataRoot).TrimEnd('\') + '\'
if ($dest.StartsWith($root,[StringComparison]::OrdinalIgnoreCase)) { throw 'Backup destination must be outside the live Central data directory.' }
if (Test-Path -LiteralPath $dest) { throw "Backup destination already exists: $dest" }
$parent = Split-Path -Parent $dest
if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
$work = Join-Path $env:TEMP ('DTIT-Central-Backup-' + [guid]::NewGuid().ToString('N'))
$verifyRoot = Join-Path $env:TEMP ('DTIT-Central-Backup-Verify-' + [guid]::NewGuid().ToString('N'))
$wasRunning = $false
$stopped = $false
function Test-CentralHealth {
    $health = & curl.exe -k -sS --max-time 5 'https://127.0.0.1:8787/api/health' 2>$null
    return ($LASTEXITCODE -eq 0 -and $health -match '"status"\s*:\s*"ok"')
}
try {
    $wasRunning = Test-CentralHealth
    if ($wasRunning) {
        & $StopScript
        $stoppedConfirmed = $false
        for ($i=0; $i -lt 15; $i++) {
            Start-Sleep -Seconds 1
            if (-not (Test-CentralHealth)) { $stoppedConfirmed = $true; break }
        }
        if (-not $stoppedConfirmed) { throw 'Central Server did not stop cleanly. Backup aborted to avoid copying live SQLite data.' }
        $stopped = $true
    }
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
    $manifestPath = Join-Path $payload 'backup-manifest.json'
    $manifest | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $manifestPath -Encoding UTF8
    Compress-Archive -LiteralPath $payload -DestinationPath $dest -CompressionLevel Optimal
    New-Item -ItemType Directory -Force -Path $verifyRoot | Out-Null
    Expand-Archive -LiteralPath $dest -DestinationPath $verifyRoot
    $verifiedPayload = Join-Path $verifyRoot 'Central'
    $verifiedManifestPath = Join-Path $verifiedPayload 'backup-manifest.json'
    if (-not (Test-Path -LiteralPath $verifiedManifestPath)) { throw 'Backup round-trip verification failed: manifest missing from archive.' }
    $verifiedManifest = Get-Content -LiteralPath $verifiedManifestPath -Raw | ConvertFrom-Json
    if ($verifiedManifest.format -ne 'DTIT-CENTRAL-BACKUP' -or $verifiedManifest.version -ne 1) { throw 'Backup round-trip verification failed: unsupported manifest.' }
    foreach ($entry in $verifiedManifest.files) {
        $file = Join-Path $verifiedPayload ([string]$entry.path).Replace('/','\')
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Backup round-trip verification failed: missing $($entry.path)" }
        $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
        $length = (Get-Item -LiteralPath $file).Length
        if ($hash -ne $entry.sha256 -or $length -ne [long]$entry.length) { throw "Backup round-trip verification failed: hash/length mismatch for $($entry.path)" }
    }
    $actual = @(Get-ChildItem -LiteralPath $verifiedPayload -File -Recurse | Where-Object { $_.FullName -ne $verifiedManifestPath })
    if ($actual.Count -ne @($verifiedManifest.files).Count) { throw 'Backup round-trip verification failed: unexpected or missing files.' }
    $acl = Get-Acl -LiteralPath $dest
    $acl.SetAccessRuleProtection($true,$false)
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $acl.SetOwner([Security.Principal.NTAccount]$identity)
    $rule = New-Object Security.AccessControl.FileSystemAccessRule($identity,'FullControl','Allow')
    $acl.AddAccessRule($rule)
    $admins = New-Object Security.AccessControl.FileSystemAccessRule('BUILTIN\Administrators','FullControl','Allow')
    $acl.AddAccessRule($admins)
    Set-Acl -LiteralPath $dest -AclObject $acl
    $hash = Get-FileHash -LiteralPath $dest -Algorithm SHA256
    Write-Host "Verified backup archive created: $dest" -ForegroundColor Green
    Write-Host "Archive SHA-256: $($hash.Hash)"
    Write-Host "Manifest entries verified: $(@($verifiedManifest.files).Count)"
} finally {
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
    if (Test-Path -LiteralPath $verifyRoot) { Remove-Item -LiteralPath $verifyRoot -Recurse -Force }
    if ($stopped -and $wasRunning) {
        & $StartScript
        if (-not (Test-CentralHealth)) { throw 'Backup archive may be valid, but Central Server failed its post-backup restart/health check. Review server logs.' }
    }
}