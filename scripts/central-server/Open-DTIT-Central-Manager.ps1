$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()
$uri = 'https://localhost:8787'
$tokenPath = Join-Path $env:ProgramData 'DTIT\Central\central-bootstrap.token'
try { Start-Process -FilePath $uri } catch { [System.Windows.Forms.MessageBox]::Show('Could not open the Central Server Manager. Confirm that the Central Server is running and its certificate is trusted.','DTIT Central Server Manager','OK','Error') | Out-Null; exit 1 }
if (Test-Path -LiteralPath $tokenPath) {
  $token = (Get-Content -LiteralPath $tokenPath -Raw).Trim()
  if ($token) {
    $form = New-Object System.Windows.Forms.Form
    $form.Text = 'DTIT Central Server — First-time Setup'
    $form.StartPosition = 'CenterScreen'
    $form.Size = New-Object System.Drawing.Size(620,210)
    $form.FormBorderStyle = 'FixedDialog'
    $form.MaximizeBox = $false
    $label = New-Object System.Windows.Forms.Label
    $label.Text = 'One-time bootstrap token. Use this only in the first-run setup on the trusted Server PC.'
    $label.Location = New-Object System.Drawing.Point(16,16)
    $label.Size = New-Object System.Drawing.Size(570,34)
    $box = New-Object System.Windows.Forms.TextBox
    $box.Text = $token
    $box.ReadOnly = $true
    $box.Location = New-Object System.Drawing.Point(16,56)
    $box.Size = New-Object System.Drawing.Size(570,25)
    $copy = New-Object System.Windows.Forms.Button
    $copy.Text = 'Copy setup token'
    $copy.Location = New-Object System.Drawing.Point(16,100)
    $copy.Size = New-Object System.Drawing.Size(140,32)
    $copy.Add_Click({ [System.Windows.Forms.Clipboard]::SetText($box.Text); [System.Windows.Forms.MessageBox]::Show('Setup token copied. Paste it into the first-run Super Admin setup page.','DTIT Central Server','OK','Information') | Out-Null })
    $close = New-Object System.Windows.Forms.Button
    $close.Text = 'Close'
    $close.Location = New-Object System.Drawing.Point(486,100)
    $close.Size = New-Object System.Drawing.Size(100,32)
    $close.Add_Click({ $form.Close() })
    $form.Controls.AddRange(@($label,$box,$copy,$close))
    [void]$form.ShowDialog()
  }
}