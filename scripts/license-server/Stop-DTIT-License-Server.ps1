$ErrorActionPreference = 'Stop'
$InstallRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$DataRoot = Join-Path $env:ProgramData 'DTIT\License'
$PidFile = Join-Path $DataRoot 'license-server.pid'
if (-not (Test-Path $PidFile)) { Write-Host 'DTIT License Server is not running.'; exit 0 }
$id = 0; [void][int]::TryParse((Get-Content -Raw $PidFile),[ref]$id)
if ($id -gt 0) {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
    $expected = Join-Path $InstallRoot 'license-server.exe'
    if ($proc -and [string]::Equals($proc.ExecutablePath,$expected,[System.StringComparison]::OrdinalIgnoreCase)) {
        Stop-Process -Id $id -Force
        Write-Host "Stopped DTIT License Server (PID $id)." -ForegroundColor Green
    } else { Write-Warning 'PID file did not match installed License Server; no process was stopped.' }
}
Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
