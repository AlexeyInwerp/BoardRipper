$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$certPath = Join-Path $env:ProgramData 'DTIT\Central\central-server.crt'
if (-not (Test-Path -LiteralPath $certPath)) { [System.Windows.Forms.MessageBox]::Show('The Central Server public certificate was not found. Start the Central Server once first.','DTIT Certificate Export','OK','Error') | Out-Null; exit 1 }
$cert = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($certPath)
if ($cert.HasPrivateKey -or $cert.Subject -ne $cert.Issuer -or $cert.NotAfter -le (Get-Date)) { [System.Windows.Forms.MessageBox]::Show('The certificate is invalid, expired, or contains a private key. Nothing was exported.','DTIT Certificate Export','OK','Error') | Out-Null; exit 1 }
$sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $certPath).Hash
$save = New-Object System.Windows.Forms.SaveFileDialog
$save.Title = 'Export public DTIT Central Server certificate'
$save.Filter = 'Public certificate (*.crt)|*.crt'
$save.FileName = 'central-server.crt'
$save.InitialDirectory = [Environment]::GetFolderPath('Desktop')
$save.OverwritePrompt = $true
if ($save.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 0 }
Copy-Item -LiteralPath $certPath -Destination $save.FileName -Force
$message = @('Public Central Server certificate exported successfully.','',('Subject: ' + $cert.Subject),('Valid until: ' + $cert.NotAfter.ToLocalTime()),'','SHA-256 fingerprint:',$sha256,'','Copy ONLY this .crt file to approved client PCs. Never copy central-server.key.','Compare this fingerprint with each client before approving certificate trust.') -join [Environment]::NewLine
[System.Windows.Forms.MessageBox]::Show($message,'DTIT Central Certificate Export','OK','Information') | Out-Null