# DTIT Intelligent Library Workspace — Engineering Plan

Status: implementation branch created; design/audit baseline
Branch: `feature/intelligent-library-workspace-v1`
Base: `7bcafa2b21236b4e07911a015e3d73db420d438e`

## Goal

Make the Library the primary motherboard-part workspace. A selected part number groups its BoardView, schematic, BIOS/firmware, reference images, and supporting files in one place, while preserving existing physical paths and server-authoritative access controls.

## Repository audit findings

- The current Library UI is `src/frontend/src/panels/LibraryPanel.tsx` and already supports multiple views (History, Board#, Folders, Model, PDF search) rather than a single flat browser.
- The existing file model in `src/frontend/src/store/databank-store.ts` already has `file_type` values for `board`, `pdf`, `bios`, and `image`, plus `board_number`, `manufacturer`, `model`, `format_id`, `path`, and optional `content_hash`.
- The backend scanner in `src/backend/databank/scanner.go` uses a server-managed extension registry and extracts metadata; this remains authoritative.
- The backend board matcher in `src/backend/boarddb/matcher.go` extracts known ODM board numbers from filenames.
- The current UI has a separate `FileDetailPane`, and existing open flows route PDFs and board files to their established viewers. Those flows should be reused rather than replaced.
- Local-folder scanning and server-backed databank access are distinct modes. The new workspace must not bypass either mode's current permission and path handling.

## Proposed workspace

Three resizable, collapsible panes:

1. **Folder Tree** — existing folder hierarchy and storage roots; show Local/Central/Shared as source labels only when the source is known from existing state.
2. **File List** — files for the selected folder or Part Number, with type filters, sorting, match status, and source location.
3. **Preview / Details** — safe preview for supported formats and metadata for all files. Reuse existing PDF, BoardView, BIOS read-only, and image viewers.

The panes must be keyboard accessible and retain a usable narrow-window fallback (stacked or tabbed panes).

## Part Number workspace model

A Part Number workspace is a virtual grouping over indexed records, not a forced physical directory migration.

Grouping priority:
1. Exact normalized board/part number already present in indexed metadata.
2. Exact board number extracted by the existing backend resolver.
3. Exact normalized filename token.
4. Fuzzy filename similarity as a candidate only; never silently bind or move files.

Each result must explain its match reason. Fuzzy/ambiguous matches require explicit user confirmation. Manufacturer alone is never sufficient to associate a file.

## Physical folder convention (optional, user-controlled)

For newly organized libraries, recommend:

```text
<Library Root>/<Manufacturer>/<Part Number>/
  01_BoardView/
  02_Schematic/
  03_BIOS/
  04_Images/
  05_References/
```

This is a convention, not an automatic migration. Existing folders and paths remain unchanged by default. Any future organizer must be a separate preview-first, admin-authorized copy workflow with hash verification and rollback; no automatic move/delete in this phase.

## Security and compatibility invariants

- Do not change Central Server ACL, authentication, TLS, license identity, session handling, or server-side extension policy.
- Do not construct direct filesystem paths from untrusted UI search text.
- Fetch/open/download through existing authorized APIs and established file actions.
- Do not reveal inaccessible file names or metadata through cross-user search.
- Keep BIOS/firmware preview read-only; never execute or modify firmware.
- Keep existing BoardView and PDF open functions and panel routing.
- Do not rewrite or relocate existing library data.
- Local and Central storage must remain distinguishable; never imply a file is local when it is server-backed.

## Implementation sequence

### L1 — Explorer shell
- Introduce the three-pane layout around existing Library state.
- Reuse current tree, list, selection, and details components.
- Persist pane widths/collapse state locally; provide reset-to-default.
- Keep current tabs and PDF text search behavior intact.

### L2 — Part Number workspace
- Add exact-match grouping from existing indexed metadata.
- Add explicit match-reason labels and safe candidate grouping.
- Do not add new backend permissions or mutate bindings during search.

### L3 — Preview integration
- Reuse established BoardView/PDF open actions.
- Use existing read-only BIOS and image preview component where supported.
- Provide metadata-only fallback for unsupported types.

### L4 — Validation
- Unit tests for normalization, exact grouping, ambiguous candidates, and source labels.
- UI tests for pane selection synchronization, keyboard access, responsive layout, and existing tab regressions.
- Backend regression tests proving the extension policy, file authorization, and existing matcher behavior are unchanged.

## Acceptance criteria

- Selecting a Part Number shows its BoardView, PDF schematic candidates, BIOS files, and images together when present.
- Exact matches are deterministic and explainable; fuzzy matches are visibly candidates only.
- Selecting a file updates the preview/details pane without opening or downloading it.
- Double-click/Open uses the existing authorized viewer route.
- No existing file is moved, renamed, deleted, or reindexed by merely opening the new workspace.
- Existing Central ACL and local-folder behavior remain unchanged.
- Existing Library, PDF search, BoardView, BIOS, image, and permission tests continue to pass.
