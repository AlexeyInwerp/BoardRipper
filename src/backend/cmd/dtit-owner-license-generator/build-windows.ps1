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
  if ($LASTEXITCODE -ne 0) { throw "Go build failed with exit code $LASTEXITCODE" }
  Write-Host "Build complete: $outDir\DTIT-Owner-License-Generator.exe"
}
finally {
  Pop-Location
  Remove-Item Env:GOOS -ErrorAction SilentlyContinue
  Remove-Item Env:GOARCH -ErrorAction SilentlyContinue
}
