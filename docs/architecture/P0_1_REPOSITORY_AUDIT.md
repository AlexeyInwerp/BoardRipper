# P0.1 Repository Audit — DTIT AI REPAIR Central LAN

Date: 2026-12-24
Repository: `digitaltestkolkata/DTIT_BoardRipper`
Implementation branch: `feature/dtit-central-lan-p0`
Baseline branch: `feature/owner-license-generator-exe`
Baseline commit: `261e01cc2895ee5756da78d83528247b922812e5`

## 1. Branch decision

The licensing foundation is the correct base. The owner-license branch contains the DTIT Repair AI rebrand ancestry and the licensing implementation. It is 175 commits ahead of `feature/dtit-repair-ai-complete-rebrand-help`, with zero commits behind that branch.

The branch `feature/unified-settings-editor-backup` is diverged from the licensing branch (282 commits ahead and 30 behind in the reported comparison); it is not used as the P0 base because doing so would risk dropping the licensing work or requiring an unreviewed merge.

Created `feature/dtit-central-lan-p0` from `feature/owner-license-generator-exe`. The first commit on the new branch adds the central LAN architecture specification. Verified that `main` remained at `abc432628862b8eff0b80f6dc0bbeb8274d8a9b1`; no changes were made to `main` and no merge was performed.

GitHub currently reports branch protection disabled for `main`. This audit did not change repository settings. The P0 workflow must continue to avoid all writes to `main`.

## 2. Verified stack

- Desktop shell: Electron.
- Frontend: React + TypeScript + Vite.
- Backend: Go 1.25, standard `net/http`.
- Databank: `modernc.org/sqlite`, SQLite WAL, one writer pool and a separate reader pool (up to four readers).
- PDF index: separate SQLite database.
- Desktop backend integration: Electron spawns a Go sidecar and currently binds it to `127.0.0.1`.
- Windows packaging: Electron Packager / Windows build workflow; existing installer workflow uses Inno Setup.
- File library: filesystem-backed scan root, indexed in SQLite.

P0 must extend this stack. Do not replace it with FastAPI, PySide6, or PostgreSQL as part of this phase. Keep SQLite files on the server's local NTFS volume; never host an active SQLite database on an SMB share.

## 3. Licensing preservation inventory

The baseline contains:
- `src/backend/licensing/` including activation challenge, server, store, feature gates, feature definitions, and tests;
- `desktop/trial-engine.js` and tests;
- `desktop/installation-identity.js` and tests;
- `desktop/license-token.js` and tests;
- `desktop/offline-license.js` and tests;
- `desktop/license-config.js` and tests;
- `src/frontend/src/components/FeatureGate.tsx`;
- `src/frontend/src/components/LicenseDialog.tsx`;
- owner license generator and its Windows workflow.

Central user accounts/sessions must be implemented separately from product license/trial activation. Do not repurpose installation identity, license tokens, trial registrations, or feature gates as LAN user authentication.

## 4. Security-relevant existing behavior

### Existing desktop sidecar
`desktop/backend-sidecar.js` explicitly sets `BIND_HOST=127.0.0.1`. Its source comment says file/library endpoints do not carry user authentication and are safe only because the sidecar is loopback-bound to the local Electron window.

### Existing Go listener
`src/backend/main.go` supports `BIND_HOST`; when unset, it listens on all interfaces. It applies security headers and CSRF middleware, but the audited route registration includes library and databank endpoints without a five-account authentication/RBAC layer.

### Existing file routes
- `POST /api/upload`
- `GET /api/files`
- `GET /api/files/{name}`
- `DELETE /api/files/{name}`
- `GET /api/files/path/{path...}`
- databank scan, reset, optimize, metadata mutation, donor, configuration, and PDF index maintenance routes.

This is a critical LAN exposure blocker: do not bind the existing handler set to a LAN interface until every route is classified and protected. Default-deny is required. User roles must not reach upload, delete, folder management, configuration, scan/maintenance, reset, or other mutating endpoints.

## 5. P0 design implications

1. Add an explicit server deployment mode. Keep the current sidecar mode loopback-only and regression-tested.
2. Add an Electron remote-server connection mode; central clients must not start a local sidecar or silently fall back to local data.
3. Use the existing Go HTTP backend for the central server.
4. Keep one authoritative SQLite database set and Vault root on server-local NTFS storage.
5. Add five-account identity, password hashing, opaque sessions, 12-hour absolute expiry, revocation, and default-deny RBAC.
6. Protect all existing routes before enabling LAN binding.
7. Audit every protected read and mutation centrally.
8. Preserve the licensing system and its existing test/build pipeline.
9. Add TLS and controlled certificate trust before sending credentials over LAN.
10. Test five simultaneous clients and SQLite WAL concurrency before release.

## 6. Audit limitations

This is a repository/source-level audit using the GitHub branch tree and selected source files. No Windows machine build, local integration test, live five-client LAN test, TLS deployment, or backup restore was executed in this audit. Those remain explicit P0 acceptance gates.
