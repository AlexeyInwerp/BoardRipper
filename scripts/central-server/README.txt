DTIT CENTRAL SERVER — FIRST START

1. Run "Start DTIT Central Server" from the Start Menu.
2. The server creates its database, Vault folder, TLS certificate and bootstrap token under:
   C:\ProgramData\DTIT\Central
3. On the server PC, install/trust the public certificate for local administration if you open the UI there:
   central-server.crt
4. Read central-bootstrap.token locally on the server PC. Never send this token over chat or email.
5. On a client PC, copy central-server.crt using a trusted removable drive or another trusted local method.
6. Run install-central-certificate.ps1 on the client PC and type TRUST after checking the certificate fingerprint.
7. Open the DTIT AI REPAIR Client, choose File > Central Server Connection, and enter the stable Windows computer name:
   https://<SERVER-COMPUTER-NAME>:8787
   The certificate includes the Windows computer name and the LAN IP addresses present at first startup. Prefer the hostname: it can keep working when DHCP changes the server IP, provided Windows name resolution works on the LAN. The printed IP URLs are fallback addresses only and may change.
8. Complete first-time setup with exactly one Super Admin account. The setup wizard must not require a fixed number of regular users; create additional users later from Server Manager. User count is configurable and is not limited to five.
9. Keep the server PC awake and connected to the LAN. Use "Stop DTIT Central Server" before maintenance.

The application does not expose SQLite files or the Vault as an SMB share. Do not place the database on a network share.
The initial release runs the server as a managed background process for the signed-in Windows administrator. It is not yet registered as a Windows Service.

10. To inspect current LAN interfaces, hostname resolution, listeners and certificate fingerprint, run "Central Server Network Status" from the Start Menu, or:
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<install-folder>\scripts\Get-DTIT-Central-Network.ps1"
11. The server binds to 0.0.0.0:8787. The License Server binds to 0.0.0.0:8788. DHCP changes do not require changing the bind address. Keep the Windows computer name unchanged and use it as the client endpoint.
12. If clients cannot resolve the computer name, configure name resolution on the LAN/router or use a DNS name that resolves to the server. Do not disable TLS validation or trust an unverified certificate.

13. Certificate renewal / replacement:
    a. On the Server PC, run Export-DTIT-Central-Certificate.ps1 and choose a destination, for example:
       powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<install-folder>\scripts\Export-DTIT-Central-Certificate.ps1" -DestinationPath "$env:USERPROFILE\Desktop\central-server.crt"
    b. Record the SHA-256 fingerprint printed by the script. Verify it with each Client PC administrator using a separate trusted channel (for example, in person).
    c. Copy only central-server.crt to the Client PC. Never copy central-server.key.
    d. On the Client PC, open PowerShell and run:
       powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<client-install-folder>\tools\install-central-certificate.ps1" -CertificatePath "<path-to-central-server.crt>" -ExpectedSha256 "<64-HEX-SHA256>"
    e. The client script refuses a mismatched fingerprint and requires the operator to type TRUST. Then restart DTIT AI REPAIR Client and test the hostname URL.
    f. Keep the old certificate trusted only during a planned overlap. After all clients are migrated, remove the old certificate from CurrentUser\Root by its verified thumbprint using Windows Certificate Manager (certmgr.msc). Do not remove unrelated certificates.
14. If the server certificate or Windows computer name changes, existing clients must verify and trust the new certificate before reconnecting. Do not bypass TLS validation, use curl -k as a client workaround, or trust a certificate based only on a file sent through the same untrusted channel.

15. Backup the Central Server:
    Run PowerShell as Administrator:
      powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<install-folder>\scripts\Backup-DTIT-Central.ps1" -DestinationPath "D:\DTIT-Backups\Central-Backup.zip"
    The utility stops the Central Server before copying SQLite/WAL data and Vault files, creates a SHA-256 manifest, protects the archive ACL, and restarts the server. Store backups on a separate protected disk. The archive contains sensitive database and TLS identity material; restrict access and never email or upload it to public storage.

16. Restore a verified backup (destructive; Administrator only):
    First verify the backup archive and target server identity. Then run:
      powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<install-folder>\scripts\Restore-DTIT-Central.ps1" -BackupPath "D:\DTIT-Backups\Central-Backup.zip" -ConfirmRestore
    Restore verifies every listed file hash before stopping the server. It retains the previous live data directory as a timestamped .pre-restore folder so rollback remains possible. After restore, verify the server health endpoint, user login, product license status, and Vault file hashes before allowing clients to reconnect.
    Do not restore an archive from an untrusted source. A backup contains sensitive authentication and TLS key material.
