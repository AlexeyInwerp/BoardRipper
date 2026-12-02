# Fork adoption — implementation plan

**Start: Saturday 2026-12-06, afternoon** (after the weekly usage reset). Nothing
below is to be started before then; this document is the hand-off.

Decided 2026-12-02 from the fork survey (all 19 forks compared against main) and
the two mockups:

- `docs/specs/2026-12-02-search-tab-sort-group-mockup.html`
- `docs/specs/2026-12-02-fork-decisions-mockup.html`

Decisions taken by Alexey: the suggested defaults stand; spot rows in worklists
are wanted; every fork whose work is used gets credit; the fork owners are told
their work landed and asked to use issues or pull requests next time.

Source branches, fetched locally as remotes:

| Remote | Branch | Owner | What |
|---|---|---|---|
| `fork-IvanLev` | `claude/altium-component-comment-wvcq27` | [@IvanLev](https://github.com/IvanLev) | Altium parser fixes, part number / manufacturer, Search-tab sort/group, board-side settings |
| `fork-rilya888` | `assistant/deeplink` | [@rilya888](https://github.com/rilya888) | `?board=&net=` deep link |
| `fork-ampereFX` | `feature/board-markers` | [@ampereFX](https://github.com/ampereFX) | position markers (identity + clustering taken, UI re-done as worklist rows) |
| `fork-ampereFX` | `feature/image-pcb-overlay` | [@ampereFX](https://github.com/ampereFX) | photo overlay (spec only this round) |

Rule for all of it (memory `fork-contributions-landing`): cherry-pick with `-x`
where a commit applies as-is, re-implement to our design where it does not, and
review every line either way. Nothing is merged.

---

## Phase A — Altium parser (cherry-pick + adapt)

Release type: third digit (Docker + lite, `--no-desktop`).

1. `git cherry-pick -x dcf71afd` — Regions6: vertex layout per stream, `ISBOARDCUTOUT`
   cutouts not drawn as copper, optional geometry streams guarded. Applies cleanly.
2. `git cherry-pick -x ce2e2950` — pads on paste/mask/overlay/mechanical layers are
   not pins (copper, plane or Multi-Layer only, as KiCad). Applies cleanly.
3. **Adapt, not cherry-pick,** `61de44b7` (PrimitiveParameters → part number /
   manufacturer). It conflicts only because main has since added
   `PartMeta.partNumber` / `manufacturer` for KiCad, EAGLE, FZ and Mentor. Take:
   - `altium-records.ts` / `altium-pcb-parser.ts` / `altium-assembler.ts` /
     `altium-types.ts` changes (the stream reader, the name matching, the
     UNIQUEID join with index fallback) onto our existing fields.
   - The `docs/formats/ALTIUM_PCB_FORMAT.md` section on the stream layout.
   - The fixture `tests/fixtures/altium-comments.PcbDoc` + `make-altium-fixture.cjs`
     and the parser spec additions.
   - Skip its UI half (Info panel rows, search) — our Info panel already shows
     `partNumber` / `manufacturer` from the KiCad work; verify, do not duplicate.
   - Skip `82266491` ("Comment as Value"): main already sets `meta.value = comment`
     (`altium-assembler.ts:96`).
4. One `PARSER_VERSION` bump for the three (not three bumps).
5. Verify on the local Altium corpus (`samples/` — check what is there; the fork's
   own oracle was Shuriken_PDB.PcbDoc which we do not have). Every board that
   opened before still opens, pin counts of parts with thermal pads drop where
   paste copies were counted, `partNumber` populated on boards that carry
   parameters. Record the counts in the commit body.
6. `npm run i18n:extract && npm run i18n:fill && npm run i18n:check` (the parser
   warnings are Debug-log English and need nothing; the check still has to pass).

Commit messages: the cherry-picks keep IvanLev's text plus the `-x` line; the
adapted commit says "Based on IvanLev/BoardRipper 61de44b7" in the body.

## Phase B — Search tab: sort and group

Design: the right-hand column of the sort/group mockup.

1. Take `store/part-list-order.ts` and `part-list-order.test.ts` from the fork as-is
   (`git show fork-IvanLev/...:src/frontend/src/store/part-list-order.ts`), header
   comment credits the origin. Keep the localStorage keys
   `boardripper-part-list-sort` / `-group`.
2. Replace the label maps with `msg()` keys (`sidebar.search.sort.ref`, …); keep
   the `PartSortKey` / `PartGroupKey` unions as the identity.
3. UI in `BoardSidebar.tsx` ▸ `SearchTab`:
   - two pills in the Components section header (`search-order-sort`,
     `search-order-group` test ids), lit when a grouping is on; both open one
     `QuickMenu` with a *Sort by* and a *Group by* section (radio rows).
   - group headers in the Layers-tab style (`.search-group-head`): title = the
     value, package beside it when every member shares one, count chip right;
     member rows indented, no per-row chevron inside a group; fold state keyed
     `${group}:${key}` as the fork does.
   - the value is **not** repeated in rows while grouping by it; otherwise the row's
     middle shows value or part number (`.result-value`, monospace, truncated).
   - the 400-row cap counted across groups (fork's `budget` loop).
   - `{n, plural, one {# pin} other {# pins}}` — the row says "1 pins" today.
4. The Search tab's own filter also matches `meta.value` / `meta.partNumber`
   (fork `1ad58ef7`); the ribbon field already does via the loose-match work —
   confirm, do not add a second rule.
5. Manufacturer: row text only, no sort/group entry (open question in the mockup;
   default to the smaller set, add later on request).
6. E2E `tests/search-tab-order.spec.ts` on the public KiCad sample: natural order
   (R2 before R10), group by value with a folded group, cap across groups, the
   pills persist across reload. Unit tests travel with the module.

## Phase C — Board side settings

1. `routingFollowsSide` (default **on**): outer copper layers follow the shown side
   on formats with layers but no per-layer navigation; inner layers start hidden;
   Top+Bottom shows both; a lit net still draws its whole route. Take the fork's
   `layer-store.ts` outer-layer lookup (`outer-copper-layers.test.ts`) and the
   `activateScene` ordering fix (layer visibility ran before `this.board` was set
   — pass the board in). A manual toggle in the Layers tab wins until the tab
   closes. Hint row at the foot of the Layers tab: "Outer layers follow the shown
   side · Change" → Settings.
2. `bottomFlip` setting (`'vertical' | 'horizontal'`), **default `'vertical'`** =
   today's behaviour, so no existing install changes. Fresh installs: offered on
   the start page next to the scroll-binding matrix, not forced. The ⋯ menu's
   flip-axis item and `file-view-prefs` keep winning per board.
3. Settings ▸ Input ▸ Navigation ▸ **Board side** card for both.
4. Tests: adapt the fork's `board-side-defaults.spec.ts` (it measures the flip on
   screen, the right oracle) for both defaults; `butterfly-layers.spec.ts` change
   (Butterfly puts back exactly the routing that was showing); the unit tests.
5. CLAUDE.md note under Key Architectural Decisions.

## Phase D — Deep link

1. Take `deae5977` (`openDeepLink` in `store/file-actions.ts`, called from `App.tsx`
   on boot): routed through `loadLibraryBoard`, explicit toasts for unknown /
   ambiguous board or net. Cherry-pick `-x`, then:
   - guard with `hasHttpBackend()` (lite/offline: ignore, log once);
   - `history.replaceState` to drop the parameters after use so a reload does not
     re-fire;
   - extend: `part`, `pin`, `side` through `focusPart` / `selectPin` / `setSide`
     (the MCP drive-UI paths), `file=<library id>` as the exact alternative to
     `board=`. A link naming nothing to light just opens the board.
   - run it after the folder-library / session restore so it wins the active tab.
2. Not taken: `?client=` (MCP identity from URL), the `/api/.../nets` export and
   its `board_key` precedence commits (rilya888's own catalog consumer).
3. Docs: a short section in `README.md` ▸ MCP / integrations ("Linking into a
   board"), and `docs/specs/2026-12-06-deep-link.md` with the parameter table.
4. E2E `tests/deep-link.spec.ts`: public KiCad sample in a mocked library,
   `?file=&net=`, `?board=&part=&pin=`, ambiguous board → toast, parameters gone
   from the URL afterwards.

## Phase E — Spot rows in worklists (feature release, second digit)

Spec first: `docs/specs/2026-12-06-worklist-spot-rows.md`, then build.

1. **Model** (`store/worklist-doc.ts`): `StoredSpot { id, name, note, mark, side:
   'top'|'bottom'|'both', x, y (0..1 of the subboard's bounds), boardKey,
   subboardKey, net?, at, removed? }` in a new `spotEntries: StoredSpot[]`.
   `mergeDocs`: newest `at` wins per id, tombstones as for parts. Check the Go
   `worklists/` package and `desktop/worklist-files.js` store the document opaque
   (no shape validation) — if either validates, add the field.
2. **Identity**: take the fork's `markers/board-identity.ts` (file key, relative
   point ↔ board point) and `subboard-key.ts` (quantised geometry hash of a board
   pack's subboard) into `store/worklist-spot-identity.ts`, with its tests. This is
   what makes a spot survive a re-export, a pack selection and a second file of
   the same board.
3. **Renderer**: a spot pass in the existing worklist drawing (`tabWorklist()`
   sites in `BoardRenderer.ts`): dot on the point, ring in the mark colour, count
   badge where several cluster at this zoom — take `marker-rendering.ts`
   (`clusterMarkerPoints`, `markerAtScreenPoint`) as-is. Hit-test before parts so
   a spot on a part is clickable; hover tooltip name · net · side.
4. **Context menu**: "Mark this spot" on empty board and on a part
   (`contextMenuStore.showBoard` carries the board point already); side = the shown
   side, "both" offered only when both sides are visible; name defaults to the
   nearest part's refdes or the net under the pointer; opens the row in the
   Worklist tab for the note.
5. **Worklist panel**: third row kind in `WorklistRow` (`kind: 'spot'`): round mark,
   ◎ glyph, side on the right, click flies to the point (`centerOnWorld`), the
   mark cycle and note as for parts. Header ‹ › step parts → nets → spots.
6. **Minimap** worklist mode marks spots; `store/minimap-worklist.ts` step rule
   includes them.
7. **MCP**: `worklist_read` returns `spots`; `board_tabs` unchanged.
8. **Slide PNG**: spots captioned like parts (`layoutCaptions`), name on line one.
9. Tests: unit for model merge + identity, E2E `tests/worklist-spots.spec.ts`
   (public KiCad sample, backend on :1336 as `worklist-documents.spec.ts`).

## Phase F — Photo overlay: spec only

`docs/specs/2026-12-06-photo-overlay-design.md`: what the fork built (reference
implementation: `fork-ampereFX/feature/image-pcb-overlay`), what we keep as-is
(`photo-overlay/homography.ts` + tests; the calibration-pair UX; server storage
per board key and side with a lite/IndexedDB fallback), what changes (Layers-tab
rows instead of a panel, library DB instead of its own tables, English, the
lifecycle controller folded into per-tab render state). Ends with a go / no-go
and a release slot. No code this round.

## Phase G — Credits, outreach, release

**Credits (same shape as the sjohnson / 2R / pigeon entries):**

- `README.md` ▸ *Credits & references*: one bullet each for IvanLev (Altium
  parser fixes and PrimitiveParameters, Search-tab ordering, board-side rule),
  rilya888 (deep link), ampereFX (position markers → spot rows; photo overlay
  under review), with fork links.
- `THIRD_PARTY.md`: a section per fork under the existing fork precedent
  ("Chinese interface seed — yueqihe/BoardRipper"): AGPL-3.0 fork, what was taken
  verbatim (file list) and what was re-implemented from it, attribution kept.
- Source: a header comment on every file taken as-is (`part-list-order.ts`,
  `worklist-spot-identity.ts`, `homography.ts` later) naming the fork and commit.
- Commits: `cherry-pick -x` lines; "Based on <fork> <sha>" in adapted commits.
- Release notes of the release that ships A–D: a *Thanks* paragraph.

**Telling them.** None of the three opened an issue or PR, so there is no thread
to answer in; a GitHub `@mention` is the one channel that notifies all of them.
One issue on our repo, opened after the release that carries their work:

> **Work adopted from forks — thank you**
> @IvanLev, @rilya888, @ampereFX — your branches were reviewed and landed in
> vX.Y.Z: … (one line each, with the commit or spec link). Credit is in the
> README and THIRD_PARTY.md.
> Next time please open an issue or a pull request against this repo, even for a
> draft: a fork on its own is invisible until someone goes looking (these were
> found by a survey of all forks, weeks after they were pushed), and a PR gets a
> review and a faster path in. Cherry-picks keep your authorship either way.

GitHub writes are denied in auto mode on this machine (memory
`github-writes-blocked-in-auto-mode`): prepare the text, hand the `gh issue
create` command to Alexey, or he grants access for that one call.

**Release order:**

1. A + B + C + D → pre-flight on rd-nas:1234 (`scripts/devdeploy.sh --head`, memory
   `preflight-on-1234-before-release`), Alexey tests, then one third-digit release.
2. E → next second-digit release with the desktop build (Node 22 for the packager).
3. F → spec, decision, then its own slot.

## Checks before any commit

- `npm run i18n:extract && npm run i18n:fill && npm run i18n:check`
- `npx tsc --noEmit`, `npm run lint`, unit tests, the named E2E specs (Chromium;
  the Altium corpus specs skip without `samples/`).
- Compare the failing E2E **set** against a `main` worktree, not the count
  (memory in CLAUDE.md: 291 of 681 fail on a bare checkout).
- Commit at each phase boundary; never chain a release onto an untested fix.
