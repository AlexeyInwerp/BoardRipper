$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Application]::EnableVisualStyles()
$open = New-Object System.Windows.Forms.OpenFileDialog
$open.Title = 'Select the public central-server.crt received from the DTIT Server PC'
$open.Filter = 'Public certificate (*.crt;*.cer;*.pem)|*.crt;*.cer;*.pem|All files (*.*)|*.*'
$open.Multiselect = $false
if ($open.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { exit 0 }
try {
  $path = $open.FileName
  $cert = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($path)
  if ($cert.HasPrivateKey) { throw 'This file contains a private key. Select the public central-server.crt file only.' }
  if ($cert.Subject -ne $cert.Issuer) { throw 'This is not the expected self-signed DTIT Central Server certificate.' }
  $now = Get-Date
  if ($cert.NotAfter -le $now -or $cert.NotBefore -gt $now) { throw 'The certificate is not currently valid.' }
  $sanExtension = $cert.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.17' }
  if (-not $sanExtension) { throw 'The certificate has no Subject Alternative Name. Trust was not changed.' }
  $ekuExtension = $cert.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.37' }
  if (-not $ekuExtension -or $ekuExtension.Format($false) -notmatch 'Server Authentication') { throw 'The certificate is not marked for TLS Server Authentication.' }
  $sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash
  $message = @('Trust this exact self-signed Central Server certificate for the CURRENT WINDOWS USER only?','','Subject: ' + $cert.Subject,'Issuer: ' + $cert.Issuer,'Valid until: ' + $cert.NotAfter.ToLocalTime(),'SAN: ' + $sanExtension.Format($false),'','SHA-256 fingerprint:',$sha256,'','Compare the complete fingerprint with the Main Server PC using a separate trusted channel. Do not approve if any character differs.','') -join [Environment]::NewLine
  $answer = [System.Windows.Forms.MessageBox]::Show($message,'Verify DTIT Central Server Certificate','YesNo','Warning')
  if ($answer -ne [System.Windows.Forms.DialogResult]::Yes) { exit 0 }
  $store = [System.Security.Cryptography.X509Certificates.X509Store]::new('Root','CurrentUser')
  $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
  try { $existing = $store.Certificates | Where-Object { $_.Thumbprint -eq $cert.Thumbprint }; if (-not $existing) { $store.Add($cert) } } finally { $store.Close() }
  [System.Windows.Forms.MessageBox]::Show('The verified Central Server certificate is trusted for this Windows user. Restart DTIT Repair AI and test the Central Server connection.','DTIT Central Certificate Trusted','OK','Information') | Out-Null
} catch { [System.Windows.Forms.MessageBox]::Show($_.Exception.Message,'Certificate Trust Not Changed','OK','Error') | Out-Null; exit 1 }