$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$certPath = Join-Path $env:ProgramData 'DTIT\License\license-server.crt'
if (-not (Test-Path -LiteralPath $certPath)) { [System.Windows.Forms.MessageBox]::Show('The public License Server certificate was not found. Run License Server initialization first.','DTIT License Certificate Export','OK','Error') | Out-Null; exit 1 }
$cert = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($certPath)
$sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $certPath).Hash
$save = New-Object System.Windows.Forms.SaveFileDialog
$save.Title = 'Export public DTIT License Server certificate'
$save.Filter = 'Public certificate (*.crt)|*.crt'
$save.FileName = 'license-server.crt'
$save.InitialDirectory = [Environment]::GetFolderPath('Desktop')
$save.OverwritePrompt = $true
if ($save.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 0 }
Copy-Item -LiteralPath $certPath -Destination $save.FileName -Force
$message = @('Public certificate exported successfully.','',('Subject: ' + $cert.Subject),('Valid until: ' + $cert.NotAfter.ToLocalTime()),'','SHA-256 fingerprint:',$sha256,'','Copy ONLY this .crt file to approved client PCs. Never copy license-server-tls.key or signing-private.key.','Compare this fingerprint with each client before approving certificate trust.') -join [Environment]::NewLine
[System.Windows.Forms.MessageBox]::Show($message,'DTIT License Certificate Export','OK','Information') | Out-Null