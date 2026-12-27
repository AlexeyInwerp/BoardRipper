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
