param(
    [Parameter(Mandatory=$true)][string]$BackupPath,
    [switch]$ConfirmRestore
)
$ErrorActionPreference = 'Stop'
if (-not $ConfirmRestore) { throw 'Restore is destructive. Re-run with -ConfirmRestore after verifying the backup and target server.' }
$DataRoot = Join-Path $env:ProgramData 'DTIT\Central'
$ScriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$StopScript = Join-Path $ScriptRoot 'Stop-DTIT-Central-Server.ps1'
$StartScript = Join-Path $ScriptRoot 'Start-DTIT-Central-Server.ps1'
$archive = (Resolve-Path -LiteralPath $BackupPath).Path
$work = Join-Path $env:TEMP ("DTIT-Central-Restore-" + [guid]::NewGuid().ToString('N'))
$stopped = $false
$oldRoot = "$DataRoot.pre-restore.$([DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ'))"
try {
    New-Item -ItemType Directory -Force -Path $work | Out-Null
    Expand-Archive -LiteralPath $archive -DestinationPath $work
    $payload = Join-Path $work 'Central'
    $manifestPath = Join-Path $payload 'backup-manifest.json'
    if (-not (Test-Path $manifestPath)) { throw 'Backup manifest is missing.' }
    if ((Get-Item -LiteralPath $archive).Length -gt 20GB) { throw 'Backup archive exceeds the 20 GB safety limit.' }
    $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if ($manifest.format -ne 'DTIT-CENTRAL-BACKUP' -or $manifest.version -ne 1) { throw 'Unsupported backup format.' }
    if (@($manifest.files).Count -gt 500000) { throw 'Backup contains too many file entries.' }
    [long]$totalBytes = 0
    $expectedPaths = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($entry in $manifest.files) {
        $relative = [string]$entry.path
        if ([IO.Path]::IsPathRooted($relative) -or $relative -match '(^|/)\.\.(/|$)' -or $relative.Contains(':') -or $relative.Contains('\')) { throw 'Backup contains an unsafe relative path.' }
        if (-not $expectedPaths.Add($relative)) { throw "Backup contains a duplicate path: $relative" }
        $file = Join-Path $payload ($relative.Replace('/','\'))
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Backup file missing: $relative" }
        $actual = Get-FileHash -LiteralPath $file -Algorithm SHA256
        $length = (Get-Item -LiteralPath $file).Length
        if ($actual.Hash -ne $entry.sha256 -or $length -ne [long]$entry.length) { throw "Backup integrity check failed: $relative" }
        $totalBytes += $length
        if ($totalBytes -gt 100GB) { throw 'Expanded backup exceeds the 100 GB safety limit.' }
    }
    $actualFiles = @(Get-ChildItem -LiteralPath $payload -File -Recurse | Where-Object { $_.FullName -ne $manifestPath })
    if ($actualFiles.Count -ne $expectedPaths.Count) { throw 'Backup contains missing or unmanifested files.' }
    if (Test-Path $StopScript) { & $StopScript; $stopped = $true }
    if (Test-Path $DataRoot) { Move-Item -LiteralPath $DataRoot -Destination $oldRoot }
    try {
        Move-Item -LiteralPath $payload -Destination $DataRoot
    } catch {
        if (Test-Path $DataRoot) { Remove-Item -LiteralPath $DataRoot -Recurse -Force }
        if (Test-Path $oldRoot) { Move-Item -LiteralPath $oldRoot -Destination $DataRoot }
        throw
    }
    Write-Host "Restore completed. Previous data retained at: $oldRoot" -ForegroundColor Green
}
finally {
    if (Test-Path $work) { Remove-Item -LiteralPath $work -Recurse -Force }
    if ($stopped -and (Test-Path $StartScript)) { & $StartScript }
}
