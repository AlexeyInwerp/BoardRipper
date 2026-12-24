$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  $arguments = '-NoProfile -STA -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"'
  Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -ArgumentList $arguments
  exit 0
}
$form = New-Object System.Windows.Forms.Form
$form.Text = 'DTIT License Server Setup'
$form.StartPosition = 'CenterScreen'
$form.Size = New-Object System.Drawing.Size(720,500)
$form.MinimumSize = New-Object System.Drawing.Size(600,400)
$title = New-Object System.Windows.Forms.Label
$title.Text = 'Initialize DTIT License Server'
$title.Font = New-Object System.Drawing.Font('Segoe UI',16,[System.Drawing.FontStyle]::Bold)
$title.Location = New-Object System.Drawing.Point(18,16)
$title.Size = New-Object System.Drawing.Size(650,34)
$hint = New-Object System.Windows.Forms.Label
$hint.Text = 'Creates missing signing and TLS material only. Existing license keys and certificates are never overwritten.'
$hint.Location = New-Object System.Drawing.Point(20,58)
$hint.Size = New-Object System.Drawing.Size(660,38)
$hint.ForeColor = [System.Drawing.Color]::DimGray
$run = New-Object System.Windows.Forms.Button
$run.Text = 'Initialize / Verify Setup'
$run.Location = New-Object System.Drawing.Point(20,105)
$run.Size = New-Object System.Drawing.Size(190,36)
$log = New-Object System.Windows.Forms.TextBox
$log.Multiline = $true
$log.ReadOnly = $true
$log.ScrollBars = 'Vertical'
$log.WordWrap = $false
$log.Font = New-Object System.Drawing.Font('Consolas',9)
$log.Location = New-Object System.Drawing.Point(20,153)
$log.Size = New-Object System.Drawing.Size(660,260)
$close = New-Object System.Windows.Forms.Button
$close.Text = 'Close'
$close.Location = New-Object System.Drawing.Point(580,420)
$close.Size = New-Object System.Drawing.Size(100,30)
$close.Add_Click({ $form.Close() })
$run.Add_Click({
  $run.Enabled = $false
  $log.Clear()
  $log.AppendText('Running secure provisioning. Do not close this window...' + [Environment]::NewLine)
  $form.Refresh()
  try {
    $target = Join-Path $PSScriptRoot 'Initialize-DTIT-License-Server.ps1'
    $output = @(& $target *>&1 | ForEach-Object { $_.ToString() })
    $start = Join-Path $PSScriptRoot 'Start-DTIT-License-Server.ps1'
    $startOutput = @(& $start *>&1 | ForEach-Object { $_.ToString() })
    # The certificate was generated locally by this wizard; trust that exact
    # public certificate for the current Windows user on the Server PC.
    $certPath = Join-Path $env:ProgramData 'DTIT\License\license-server.crt'
    $cert = [System.Security.Cryptography.X509Certificates.X509Certificate2]::new($certPath)
    if ($cert.HasPrivateKey -or $cert.Subject -ne $cert.Issuer -or $cert.NotAfter -le (Get-Date)) { throw 'Generated License Server certificate failed local trust validation.' }
    $san = $cert.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.17' }
    if (-not $san -or $san.Format($false) -notmatch [regex]::Escape($env:COMPUTERNAME)) { throw 'Generated License Server certificate SAN does not include this Server PC hostname.' }
    $store = [System.Security.Cryptography.X509Certificates.X509Store]::new('Root','CurrentUser')
    $store.Open([System.Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
    try { $existing = $store.Certificates | Where-Object { $_.Thumbprint -eq $cert.Thumbprint }; if (-not $existing) { $store.Add($cert) } } finally { $store.Close() }
    $output += ''
    $output += '--- License Server startup ---'
    $output += $startOutput
    $output += 'Local certificate trust: installed for this Windows user.'
    $log.Lines = $output
    $log.AppendText([Environment]::NewLine + 'License Server initialization and startup completed. Record the public certificate fingerprint shown above.' )
  } catch {
    $log.AppendText([Environment]::NewLine + 'SETUP FAILED: ' + $_.Exception.Message)
    [System.Windows.Forms.MessageBox]::Show($_.Exception.Message,'DTIT License Server Setup Failed','OK','Error') | Out-Null
  } finally { $run.Enabled = $true }
})
$form.Controls.AddRange(@($title,$hint,$run,$log,$close))
[void]$form.ShowDialog()