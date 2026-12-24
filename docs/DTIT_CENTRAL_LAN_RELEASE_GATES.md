# DTIT Central LAN — Release Gates and Verified Status

Date: 2026-12-24
Target branch: `feature/dtit-central-lan-p0`
Status: **CI packaging PASS on commit 59402176; NO-GO for production pending runtime commissioning and licensing/signing gates**

This document distinguishes source inspection from executed validation. Passing a source-level check or compiling an installer does not establish Windows runtime safety.

## Confirmed source implementation

- Central server and license server have separate installer definitions.
- Server installer requests administrator privileges; client installer requests lowest privileges.
- Central server is configured for HTTPS on TCP 8787 and license server on TCP 8788.
- Firewall rules are intended to restrict the Central and License ports to LocalSubnet.
- Server data lives under `%ProgramData%\DTIT\Central`; license data is separate under `%ProgramData%\DTIT\License`.
- Backup script stops the server, copies the data root, creates a SHA-256 per-file manifest, archives the payload, applies an ACL to the archive, and attempts to restart the server.
- Restore script validates a manifest, rejects rooted/traversal/duplicate paths, checks file hashes and sizes, rejects unmanifested files, and preserves the prior data root under a timestamped `.pre-restore` name.
- Central and License first-start documentation says services are run as managed background processes; Windows Service registration is not implemented in the current documented initial release.

## Release blockers found during source audit

### R1 — Authentication and authorization before LAN exposure (HIGH)
The Central start script binds the server to `0.0.0.0:8787`. The L9 audit records that backend LAN API authorization is feature-only and does not provide per-user session authentication for network-exposed deployments. Do not deploy this listener on a shared LAN until every protected API route enforces authenticated sessions, role-based authorization, and request protections. A firewall LocalSubnet scope is not an authentication boundary.

### R2 — Restore health-check rollback (HIGH)
The restore script has rollback for a data-directory move failure, but does not validate the restored server health or login/Vault integrity before declaring completion. Its finally block attempts to restart the server, but there is no post-start health check that restores the previous data root if the restored service is unhealthy. Implement a transaction-style restore: preserve old root, restore payload, start service, check HTTPS health + database + Vault read/write + authentication, and only then mark committed. On any failure, stop, move failed root aside, restore old root, restart old server, and verify old health.

### R3 — Backup reliability and integrity test (HIGH)
Backup script sets its restart flag after invoking the stop script without proving the target process is stopped. It verifies the resulting archive hash for display, but does not perform a full extraction/manifest round trip before declaring backup verified. Add process-state confirmation, archive extraction verification, manifest/file-count/hash comparison, and restore-to-isolated-temp testing.

### R4 — Installer lifecycle and shortcuts (HIGH)
The client Inno Setup source adds a Desktop icon task but its [Tasks] definition does not appear before the [Icons] use in the file; compile and runtime-check this exact installer. The server uninstaller removes firewall rules, but no uninstall step verifies/stops the managed server process first. Confirm uninstall does not remove `%ProgramData%\DTIT\Central` or `%ProgramData%\DTIT\License`; preserve data by default and provide an explicit separately-confirmed data purge flow only.

### R5 — Production trust and licensing (HIGH)
The L9 audit documents that server-backed trial registration is not connected to the desktop first-run path, Authenticode signing is not established, and real TPM/DPAPI tests on Windows 10/11 are pending. The release must use valid server-backed trial registration, fail closed for invalid/missing registration under production policy, and either ship trusted signed artifacts or clearly label them unsigned internal/test builds.

### R6 — Windows Service operations (MEDIUM)
Current documented server process runs under the signed-in Windows administrator and is not a Windows Service. Decide whether unattended boot-time server operation is required. If yes, implement a least-privilege Windows Service with explicit recovery/startup policy and service ACLs; otherwise document the administrator-session requirement prominently.

## Exact required acceptance matrix

| Gate | Test | Acceptance |
|---|---|---|
| CI | Backend, frontend, desktop tests, Windows build, PowerShell parse, Inno Setup compile, artifact checks | all passed on exact release SHA |
| Artifacts | Server setup EXE, Client setup EXE, server.exe, license-server.exe, keygen, certgen | files exist, expected architecture/version, non-trivial size, SHA-256 recorded |
| Installer | clean Windows 10 x64 and Windows 11 x64 install | install succeeds, shortcuts correct, app/server start |
| Permissions | non-admin client install; server admin install | least privilege retained |
| Upgrade | upgrade previous version with existing DB, Vault, license DB, keys | existing data and keys unchanged |
| Uninstall | uninstall Server and Client separately | no silent deletion of Central/Vault/license data; processes stopped safely |
| LAN auth | unauthenticated access from a second LAN PC to every protected route | denied; authenticated Super Admin and normal user roles pass expected access only |
| Session | disable account, reset password, role change, logout | all affected sessions revoked; no stale authorization |
| Backup | active service with SQLite/WAL and Vault data | consistent archive, complete manifest, SHA-256 round trip |
| Restore | good archive, corrupt archive, missing file, duplicate path, traversal path, over-limit archive | unsafe/corrupt backups rejected before live data change |
| Restore rollback | valid archive with deliberately failing post-restore health check | prior data restored, server returns healthy, no data loss |
| License | keygen, certgen, real activation, invalid signature, wrong device/product, expiry, trial re-registration | expected pass/fail behavior, private key server-only |
| TLS | hostname/SAN, fingerprint trust, certificate rotation | valid trust, mismatch rejected, no TLS bypass |
| Startup | reboot/no interactive user (if supported) | expected service startup and recovery |
| Docs | Bengali and English operator docs | install, client join, account roles, backup, restore, upgrade, uninstall, recovery all covered |

## Current GitHub Actions snapshot (24 Dec 2026)

- Run #234 (run ID 51576446079) for exact commit `59402176d4b4614e96902115674cd5f83970bcd4`: all three jobs completed successfully — frontend Typecheck/Vite build, Go backend tests, and Windows server/client installers.
- Windows job passed desktop unit tests, license build configuration validation, server/client EXE build, PowerShell syntax validation, Inno Setup compilation, required output checks, SHA-256 manifest generation, and artifact upload.
- Artifact `DTIT-Central-LAN-Windows-x64` (ID `17764363141`) uploaded; SHA-256 `05d7e3190deb372b514769b2f5a804b00318c94d99fe55218a2fa2be2a70e6f9`; expires 2027-01-23.
- This is CI/build evidence only. It does not replace Windows 10/11 runtime commissioning, LAN security testing, TPM/DPAPI verification, Authenticode signing, or the server-backed trial registration integration gate.
- No Windows 10/11 physical commissioning evidence was supplied by CI.

## Release disposition

**NO-GO.** Do not publish or call production-ready until all HIGH blockers and acceptance tests above are closed and recorded. Build success alone is insufficient.
