# Board names in the library — review and a vetting pipeline

Date: 2026-11-29. Measured against the main library on rd-nas:1336 (index pulled in full,
118,488 rows) and `Board Database/boards.db` (3,977 boards). The earlier classifier
pipeline under `scripts/` (April–May 2026) was read, not re-run. A local 7B model was
benchmarked on real library paths for the stage-2 question.

## 1. What the library holds

| | files | after collapsing byte-identical copies |
|---|---|---|
| boards | 31,416 | 21,340 |
| PDFs | 87,072 | — |

Board files by area (distinct content): PC motherboards 9,141, laptops 6,709, phones
~4,500 in 1,744 leaf folders, graphics cards 430, consoles/drones/other ~150.

`resolution_status` on the 31,416 board rows:

| status | rows | what it means in practice |
|---|---|---|
| `resolved` | 3,263 | a boards.db row was found — but 1,052 of these carry a model that reads `(unsorted-quanta — TODO: curate)` |
| `pattern_matched` | 28,141 | a brand was guessed; 26,059 of them have **no board number at all** |
| `unresolved` | 12 | |

So the honest numbers are: about 2,200 boards have a vetted-looking identity, about 1,050
have a code but a placeholder model, and about 28,000 have a brand taken from the folder
name and nothing else. `manufacturer` is filled on 31,396 rows, but 7,238 of them say
`xzz` and 428 say `boards_stuff` — top-level folder names, not brands.

Where the codes are (distinct content, by whether the ODM regexes find a code):

| area | code in filename | code only in folder | no code |
|---|---|---|---|
| laptops | 2,548 | 34 | 4,127 |
| PC motherboards | 594 | 3 | 8,544 |
| graphics cards | 57 | 192 | 181 |
| phones (all brands) | ~90 | 0 | ~4,400 |
| boards_stuff | 276 | 35 | 359 |

The "no code" bucket is not unknown boards. For PC motherboards the file stem **is** the
model (`Z77X-UD5H_10B.tvw`, `Asus H61M-A_1.02.fz`), for phones the leaf folder is the model
(`Phones/HUAWEI/Mate Series/Mate60/…`), for ASUS laptops the stem is the model plus the
60N code. The regexes were written for ODM codes and never for these shapes, so the
scanner has no rule that reads them, and the row stays at "brand from folder".

## 2. How a name is produced today

`databank/metadata.go` ▸ `ExtractMetadataWithBoardDB`, in order: ODM regexes on the
filename, then on the path (`boarddb/odm.go`, 19 patterns); `boarddb.Resolve` on each hit
(exact, prefix, Apple revision stripped, `NMD821`→`NM-D821`, `board_aliases`); then a
token-by-token alias lookup; then keyword fallback (brand keywords, iPhone/iPad names, the
ASUS `[A-Z][A-Z0-9]{3,8}[A-Z]` rule, else the top-level folder becomes the brand).

The result is written into `files.board_number / manufacturer / model / board_manufacturer /
board_uuid / resolution_status`. Three properties of that store matter for any vetting:

1. **There is no provenance.** A row cannot say whether its model came from a regex, from
   boards.db, from the LLM run in May, or from a person typing it into "Edit metadata".
2. **There is no override.** When boards.db changes or `resolverLogicVersion` is bumped,
   every unchanged file is re-resolved and `UpdateFileResolution` overwrites whatever is
   there (`scanner.go:585-605`). A manual correction survives until the next re-resolve.
3. **Identity is per file, not per board.** 10,076 of the 31,416 rows are byte-identical
   copies of another row, and many more are the same board in a second delivery
   (`.pcb` + `.tvw`, or revision folders). Every one is resolved and would be reviewed
   on its own.

The "index conversion dictionary" that exists is boards.db itself: 3,977 boards, 41
`board_aliases`, 3 `model_aliases`, plus the hand-curated `apple-boards.ts` (~190 Apple
boards). Its sources: `filename-scan` 2,713 (codes harvested from filenames, model
unknown), `filename-list-llm` 1,024 (qwen3:8b from filename only, May 2026), the rest
from Apple lists and wikis. 2,337 of its boards still sit under a placeholder model.
It is a dictionary of **codes**, not of names: it can turn `NM-B061` into "X270", it has
nothing to say about `Z77X-UD5H` or `Mate60`.

## 3. Findings

1. **The hard part is not the 21k files, it is deciding the unit.** Identity should be
   stored once per *board*, with the files pointing at it. A board here is: same leaf
   normalised stem (revision, `boardview`, `PCB layer`, `YiDianTong`, `RTE` stripped) or
   the same bytes. Counting folder + stem gives 18,211 keys over the 21,340 distinct files — stems do not
   collapse much because XZZ already puts one board per file — but for phones it is
   1,744 folders, and for laptops the ODM code groups deliveries that the stem does not.
   Expect **roughly 15,000 review items** after both groupings, not 31,000.
2. **Most of the library needs no research, it needs a reader.** PC motherboards and
   phones (about 13,500 items) carry brand, model and revision in the path. A
   deterministic parser per area (folder = brand, stem = model, trailing `_1.02` /
   `R1.0` / `-1.1` = revision) will name them with high confidence and no model call.
   This is where the earlier work stopped short: it only ever looked for ODM codes.
3. **Laptops are the research class.** ~4,100 laptop boards have a code the regexes do not
   catch (ASUS `60NB…`, Wistron `11005-sa`, Dell project names like `ROCKET_BSW`,
   `PL5TU1B`) or a code with no model next to it. Mapping a code to the laptop it fits
   needs an outside source — the May pipeline used DuckDuckGo/Bing/Tavily snippets and
   got brand right but the full triple on only 71 % of the rows it promoted.
4. **A local 7B model is too slow and too weak to be the per-row worker.** Measured on this
   Mac (M1, 16 GB, Ollama, `qwen2.5:7b-instruct` Q4, JSON-schema output, 15 real paths):
   **~10 s per row** (log: `2026-11-29-board-name-vetting-bench-qwen7b.log`), i.e. ~42 hours for 15k items on this machine, and the output is
   below the regexes — it returned `LAD781PR10-0913RTE` as a board number where the
   regex reads `LA-D781P` (Compal), left `brand` null on an ASRock path with "ASRock" in it
   once and filled it the next time, and twice answered `kind` with the whole enum string.
   `gemma3:12b` would be slower still at 8 GB. The right use of a local model is narrow
   (finding 5) — not the backbone.
5. **Each stage should do what it is cheapest at.** Rules read the path. A local model
   is good at one thing here: turning a path plus a few search snippets into a
   *candidate list with evidence*, offline, for the laptop class only (~4,000 items at
   10 s = 11 hours overnight, acceptable once). A frontier model is good at *judging*
   a candidate list and is cheap at it (section 5). A person is good at the residue.
6. **Apply must go through a provenance store, or the next scan undoes it.** Finding 2 of
   section 2 is the blocker for every stage: without a table that the resolver consults
   first and never overwrites, the review output lives in a JSON file.
7. **The review surface exists already in pieces.** `MetadataEditModal` edits three free
   text fields; `DatabaseEditorPanel` is read-only. Neither shows a confidence, a
   source, or a candidate list. The human round needs a view of *proposals*, not an
   editor of fields.

## 4. The pipeline

Four stages, each writing proposals into one table; nothing writes `files.*` directly.

### 4.0 The store (first, because everything else depends on it)

New table in `databank.db`:

```
board_identity(
  key           TEXT PRIMARY KEY,   -- content_hash when known, else the normalised filename stem;
                                    -- never the folder (folders get renamed and hold many boards)
  brand, family, model, model_number, board_number, odm, revision, kind,
  board_uuid    TEXT,               -- boards.db row when one matches
  confidence    REAL,
  source        TEXT,               -- rule:<name> | local:<model> | claude:<model> | human
  status        TEXT,               -- proposed | approved | rejected
  evidence      TEXT,               -- JSON: which path tokens / snippets / candidates
  proposed_at, decided_at, decided_by
)
file_identity(file_id → key)
```

Rules: the resolver reads `board_identity` where `status='approved'` before any regex and
copies it into the `files` columns; re-resolve never touches a file whose key has an
approved row; "Edit metadata" writes a `human` row instead of the file columns; the
`source` is shown wherever the name is shown. An export of the approved rows (brand,
model, board_number, aliases) is what feeds boards.db — the dictionary grows from
approved library facts, not the other way round.

### 4.1 Rules (deterministic, all areas)

One parser per library area, chosen by path prefix, each returning fields + which rule
fired:

- **PC motherboard**: brand = brand folder (ASUS, GIGABYTE, MSI, ASRock, server/ASUS);
  model = stem with revision stripped; revision = trailing `_1.02` / `-1.1` / `R1.06` /
  `v1.0`; chipset folder (`LGA 1155 series/77`) kept as evidence. MSI `V093`/`MS-7926`
  codes stay codes with `model` empty — those go to 4.2.
- **Phone**: brand = second folder (HUAWEI, Vivo, …), model = leaf folder name (series
  folder as family), board code = the token after the model in the stem (`Mate60-HL1FLSSR`),
  variant = `sub`/`MB+SUB`/`FaceID`.
- **Laptop**: existing ODM regexes extended with ASUS `60N[A-Z0-9]{5}-MB…`, Wistron
  `\d{5}-sa`, Lenovo `NM`/`NS`/`NB` without hyphen, Dell project names; model from the
  folder when it is model-shaped (`Y7000-2019-PG0`, `YogaC740-15IML`, `510-14&15ISK`),
  else empty.
- **Graphics card**: brand folder, MSI `V###`/`MS-V###` and ASUS `60PA…` codes, model
  from stem (`GTX750-2GD5`).
- **Apple**: unchanged (`820-` + apple-boards.ts + boards.db).

Confidence is rule-assigned, not guessed: folder brand + stem model + revision = 0.9;
code only = 0.5; brand only = 0.2. Everything ≥ 0.85 is written `proposed` and goes
straight to the human list as a bulk-approve group (section 4.4), skipping 4.2 and 4.3.
Expected: 12–13k items leave here.

### 4.2 Local research (the local model, laptop class only)

Input: items with a code and no model, or no code and a non-model-shaped folder
(~4,000, mostly laptops and MSI motherboard codes). Per item: 1–2 web searches with
the existing `scripts/lib/board_search.py` (cached to disk, as it already supports), then
one local-model call with a **fixed output**: up to 3 candidates `{brand, model, family,
confidence, snippet_ids}`, never a free answer. The model does not decide, it shortlists
and cites. Model: `qwen2.5:7b-instruct` as benchmarked (works with Ollama's JSON schema
mode); `qwen3:8b` from the May pipeline is the alternative. Run overnight on the Mac,
~11 h; or on the NAS only if a GPU-less 7B is tolerable there (it is not, apollolake).
Output: `proposed` rows with `source=local:qwen2.5-7b`, the candidates in `evidence`.

### 4.3 Review (Claude, batch)

Input: every `proposed` row below 0.85 — the rule rows with partial fields and all of
4.2 — grouped by leaf folder so sibling files are judged together (the folder's other
files are the best evidence there is: `NMC431R10_View.tvw` sits next to a
`YogaC740-15IML` folder name). Per group one request: the paths, the rule output, the
candidates and snippets, and the boards.db `Resolve` result for each code. Output per
item, schema-enforced: the chosen fields, `confidence`, `verdict` one of
`approve | correct | needs_human | reject`, and a one-line reason that quotes evidence.

**Model: Claude Sonnet 5.5, Message Batches, effort `low`.** Haiku 4.5 would also do it
and is half the price per token, but this is the judging step, the price difference on
the whole library is about $15, and Sonnet 5.5 takes an effort setting and 1M context
for the big folders; Haiku has neither. Numbers in section 5. Web search by Claude is
**off** here — the local stage has already fetched; turning Claude's `web_search` on for
the residue only (`needs_human` items with a code) is a second, optional pass at about
$10 per 1,000 searches.

### 4.4 Human round and apply

A small panel, Library ▸ Names (or a page in the Database Editor): one row per item,
grouped by verdict and confidence, with the path, the proposal, the source badge, the
evidence line, and three buttons — approve, edit, reject — plus "approve all in this
group" for the rule groups (one click for 6,900 ASUS/Gigabyte/MSI motherboards named by
the folder+stem rule). Approve writes `status='approved'`, the resolver picks it up on the
next scan, and `files.*` gets the fields. Nothing is applied without the human click,
but the first run should be mostly bulk clicks.

## 5. Cost and time

Volume assumptions: 15,000 items; 12,500 pass through rules at ≥ 0.85 and never reach a
model; 4,000 go to the local stage; ~5,000 go to Claude review in ~2,000 folder groups,
~2,500 input tokens and ~400 output tokens per group (paths, candidates, snippets).

| stage | runs on | time | cost |
|---|---|---|---|
| rules | NAS or Mac | minutes | 0 |
| local research, 4,000 items | this Mac, Ollama 7B | ~11 h, one night | 0 |
| Claude review, Sonnet 5.5, batch | API | hours | 5M in × $1.00 + 0.8M out × $5.00 ≈ **$9** |
| same on Haiku 4.5, batch | API | hours | ≈ $4.50 |
| same on Sonnet 5.5, no batch | API | < 1 h | ≈ $18 |
| optional web search pass on the residue | API | | ~$10 per 1,000 searches |

Batch pricing is half the list price ($2/$10 per MTok for Sonnet 5.5, $1/$5 for Haiku
4.5). Even a 3× miss on the token estimate keeps the review under $30. The expensive
resource is the human round; its size is what the two model stages are for.

## 6. Order of work

1. `board_identity` + `file_identity` tables, resolver reads approved rows first, "Edit
   metadata" writes a human row. Migration: every current `resolved` row without
   `TODO: curate` becomes an `approved` row with `source=rule:legacy` so nothing visible
   changes. (Backend, one PR.)
2. Area parsers + a `scripts/propose-identities.py` that fills `proposed` rows from the
   NAS index dump; a report of confidence histogram per area. Run, read the histogram,
   adjust the rules until the ≥ 0.85 bucket looks right on 200 sampled items.
3. Local stage on the laptop class, reusing `scripts/lib/board_search.py` and a rewritten
   `board_llm.py` (schema output, candidate list, qwen2.5 default). One overnight run.
4. Claude review as a Batches job: `scripts/review-identities.py`, Sonnet 5.5, folder
   groups, schema-enforced output, writes `proposed → proposed(reviewed)` with the
   verdict. Pilot on 200 groups first (≈ $1) and read every disagreement with the rules
   before the full run.
5. The Names panel: list, filter, bulk approve, edit, reject. Export of approved rows to
   boards.db via the existing `apply-research-findings.py --insert-missing`.
6. Boot-time resolve pass + the DB update channel with its scan phase (section 9).
7. Everything above is tried on the :1234 dev container against the real library before
   any release; then measure `resolution_status` again and put the after-numbers here.

## 7. Decisions needed

1. **Key for an identity: content_hash, else normalised filename stem.** Decided 2026-11-29:
   the folder is evidence for the proposal, never part of the key — people rename folders
   and keep many boards in one. The phone rule in 4.1 therefore reads the folder to
   *propose* the model, and the approved row is stored against the stem, so the same
   file in any folder, on any install, resolves the same.
2. ~~Does an approved identity edit boards.db too, or stay in databank.db?~~ Decided
   2026-11-29 as recommended: databank.db holds the library's approved names, boards.db is
   rebuilt from an export. **The device database is the structure layer of the future
   wiki** (`docs/specs/2026-11-22-wiki-tool-design.md`: articles carry `boards: []` in
   their frontmatter), so the export lands in the `wiki-content` repo as the source the
   published `boards.db` is built from — one identity per board, the same keys the wiki
   articles reference, and the hierarchy brand → family → model → board is the wiki's
   device tree. The signed `boards.db` on ripperdoc.de (section 9) is a build output of
   that repo, like the public wiki itself.
3. ~~Sonnet 5.5 vs Haiku 4.5~~ — Sonnet 5.5, decided 2026-11-29.
4. **Whether the local stage is worth keeping at all** once the review stage exists
   (open; decide after the first run's override rate).
   It saves the web-search spend and keeps the lookups off the API, at the cost of a
   night of compute and a weaker shortlist. Keep it for the first run and measure how
   often Claude overrides it; drop it if that is most of the time.

## 8. Existing libraries, and improving one without a rescan

How the Library view is built today: the backend streams every `files` row
(`/api/databank/files/stream`, ~47 MB for this library), the browser keeps the list in
IndexedDB (`boardripper-library-cache`) under the signature
`${last_file_scan_at}:${boards+pdfs}`, and all three trees are computed client-side from
the rows: **Board #** (`metadataTree`: brand → model → board number; a row needs both
`manufacturer` and `model`, else it falls into the "unrecognized folders" tree), **Model**
(`modelTree`: only `resolution_status='resolved'` rows, then the `apple-boards.ts` fallback,
else "Other"), **Folders** (the backend `/api/databank/tree`). So a name change is visible
as soon as the `files` row changes **and** the signature changes.

**No full rescan is needed to apply names.** The re-resolve already runs per row by id
(`UpdateFileResolution`), only inside the scan walk because that is where the loop lived.
The apply step is: approved `board_identity` rows → match `files` by content_hash or stem
→ `UpdateFileResolution` → bump the signature (write `last_file_scan_at`, or add an
`identity_rev` to `/api/databank/stats` and to the cache key). The client re-streams on
its next load or on the panel's Reload. Minutes for 31k rows, no disk walk. The same
resolve-only pass should run on boot when the resolve fingerprint changed, so a boards.db
update takes effect without waiting for a scan.

**Other installs** never see this `databank.db`; what reaches them is the image: the
bundled `boards.db` and the resolver code. So the export in 4.0 is the delivery path,
and it must carry **stem aliases**, not folder paths: `board_aliases(alias_type='stem')`
rows such as `z77x-ud5h → Gigabyte Z77X-UD5H` and `nmc431 → NM-C431`, plus the area
parsers in Go. Their scanner's fingerprint changes with the new boards.db, the next scan
(or the boot pass above) re-resolves unchanged files, and their view regroups. A folder
layout unlike XZZ's loses the folder evidence but keeps every stem and code match.

## 9. The reference DB as its own update channel (decided direction, 2026-11-29)

The library view must be rebuildable from the stored file list alone; the name columns are
derived data and get recomputed, the walk is not repeated. On that base boards.db becomes
an update channel of its own, separate from the software:

- **Delivery.** `https://www.ripperdoc.de/boardripper/boards/boards.json` (version counter,
  released_at, sha256, size) + `boards.db` + `.minisig`, signed with the release key and
  verified against the compiled-in trusted key set exactly like the update manifest. The
  updater's fetch list gains one entry; the GitHub release carries the same three files as
  the fallback mirror.
- **Install.** Verified file → `DATA_DIR/boards.db` (already preferred over the bundled
  `/boards.db`) → resolve-only pass over all `files` rows → stats signature bumped → one
  notification. A transaction, visible once; never row by row under the user's view. The
  pass also runs on boot whenever the resolve fingerprint differs, so an image update
  with a newer bundled DB behaves the same way.
- **Badge.** Library status strip: one line with loaded vs offered DB version and an
  *Update* button, muted like the app-bar version badge. It means one thing only — the
  server offers a newer version — and never shows while the server is unreachable
  (waiting is not a fact). Settings ▸ Library shows the loaded version and date; an
  "auto-apply" switch is default on, since the DB only ever adds or corrects names.
  Decided: a newer DB that arrives **with a software update** is applied on the first
  boot without asking; a DB-only update found by the periodic check is applied by the
  same switch, and the badge is for the case where it is off.
- **Progress.** The pass is not instant on a NAS (31k rows, up to five boards.db lookups
  each), so it reports through the existing `ScanStatus` as its own phase,
  `Reorganizing library names`, with done/total counts — the Library status strip and
  the rail badge already render scan phases, so no new surface. While it runs the trees
  keep showing the old names; the one re-stream happens when it ends. A pass that is
  interrupted (restart) is simply re-run on the next boot, since the fingerprint still
  differs; it is idempotent.
- **Not reached.** Lite build and the folder library have no backend and name boards
  from `apple-boards.ts`. A browser-fetched JSON export of the same DB is a later cut;
  the export format is chosen now so both consumers read one source.

## 10. Metadata inside the files that binds boards to each other

Measured 2026-11-29 on the local corpus (422 boards parsed: 361 XZZ, 27 Allegro, 11 GenCAD,
10 BRD, 4 EAGLE, 3 Altium, 2 KiCad, 1 each BVR/FZ/TVW/Mentor) with
`scripts/board-identity-signals.ts`; the NAS PDF index was probed for EC and platform names.
The question was: besides the filename, what in a board can say *which* board it is, *what
platform* it is on, *which EC* it has, and *which other boards* it belongs with.

### 10.1 What the files carry, by signal

| signal | where it comes from | coverage on the corpus | what it binds |
|---|---|---|---|
| **Platform package** (CPU / GPU / PCH / SoC) | `estimatePart` → `matchPackage` on the ≥ 100-pin parts (`store/cpu-packages.ts`, pure, already headless) | 157 / 422 boards name a package: Intel 73, Apple 38, AMD 20, NVIDIA 19, console 7 | boards of one platform generation; the package name carries the family ("BGA1528 Ice Lake-U") |
| **Big-part signature** = pin counts of the four largest parts | geometry only, every format | 174 distinct over 422 boards; 47 signatures shared by boards with *different* 820-numbers | the same platform in sibling boards: 820-2330/2390/2510/2523/2532 all read `(1437, 969, 479, 214)`; 820-01598 and 820-01987 share `(1528, 1122, 451, 337)`. A variant pair (GK104 vs GK107 in one folder) is told apart by the first entry alone |
| **EC / SMC by nets** | the 48–256-pin part whose pins carry the most `EC_` / `KBC_` / `SMC_` nets | 119 / 422 (28 %); Apple SMC appears as U4900/U5000 with 145/157/168/176 pins — the pin count alone separates the SMC generations | boards sharing an EC family; a repair-relevant donor fact |
| **EC part number as text** | `meta.value` | 10 / 422 — only formats with a BOM (Allegro `KB9862Q B LQFP 128P KEYBOARD CTRL`, TVW, FZ) | exact EC part; mostly **absent** from boardviews, present in schematics (below) |
| **Net-name dialect** | prefixes of all net names | Apple: `SMC_`/`PP…`/`PCH_`/`CPU_`/`PLT_RST` on ~100 % of Mac boards, phones `PP` 70 % only; PC ODM laptops (Allegro set): `EC_` 58 %, `+3VALW` / `+3VS` / `+5VS` 33–37 %, `RSMRST` 25 % | the design house's naming convention — an ODM/brand classifier that needs no filename, and the net names a technician will search for |
| **Part meta** (`value`, `package`, `serial`) | parser | Allegro 25–27 / 27 filled; Altium, KiCad, EAGLE, Mentor, TVW all filled; GenCAD 7 / 11 values; **XZZ** `package` on 196 / 361 but `value` on 87 / 361 and then on a median **1.8 %** of parts (the diode-tail JSON); BRD / BVR / BDV: nothing | part-level matching, BOM-based EC/PMIC identification — only on the CAD-derived formats |
| **Board size, part count, refdes histogram** | geometry | every board; sizes repeat per family (`210×140` on all the 820-01521 deliveries) | the same board in another delivery (`.pcb` ↔ `.tvw` ↔ `.fz`): 23 of 64 multi-file XZZ folders agree on signature and part count ± 5 %; most of the other 41 are really different variants kept in one folder |
| **Headers the parsers drop today** | file text | TVW header `type` / `customer` / `date`; GenCAD `$HEADER` `USER` (the translator: "MENTOR GRAPHICS … CAMCAD" for Apple exports, "RSI-TRANSLATOR … Teradyne" for MSI/NVIDIA), `DRAWING`, `REVISION` date; KiCad `title_block` (title, rev, company); Altium `BOARDDESCRIPTION` (read into `db.board.name`, never emitted); BDV line 1 creator id (used for mirroring only); **FZ BOM line 1 = the board description, skipped** (`fz-parser.ts:222`); Allegro and XZZ silk text with the board number drawn on the copper (never read) | delivery provenance and, for FZ / KiCad / Altium, the board's own name |
| **Databank facts** | backend | `content_hash` (byte-identical copies), board↔PDF `bindings`, OBD components for Apple boards | copies; the schematic that names the EC and platform |

### 10.2 Schematics know the EC; the index cannot be asked live

The PDF index answers platform and EC part numbers when it answers at all: `IT8528E` 417
files, `NPCE285` 314, `Renoir` 332, `Alder Lake` 216, `Cezanne` 188, `HM470` 109,
`MEC1633` 72. But `IT8987E`, `KB9022`, `Tiger Lake`, `RT8205`, `PM_SLP_S3` and every net
name tried hit the server's deadline (`context deadline exceeded`) on the NAS — the
unranked scan is bounded at 10 s and these terms sit deep in the rowid order. So EC and
platform from schematics is a **precomputed extraction** (a fixed vocabulary of EC, PCH,
APU and PMIC part numbers matched once per indexed PDF at index time, stored per file),
not a live search. Bound to a board through the existing bindings, it is the one source
that gives a PC laptop its EC part number.

### 10.3 Proposal: `board_facts`

One row per board file, filled from the parse, never from the filename:

```
board_facts(file_id, parser_version, parts, pins, nets, size_mm_x, size_mm_y,
            big_sig TEXT,            -- "1528,1122,451,337"
            packages TEXT,           -- JSON [{ref, pins, pkg}]  e.g. intel-bga1528
            ec_ref, ec_pins, ec_value,
            dialect TEXT,            -- apple | pc-odm | phone | generic (from the net prefixes)
            header TEXT,             -- JSON: whatever 10.1's dropped headers give
            extracted_at)
```

Where it is computed: the parsers are TypeScript and the container has no Node, so two
producers. (a) **The browser**, on every open that reaches `buildBoardScene` — the parse is
already done; the facts are a few hundred bytes and go up with the same call that stores
the preview. (b) **The survey script** for the bulk first pass over the NAS library from
the Mac (`board-identity-signals.ts` already produces every field above in ~20 min for the
400-file sample; the 21k distinct files are an overnight run), posted through the same
endpoint. Both run `parser_version`-keyed so a parser fix refreshes the facts.

**Scope, decided 2026-11-29: no board-to-board relations are built now.** Related boards,
donor candidates and platform families are associations the future wiki makes
(section 7 ▸ decision 2: the device database is the wiki's structure layer), and the
facts above are the raw material it will read. What this spec takes from them today is
limited to the name pipeline:

1. **A second vote for the vetting pipeline** (section 4): a candidate model whose known
   platform disagrees with the file's package match is wrong — `intel-bga1528` cannot be
   a Haswell board whatever the folder says; `dialect=apple` on a file in an ASUS folder
   is a misfiled board. The facts ride along in `board_identity.evidence`.
2. **Names from the file itself** for FZ (BOM line 1), KiCad, Altium and TVW once the
   headers are kept — a small parser change each, surfaced as `BoardData.meta.header`.

Left for the wiki layer, recorded here so the extraction is not designed twice:
sibling boards by `big_sig` / platform package, EC families by `ec_pins` / `ec_value`,
same-board-other-delivery grouping by signature + size + part count ± 5 %, and the
schematic-side EC / platform term extraction of 10.2. `board_facts` should therefore be
written in the wiki-ready shape from the start (one row per file, parser-versioned) even
though only the two uses above read it now.

Not pursued: the Chinese XZZ annotation tables and `===信号` glossary as identity (they
name nets, not boards), and OCR of silk text on copper.
