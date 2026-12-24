DTIT LICENSE SERVER — WINDOWS LAN SETUP

ARCHITECTURE
  Central Server: HTTPS TCP 8787
  License Server: HTTPS TCP 8788
  Both services run on the Main Windows Server PC.
  Firewall rules are restricted to the Windows Private profile and LocalSubnet.

FIRST-TIME SETUP (MAIN SERVER PC)
1. Install DTIT Central Server Setup as Administrator.
2. Set the Main Server PC network adapter to a stable/reserved LAN IPv4 address.
3. From Start Menu, run "Initialize DTIT License Server" as Administrator.
4. Enter the stable LAN IPv4 address when prompted.
5. The wizard creates:
   - signing-private.key (Ed25519; server only)
   - signing-public.der.b64 (public key; may be supplied to the build administrator)
   - license-server.crt (public TLS certificate)
   - license-server-tls.key (TLS private key; server only)
6. Compare and record the displayed TLS certificate SHA-256 fingerprint.
7. Prefer the stable Windows computer name for the desktop URL:
   - DTIT_LICENSE_SERVER_URL = https://<SERVER-COMPUTER-NAME>:8788
   - A current preferred LAN IPv4 is also added to the SAN when available.
   The URL hostname or IP must exactly match a DNS/IP SAN in the certificate.
8. Keep signing-private.key and license-server-tls.key on the Main Server PC only.
9. The graphical initialization wizard starts the License Server automatically after provisioning.
10. The Central Server is started automatically by the Server Setup installer; use Start Menu controls only for manual restart.

CLIENT PC CERTIFICATE TRUST
1. Copy only license-server.crt from the Main Server PC using a trusted local method.
2. Compare its SHA-256 fingerprint with the value recorded on the Main Server PC.
3. On the client PC, open Start Menu > DTIT AI REPAIR > Trust DTIT License Server Certificate. Select the public .crt file and approve only after its SHA-256 fingerprint exactly matches the value shown on the Server PC.
4. Install the DTIT Repair AI Client. Set the License Server Address to https://<SERVER-COMPUTER-NAME>:8788 (for this server, https://MAX:8788).
5. Confirm https://<stable-server-ip>:8788/health returns status=ok.

KEY SECURITY
- Never copy signing-private.key or license-server-tls.key to a client PC, repository, build artifact, or chat.
- Never put the private signing key in GitHub Actions secrets or variables.
- Only the public Ed25519 key belongs in DTIT_LICENSE_PUBLIC_KEY.
- Keep ProgramData\DTIT\License backed up securely. Back up private keys encrypted and offline.
- The server must not be exposed on a public/WAN interface.
- Do not use the Central Server bootstrap token as a product activation key.

DATA
  C:\ProgramData\DTIT\License\dtit-licenses.db
  C:\ProgramData\DTIT\License\Logs\

This package creates the LAN License Server runtime and cryptographic provisioning tools.
The final client activation flow must still be validated against the actual installed Windows
certificate trust store, the actual LAN IP, and a real activation key. A successful CI build
does not by itself prove live activation or Central account provisioning.
