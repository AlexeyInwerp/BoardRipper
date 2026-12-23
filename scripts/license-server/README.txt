DTIT LICENSE SERVER — LAN DEPLOYMENT

Ports:
  HTTPS TCP 8788 — License Server (private LAN only)
  HTTPS TCP 8787 — Central Server (private LAN only)

Data:
  C:\ProgramData\DTIT\License\dtit-licenses.db
  C:\ProgramData\DTIT\License\signing-private.key
  C:\ProgramData\DTIT\License\license-server.crt
  C:\ProgramData\DTIT\License\license-server-tls.key
  C:\ProgramData\DTIT\License\Logs\

SECURITY:
- Never copy signing-private.key to a client PC, repository, build artifact, or chat.
- Restrict the private key using Protect-DTIT-License-Key.ps1.
- Use a TLS certificate whose SAN contains the exact stable LAN IP or DNS name clients use.
- Install/trust the issuing CA certificate on each client PC before activation.
- Do not use the Central Server bootstrap token as a license key.
- Do not expose port 8788 on a public/WAN interface.

STARTUP:
1. Provision key pair and TLS certificate through the administrator setup process.
2. Run Protect-DTIT-License-Key.ps1 as Administrator.
3. Run Start-DTIT-License-Server.ps1.
4. Verify https://<server-address>:8788/health from server and client PCs.
5. Run Stop-DTIT-License-Server.ps1 before maintenance.

This first implementation does not silently generate a TLS certificate or private key during install.
The server must not start until the operator has provisioned and trusted the correct certificate.
