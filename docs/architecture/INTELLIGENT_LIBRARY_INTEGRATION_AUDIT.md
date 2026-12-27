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
