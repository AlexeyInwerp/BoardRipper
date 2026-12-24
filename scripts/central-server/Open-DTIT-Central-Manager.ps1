Add-Type -AssemblyName System.Windows.Forms
$ErrorActionPreference = 'Stop'
$uri = 'https://localhost:8787'
try { Start-Process -FilePath $uri } catch { [System.Windows.Forms.MessageBox]::Show('Could not open the Central Server Manager. Confirm that the Central Server is running and its certificate is trusted.','DTIT Central Server Manager','OK','Error') | Out-Null; exit 1 }
