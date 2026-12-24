$ErrorActionPreference = 'Stop'
$InstallRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$DataRoot = Join-Path $env:ProgramData 'DTIT\Central'
$PidFile = Join-Path $DataRoot 'central-server.pid'
$expected = Join-Path $InstallRoot 'server.exe'
$serverPid = 0
if (Test-Path -LiteralPath $PidFile) { [void][int]::TryParse((Get-Content -Raw $PidFile),[ref]$serverPid) }
$proc = $null
if ($serverPid -gt 0) { $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$serverPid" -ErrorAction SilentlyContinue }
if (-not $proc) {
    # Recover safely if the PID file is stale/missing by matching the exact installed executable path.
    $foundProcesses = @(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { [string]::Equals($_.ExecutablePath,$expected,[System.StringComparison]::OrdinalIgnoreCase) })
    if ($foundProcesses.Count -eq 0) { Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue; Write-Host 'DTIT Central Server is not running.'; exit 0 }
    if ($foundProcesses.Count -gt 1) { throw 'Multiple DTIT Central Server processes were found. Stop them manually before continuing.' }
    $proc = $foundProcesses[0]
    $serverPid = [int]$proc.ProcessId
}
if (-not [string]::Equals($proc.ExecutablePath,$expected,[System.StringComparison]::OrdinalIgnoreCase)) { throw "PID file points to a different process (PID $serverPid). No process was stopped and the PID file was preserved." }
Stop-Process -Id $serverPid -Force
Wait-Process -Id $serverPid -Timeout 15 -ErrorAction SilentlyContinue
if (Get-Process -Id $serverPid -ErrorAction SilentlyContinue) { throw "DTIT Central Server process $serverPid did not stop within 15 seconds." }
Remove-Item -LiteralPath $PidFile -Force -ErrorAction SilentlyContinue
Write-Host "Stopped DTIT Central Server (PID $serverPid)." -ForegroundColor Green