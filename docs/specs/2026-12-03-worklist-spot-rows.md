# Worklist spot rows — marking a place on the board

**Status:** shipped on `feat/fork-adoption`, 2026-12-03. Origin: ampereFX/BoardRipper
`feature/board-markers` (position markers with a Markers tab and an IndexedDB
store); decision of 2026-12-02 (`docs/specs/2026-12-02-fork-decisions-mockup.html`,
section 3): the feature yes, as a third kind of worklist row, not a second
storage system.

## What it is

A worklist row that is neither a part nor a net: a **point** on the physical
board with a name, a note and a mark ("corroded via left of U7", "lifted pad",
"reflow here"). The worklist already marks parts and nets, is a document that
syncs between tabs and devices, is exported, stepped through with ‹ ›, drawn on
the minimap and read over MCP — a spot gets all of that for free.

## Model (`store/worklist-doc.ts`)

```ts
interface StoredSpot {
  id: string;                         // 'sp-…', the row's identity across merges
  name: string; note: string; mark: WorklistMark;   // the part vocabulary
  side: 'top' | 'bottom' | 'both';
  x: number; y: number;               // fractions of the sub-board's bounds
  boardKey?: string;                  // file key name:size:lastModified of the file it was set on
  subboardKey?: string;               // geometry hash '<sha256>#<occurrence>'
  net?: string;                       // the net under the pointer when set
  at: number; removed?: number;       // same merge rules as parts: newest at wins
}
WorklistDoc.spotEntries?: StoredSpot[]   // absent in older documents, read as []
```

`mergeDocs` merges spots by id (`mergeRows`); `normalizeDoc` fills the list and
drops junk rows; the Go `worklists/` store and the desktop `worklist-files.js`
keep documents opaque, so neither needed a change; `worklist_read` over MCP
returns the raw document and therefore the spots.

## Identity (`store/worklist-spot-identity.ts`)

Taken from the fork's `board-identity.ts`, `subboard-key.ts`, `subboard-geometry.ts`,
folded into one module, unit-tested. The hard question a point raises is *which
board*: a re-export of the same board is a different file; an XZZ pack holds two
or three boards in one file; "the same board" may be open from two files. The
answer is a hash of the geometry only — outline contours (independent of start
point and winding), test nails, drill holes, pin pads, free pads and vias,
translation-normalised and quantised to 0.001 units; names, nets, paths and
format are never read. Identical sub-boards in one pack are told apart by
placement (`#0`, `#1`). The keys are computed once per `BoardData`
(`subboardKeysFor`, async via `crypto.subtle`); until they are, a spot on the
file it was set on resolves through its `boardKey` on a single-board file.

Resolution (`worklistStore.spotRows`): the spot lands where its `subboardKey`
names a sub-board of the open file; else, with a matching `boardKey` on a
single-board file, on that board; else the row is `unresolved` ("another
board") — listed, not drawn.

## Where it shows

- **Context menu** ("Mark this spot", `menu-mark-spot`): every board right-click
  now carries `boardSpot` (board coordinates in the top root's frame; in
  Butterfly the bottom half's frame when the click lands there) and the shown
  side (`top` / `bottom` / `both` when both are shown). A right-click on bare
  board, which used to open nothing, opens the menu with this one item. The
  name defaults to "Near U7" on a part, the net name on a pin, else "Spot".
- **Board**: `redrawMultiHighlight` draws a dot on the point and a ring in the
  mark colour (screen-px sized), whether or not the Highlight toggle is on —
  the mark is the spot's only presence. Hovering it shows name · note · side ·
  net in the pin tooltip. Spots on a hidden side are not drawn; in Butterfly
  bottom-side spots are not drawn (the marks layer lives in the top root).
- **Worklist panel**: third row kind in `WorklistRow` — round mark button
  (part marks cycle), a pin glyph where parts have the water flag, the name
  in the UI font, the side as a small tag, the note as for parts; a click
  flies to the point (`boardStore.focusPoint`, which also shows the spot's
  side). ‹ › steps parts → nets → spots. "Spots" section header when mixed.
- **Minimap**: worklist mode marks spots as dots; `s:<id>` keys in
  `minimap-worklist.ts`, so the map's ‹ › and bare ← / → reach them.
- **MCP / AI**: `aiSnapshot` carries `spots`; `worklist_read` returns the raw
  document.
- **Navigator / summaries**: `WorklistSummary.spots`.

## Not done (this round)

- Clustering of nearby marks at low zoom (the fork had it; needs a count badge
  in the Pixi layer).
- Spots in the slide-mode captions and in the clipboard text format (the format
  has a parser to keep in step).
- Spots on a pack's bottom half in Butterfly.

## Tests

`store/worklist-spot-identity.test.ts`, `store/worklist-spots.test.ts` (merge),
`tests/worklist-spots.spec.ts` (bare right-click → row + mark + tooltip + mark
cycle; right-click on a part names the spot; the document survives a reload).
