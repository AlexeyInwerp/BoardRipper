$ErrorActionPreference = 'Stop'
$InstallRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$DataRoot = Join-Path $env:ProgramData 'DTIT\Central'
$PidFile = Join-Path $DataRoot 'central-server.pid'
if (-not (Test-Path $PidFile)) { Write-Host 'DTIT Central Server is not running.'; exit 0 }
$serverPid = 0
[void][int]::TryParse((Get-Content -Raw $PidFile),[ref]$serverPid)
if ($serverPid -gt 0) {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$serverPid" -ErrorAction SilentlyContinue
    $expected = (Join-Path $InstallRoot 'server.exe')
    if ($proc -and [string]::Equals($proc.ExecutablePath,$expected,[System.StringComparison]::OrdinalIgnoreCase)) {
        Stop-Process -Id $serverPid -Force
        Write-Host "Stopped DTIT Central Server (PID $serverPid)." -ForegroundColor Green
    } else {
        Write-Warning 'PID file did not identify the installed DTIT server process; no process was stopped.'
    }
}
Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
