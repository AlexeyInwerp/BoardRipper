# DTIT AI REPAIR — Central LAN P0 Architecture

Status: Approved implementation baseline for the P0 branch
Branch: `feature/dtit-central-lan-p0`
Base: `feature/owner-license-generator-exe` at `261e01cc2895ee5756da78d83528247b922812e5`

## 1. Scope and invariants

Deliver a Windows central server and Windows desktop client for a LAN deployment with dynamic account capacity:
- one protected Super Admin; initial bootstrap creates only this owner account. Super Admin can add, disable, reset, assign roles to, and manage a configurable number of regular accounts;
- 12-hour absolute server-enforced sessions;
- Access is controlled by custom roles and per-user/per-folder Vault ACLs; Super Admin retains protected ownership and recovery privileges;
- Users: search, read metadata, open authorized files, copy internal DTIT links;
- application data and Vault files reside on the server's local storage;
- wired Ethernet and Wi-Fi clients use the same authenticated API;
- normal operation must not require internet access;
- no merge, commit, or push to `main`.

Do not remove or weaken existing product licensing, trial, installation identity, feature gate, activation UI, or owner-license generation.

## 2. Verified existing technology (do not replace without a separate approved migration)

The selected source branch is an Electron desktop application with a React/Vite frontend and Go 1.25 backend. The backend uses `net/http`, `modernc.org/sqlite`, a databank SQLite store with WAL and separate reader/writer pools, a separate PDF index database, and filesystem-backed library files. Electron currently starts a Go sidecar bound to loopback for a single local desktop instance.

Do not introduce FastAPI, PySide6, or PostgreSQL as part of P0. Those would be an unnecessary stack replacement and would risk breaking existing modules and data. SQLite remains on the server's local NTFS disk (never on an SMB/network share). Its current single-writer / WAL / multi-reader design is a reasonable P0 fit for a small-shop LAN deployment with configurable account count, subject to concurrency and load tests. Revisit PostgreSQL only if measured workload or multi-server requirements justify migration.

Existing licensing is a separate product-entitlement system. It is not the five-user account/session system. Keep the two systems independent.

## 3. Deployment modes

### Server mode
- Dedicated Windows host runs one Go backend process as a Windows service or managed background process.
- Server owns the database files, application data, library/Vault root, audit store, backups, and TLS private key.
- Listen on the configured LAN interface, default TCP port 8787.
- Never expose the SQLite database files or unrestricted Vault directories through SMB.
- Server startup is READY only after configuration, database migrations, storage checks, and listener health checks succeed.

### Client mode
- Existing Electron UI remains the desktop shell.
- Client uses a configured remote HTTPS API base URL and does not spawn a local Go sidecar in central-client mode.
- Local sidecar mode remains available only for existing standalone/local workflows; mode selection must be explicit and must not silently fall back from central to local data.
- Client stores only non-authoritative cache and connection settings. Credentials/tokens use Windows Credential Manager or equivalent OS-protected storage.
- The same client binary can display Super Admin controls or User controls based on server-returned permissions.

## 4. Central data layout

Suggested server root: `D:\\DTIT_CENTRAL\\`

```text
D:\\DTIT_CENTRAL\\
  Server\\              server binary, config, TLS certs, protected logs
  ApplicationData\\     databank.db, pdfindex.db, worklists, OBD, settings
  CentralVault\\        motherboard files, BIOS, BoardView, schematics, docs
  Audit\\               append-only audit archive
  Backups\\             database + application data + Vault backup sets
  Recovery\\            restore staging and verification reports
```

The database and its WAL/SHM files must remain on local NTFS storage. Vault file bytes stay on the server. The database stores file metadata and stable IDs, not arbitrary client-supplied filesystem paths.

## 5. Identity, sessions, and authorization

### Accounts
First-run setup provisions exactly one protected `super_admin` account. No regular-user count is hard-coded; the Super Admin creates additional accounts from the Administration GUI. Custom roles and permission sets determine access.

No self-registration. Account capacity is dynamic and constrained by server resources and the applicable product license; there is no hard-coded five-account ceiling. Super Admin creates, disables, resets and assigns custom roles to accounts through the administration UI.

### Authentication
- Argon2id password hashes; never store plaintext passwords.
- Cryptographically random opaque session tokens; store only token hashes server-side.
- 12-hour absolute expiry calculated using server UTC time. Client clock is irrelevant.
- Validate session and account status on every protected request.
- Logout, password reset, account disable, and Super Admin security reset revoke applicable sessions.
- Rate-limit failed logins and audit success/failure without recording passwords or tokens.
- Session cookies for browser contexts must be HttpOnly, Secure, and SameSite; Electron token storage must use OS credential protection.

### Authorization
Enforce RBAC in Go middleware and at each handler/service boundary. UI hiding is only presentation, never security.
- User allowlist: `vault.search`, `vault.metadata.read`, `vault.file.open`, `vault.link.copy`, permitted repair-record read operations.
- Super Admin additionally receives `vault.upload`, `vault.file.delete`, `vault.folder.manage`, `users.manage`, `settings.manage`, `audit.read`, `backup.manage`.
- Default deny. Unknown roles and missing permissions are rejected.
- Existing unauthenticated library/file routes must not be exposed on the LAN until wrapped with authentication and authorization.

## 6. Vault access and copy controls

Use server-mediated APIs. Never mount the physical Vault as a writable or browseable network share for clients.
- Search and metadata endpoints return stable file IDs and safe metadata only.
- Open streams the selected file after checking session, role, file status, and path containment.
- Internal link format: `dtit://vault/file/{UUID}`; it contains an identifier, not a bearer download token.
- Opening a copied link re-authenticates and re-authorizes on the server.
- Uploads use size limits, safe temporary staging, content hashing, atomic placement, and metadata transaction.
- Deletes and folder operations are Super Admin-only, audited, and recoverable through configured retention/backup policy.
- Do not claim absolute copy prevention: once a permitted file is rendered or transferred to an authorized endpoint, screenshots or external capture cannot be technically ruled out. P0 provides access restrictions, audit trails, cache controls, and optional user-specific visible watermarking.

## 7. Audit

Record server-generated UTC event time, event ID, actor ID, session ID, client ID, source IP, action, resource ID, result, and bounded structured details.
Required events include login/logout/failure, session expiry/revocation, search, file open, link copy, upload, delete, folder changes, user changes, permission changes, backup, restore, and security/configuration changes.
Never log passwords, raw session tokens, private keys, or file contents. Audit read/export is Super Admin-only. Normal API users cannot edit or delete audit entries.

## 8. LAN and transport

- Server default TCP port: 8787 (configurable).
- HTTPS/TLS required for LAN credentials and file transfer.
- Provide an installation-time certificate trust/pinning workflow; do not silently accept arbitrary certificates.
- Support Ethernet and Wi-Fi on the same trusted LAN/subnet.
- Provide discovery plus manual IP/hostname fallback.
- Detect guest Wi-Fi/AP isolation and explain that clients must be able to reach the server.
- Windows Firewall rule is limited to the configured port and intended LAN profile/subnet.
- No public internet port forwarding.

## 9. Compatibility strategy

Preserve existing API behavior for standalone/local mode. Introduce an explicit central deployment mode and remote API client adapter. For LAN server mode, protect every existing route before binding to LAN. Inventory and classify every route as public health, authenticated read, Super Admin mutation, or disabled in central mode. Routes without an explicit policy are denied.

The current file API includes upload, list, download/open, delete, path-based serving, databank mutations, configuration, scan, and maintenance routes. These must be classified individually; a blanket read-only UI is insufficient. Disable server maintenance, update, MCP pairing/token, arbitrary configuration, and destructive databank routes for User accounts unless an explicit policy grants them.

## 10. P0 implementation sequence and acceptance gates

### P0.1 — Source and branch baseline
- Complete: source branch identified and audited at high level.
- Complete: isolated branch created from licensing foundation.
- Verify licensing regression suite before central changes.

### P0.2 — Server/client mode boundary
- Add explicit deployment-mode configuration.
- Add remote API base URL configuration to Electron.
- Keep local sidecar loopback-only.
- Add server-mode bind/config validation and health reporting.
- Test local standalone mode unchanged.

### P0.3 — Identity and RBAC
- Add user/account/session schema and migrations.
- Provision one Super Admin account in the setup wizard; add regular users after first sign-in from the Administration GUI.
- Add login/logout/me/session endpoints and 12-hour absolute expiry.
- Add default-deny authorization middleware and route policy inventory.
- Test direct API privilege escalation and session revocation.

### P0.4 — Central Vault and application data
- Server-only storage root configuration.
- Stable UUID file/folder IDs and metadata.
- Authenticated search/open/link-copy.
- Super Admin-only upload/delete/folder operations.
- Atomic file operations and SHA-256 verification.

### P0.5 — Audit and backup
- Central append-only audit service.
- Database-consistent backup (SQLite backup API or safe checkpoint/backup procedure; do not copy only the main DB while WAL is active).
- Vault and configuration backup.
- Restore and hash verification.

### P0.6 — LAN and Windows packaging
- TLS certificate enrollment/trust.
- Discovery and manual server address.
- Windows Server EXE/service installer.
- Windows Client EXE/installer.
- Clean Windows 10/11 install tests.

### P0.7 — P0 release validation
- Concurrent account sessions beyond the initial five-user bootstrap set.
- User mutation attempts return 403.
- Expired/invalid sessions return 401.
- Ethernet and Wi-Fi clients connect.
- No direct SMB or database access for users.
- File integrity and audit checks pass.
- Backup restore passes.
- Existing license/trial/activation tests pass.
- No changes merged to `main`.

## 11. Explicit non-goals for P0

- Replacing the current Go backend with FastAPI.
- Replacing Electron/React with PySide6.
- Migrating SQLite to PostgreSQL without benchmark evidence and a separately reviewed migration.
- Public cloud hosting or internet exposure.
- Claiming screenshot-proof or absolute data-copy prevention.
- Reworking existing board rendering, schematic analysis, licensing, or unrelated repair features.
