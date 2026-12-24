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
$save = New-Object System.Windows.Forms.SaveFileDialog
$save.Title = 'Create DTIT Central Server backup'
$save.Filter = 'DTIT Central backup (*.zip)|*.zip'
$save.FileName = 'DTIT-Central-Backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.zip'
$save.InitialDirectory = [Environment]::GetFolderPath('MyDocuments')
$save.OverwritePrompt = $true
if ($save.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 0 }
try {
  $script = Join-Path $PSScriptRoot 'Backup-DTIT-Central.ps1'
  $output = @(& $script -DestinationPath $save.FileName *>&1 | ForEach-Object { $_.ToString() })
  $hash = (Get-FileHash -LiteralPath $save.FileName -Algorithm SHA256).Hash
  $message = @('Backup completed and archive round-trip verification passed.','',('File: ' + $save.FileName),'SHA-256:',$hash,'','Keep this backup in a secure location separate from the Server PC. The Central Server was restarted and health-checked.') -join [Environment]::NewLine
  [System.Windows.Forms.MessageBox]::Show($message,'DTIT Central Backup Complete','OK','Information') | Out-Null
} catch { [System.Windows.Forms.MessageBox]::Show($_.Exception.Message,'DTIT Central Backup Failed','OK','Error') | Out-Null; exit 1 }