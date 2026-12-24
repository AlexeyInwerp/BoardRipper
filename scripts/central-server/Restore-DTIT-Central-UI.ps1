$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  $arguments = '-NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"'
  Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -ArgumentList $arguments
  exit 0
}
$open = New-Object System.Windows.Forms.OpenFileDialog
$open.Title = 'Select a verified DTIT Central backup archive'
$open.Filter = 'DTIT Central backup (*.zip)|*.zip'
$open.Multiselect = $false
if ($open.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 0 }
$warning = 'RESTORE WILL REPLACE THE CURRENT CENTRAL DATA DIRECTORY.' + [Environment]::NewLine + [Environment]::NewLine + 'The restore validates the manifest and file hashes, retains the previous data folder, restarts the server and checks HTTPS health. If the new data fails to start, it attempts automatic rollback.' + [Environment]::NewLine + [Environment]::NewLine + 'Continue with this backup?'
$answer = [System.Windows.Forms.MessageBox]::Show($warning,'Confirm DTIT Central Restore','YesNo','Warning')
if ($answer -ne [System.Windows.Forms.DialogResult]::Yes) { exit 0 }
try {
  $script = Join-Path $PSScriptRoot 'Restore-DTIT-Central.ps1'
  $output = @(& $script -BackupPath $open.FileName -ConfirmRestore *>&1 | ForEach-Object { $_.ToString() })
  [System.Windows.Forms.MessageBox]::Show('Restore completed and Central Server health was verified. The previous data folder has been retained for rollback.','DTIT Central Restore Complete','OK','Information') | Out-Null
} catch { [System.Windows.Forms.MessageBox]::Show($_.Exception.Message,'DTIT Central Restore Failed','OK','Error') | Out-Null; exit 1 }