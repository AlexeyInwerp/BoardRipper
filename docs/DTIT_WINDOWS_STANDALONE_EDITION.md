# DTIT Windows Standalone Edition

## Goal
Add a Windows-only, single-PC edition alongside the existing Central LAN edition. This is a separate deployment profile, not a replacement for the LAN product.

## Product boundary
- Supported platform: Windows 10 and Windows 11 x64.
- Deployment: one Windows PC; local desktop application and local services only.
- No LAN server role, network client role, remote user sessions, network file shares, or network authentication.
- No Docker or external database server requirement.
- Existing Central LAN Server and Client installers remain separate and unchanged.

## Local architecture
- Desktop UI launches the local application runtime.
- Local API/service binds only to loopback (127.0.0.1); it must not listen on 0.0.0.0 or a LAN interface.
- Local database and file repository reside under a configurable per-machine data directory, with a safe default under ProgramData.
- First-run setup creates the local Super Admin account. Passwords must be salted and hashed; never store plaintext credentials.
- Local roles: Super Admin and User. All authorization is enforced by the local backend, not only by UI visibility.
- Local audit log records sign-in, sign-out, file view/download/delete, settings changes, backup, restore, and administrative actions.
- Local backup/restore must validate archive paths, reject traversal/symlinks, and preserve a recoverable pre-restore backup.

## Functional scope
- BoardView and PDF viewing remain supported.
- BIOS/firmware and image files are indexed as read-only library items; no flashing or firmware-writing workflow is included.
- Local library search, category filters, metadata, and safe preview.
- Local settings, user management, audit log viewer, and extension registry management for Super Admin.
- Backup and restore with clear destination, integrity verification, and restore confirmation.
- Existing BoardView/PDF workflows must remain regression-tested.

## Packaging
- Produce a standalone Windows x64 application build and a dedicated installer, e.g. `DTIT-Repair-AI-Standalone-Setup-x64.exe`.
- Installer provides Start Menu shortcut, optional desktop shortcut, data-directory selection, upgrade handling, and Uninstall.
- Do not bundle or install the LAN server/client components in the standalone installer.
- Include offline runtime dependencies required by the application; first launch must not require internet access.
- Generate SHA-256 checksums and include English/Bengali user guides.

## Configuration and isolation
- Introduce an explicit deployment profile such as `standalone` vs `central-lan`; do not infer the mode from network availability.
- Standalone mode must disable/hide LAN connection settings and server/client setup routes.
- Backend must reject remote-origin requests and bind only to loopback.
- Do not silently migrate or overwrite a Central LAN database. Use a documented, explicit import/export process if data migration is later supported.
- Keep standalone and LAN build artifacts, installer names, configuration, and release validation separate.

## Acceptance criteria
1. Clean Windows 10/11 x64 machine installs and uninstalls successfully.
2. App starts and works with network disconnected.
3. Local first-run Super Admin setup and subsequent login work.
4. A second local User account obeys backend-enforced permissions.
5. BoardView/PDF open correctly; BIOS/image items are read-only and safely previewed.
6. No server/client LAN installer or LAN service is installed or started by the standalone package.
7. Local service listens only on loopback; verify no LAN socket is exposed.
8. Audit events are persisted locally and readable by Super Admin.
9. Backup/restore passes integrity, path traversal, interrupted-restore, and recovery tests.
10. Existing LAN edition build and tests continue to pass independently.

## Implementation phases
1. Add deployment-profile configuration and loopback-only local runtime.
2. Implement local database bootstrap, local Super Admin/User management, and backend ACLs.
3. Complete standalone library UI for BoardView/PDF/BIOS/images.
4. Add local audit viewer, settings, backup, and restore.
5. Add dedicated Windows standalone packaging workflow and installer.
6. Run Windows 10/11 clean-machine, offline, security, upgrade/uninstall, and regression tests.

## Explicit non-goals
- LAN server/client deployment.
- Remote access, network shares, multi-PC synchronization, or central authentication.
- Firmware flashing or BIOS writing.
- Cloud dependency for normal operation.
