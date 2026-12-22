$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$backend = (Resolve-Path (Join-Path $here "..\..")).Path
$repo = (Resolve-Path (Join-Path $backend "..\..")).Path
$outDir = Join-Path $repo "release-artifacts"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

Push-Location $backend
try {
  $env:GOOS = "windows"
  $env:GOARCH = "amd64"
  go build -trimpath -ldflags="-s -w" -o (Join-Path $outDir "DTIT-Owner-License-Generator.exe") .\cmd\dtit-owner-license-generator
  if ($LASTEXITCODE -ne 0) { throw "Go CLI build failed with exit code $LASTEXITCODE" }
}
finally {
  Pop-Location
  Remove-Item Env:GOOS -ErrorAction SilentlyContinue
  Remove-Item Env:GOARCH -ErrorAction SilentlyContinue
}

if (-not (Get-Command Invoke-ps2exe -ErrorAction SilentlyContinue)) {
  Set-PSRepository -Name PSGallery -InstallationPolicy Trusted
  Install-Module ps2exe -Scope CurrentUser -Force
}
Invoke-ps2exe -inputFile (Join-Path $here "Owner-License-Generator-UI.ps1") -outputFile (Join-Path $outDir "DTIT-Owner-License-Generator-UI.exe") -noConsole -title "DTIT Owner License Generator" -version "1.0.0.0"

foreach ($name in @("DTIT-Owner-License-Generator.exe", "DTIT-Owner-License-Generator-UI.exe")) {
  $file = Join-Path $outDir $name
  if (-not (Test-Path $file)) { throw "Expected executable missing: $file" }
  Get-FileHash $file -Algorithm SHA256 | Format-List
}
Write-Host "Build complete. Both executables are in: $outDir"
Write-Host "Keep the GUI and CLI EXEs in the same folder. The GUI launches the CLI engine."
