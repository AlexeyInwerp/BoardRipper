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
if (-not (Test-Path -LiteralPath $StopScript) -or -not (Test-Path -LiteralPath $StartScript)) { throw 'Central Server start/stop scripts are missing; restore was not started.' }
$archive = (Resolve-Path -LiteralPath $BackupPath).Path
$work = Join-Path $env:TEMP ('DTIT-Central-Restore-' + [guid]::NewGuid().ToString('N'))
$stopped = $false
$serverRunning = $true
$oldMoved = $false
$newMoved = $false
$oldRoot = "$DataRoot.pre-restore.$([DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ'))"
$failedRoot = "$DataRoot.failed-restore.$([DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ'))"
function Test-CentralHealth {
    $health = & curl.exe -k -sS --max-time 5 'https://127.0.0.1:8787/api/health' 2>$null
    return ($LASTEXITCODE -eq 0 -and $health -match '"status"\s*:\s*"ok"')
}
try {
    if ((Get-Item -LiteralPath $archive).Length -gt 20GB) { throw 'Backup archive exceeds the 20 GB safety limit.' }
    # Inspect ZIP metadata before extraction to reject path traversal, duplicate
    # entries, excessive file counts, and oversized expanded payloads.
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [System.IO.Compression.ZipFile]::OpenRead($archive)
    try {
        if ($zip.Entries.Count -gt 500002) { throw 'Backup archive contains too many ZIP entries.' }
        $zipPaths = [System.Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        [long]$zipExpandedBytes = 0
        foreach ($zipEntry in $zip.Entries) {
            $zipName = ([string]$zipEntry.FullName).Replace('\\','/')
            if ([string]::IsNullOrWhiteSpace($zipName) -or $zipName.StartsWith('/') -or $zipName -match '(^|/)\.\.(/|$)' -or $zipName.Contains(':')) { throw 'Backup ZIP contains an unsafe entry path.' }
            if (-not $zipName.StartsWith('Central/',[StringComparison]::OrdinalIgnoreCase)) { throw 'Backup ZIP contains an entry outside the Central data root.' }
            if (-not $zipPaths.Add($zipName)) { throw "Backup ZIP contains a duplicate entry: $zipName" }
            if (-not $zipName.EndsWith('/')) {
                $zipExpandedBytes += [long]$zipEntry.Length
                if ($zipExpandedBytes -gt 100GB) { throw 'Backup ZIP expanded size exceeds the 100 GB safety limit.' }
            }
        }
    } finally { $zip.Dispose() }
    New-Item -ItemType Directory -Force -Path $work | Out-Null
    Expand-Archive -LiteralPath $archive -DestinationPath $work
    $payload = Join-Path $work 'Central'
    $manifestPath = Join-Path $payload 'backup-manifest.json'
    if (-not (Test-Path -LiteralPath $manifestPath)) { throw 'Backup manifest is missing.' }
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
    & $StopScript
    $stopConfirmed = $false
    for ($i=0; $i -lt 15; $i++) {
        Start-Sleep -Seconds 1
        if (-not (Test-CentralHealth)) { $stopConfirmed = $true; break }
    }
    if (-not $stopConfirmed) { throw 'Central Server did not stop cleanly. Restore aborted before changing the existing data.' }
    $stopped = $true
    $serverRunning = $false
    if (Test-Path -LiteralPath $DataRoot) { Move-Item -LiteralPath $DataRoot -Destination $oldRoot; $oldMoved = $true }
    try {
        Move-Item -LiteralPath $payload -Destination $DataRoot
        $newMoved = $true
        & $StartScript
        if (-not (Test-CentralHealth)) { throw 'Central Server did not pass the post-restore HTTPS health check.' }
        $serverRunning = $true
    } catch {
        $restoreFailure = $_.Exception.Message
        try { & $StopScript } catch { }
        $serverRunning = $false
        if ($oldMoved -and (Test-Path -LiteralPath $DataRoot)) {
            if (Test-Path -LiteralPath $failedRoot) { $failedRoot = "$failedRoot.$([guid]::NewGuid().ToString('N'))" }
            Move-Item -LiteralPath $DataRoot -Destination $failedRoot
        }
        if ($oldMoved -and (Test-Path -LiteralPath $oldRoot)) {
            Move-Item -LiteralPath $oldRoot -Destination $DataRoot
            $oldMoved = $false
            try {
                & $StartScript
                if (-not (Test-CentralHealth)) { throw 'Previous Central Server data was restored but its HTTPS health check failed.' }
                $serverRunning = $true
            } catch {
                $rollbackFailure = $_.Exception.Message
                throw "Restore failed: $restoreFailure. Previous data is back at $DataRoot, but rollback server startup/health failed: $rollbackFailure. Failed restore data retained at $failedRoot."
            }
            throw "Restore failed; previous data was restored and health-checked. Failed restore data retained at $failedRoot. Cause: $restoreFailure"
        }
        throw "Restore failed and no previous Central data directory existed to roll back to. Review $DataRoot and server logs. Cause: $restoreFailure"
    }
    Write-Host "Restore succeeded. Previous data retained at: $oldRoot" -ForegroundColor Green
} finally {
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
    if ($stopped -and -not $serverRunning -and (Test-Path -LiteralPath $DataRoot)) {
        try { & $StartScript; if (Test-CentralHealth) { $serverRunning = $true } } catch { Write-Warning ('Central Server restart after restore cleanup failed: ' + $_.Exception.Message) }
    }
}