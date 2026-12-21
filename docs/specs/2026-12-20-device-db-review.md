# Device database review — structure, cleanup, and a migration that breaks no install

Date: 2026-12-20. Status: draft for Alexey's second review; nothing here is built.
Measured against `Board Database/boards.db` as shipped (schema v2, 3,977 boards) and the
backend at `b0f0cd6b`.

This is about the **reference database itself**: its tables, its content, and how a new
version reaches installs. It does not replace `2026-11-29-board-name-vetting-review.md`,
which is about names in the *library* (`databank.db`), the vetting pipeline over ~15,000
library items and the database update channel. Where the two meet is said in section 8.

Three of the gaps below showed up when our tree was compared with another catalog
(schemcad.com, 2026-12-20: no data of theirs is used; their reference pages are unsourced).

## 1. What is wrong, measured

| | count |
|---|---|
| boards | 3,977 |
| with a real brand, family and model | 1,567 |
| under a placeholder **model** (21 different placeholder names) | 2,337 |
| under a placeholder **family** | 2,010 |
| under the fake brand `Unsorted` (families named after ODMs) | 170 |
| families | 222 — 33 placeholders, 122 holding a single model, 5 spelling duplicates |
| real models | 1,391 — 124 hold several models or a codename in one name |
| board numbers stored more than once | 128 numbers, 298 rows |
| `odm` filled | 67 — the number type implies it for 2,886 more |
| `board_number_type` empty | 1,024 — at least 995 of them match a scanner pattern |
| device class | none |

In detail:

1. **Unknown is stored as rows.** "Model not known" is a model row called
   `(unsorted-compal)`, `(researched — TODO: model)`, `(unknown — TODO)` and 18 more;
   "family not known" is a family row; "brand not known" is a brand. These strings travel:
   the scanner copies `(unsorted-quanta — TODO: curate)` into `files.model`, the API
   returns it as `match.model`, and two places in the code recognise placeholders by
   spelling (`metadata.go:235` looks for "unsorted", `lookup/models.go` for a leading
   "(" or "TODO", and for the brand name "Unsorted").
2. **Families are free text.** `ThinkPad` and `THINKPAD`, `VivoBook` and `Vivobook`,
   `G Series` and `G-series`, `TravelMate` and `Travelmate`, `VAIO` and `Vaio`. Model
   names promoted to families (`Lenovo ▸ G410`, `ASUS ▸ K43T`, `Samsung ▸ NP355V5C`).
   Families under the wrong brand (`ASUS ▸ Legion`, `Dell ▸ MSI`, `Lenovo ▸ Venue`).
3. **One model row holds several models.** `5740/5741/5742`, `7370/7373/7570/7573`,
   and mixed forms such as `G570 / PIWG2 LA-675AP` (a model, a codename and a board
   number). The lookup already splits on `/` to cope.
4. **One board is several rows.** `820-00165`, `-A`, `-E`, `-F` and `-S` are five board
   rows; two point at MacBook Air A1466, three sit under a placeholder. The resolver folds
   revisions at query time, so which row answers is decided by `LIMIT 1`.
5. **Two vocabularies for the number type.** The database uses `lcfc_nm` (234 rows),
   `oem_6050` (303), `asus_60nr` (59) and five one-off slugs; the scanner
   (`boarddb/odm.go`) calls the same things `lenovo_nm`, `inventec_6050a`, `asus_60nb`.
6. **No device class.** 468 Samsung `SM-` phones and tablets, 116 iPhone and iPad boards, 127 desktop
   boards and 16 graphics cards sit in the same tree as laptops, some as a family named
   `Motherboard`. A rule on number type and family assigns a class to 3,159 boards; 818
   stay undecided.
7. **Provenance is free text.** `notes` carries tags (`filename-scan:` 2,713, `researched:`
   2,042, `sample:` 1,712, `classify:` 999). 1,712 rows quote the file name they came from,
   which is the only evidence kept.
8. **The rows with a model are not trusted either.** The May classifier got the full
   brand, family and model right on 71 % of the rows it promoted (11-29 review, finding 3).
9. `entity_color` and `board_openboarddata` have no rows; `colors` has 12.

## 2. Who reads the database

Everything a new version has to keep working:

| reader | what it depends on |
|---|---|
| `boarddb.Open` | Opens read-only and immutable. Validates only `SELECT count(*) FROM boards`. A later query that fails returns "no match" without a log line. |
| path choice (`main.go`) | `BOARDDB_PATH`, else `DATA_DIR/boards.db`, else `/boards.db` in the image. **No code writes `DATA_DIR/boards.db`.** A file there is a user's own copy, and it shadows every bundled update for good. A file there that fails validation disables resolution; there is no fallback to the bundled one. |
| `Resolve`, `Hierarchy`, `Stats` | The four entity tables joined with inner joins, both alias tables, `colors`, `entity_color`. |
| the scanner | Copies brand, model, ODM, board uuid and colour into `databank.db` ▸ `files` at scan time. When the fingerprint (mtime and size of the database file, plus `resolverLogicVersion`) changes, the next scan re-resolves every unchanged row and overwrites what is there — including a value typed into "Edit metadata", which leaves no marker. |
| `lookup` package | `Hierarchy()` held in memory; brand and family tokens; `model_number` split on `/`. |
| HTTP API, described in `apidocs/API.md` for outside programs | `/api/boards/resolve`, `/api/boards/hierarchy` ("use it to import board numbers per model in bulk"), `/api/boards/stats`, `/api/lookup`. MCP `board_resolve` mirrors the first. |
| frontend | `DatabaseEditorPanel` (the hierarchy, read-only), worklist suggestions (brand, family, model and aliases as match keys), the Library trees (`manufacturer` and `model` from `files`; **a row with a brand but no model falls into "unrecognized folders"**). |
| desktop | The sidecar sets `BOARDDB_PATH` to the file inside the app bundle. |
| lite, desktop without the sidecar | `apple-boards.ts` only; never the database. |
| stored references into the database | `files.board_uuid`; `match.uuid` in the API. Tree expansion state is keyed by names (cosmetic). |
| `scripts/*.py` | The build scripts (`import-*`, `apply-research-findings`, `classify-unsorted-boards`, `normalize-families`, `migrate-boarddb-v2`) edit the binary in place. |

`databank.db`'s own migration runner applies `if ver < N` steps and ignores a version it
does not know. So an older image started after a rollback opens a newer `databank.db` and
works, as long as nothing was removed or renamed.

## 3. Target structure (schema v3)

Rules the structure follows:

- **Unknown is NULL, never a row.** No placeholder brand, family or model anywhere.
- **One row per physical board.** Revisions and other spellings are aliases.
- **A board can fit several models, and a model can have several boards.**
- **Closed vocabularies**: families per brand, device class, ODM, number type.
- **Every stored value has evidence** that a person can read.

```
brand(uuid, name UNIQUE)
family(uuid, brand_uuid, name, device_class, UNIQUE(brand_uuid, name))
family_alias(alias_key, family_uuid)            -- "thinkpad", "vivobook", "gseries" → the one family
model(uuid, family_uuid, name, model_number, device_class, UNIQUE(family_uuid, name))
model_alias(uuid, model_uuid, alias, alias_type)

board(uuid, board_number, number_key UNIQUE,    -- squashed, revision stripped: the lookup key
      number_type, odm, device_class, board_name,
      brand_uuid NULL, family_uuid NULL,        -- what is known when no model is linked
      vetted INTEGER)                           -- 0 machine, 1 read by a person
board_model(board_uuid, model_uuid, PRIMARY KEY(board_uuid, model_uuid))
board_alias(uuid, board_uuid, alias, alias_key, alias_type)   -- revision, typo, stem, codename …

evidence(board_uuid, field, value, kind, ref, quote, by, at)
      -- kind: filename | manufacturer | web | person; ref: the file name or URL; quote: the words that say it
uuid_redirect(old_uuid, new_uuid)               -- boards merged in the cleanup
meta(key, value)                                -- schema 3, data counter, built_at
colors, entity_color, board_openboarddata       -- unchanged
```

- **`device_class`**: `laptop`, `desktop` (PC motherboards, mini PCs, Mac mini / Studio /
  Pro), `aio`, `phone`, `tablet`, `gpu`, `console`, `tv`, `other`. Stored on the board;
  taken from the model when one is linked and the build fails when they disagree.
- **`number_type`**: exactly the slugs of `boarddb/odm.go`. The Go list is the source; the
  build fails on a slug that is not in it.
- **`odm`**: a fixed list (Compal, Quanta, LCFC, Wistron, Inventec, Pegatron, Foxconn,
  Clevo, and the brand itself for in-house boards), derived from `number_type` unless
  evidence says otherwise.
- **`number_key`** replaces the five-step `Resolve` (exact, `LIKE`, revision strip, `NM`
  hyphen, alias) with one indexed lookup plus the alias table, using the same squash and
  base-number rule the `lookup` package already has.

Not added: CPU vendor and integrated/discrete graphics. Those are read from the board
file, not guessed from its name (11-29 review, section 10, `board_facts`).

### The database is a build output

Today the database is a 2.3 MB binary in git, edited in place by scripts; a change
cannot be read in a diff. In v3 the truth is text: one file of families and aliases per
brand, one table of boards, one of models and links, one of evidence. A build script turns
them into `boards.db` and refuses to write when a check fails (unknown family, class
disagreement, duplicate `number_key`, a value without evidence). This is the shape the
11-29 review already decided for the export from the library and for the future wiki's
device tree; until that repository exists the text lives under `Board Database/data/`.

## 4. How the cleanup runs

| stage | who | what |
|---|---|---|
| 0. Baseline | script | Freeze the v2 file. Record, over the NAS library index, what every board number resolves to today and what `BR_LOOKUP_MEASURE` answers. These are the "before" for section 6. |
| 1. Mechanical | script | v2 → v3 text. Placeholders become NULL; their tags and sample file names become evidence rows. Revision rows merge into one board with aliases (128 numbers). `number_type` from the scanner patterns (at least 995 rows), `odm` from the type (2,886), device class by rule (3,159). The five duplicate families merge. Multi-model names split where the split is mechanical (`5740/5741/5742`). |
| 2. Family lists | Claude drafts, Alexey approves | Per brand, the closed list with a device class per family and the spellings that map onto each. The 122 single-model families are folded into them. Everything after this picks from the list and may not invent a family. |
| 3. Evidence pass | cheap agents, no web | For **all** 3,977 boards, also those that already have a model. Input: every file name the library holds for the number, the sample in the old notes, the v2 assignment as a claim to check, the brand's family list. Output, schema-enforced: brand, family from the list or null, models, device class, and for each a quote that must be a verbatim substring of an input file name. Verdict: keep, correct, or unknown. |
| 4. Web pass | agents with search | Only boards with no file-name evidence. A value needs a URL and the quoted words. |
| 5. Verify | a second agent, other prompt | Rejects a row whose quote is not in its input, whose family is not on the list, or whose brand contradicts the number type (`apple_820` that is not Apple, `NM-` that is not Lenovo). Disagreements between stage 3 and stage 5 go to a stronger model, then to a person. |
| 6. Human round | Alexey | The rejected and disputed rows, as one review file. Plus a random 200 of the accepted rows, by brand and class; the release waits until that sample is clean enough (threshold: decision 8). |
| 7. Build | script | Text → `boards.db`, all checks, the "after" numbers into this document. |

Size, as an estimate: stage 3 is about 160 runs of 25 boards, stage 5 about 40, stage 4
depends on what stage 3 leaves. A few million tokens on a cheap model. It needs an
explicit go for a multi-agent run.

Why the earlier pass produced the mess and this should not: it had free-text output, no
list to pick from, no quote requirement, and nothing checked it.

## 5. Migration

The rule above all others: **a file in the new format answers every query the current
code sends.** Then no combination of old program and new data can fail.

### 5.1 The v3 file carries v2 views

The real v3 tables have new names (`board`, `model`, `family`, `brand`, `board_model`,
`board_alias`, `model_alias`). The file also contains **views** named `boards`, `models`,
`families`, `brands`, `board_aliases`, `model_aliases` with exactly the v2 columns:

- A board with no model appears under a synthesised model row, a board with no family
  under a synthesised family, a board with no brand under the brand `Unsorted` — with
  deterministic uuids and names that keep today's spelling rules (`(unsorted-<odm>)`
  contains "unsorted", families start with "("). Old code that recognises placeholders by
  spelling keeps recognising them.
- A board linked to several models appears once, under a synthesised model whose
  `model_number` is the names joined with `/`, as today. The old lookup splits it as today.
- Board uuids are the real ones.

So an old binary, an outside script, or a user's own tooling reading a v3 file sees
today's shape with cleaner content. The views are tested by running the **current**
boarddb, lookup and handler tests, with their SQL frozen at `b0f0cd6b`, against every
database the build produces. A build whose file fails that suite is not shipped.

### 5.2 The new reader is version-aware

- `Open` reads `schema_version` (v2) or `meta.schema` (v3) and picks its query set.
- **v2 keeps working.** A user's own `DATA_DIR/boards.db` in v2 is read through the
  current SQL, with placeholder recognition moved into one function. Supported until
  decided otherwise (decision 9).
- A file that cannot be opened, or has a schema newer than the binary knows, is logged,
  shown in Settings ▸ Database info, and the reader **falls back to the bundled file**
  instead of running without one.
- Settings ▸ Database info says which file is loaded, its schema and its data counter.
  When a custom file is in use and the bundled one is newer it says so, with a switch to
  use the bundled one (a config key; the user's file is never renamed, replaced or
  deleted).

### 5.3 Rules for everything else

| | rule |
|---|---|
| `DATA_DIR/boards.db` | Never written, replaced or migrated by the program. A database delivered later by the update channel (11-29 review, section 9) goes to its own path under `DATA_DIR`, not onto this name. |
| `databank.db` | Additive changes only: new nullable columns and new tables. Nothing dropped or renamed, because a rolled-back image must still open it. |
| manual edits | Before the new data ships, "Edit metadata" sets `files.meta_manual = 1` and re-resolve skips those rows. Edits made **before** that have no marker; see 5.4. |
| board uuids | A surviving board keeps its uuid. A merged one is listed in `uuid_redirect`. The scanner rewrites `files.board_uuid` when it re-resolves. |
| API | Every field in `API.md` stays, with its type. `brand`, `family`, `model` are `""` when unknown, never a placeholder string. New fields are additive: `device_class`, `number_type`, `models[]`. `/api/boards/hierarchy` keeps four levels; boards without a model are listed under a node marked `"unassigned": true`. `apidocs.Features` gains `boards.v3`. `API.md` changes in the same commit. |
| Library trees | "Brand known, model not known" gets its own group under the brand in the Board # and Model trees. Without this, about 1,050 rows on the main library (11-29 count) that today show under a placeholder model would drop into "unrecognized folders". |
| first scan after the update | The fingerprint differs, so every unchanged row is re-resolved once. This is what every release with a changed database has done; on the main library it is 118,000 rows. |
| rollback | The old image brings its own code and its own bundled database. `databank.db` is additive. Its next scan re-resolves back to the old names. Nothing to repair. |
| desktop | The bundle is replaced whole and the sidecar reads the file inside it. `userData/databank.db` follows the `databank.db` rule. |
| lite | Untouched. `apple-boards.ts` should later be generated from the same text source. |

### 5.4 Manual edits made before the marker exists

A value typed into "Edit metadata" today is indistinguishable from a resolved one, and
the first re-resolve after any database change overwrites it. The cleanup changes more
names than any release before it, so this is where existing work would be lost.

Proposal: the data release ships the last v2 file beside the new one, for that one
release. On the first re-resolve, each unchanged row is resolved against the **old** file
too. A row whose stored brand, model or board number differs from what the old file and
old rules give was changed by a person: it gets `meta_manual = 1` and is left alone. One
extra lookup per row, once.

### 5.5 Two releases

1. **Reader release.** Version-aware reader with fallback, placeholder recognition in one
   function, the `meta_manual` marker, the "model not known" tree group, Settings ▸
   Database info. Ships the **v2** database. Nothing visible changes.
2. **Data release.** The v3 file, the old v2 file beside it for 5.4, the API additions.

A problem in the second is then a data problem, and the v3 file never meets a reader that
was not released and tested first. Both go through :1234 with the real library before
they are cut.

## 6. Checks before the data release

- The frozen v2 test suite passes against the v3 file through the views (5.1).
- The new reader's tests run the same assertions against a v2 fixture and a v3 fixture.
- **Resolve diff** over the NAS library index, before and after: no board number that
  resolved to a real model may lose it without a line saying why. The counts go into this
  document.
- **Lookup diff** (`BR_LOOKUP_MEASURE`): the set of numbers that answer `direct` does not
  shrink. `tests/deep-link.spec.ts` and the opt-in live spec pass unchanged.
- **Old image, new data directory**: the previous release started on a `DATA_DIR` the new
  one has migrated and scanned; it boots, lists the library and resolves.
- **Stale copy**: a v2 file in `DATA_DIR` with the new image resolves as before and shows
  the notice.
- **Broken copy**: a truncated file in `DATA_DIR` falls back to the bundled database.
- Manual edit made on the old version survives the update (5.4), on :1234.
- The main NAS is checked for a `DATA_DIR/boards.db` or `BOARDDB_PATH` before the release.

## 7. Order of work

1. Baseline reports (stage 0). No code.
2. Reader release (5.5 ▸ 1), pre-flight, release.
3. v3 text format, build script, the v2 views and the frozen compatibility suite.
4. Mechanical conversion (stage 1); read the diff.
5. Family lists (stage 2), approved.
6. Evidence pass, web pass, verify (stages 3–5), on a pilot of 200 boards first; read
   every disagreement before the full run.
7. Human round (stage 6), build (stage 7), the checks of section 6.
8. Data release (5.5 ▸ 2), pre-flight, release.
9. Retire the `scripts/*.py` writers that edit the binary in place.

## 8. Relation to the 11-29 review

- Its `board_identity` store and vetting pipeline name **library files**. This document
  cleans the **reference rows**. The v3 text format is what its export should produce.
- Its update channel (section 9) can deliver one file to every app version, because of
  the views in 5.1. Its install path must follow the `DATA_DIR/boards.db` rule in 5.3.
- `files.meta_manual` here is the minimal form of its "re-resolve never touches an
  approved row". If `board_identity` is built first, the marker is not needed.
- Its boot-time resolve pass is not required here. Without it, names change at the next
  scan, not at the update.

## 9. Decisions for the review

| | question | recommendation |
|---|---|---|
| 1 | Unknown as NULL with compatibility views, or keep placeholder rows and only flag them? | NULL and views. Flags would keep the mess in the tables for good. |
| 2 | Board ↔ model as a link table? | Yes. 124 model rows already encode it in their names. |
| 3 | The device class list in section 3; is `aio` its own class? | Yes, for iMacs and all-in-ones. |
| 4 | Text files as the truth, the database as a build output, under `Board Database/data/` for now? | Yes. |
| 5 | Detect earlier manual edits with the old file beside the new one (5.4), or accept losing them and say so in the release notes? | Detect. |
| 6 | Two releases (5.5)? | Yes. |
| 7 | Which classes get the web pass: laptops only, or phones too (`SM-` codes need a lookup for the Galaxy name)? | Laptops and desktops first; phones in a second round. |
| 8 | Agents: in-session Sonnet runs, or the Message Batches route the 11-29 review chose for the library? Who verifies? What error rate in the 200-row sample blocks the release? | In-session for these 4,000 rows; a stronger model only on disagreements; block above 2 %. |
| 9 | How long is a v2 file in `DATA_DIR` still read? | Until 1.0. |
| 10 | Keep the empty `entity_color` and `board_openboarddata` tables? | Keep; `Resolve` returns a colour and `files` stores one. |

## 10. Not in scope

The library identity store and its review panel, the database update channel, CPU and
power-IC marking catalogs, and anything from schemcad.com.

## 11. Addendum: the Apple section as it stands (2026-12-20)

Done ahead of the rest, inside schema v2, so that it can be judged on one vendor first.
Working files: `import-staging/2026-12-20-device-pass/apple/` (not in git).

**Rules applied**

- **Macs: one model per model number.** `model_number` is the A-number (`A1278`); the name is
  the size and the span of the generations sold under it, composed from AppleDB's official
  names (`MacBook Pro 13" (Late 2008 – Mid 2012)`). Free-text duplicates of one machine
  (`13 inch Unibody`, `13" Unibody (2008–2012)/A1278`) are gone: 290 Apple models became 172.
- **The board says what it is.** `board_name` holds the generation this board was used in and
  Apple's project code (`Mid 2012 · D2`), or the kind of board when it is not the logic board
  (`I/O board · D2`, `Display T-CON board`, `Wi-Fi`, `RF board`).
- **iPhone, iPad: one model per product**, named as technicians say it (`iPad Air 4`,
  `iPad Pro 12.9" 3rd gen`, `iPhone SE 2 (2020)`); Wi-Fi / Cellular is on the board. The iPad
  lines are their own families (iPad, iPad mini, iPad Air, iPad Pro).
- **Aliases:** Apple model identifiers (`MacBookPro11,4`) on the Mac models, A-numbers on the
  phone and tablet models, each only where it names one model.
- **Unknown stays unknown:** a board whose device is not established sits under
  `(unsorted-apple)`, in its product line's family when that much is known.

**What the lookup needed.** `lookup/models.go` matched typed names against the model *number*
only, so a Mac filed under `A1990` could not be found as "MacBook Pro 15 2018" (and a phone
named `15 Pro` answered instead). It now also reads the name of a model that is filed under a
code: the query has to name the family and otherwise say only what the name says — a size, a
chip, a year inside the span. Described in `API.md` under `model_name`.

**For v3.** The generation and the kind of board are per board, not per model — they belong
in columns (`board.kind`, `board.part`, a board ↔ generation link), not in `board_name` text.

## 12. Addendum: devices named in the path (2026-12-21)

**What was missed.** The device pass worked through the board numbers the database already
held. Measured against the library instead, that covered little: of 29,250 boardview files
only 4,523 carry a board number, and 5,702 showed a device. The rest say what they are in a
folder or file name — `Surface/surface pro 4/surface pro4 Vertex U.pcb`,
`Phones/HUAWEI/Mate Series/Mate40 Pro/…`, `GIGABYTE/LGA 1150 series/85/B85M-D3V-2.1.tvw` —
and the resolver read none of that.

**The rule** (`src/backend/boarddb/pathnames.go`, called from `databank/metadata.go`). The
database says how a path names a model, in `model_aliases` rows of two new types; no schema
change, and a database without such rows leaves the rule inert:

- `path_name` — a phrase that names the model wherever it stands: `surface pro 4`.
- `path_model` — brand and model, `vivo x60`. The model part is what is looked for, and it
  counts only when the path also names the brand or the product line. Several brands may
  share a model name (OPPO A52, Galaxy A52); the brand in the path decides.

How a phrase matches: words are compared with the breaks between them removed
(`surfacelaptop5`, `pro4`), but a match starts and ends at a real break (`b85m d3` is not in
`B85M-D3V`); a variant word after it makes another model (`X60 Pro`, `P9X79 WS`); a model
whose name is one plain word (`Reno`, `Play`) is not followed by more name or a number. The
deepest folder that names a model decides; the file name decides between the models of a
folder that names several, and where no folder names one. Once the model is known, a word of
the path that is one of that model's board numbers picks the board (`VERTEX`, `CALGARY`) —
inside the model only, which is what makes plain words usable as board names.

**Other resolver changes, same pass.** Short manufacturer keywords are whole words (`hp` no
longer names HP for every `D3HP`), with more brands known; MSI codes with letters
(`MS-7A21`, `MS16F21`) and bare at the start of a name inside an MSI folder (`7C95_0C.pcb`);
Compal and LCFC numbers without their hyphen; Microsoft part numbers; a daughter board in
its mainboard's folder takes that board's device; a curation note (`TODO: curate`) is never
shown as a device; the Apple rule writes `14 Pro / 14 Pro Max` as the database does;
`resolverLogicVersion` 6.

**The scan after such an update.** A database update that renames half a library makes the
next scan rewrite half its rows. The scanner committed once per renamed file; on the NAS
that was about 150 files a minute, half a day for this update. It now writes them 1,000 to a
transaction: the full scan of 120,105 files on the dev container took 8 minutes. Every
install pays this once, on its first scan after the update.

**Where the names came from.** Haiku agents read folder names (phones, consoles, drones,
laptops, servers: 7,331 folders) and file names (ASUS, Gigabyte, ASRock boards and cards:
10,808 names) and marked the part that is the model. Every answer was checked without a
model: the phrase must stand in the path as whole words and spell the model it is given for.
Board numbers without a device were matched against the catalog page titles saved in the
earlier round (1,323 numbers; 955 named after the same kind of check) and MSI codes against
the linuxhw DMI records (298). Surface was entered by hand from the library's own folders.

**Result** (measured by `TestResolveMeasure` over the library's file list, before → now):

| | boardviews (29,250) | all files (110,372) |
|---|---|---|
| vendor known | 22,936 → 28,338 | 72,439 → 94,093 |
| device | 5,702 → 22,713 | 18,584 → 71,133 |
| device or board number | 7,450 → 25,938 | 22,844 → 79,642 |

On the dev container's own library after its rescan (120,105 files, 32,086 boardviews):
24,383 boardviews with a device, 27,861 with a device or board number; 76,538 files with a
device.

The database went from 2,822 to 13,429 models and from 3,990 to 5,271 boards; every earlier
board id is unchanged.

**For v3.** A device with no board number is now a model with path names and no board row.
That is right for a phone and wrong for a desktop board or graphics card, where the model
*is* the board: v3 should give those a board row of their own. Path names are data about
how libraries spell a model; they belong in their own table, not among the aliases a user
types.

**Open.** 6,537 boardviews have no device, 3,225 of them with a board number — mostly MSI
codes no source named, factory project codes (Wistron, Quanta, Clevo) and ASUS part numbers.
The lookup lists a path-named device's files by name but does not group them as one board;
that follows the earlier decision that a phone model is a list.
