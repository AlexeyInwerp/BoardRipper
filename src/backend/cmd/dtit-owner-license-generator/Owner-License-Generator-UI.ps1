# DTIT Owner License Generator — Windows GUI
# Requires DTIT-Owner-License-Generator.exe in the same folder.
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$base = [AppDomain]::CurrentDomain.BaseDirectory
$generator = Join-Path $base "DTIT-Owner-License-Generator.exe"
$form = New-Object System.Windows.Forms.Form
$form.Text = "DTIT Repair AI — Owner License Generator"
$form.Size = New-Object System.Drawing.Size(760, 820)
$form.MinimumSize = New-Object System.Drawing.Size(760, 820)
$form.StartPosition = "CenterScreen"
$form.Font = New-Object System.Drawing.Font("Segoe UI", 9)
$form.BackColor = [System.Drawing.Color]::FromArgb(245,247,250)

function Add-Label($text,$x,$y,$w=150) {
  $l = New-Object System.Windows.Forms.Label
  $l.Text = $text
  $l.Location = New-Object System.Drawing.Point($x,$y)
  $l.Size = New-Object System.Drawing.Size($w,24)
  $form.Controls.Add($l)
  return $l
}
function Add-TextBox($x,$y,$w=400) {
  $t = New-Object System.Windows.Forms.TextBox
  $t.Location = New-Object System.Drawing.Point($x,$y)
  $t.Size = New-Object System.Drawing.Size($w,25)
  $form.Controls.Add($t)
  return $t
}
function Add-Button($text,$x,$y,$w=110) {
  $b = New-Object System.Windows.Forms.Button
  $b.Text = $text
  $b.Location = New-Object System.Drawing.Point($x,$y)
  $b.Size = New-Object System.Drawing.Size($w,30)
  $form.Controls.Add($b)
  return $b
}

$title = New-Object System.Windows.Forms.Label
$title.Text = "DTIT OWNER LICENSE GENERATOR"
$title.Font = New-Object System.Drawing.Font("Segoe UI",15,[System.Drawing.FontStyle]::Bold)
$title.ForeColor = [System.Drawing.Color]::FromArgb(25,55,95)
$title.Location = New-Object System.Drawing.Point(24,18)
$title.Size = New-Object System.Drawing.Size(650,34)
$form.Controls.Add($title)
$sub = New-Object System.Windows.Forms.Label
$sub.Text = "Issue online activation keys or device-bound offline signed licenses."
$sub.Location = New-Object System.Drawing.Point(26,55)
$sub.Size = New-Object System.Drawing.Size(690,24)
$form.Controls.Add($sub)

Add-Label "License database" 26 100 130 | Out-Null
$db = Add-TextBox 160 96 440
$db.Text = Join-Path $base "data\dtit-licenses.db"
$browse = Add-Button "Browse…" 610 94 100
$browse.Add_Click({
  $d = New-Object System.Windows.Forms.OpenFileDialog
  $d.Filter = "SQLite database (*.db;*.sqlite)|*.db;*.sqlite|All files (*.*)|*.*"
  $d.CheckFileExists = $true
  if ($d.ShowDialog() -eq "OK") { $db.Text = $d.FileName }
})

Add-Label "Installation fingerprint" 26 135 220 | Out-Null
$fingerprint = Add-TextBox 250 131 460
Add-Label "Paste the exact 64-character Device ID from the customer app." 250 157 470 | Out-Null

Add-Label "License plan" 26 190 130 | Out-Null
$plan = New-Object System.Windows.Forms.ComboBox
$plan.Location = New-Object System.Drawing.Point(160,186)
$plan.Size = New-Object System.Drawing.Size(190,26)
$plan.DropDownStyle = "DropDownList"
[void]$plan.Items.AddRange(@("standard","professional","enterprise"))
$plan.SelectedItem = "professional"
$form.Controls.Add($plan)
Add-Label "Validity (days)" 380 190 100 | Out-Null
$days = New-Object System.Windows.Forms.NumericUpDown
$days.Location = New-Object System.Drawing.Point(485,186)
$days.Size = New-Object System.Drawing.Size(90,25)
$days.Minimum = 0
$days.Maximum = 36500
$days.Value = 365
$form.Controls.Add($days)
Add-Label "0 = lifetime" 585 190 110 | Out-Null

Add-Label "Device limit (online)" 26 235 130 | Out-Null
$devices = New-Object System.Windows.Forms.NumericUpDown
$devices.Location = New-Object System.Drawing.Point(160,231)
$devices.Size = New-Object System.Drawing.Size(90,25)
$devices.Minimum = 1
$devices.Maximum = 1000
$devices.Value = 1
$form.Controls.Add($devices)
Add-Label "Key count (online)" 380 235 100 | Out-Null
$count = New-Object System.Windows.Forms.NumericUpDown
$count.Location = New-Object System.Drawing.Point(485,231)
$count.Size = New-Object System.Drawing.Size(90,25)
$count.Minimum = 1
$count.Maximum = 100
$count.Value = 1
$form.Controls.Add($count)

$offline = New-Object System.Windows.Forms.CheckBox
$offline.Text = "Create offline signed .dtitlic file (no server/database)"
$offline.Location = New-Object System.Drawing.Point(26,270)
$offline.Size = New-Object System.Drawing.Size(500,24)
$form.Controls.Add($offline)

Add-Label "Owner signing key" 26 305 130 | Out-Null
$signingKey = Add-TextBox 160 301 440
$keyBrowse = Add-Button "Browse…" 610 299 100
$keyBrowse.Add_Click({
  $d = New-Object System.Windows.Forms.OpenFileDialog
  $d.Filter = "Ed25519 private key (*.key)|*.key|All files (*.*)|*.*"
  if ($d.ShowDialog() -eq "OK") { $signingKey.Text = $d.FileName }
})
Add-Label "Output .dtitlic file" 26 340 130 | Out-Null
$outputFile = Add-TextBox 160 336 440
$outBrowse = Add-Button "Save as…" 610 334 100
$outBrowse.Add_Click({
  $d = New-Object System.Windows.Forms.SaveFileDialog
  $d.Filter = "DTIT offline license (*.dtitlic)|*.dtitlic"
  $d.FileName = "DTIT-customer-license.dtitlic"
  if ($d.ShowDialog() -eq "OK") { $outputFile.Text = $d.FileName }
})

$generate = Add-Button "Generate license" 26 380 160
$generate.BackColor = [System.Drawing.Color]::FromArgb(25,95,160)
$generate.ForeColor = [System.Drawing.Color]::White
$generate.FlatStyle = "Flat"
$copy = Add-Button "Copy selected" 196 380 120
$save = Add-Button "Export keys…" 326 380 120
$clear = Add-Button "Clear results" 456 380 110
$keygenButton = Add-Button "Generate Owner signing keys…" 576 380 134

$results = New-Object System.Windows.Forms.ListBox
$results.Location = New-Object System.Drawing.Point(26,425)
$results.Size = New-Object System.Drawing.Size(684,160)
$results.Font = New-Object System.Drawing.Font("Consolas",10)
$form.Controls.Add($results)
$status = New-Object System.Windows.Forms.Label
$status.Location = New-Object System.Drawing.Point(26,595)
$status.Size = New-Object System.Drawing.Size(684,48)
$status.Text = "Ready. Keep the private signing key restricted to the DTIT Owner."
$form.Controls.Add($status)
$warning = New-Object System.Windows.Forms.Label
$warning.Location = New-Object System.Drawing.Point(26,650)
$warning.Size = New-Object System.Drawing.Size(684,65)
$warning.ForeColor = [System.Drawing.Color]::DarkRed
$warning.Text = "SECURITY: Never distribute dtit-ed25519-private.key. Only the public key may be included in customer builds. Back up the private key securely."
$form.Controls.Add($warning)

$keygenButton.Add_Click({
  try {
    if (!(Test-Path -LiteralPath $generator)) { throw "Companion generator EXE not found: $generator" }
    $folder = New-Object System.Windows.Forms.FolderBrowserDialog
    $folder.Description = "Choose a private folder for Owner signing keys"
    if ($folder.ShowDialog() -ne "OK") { return }
    $privatePath = Join-Path $folder.SelectedPath "dtit-ed25519-private.key"
    $publicPath = Join-Path $folder.SelectedPath "dtit-ed25519-public.der.b64"
    if ((Test-Path -LiteralPath $privatePath) -or (Test-Path -LiteralPath $publicPath)) {
      throw "Key files already exist. Choose an empty folder; existing keys are never overwritten."
    }
    $output = & $generator -generate-signing-key -private-out $privatePath -public-out $publicPath 2>&1
    if ($LASTEXITCODE -ne 0) { throw (($output | Out-String).Trim()) }
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $acl = New-Object Security.AccessControl.FileSecurity
    $acl.SetAccessRuleProtection($true,$false)
    $rule = New-Object Security.AccessControl.FileSystemAccessRule($identity,"FullControl","Allow")
    $acl.SetAccessRule($rule)
    Set-Acl -LiteralPath $privatePath -AclObject $acl
    $results.Items.Clear()
    [void]$results.Items.Add("PRIVATE KEY: $privatePath")
    [void]$results.Items.Add("PUBLIC KEY: $publicPath")
    $status.Text = "Owner signing keys created. Private key ACL restricted to $identity."
    [System.Windows.Forms.MessageBox]::Show("Keys created. Keep the private key secret. Only the public key may be included in customer builds.","DTIT Owner Keys","OK","Information") | Out-Null
  } catch {
    [System.Windows.Forms.MessageBox]::Show($_.Exception.Message,"DTIT Owner Keys — Error","OK","Error") | Out-Null
  }
})

$generate.Add_Click({
  try {
    if (!(Test-Path -LiteralPath $generator)) { throw "Companion generator EXE not found: $generator" }
    $generate.Enabled = $false
    $status.Text = "Generating…"
    $form.Refresh()
    $fingerprintValue = $fingerprint.Text.Trim()

    if ($offline.Checked) {
      if ($fingerprintValue -notmatch '^[a-fA-F0-9]{64}$') {
        throw "Offline license requires the exact 64-character Device ID fingerprint."
      }
      if (!(Test-Path -LiteralPath $signingKey.Text)) {
        throw "Select the Owner Ed25519 private signing key."
      }
      if ([string]::IsNullOrWhiteSpace($outputFile.Text)) {
        throw "Choose an output .dtitlic file path."
      }
      $output = & $generator -offline -signing-key $signingKey.Text -output $outputFile.Text -fingerprint $fingerprintValue -plan ([string]$plan.SelectedItem) -days ([int]$days.Value) 2>&1
      if ($LASTEXITCODE -ne 0) { throw (($output | Out-String).Trim()) }
      $results.Items.Clear()
      [void]$results.Items.Add($outputFile.Text)
      $results.SelectedIndex = 0
      $status.Text = "Offline signed license created for the supplied Device ID."
      return
    }

    if ([string]::IsNullOrWhiteSpace($db.Text)) { throw "Select the license database first." }
    if (!(Test-Path -LiteralPath $db.Text)) {
      throw "Database file does not exist. Select the existing production license database."
    }
    $output = & $generator -db $db.Text -plan ([string]$plan.SelectedItem) -days ([int]$days.Value) -devices ([int]$devices.Value) -count ([int]$count.Value) -fingerprint $fingerprintValue 2>&1
    if ($LASTEXITCODE -ne 0) { throw (($output | Out-String).Trim()) }
    $text = $output | Out-String
    $keys = [regex]::Matches($text,'ACTIVATION KEY \(shown once\):\s*([A-Z0-9-]+)')
    if ($keys.Count -eq 0) { throw "Generator returned no activation key. Output: $text" }
    $results.Items.Clear()
    foreach ($m in $keys) { [void]$results.Items.Add($m.Groups[1].Value) }
    if ($results.Items.Count -gt 0) { $results.SelectedIndex = 0 }
    $status.Text = "Success: $($results.Items.Count) key(s) created. Copy or export now."
  } catch {
    [System.Windows.Forms.MessageBox]::Show($_.Exception.Message,"DTIT License Generator — Error","OK","Error") | Out-Null
    $status.Text = "Generation failed."
  } finally {
    $generate.Enabled = $true
  }
})

$copy.Add_Click({
  if ($results.SelectedItem) {
    [System.Windows.Forms.Clipboard]::SetText([string]$results.SelectedItem)
    $status.Text = "Selected result copied to clipboard."
  } else {
    [System.Windows.Forms.MessageBox]::Show("Select a result first.") | Out-Null
  }
})
$save.Add_Click({
  if ($results.Items.Count -eq 0) {
    [System.Windows.Forms.MessageBox]::Show("There are no results to export.") | Out-Null
    return
  }
  $d = New-Object System.Windows.Forms.SaveFileDialog
  $d.Filter = "Text file (*.txt)|*.txt"
  $d.FileName = "DTIT-activation-keys.txt"
  $d.OverwritePrompt = $true
  if ($d.ShowDialog() -eq "OK") {
    $lines = @()
    foreach ($item in $results.Items) { $lines += [string]$item }
    [IO.File]::WriteAllLines($d.FileName,$lines,[Text.Encoding]::UTF8)
    $status.Text = "Results exported. Protect this file."
  }
})
$clear.Add_Click({ $results.Items.Clear(); $status.Text = "Results cleared from this window." })
[void]$form.ShowDialog()
