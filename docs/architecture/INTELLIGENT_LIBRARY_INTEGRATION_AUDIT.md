# Intelligent Library Workspace — L6 Integration Audit

## Purpose

Prepare the Intelligent Library Workspace for a safe integration onto the current `main` branch without importing unrelated Central Administration, licensing, desktop, installer, or schematic-analyzer work.

## Audited refs

- Base branch: `main`
- Base commit at audit start: `abc432628862b8eff0b80f6dc0bbeb8274d8a9b1`
- Source branch: `feature/intelligent-library-workspace-v1`
- Source head audited: `693b4dd5996fc42b177e204dfeb321dffe352714`
- CI evidence: source branch run #142 reported all four jobs successful.

## Findings

The source branch is not a clean Library-only branch. It contains 973 commits beyond the common base and has five commits on `main` not present in the source branch. The full comparison reported 233 changed paths. A direct merge or wholesale cherry-pick is therefore not approved.

The Library workspace has a smaller visible core, but it is not self-contained. The audited changed paths include:

### Workspace and viewer
- `src/frontend/src/components/IntelligentLibraryWorkspace.tsx`
- `src/frontend/src/components/LibraryAssetViewer.tsx`
- `src/frontend/src/panels/LibraryPanel.tsx`
- `src/frontend/src/store/databank-store.ts`
- `src/frontend/src/store/file-actions.ts`
- `src/frontend/src/store/part-workspace.ts`
- `src/frontend/src/store/part-workspace.test.ts`

### Backend file inventory and access
- `src/backend/databank/extension_registry.go`
- `src/backend/databank/extension_registry_test.go`
- `src/backend/databank/extension_scanner_test.go`
- `src/backend/databank/scanner.go`
- `src/backend/handlers/files.go`
- `src/backend/handlers/extension_registry_test.go`
- `src/backend/handlers/handlers_test.go`
- `src/backend/handlers/databank_donors_test.go`
- `src/backend/handlers/donor_indexer_test.go`
- `src/backend/handlers/probe_test.go`

### Workspace tests and styling
- `src/frontend/tests/intelligent-library-workspace.spec.ts`
- `src/frontend/tests/intelligent-library-preview-regression.spec.ts`
- `.github/workflows/ci.yml`
- `src/frontend/src/index.css`

The feature also changes shared application wiring and other shared modules. These must be reviewed individually rather than copied automatically. In particular, `App.tsx`, `Toolbar.tsx`, frontend package/config files, parser/renderer modules, and `files.go` may contain unrelated changes mixed with Library-related changes.

## Integration gates

1. Compare each candidate file against the current `main` version and identify the minimal hunk-level change.
2. Verify all imports, route registrations, backend extension policy, and existing Central Server authorization checks on `main`.
3. Preserve `openLibraryFileById()` and the existing authorized file-fetch path; do not weaken or replace server ACL enforcement.
4. Bring over only the exact-match part-number workspace, asset inventory, preview synchronization, and necessary backend file-type support.
5. Add or adapt focused regression tests on the integration branch.
6. Run frontend tests, backend tests, lint/typecheck, and Docker build from the integration branch.
7. Review the resulting PR diff for unrelated paths before requesting merge.

## Explicitly out of scope

- No merge to `main`.
- No force push or rewrite of the source feature branch.
- No changes to licensing, Central authentication, TLS, ACL policy, account model, installer, or desktop startup.
- No Windows EXE build before the integration branch passes all acceptance gates.

## Current decision

The integration branch is based on `main`. No source feature commits have been copied yet. File-level and hunk-level dependency review is required before code transfer.


## Backend compatibility audit — current `main` versus source feature

Reviewed the corresponding files on both refs. The backend work cannot be safely transferred as a small isolated UI dependency:

- `main`'s `src/backend/databank/scanner.go` does not contain the server-approved extension registry hooks. The feature version calls `DB.FileExtensionRegistry()`, snapshots the policy, and uses `FileTypeFromRegistry()` during scanning.
- `src/backend/databank/extension_registry.go` is a new feature-branch file. It adds persisted extension policy, validation, safe defaults for board/PDF/BIOS/image types, and rejects active/executable extensions. The new DB methods use the existing config store, but still need tests against the exact main DB implementation.
- `main`'s `src/backend/handlers/files.go` already has `GetByPath`; the feature version adds registry-based file classification and changes file handling around the endpoint. This must be reviewed as a focused patch, not replaced wholesale.
- `main` already registers `GET /api/files/path/{path...}` in `src/backend/main.go`. The feature version adds extension-registry API wiring and a handler setter. Copying the full feature `main.go` would also import unrelated central-auth and licensing changes and is prohibited.
- `src/backend/databank/db.go` appears byte-identical at the fetched file-content level on both refs; the registry methods are supplied by the new `extension_registry.go` file, not by an unrelated DB schema migration.

### Backend integration decision

**Do not transfer backend files yet.** The safe next unit is a minimal patch set consisting of the new extension registry module plus narrowly scoped scanner/file-handler wiring and route registration. Before applying it, inspect the exact main-branch handler constructor, route middleware, DB config semantics, and existing scanner tests. Then add focused tests on the integration branch and run Go backend tests before any frontend work is copied.

No ACL middleware, TLS, authentication, licensing, or account-policy changes are approved as part of this Library integration.

## Follow-up backend contract audit

Audited the exact `main` implementation and compared it with the source feature branch:

- `databank.DB.GetConfig` returns an empty string for a missing key; `SetConfig` performs an upsert and deletes on an empty value. The proposed registry can therefore persist under the existing config table without a schema migration.
- Main already registers `GET /api/files/path/{path...}` directly to `FileHandler.GetByPath`. The route itself does not add a new wrapper in the inspected registration block. Preserve this route and its current path-resolution / symlink containment logic.
- Main's `FileHandler` does not currently contain an extension-policy callback. The feature branch's handler has additional ACL/audit fields and behavior, so copying that whole file would risk overwriting main's existing handler contract and security work. Any transfer must be a narrowly scoped addition to the existing main handler.
- Main's scanner currently uses the static `IsSupportedFile` / `FileTypeFromExt` classification in `IndexFile`, scan-worker classification, file-type breakdown, and `BrowseDir`. A registry integration must update all these operation boundaries consistently, not only the UI-serving endpoint.
- The feature scanner keeps a mutex-protected registry snapshot, refreshes it at startup and before scan/index/browse operations, and uses the registry to gate indexing. The snapshot approach is suitable, but the complete feature scanner must not be copied because it includes unrelated scanner evolution.
- The existing DB config store and route are compatible foundations. Remaining implementation work is a surgical patch: add the registry model/persistence module and its tests; add snapshot support and replace the scanner's extension decisions in the relevant paths; add handler classification/read-only policy without replacing main's ACL or path-serving behavior; wire registry administration only through routes whose authorization is explicitly preserved.

## Security and implementation gate

No production code was copied in this follow-up. The registry is not yet exposed through an API, and the current main file handler does not yet enforce the feature branch's BIOS/image read-only policy. Do not mark backend compatibility complete until the registry API is mounted behind the existing administrator authorization, all file-serving and mutation paths are checked against the registry, and Central ACL tests prove no access widening. In particular, do not infer that an unwrapped streaming route is public: verify the outer server middleware and Central ACL path before changing it.

## Central ACL route audit — 2026-12-27

The current integration branch was rechecked after CI #146 passed.

### Verified route wiring

```go
POST   /api/upload                  -> fileHandler.Upload
GET    /api/files                   -> read(fileHandler.List)
GET    /api/files/{name}            -> fileHandler.Get
DELETE /api/files/{name}            -> write(fileHandler.Delete)
GET    /api/files/path/{path...}    -> fileHandler.GetByPath
GET    /api/files/probe             -> read(fileHandler.Probe)
```

The server's global middleware is security headers, CSRF checking, and gzip. These are not user identity or Central ACL checks. `WithUpdateAuth` in `handlers/auth.go` protects update-token endpoints only; it is not Central user-session authorization.

The `main.go` listener comment explicitly describes the library endpoints as having no login of their own and relying on a trusted network. Therefore, this branch does not currently demonstrate Central account authentication or role/ACL enforcement on the file routes above. The extension registry is wired to the file handler (`fileHandler.SetExtensionRegistry(scanner.FileExtensions())`), but file-type allowlisting is not authorization.

### Gate decision

**Central ACL remains BLOCKED.** Do not add a new local login, role database, token format, or ad-hoc middleware. Do not expose this service on an untrusted LAN while this gate is unresolved.

The GitHub repositories visible to the current linked account include `digitaltestkolkata/DTIT_BoardRipper` and `digitaltestkolkata/desktop-tutorial`; no authoritative DTIT Central Server / Central Vault repository is visible in that repository list. The canonical ACL implementation must be made available before a safe integration can be implemented.

Required next input: the exact repository name and branch containing the authoritative Central Server authentication/session and ACL middleware (or an accessible repository connection). Once available, compare its server-side identity contract and route guards, then add tests for GET/list, GET/by-name, GET/by-path, POST/upload, and DELETE. No ACL code was invented or changed.
## L6 frontend integration audit — 2026-12-27

Compared the integration branch frontend tree with `feature/intelligent-library-workspace-v1` at the audited source head.

### Integration branch findings

- The integration branch does not contain `components/IntelligentLibraryWorkspace.tsx`, `components/LibraryAssetViewer.tsx`, or `store/part-workspace.ts`.
- Existing `panels/LibraryPanel.tsx`, `store/databank-store.ts`, `store/file-actions.ts`, and `store/folder-library.ts` are present and form the current library implementation.
- The current file action module exposes `openLibraryFileById(fileId, page?)`; preserve this as the canonical open path. The feature workspace calls this function rather than opening a filesystem path directly.
- Existing local-folder library classification currently models board and PDF assets. BIOS/image support is not demonstrated in the current integration branch's local-folder scanner.

### Source feature capability review

- `IntelligentLibraryWorkspace.tsx` provides a three-pane folder/file/details view, file-type counts, exact part-number search, match-reason labels, and calls `openLibraryFileById` for opening.
- `part-workspace.ts` normalizes identifiers and matches exact board number, exact model, or delimited filename token. Fuzzy matches are not auto-included.
- `LibraryAssetViewer.tsx` provides read-only image viewing and BIOS hex inspection with bounded page reads and SHA-256 calculation.
- The feature component references `bios` and `image` file types, but the current integration branch's frontend model/local folder scanner does not yet establish complete support for those types.
- The feature UI is not yet shown to provide a unified preview for every BoardView/PDF/BIOS/Image format. Existing BoardView/PDF opening remains through the current file actions; BIOS/image use the separate asset viewer.

### Decision

**L6 frontend integration is NOT COMPLETE.** The workspace files are absent from the integration branch, and the source feature's dependencies are not yet transferred. Do not cherry-pick the full `LibraryPanel.tsx`, `databank-store.ts`, or `file-actions.ts`; they contain shared application behavior and must be integrated by minimal reviewed hunks.

Next safe implementation unit: transfer the pure `part-workspace.ts` module and its focused tests first, then wire the workspace component behind a feature flag or dedicated view after verifying current `DatabankFile` type compatibility. Add BIOS/image type support only after the server registry and Central ACL contract are both enforced. Keep `openLibraryFileById()` as the only library-open entry point and add regression tests for local and server-backed storage.

Acceptance remains blocked on Central ACL source, BIOS/image end-to-end authorization, preview coverage, responsive/keyboard tests, and final integration CI. No frontend production code was copied in this audit.
## Part Number matching integration validation — 2026-12-27

CI run #150 for commit `21c87baa66aa2e24269509426bed8a32701f4f65` completed successfully: backend-tests, frontend-tests, lint-and-typecheck, and docker-build all passed.

The pure matching module and focused Vitest suite are now present on the integration branch. Compatibility review confirms the current `DatabankFile` contract exposes `board_number` and `model`, which are sufficient for exact metadata matching; its `file_type` is currently restricted to `board | pdf`. The matching helper itself does not require BIOS/image types and does not change file-open behavior.

Next implementation must therefore begin with a board/PDF-only Explorer view using the existing `FolderNode`, `DatabankFile`, `databankStore.fetchFileDetail`, `databankStore.fetchFileBuffer`, and `openLibraryFileById` contracts. Do not add BIOS/image to the current frontend union or local folder scanner until the backend extension registry, storage classification, and authoritative Central ACL enforcement are integrated and tested.

Keep the existing LibraryPanel workflows intact. Integrate the Explorer as an opt-in view first, with tests for folder selection, exact Part Number filtering, match reason, and opening board/PDF by ID.

## Central ACL deep audit — Probe and folder scope — 2026-12-27

A second read-only audit of the source feature branch confirms that its Central authentication package is a separate integration dependency, not present on the current integration branch. The integration branch still has no `src/backend/centralauth` package or Central middleware wiring; therefore none of the following source-branch behavior is active in the integration branch.

### Source-branch findings

- `centralauth.permissionForRequest()` maps `GET/HEAD /api/files` and `/api/files/*` to `vault.read`, `DELETE /api/files/*` to `vault.delete`, and `POST /api/upload` to `vault.upload`.
- It currently maps `GET /api/files/probe` to an empty permission. The Central middleware is fail-closed for non-Super-Admin users when the mapped permission is empty, so regular users are denied Probe before the handler's own path-scoped `read` ACL check. This is a functional authorization-mapping defect; the intended mapping is `vault.read`.
- The source `FileHandler.Probe` separately validates supported file extensions, blocks dotfiles, applies `h.allowed(..., "read")`, confines resolution to the scan/data roots, and then reads a bounded sample. That handler-level ACL does not remove the need for the middleware route permission.
- The source Central middleware upgrades `download=1` requests from `vault.read` to `vault.download`; the file handler then checks the path-scoped `download` ACL. Preserve both layers when porting.
- Folder endpoints have role-level route permissions (`vault.read`, `vault.manage`, `vault.delete`). The current audit has not yet established complete per-folder source/destination path ACL checks for create, rename/move, and delete. Treat those operations as unverified; do not claim path-scoped folder ACL coverage.

### Required correction and tests before Central ACL can pass

1. Map `GET /api/files/probe` to `vault.read` and retain the handler's path-scoped `read` check.
2. Add middleware tests proving a regular user with `vault.read` can call Probe, a user without it receives 403, and a user with role permission but no path ACL cannot probe a protected path.
3. Add folder-operation tests for create, rename/move (both source and destination), and delete against inherited allow, explicit deny, and default-deny cases.
4. Add authenticated endpoint tests for list, by-name, by-path, upload, download, delete, and symlink/traversal rejection.
5. Port the Central package and route wiring only as a reviewed dependency set; do not transplant the feature branch's entire `main.go` or bypass existing Central session/licensing enforcement.

### Gate status

**Central ACL remains BLOCKED on the integration branch.** The Probe defect is confirmed in the source branch but is not patched here because the integration branch does not yet contain the authoritative Central middleware/package. Applying a standalone permission-mapping edit without that package would create dead code and false confidence. No production authorization behavior was changed in this audit.


## Probe and folder-handler contract verification — 2026-12-27

The earlier note that the Probe route mapping should simply be changed to `vault.read` is not yet accepted as a fix. The source feature branch currently has a regression test that expects a regular user without an explicit mapped permission to receive 403 from `GET /api/files/probe`. The middleware is intentionally fail-closed for an empty permission mapping. Separately, the Probe handler itself performs a path-scoped `read` ACL check and documents that it exposes metadata and reads sample bytes. These two layers are not contradictory if Probe is intentionally Super-Admin-only at the route layer, but the intended product policy is not documented. Therefore, classify this as a **policy decision requiring an explicit contract**, not as a confirmed bug. Do not change it until the owner confirms whether non-admin users with `vault.read` should be allowed to probe paths they can read.

The source `centralvault.FolderHandler` was also inspected. It validates relative paths, confines operations to the Vault root, rejects symlinks, prevents moving a folder into itself/descendants, and refuses non-empty folder deletion. However, it receives only a root path and has no user principal or ACL callback. The Central middleware maps folder routes to broad role permissions (`vault.manage` / `vault.delete`) but does not evaluate the affected path. Consequently:

- Create currently checks the role permission, but not `vault.manage` on the requested destination path.
- Rename/move currently checks the role permission, but not `vault.delete` or `vault.manage` on the source and destination paths.
- Delete currently checks the role permission, but not `vault.delete` on the target path.

This is a confirmed path-level authorization gap in the source feature implementation. The route's role permission is not a substitute for the authoritative per-path ACL.

### Safe implementation contract

Before enabling folder mutations for ordinary users, inject an authorization callback into `FolderHandler` that receives the authenticated principal and normalized Vault-relative path. Require:

- Create: `vault.manage` on the destination path (and verify parent path authorization if the policy defines it).
- Rename/move: `vault.delete` or a dedicated move permission on the source, plus `vault.manage` on the destination; evaluate both before any filesystem mutation.
- Delete: `vault.delete` on the target path.
- Super Admin bypass only through the existing Central authorization contract, never a second local role store.
- Fail closed on missing principal, callback error, unknown path, or ACL-store error.

Tests must prove inherited allow, explicit deny precedence, no matching rule default-deny, source-allowed/destination-denied move rejection, symlink rejection, and that denied operations leave the filesystem unchanged.

### Gate decision

**Folder path ACL is BLOCKED and must be fixed before ordinary users receive folder mutation permissions.** Probe remains policy-unresolved, not patched. No runtime authorization code was changed in this audit.


## Integration branch CI and acceptance checkpoint — 2026-12-27

The current integration branch head is `51cb472c8e023bec04ad78d830c62e6f60bf2a44`. GitHub Actions CI run #175 (`52087790859`) completed successfully for this exact head. All four jobs passed: backend-tests, frontend-tests, lint-and-typecheck, and docker-build. This is a verified CI PASS for the current integration branch, not a release or production acceptance sign-off.

The integration branch is 42 commits ahead of `main`, 0 behind, and the compare API reports 17 changed paths. The changes remain limited to the Explorer, extension registry, associated tests, CI trigger, and this audit report. The original source feature branch remains untouched. The existing PR #54 is associated with the upstream repository's `main` base, not a validated DTIT production release target; do not merge it as a substitute for the DTIT Central Server integration.

### Direct file-serving regression tests

The current integration branch contains direct `GetByPath` tests for inline-vs-download disposition, hidden/unsupported file rejection, and symlink escape rejection. CI passing confirms these tests execute successfully in the backend test job. This validates path confinement and extension filtering only. It does **not** validate Central session authentication, per-user ACL allow/deny, download permission, or audit attribution because the integration branch does not contain the `centralauth` or `centralvault` packages and the file route is not wrapped by Central middleware.

### Phase gate summary

- Explorer core (exact Part Number matching, part grouping, three-pane layout, keyboard navigation, preview selection reset): implemented; branch CI green.
- Extension registry and backend file-serving allowlist: implemented; branch CI green.
- Central Auth / path ACL / folder mutation ACL: not integrated into this branch; BLOCKED.
- Central ACL regression acceptance: BLOCKED; no unauthenticated/user/admin matrix can be truthfully passed here.
- BIOS and reference-image preview/open: intentionally read-only/inactive in the Explorer until the authenticated, ACL-backed serving route is integrated and tested.
- Windows EXE / installer packaging: intentionally deferred until Central security and the remaining acceptance gates pass.

No merge to `main`, no upstream PR merge, and no production installer release is authorized by this checkpoint.


## Owner-approved simplified Library permission policy — 2026-12-27

Per-file/per-folder ACL rule management is not required for shared Library access. Any authenticated Central user may list, search, open, preview, download, upload/copy files, and create/rename folders throughout the shared Library. Only a server-verified Central account with role exactly `super_admin` may delete files or folders. Unauthenticated requests must receive 401; authenticated regular-user delete requests must receive 403 without filesystem/index mutation. The restriction must be enforced in backend routes/handlers, not only by hiding UI controls. Do not trust client-supplied role headers, JSON, query parameters, local storage, or UI state. Preserve existing Central session validation, expiry/revocation, audit logging, license enforcement, accounts, and data.

### Revised L6 acceptance matrix

| Operation | Authenticated regular user | Super Admin |
|---|---:|---:|
| List/search/open/preview/download | Allow | Allow |
| Upload/copy | Allow | Allow |
| Create/rename folder | Allow | Allow |
| Delete file | Deny (403) | Allow |
| Delete folder | Deny (403) | Allow |
| Unauthenticated request | Deny (401) | Deny (401) |

Path-level ACL rule authoring/evaluation is no longer a release requirement for this shared Library policy. The existing Central Auth/session middleware and trusted server-side principal remain mandatory to distinguish Super Admin from regular users. The current integration branch still lacks that middleware; therefore this policy is documented but not yet implemented or acceptance-tested.

### Minimal implementation required

1. Port the existing Central Auth/session middleware and server-verified role principal as a reviewed dependency set. Preserve its database, password hashing, session expiry/revocation, and licensing integration; do not create a second login database.
2. Add a fail-closed server-side helper that permits delete only when the request context principal role is exactly `super_admin`.
3. Apply it to file DELETE and folder DELETE before any filesystem, databank, or index mutation. Authenticated regular users may still upload, read, download, create and rename folders.
4. Test regular-user DELETE file/folder -> 403 and unchanged data; Super Admin -> success; unauthenticated/expired/revoked session -> 401; spoofed role header/body -> no escalation.
5. Verify audit attribution for allowed and denied delete attempts.

Do not mark L6 complete until these tests pass against the integrated Central Auth middleware. Do not merge or release while any delete endpoint lacks server-side Super Admin enforcement.
