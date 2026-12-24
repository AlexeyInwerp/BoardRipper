# Standalone Local Authentication and Security Implementation

## Current baseline
The Electron desktop starts a Go sidecar on loopback. The desktop runtime must remain distinct from Central LAN client mode. The standalone backend must not expose its HTTP API on a LAN interface.

## Required local identity model
- First-run setup is available only when no local Super Admin exists.
- Create exactly one initial Super Admin through a one-time setup flow; close setup permanently after success.
- Super Admin can create, disable, and reset local User accounts.
- Roles are server-enforced: `super_admin` and `user`.
- Passwords use a memory-hard password hash (Argon2id with per-user random salt and bounded parameters); plaintext passwords are never persisted or logged.
- Login sessions use cryptographically random opaque tokens, store only token hashes, use HttpOnly/SameSite cookies, short idle and bounded absolute expiry, and rotate on login/password change.
- Login attempts are rate-limited with generic error messages and audit events.
- CSRF protection is required for cookie-authenticated state-changing requests.

## Authorization matrix
| Capability | Super Admin | User |
|---|---:|---:|
| View/search local library | Yes | Yes |
| Open BoardView/PDF | Yes | Yes |
| View BIOS/image metadata and safe previews | Yes | Yes |
| Upload/delete/manage library | Yes | No |
| Manage users and roles | Yes | No |
| Change extension registry | Yes | No |
| View security/audit log | Yes | No |
| Create/restore backup | Yes | No |

BIOS/firmware and image files remain read-only. No firmware flashing or writing feature is in scope.

## Local data
- Store database, sessions, audit records, and local library metadata under the per-machine application data directory.
- Apply restrictive Windows ACLs to the data directory and backup directory; do not rely on hidden folders for protection.
- Use SQLite transactions and schema migrations. Never share or reuse the Central LAN auth database.
- Local audit events include timestamp, actor, action, resource, result, and local session identifier; do not record passwords or session tokens.

## HTTP/API boundary
- Standalone profile binds only to 127.0.0.1.
- Reject Host values not matching loopback and validate Origin/CSRF for state-changing requests.
- Require an authenticated local session for all data APIs; enforce role checks in backend handlers.
- Keep health endpoint minimal and disclose no paths, secrets, or user data.
- Do not expose remote debug, MCP, or administration endpoints by default.

## Installer and offline acceptance
- Dedicated artifact name: `DTIT-Repair-AI-Standalone-Setup-x64-vX.Y.Z.exe`.
- Install includes desktop app and Windows Go sidecar; no LAN server/client binaries, services, or firewall rules.
- Installer must not require network access; all runtime dependencies are bundled.
- First-run setup, login, file browsing, and local backup work with the network disconnected.
- Installer provides Start Menu shortcut, optional desktop shortcut, upgrade-safe data retention, and clean uninstall (preserve user data by default with explicit removal option).

## Security test requirements
1. Non-loopback bind attempt cannot expose standalone API.
2. Non-loopback Host and foreign Origin requests are rejected.
3. Unauthenticated API requests return 401; regular User admin requests return 403.
4. Initial Super Admin bootstrap can occur once only.
5. Password hashes are salted and no plaintext/token is present in DB/logs.
6. Session fixation, expiry, logout, and token rotation tests pass.
7. Login throttling and CSRF tests pass.
8. Path traversal, symlink, archive traversal, and backup restore validation tests pass.
9. Local data directory ACL checks pass on clean Windows 10/11 x64.
10. LAN edition CI and packaging remain unchanged and green.

## Implementation status
- [x] Desktop starts local backend automatically when no Central Server URL is configured.
- [x] Backend standalone profile forces loopback binding.
- [x] Separate Windows installer artifact naming and branch build trigger configured.
- [ ] Local Super Admin bootstrap, User management, session middleware, and backend ACL implementation.
- [ ] Database migrations, audit viewer, and local backup/restore.
- [ ] Clean Windows offline installation and security test execution.
