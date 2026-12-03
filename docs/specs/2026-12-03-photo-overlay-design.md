# Photo overlay — a photo of the real board under the boardview

**Status:** spec only (2026-12-03). No code this round. Decision pending: go / no-go
and a release slot.

## Origin

ampereFX/BoardRipper, branch `feature/image-pcb-overlay` (one commit,
5bc34b31, 2026-09-23, 59 files, ~13,000 lines, German UI and comments). Found in
the fork survey of 2026-12-01; shown in `docs/specs/2026-12-02-fork-decisions-mockup.html`
section 4. Fetched locally as `fork-ampereFX/feature/image-pcb-overlay`.

## What it does

Import a photo of each side of a board. Click 4 to 12 point pairs — a place on
the boardview, the same place on the photo (fiducials, corners, mounting
holes). A homography maps the photo onto the board; it is drawn under the
parts at an adjustable opacity, per side. The use: the stain, the burn mark,
the missing part on the *real* board, with the boardview's names on top.

## What the fork built, and what is worth keeping as-is

| Part | Fork | Keep |
|---|---|---|
| Homography | `photo-overlay/homography.ts`: DLT with Hartley normalisation, 4–12 pairs, collinearity and rank checks, RMS / max reprojection error in board units, warnings above a threshold; `homography.test.ts` | **As-is.** Competent, tested, pure. |
| Calibration UX | `components/photo-overlay/CalibrationDialog.tsx` (764 lines): two panes (board / photo), numbered pairs, live preview, undo, "at least 6 pairs recommended", the error shown as a number | The *flow* as-is: pairs, live error, undo. The component re-done (English, our dialog styles). |
| Session | `photo-overlay/calibration-session.ts` (549 lines): the pair list, add / remove / move, validity | Logic as-is, English. |
| Storage | Go package `backend/boardphotos/` (store, service, image validation; staged install with backup and undo; its own tables added to `databank/db.go`); handlers under `/api/board-photos/…` | **Shape yes, tables no**: one asset per (board key, side) with calibration JSON, under `<dataDir>/photos/`, rows in the library database next to bindings rather than a parallel schema. Lite / offline: IndexedDB. |
| Lifecycle | `photo-overlay/board-lifecycle-controller.ts` (364 lines) re-attaches the overlay when a tab switches or a board reloads | **Fold into the renderer's per-tab state** — the renderer already has a scene per tab; a controller beside it is the second-state-machine shape that bit the marker fork too. |
| UI | `PhotoOverlayPanel` / `PhotoOverlayCard` (own panel: import drop zone, visibility, opacity, recalibrate, remove) | **Re-done as Layers-tab rows** (mockup section 4): `Photo · Top` / `Photo · Bottom` under the copper layers, eye toggle, opacity slider on the row, "Add…" when empty, right-click Recalibrate / Replace / Remove. Drag-drop of a JPEG onto the board with the Layers tab open imports. |
| Rendering | Image sprite under `scene.root` with the homography as a 3×3 transform; the fork projects the quad | Pixi `Sprite` with a `Matrix` set from the homography's affine part is not enough (a homography is projective). Use a textured quad with per-vertex UVs through a `Mesh` — or pre-warp the photo once on a Canvas2D into the board's frame and show that bitmap. The second is simpler and the photo is static; measure memory on a 12 MP phone photo (48 MB RGBA — downscale to ≤ 4096 px a side). |
| Identity | Board key per the databank | Use the **spot identity** (`worklist-spot-identity.ts`, file key + geometry hash) so a photo calibrated on one export follows the board to the next, and sits on the right member of a pack. |

## Open questions for the go / no-go

1. **Who uses it.** A repair tech with a bench camera, or someone documenting a
   board remotely. The first wants it fast (phone photo → 4 clicks → done); the
   second wants precision. The fork optimises for the second.
2. **Server or local.** The fork stores on the server (every browser of the
   install sees the photo). That is right for a shop; the desktop app and lite
   need the IndexedDB fallback the fork also has.
3. **Scope of a first release.** Top side only, one photo, no recalibration
   UI beyond "replace" — is that enough to learn whether anyone uses it?
4. **Licensing / size.** Photos are user data, never in the library sync; the
   per-file size cap (fork: 25 MB) and a total cap per install.

## Estimate

Taking the homography + session logic as-is and re-doing the UI as Layers-tab
rows with the Canvas2D pre-warp: a second-digit release's worth (~1,500 lines
plus the Go storage), tests from the fork adapted. Pre-flight on :1234 with a
real board and a phone photo before anything else.

## If no

Tell ampereFX the branch was reviewed, what was learnt from it, and that the
feature is parked — with the reason.
