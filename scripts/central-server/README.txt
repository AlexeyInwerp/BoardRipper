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
8. Complete first-time setup in the browser window: one Super Admin and four User accounts.
9. Keep the server PC awake and connected to the LAN. Use "Stop DTIT Central Server" before maintenance.

The application does not expose SQLite files or the Vault as an SMB share. Do not place the database on a network share.
The initial release runs the server as a managed background process for the signed-in Windows administrator. It is not yet registered as a Windows Service.

10. To inspect current LAN interfaces, hostname resolution, listeners and certificate fingerprint, run "Central Server Network Status" from the Start Menu, or:
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "<install-folder>\scripts\Get-DTIT-Central-Network.ps1"
11. The server binds to 0.0.0.0:8787. The License Server binds to 0.0.0.0:8788. DHCP changes do not require changing the bind address. Keep the Windows computer name unchanged and use it as the client endpoint.
12. If clients cannot resolve the computer name, configure name resolution on the LAN/router or use a DNS name that resolves to the server. Do not disable TLS validation or trust an unverified certificate.
