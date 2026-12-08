# Interface languages — review and design

Date: 2026-11-25, phase 0 built 2026-11-29 (§9–§10). Status: for Alexey's review. Languages in scope: English (source),
German, Simplified Chinese, Russian a little later. The one hard requirement: **every
development stage carries a language step**, and anything machine-translated is tagged
as such until a person has vetted it.

## 1. What exists (checked 2026-11-25)

### 1.1 In this repo

Nothing. No language setting, no `i18n` module, no `Intl` call, `<html lang="en">` in all
four HTML entries. The only language logic is `langOf()` in `BoardNotesTab.tsx`, which tags
board-note *content* as ja/ko/ru/zh — board data, not interface.

Where the interface text lives (grep heuristics, ±15 %):

| Surface | Sites | Notes |
|---|---|---|
| JSX text, `title`, `aria-label`, `placeholder`, `label` props in 93 `.tsx` files | ~1,300 | `SettingsPanel.tsx` alone 359, `LibraryPanel.tsx` 105, `BoardSidebar.tsx` 71, `WorklistPanel.tsx` 47, `HomeBackdrop.tsx` 46 |
| Toasts (`boardStore.addToast`) | 102 calls in 27 files | plus `mcp-bridge.ts` (12 "Agent …" messages), `formatCloudErrorToast`, parser notes pushed into toasts (14 `notes.push` sites, with plural concatenation) |
| Registries that already centralise labels | ~400 entries | `keyboard-shortcuts.ts` (34 labels + 34 descriptions), `overlay-layout.ts` `SLOT_LABELS` (21), `Sidebar.utils.ts` `TABS`, `quality-preset.ts`, `pdf-quality.ts`, `themes.ts` (17), `board-legend.ts`, `connector-kinds.ts` (19), `render-settings.ts` (18 labels), `settings/search-index.ts` (138 entries) |
| `new Error('…')` whose message reaches a toast | ~45 | store, parsers, pdf |
| Plural ternaries `n === 1 ? '' : 's'` | 66 | `WorklistPanel` 8, `LibraryPanel` 8, `kicad-parser` 5 (also is/are, use/uses), `BoardSidebar` 5 |
| `${n} file/part/net…` count templates | ~105 | |
| `toLocaleString`/`toLocaleDateString` | 27 | no locale argument anywhere; four hand-rolled `ago()`/`formatBytes` copies |
| `translate="no"` on identifiers | 48 in 20 files | issue #36 work; stays |

The fork (below) wrapped **2,172** strings at v0.52.1, which is the best empirical count of
what a full pass touches: about 2,000 strings, 81 of them punctuation fragments produced by
JSX concatenation (`"· {{0}} hidden"`, `", then"`).

Two structural problems worth fixing in the same pass:

- **`settings/search-index.ts` duplicates `SettingsPanel.tsx` by hand** — 138 index entries
  repeat the 72 `label=` and 104 `title=` strings the panel hardcodes. Today they drift;
  translated, they drift in four languages.
- **Registry labels are evaluated at module load.** A `label: 'Open File'` constant cannot
  follow a language switch without a reload. The fork reloads the page for exactly this
  reason.

Outside the React tree:

| Where | Count | What |
|---|---|---|
| Go handlers, `http.Error` with a literal message | ~140 | `databank.go` 54, `pdfindex.go` 38, `files.go` 32 (archive messages), `sync.go` 19, `obd.go` 16 |
| Go updater `logProgress` + `UpdateStatus.Error` | 26 + | shown in the update overlay |
| Go assistant `Event.Message` | ~11 | "Stopped.", "The AI server is off…" |
| Frontend sites that show a backend body verbatim | ~10 | `incoming-upload.ts`, `fetch-with-cloud-retry.ts`, `assistant-store.ts`, `librarysync-store.ts`, `obd-store.ts`, `fz-key-store.ts`, `IntegrationsSection.tsx` |
| Electron `desktop/main.js` + `updater.js` | 50–60 | 8 menu labels (22 more are OS-localised `role:` items), ~17 dialog strings, ~8 update `reason` texts |
| MCP tool descriptions, personas, kb markdown, assistant system prompt | — | text for the model; stays English (see §4.9) |

Content, not strings:

| File | Size | How it reaches the UI |
|---|---|---|
| `components/home/instructions.md` | 868 words | `?raw` import, rendered by `home/markdown.tsx`, `<!-- docker-only -->` blocks |
| `components/home/rants.ts` | ~450 words | jokes on the start page |
| Release notes | per release | sliced from `CHANGELOG.md` into the signed manifest by `release.sh`; shown by `ReleaseNotes.tsx` |
| `landing/index.html`, `compatibility.html` | 3,240 + 1,400 words | static site, separate deploy |
| `README.md` | 3,460 words | |

Tests: **126 of 189** Playwright specs depend on visible English text. Selection is by
test id (1,397 `getByTestId` calls in 143 files — the CLAUDE.md rule holds), but
assertions are `toContainText` (253) and `hasText:` (214) on those locators. Translating
the interface without pinning the tests to English breaks two thirds of the suite.

### 1.2 The Chinese fork — yueqihe/BoardRipper

"BoardRipper 简体中文版", based on 0.52.1, pushed 2026-11-13, AGPL kept, upstream credited.
It is the only fork with a translation. What it did, from its commit `55d6628`:

- **English text as the key.** `uiText("Open File")` wraps every string in place; the
  catalog `src/frontend/src/i18n/zh-CN.json` maps normalised English → Chinese, 2,172
  entries, `{{0}}` placeholders, a `plural.s` hack for the `'s'` suffix. 120 files touched.
- **A 59-line runtime**, no library. Language in `localStorage` (`boardripper-language`),
  default per build via a Vite `define`, **page reload on switch** (because registry labels
  are wrapped at module load). A `<select>` in the toolbar.
- **Search index translated in place**, English keywords kept, so Chinese *labels* and
  English *keywords* both match.
- **A CJK font stack** on `html[lang="zh-CN"]`.
- **Daily upstream sync** (GitHub Action merges `main`, opens a PR, CI builds the offline
  HTML with `BR_DEFAULT_LANGUAGE=zh-CN`), a Chinese README and a Chinese `instructions.md`.
- One Playwright spec (`chinese-ui.spec.ts`, 5 cases) against the offline build; a unit
  test that every translation keeps its placeholders.

Quality, judged on a 45-entry random sample: the **terms are good** and worth adopting as
the glossary — 板图 boardview, 元件 component, 引脚 pin, 网络 net, 资料库 library, 图层
layer, 走线 trace, 过孔 via, 丝印 silkscreen, 覆铜 pour, 工作清单 worklist, 位号 refdes,
原理图 schematic. The **sentences are raw machine output**: "dim the board" → 面板 (a panel)
and 白板 (a whiteboard), "0 = never snaps" → 0 永不断裂 ("never breaks"), "pin" → 針
(needle) in one tooltip, `performance.memory` transliterated to 性能.内存, doubled words
(版本版本), "another board's worklist" → 另一个委员会 (another *committee*). Roughly a third
of the sentence-length entries carry an error of that kind; the short ones are fine.

**2,113 of 2,172 keys (97 %) still match today's `main` verbatim**, so the dictionary can
seed our Chinese catalog nearly in full — as *machine* state, every entry, until vetted.
That is precisely the case the maintainer tag exists for.

What not to take: the mechanism. English-as-key loses the translation silently on every
wording change, cannot tell "Change" the verb from "Change" the noun, needs the reload, and
cannot express Russian plurals. The term list, the CSS and the two test ideas are the
useful part.

## 2. Decisions

1. **Keys, with the English written inline.** `t('ribbon.sideTop', 'Top')`. The key is the
   identity; the English is the source text; `locales/en.json` is *generated* from the
   code by `i18n:extract` and committed. A wording change keeps the key, changes the
   source hash, and every translation of it turns *stale* — visible, never silent. One-file
   edits for the developer, which is what makes the per-stage language step cheap enough
   to actually happen.
2. **Own runtime, no library.** About 250 lines: `t()`, a `MessageRef` for registries, a
   language store, an ICU-subset formatter (`{name}`, `{n, plural, …}`, `{x, select, …}`)
   on `Intl.PluralRules`. The lite build is one 7 MB file and ships with no network;
   i18next or FormatJS would add 40–100 KB and a second message syntax to learn. The
   project already writes its own tokenizers and a minisign verifier for the same reason.
3. **The vetting state is data, per key per language, in a sidecar file.** States
   `machine` and `vetted`; `stale` is derived (source hash differs). Translators edit
   strings; the state file is written by scripts. The UI can read it (Debug ▸
   Translations).
4. **Live switch, no reload.** Registries hold `MessageRef`s, not strings; `useT()` makes
   every component re-render; stores build toasts at event time. Dockview panel titles and
   the document title are refreshed by the store's listener.
5. **Backend messages become codes, later.** The frontend shows about ten backend bodies
   verbatim. Phase 3 gives the handlers `{error, code, params}` with the English body kept
   as fallback — the `X-Boardripper-Cloud-Error` header is the precedent. The server
   itself never translates; it has no interface.
6. **Tests run in English.** Under WebDriver with no stored language the app picks `en`
   regardless of `navigator.languages`; `?lang=` overrides for the one spec that checks the
   other languages. Nothing in the 126 text-asserting specs changes.
7. **Machine translation is a maintainer script, not a runtime feature.** `i18n:fill`
   calls an LLM with the glossary, the key path and the English, writes the result as
   `machine`. The key lives in `~/.config/boardripper/release.env` next to the signing
   password. (DeepSeek is already wired for the in-app assistant and is strong in
   Chinese; the Claude API is the default. Open question §7.)
8. **Not translated, on purpose:** net, part, pin, file and format names (already
   `translate="no"`); Debug *log lines* (bug reports are grep-able in one language);
   MCP tool descriptions, personas, kb; release notes (English in the manifest, with a
   one-line notice in the other languages); `rants.ts` (jokes — English only, exempt by
   key prefix); the Allegro/CPU package names in `cpu-packages.ts`.

## 3. The catalog

```
src/frontend/src/i18n/
  index.ts              t(), msg(), useT(), useLanguage(), setLanguage(), MessageRef
  format.ts             ICU subset; fmtNumber, fmtDate, fmtRelative, fmtBytes (replaces the four copies)
  locales/en.json       GENERATED by i18n:extract from the code; committed; the source of truth for text
  locales/de.json       flat  { "key": "text" }
  locales/zh-CN.json
  locales/ru.json
  locales/de.state.json { "key": { "state": "machine" | "vetted", "src": "a1b2c3d4", "at": "2026-11-25", "by": "fill" | "alexey" | "fork:yueqihe" } }
  locales/zh-CN.state.json, ru.state.json
  locales/GLOSSARY.md   one table: English term → de / zh-CN / ru, with a note per term
src/frontend/scripts/i18n/
  lib.mjs  extract.mjs  check.mjs  fill.mjs  vet.mjs  report.mjs  import-fork.mjs  eslint-plugin.mjs
```

Two things from the first draft were dropped while building: a generated `keys.d.ts`
union type (it would have made every new string a two-step — write it, regenerate the
type — and `check` already refuses a key the code and the catalog disagree on), and a
separate pseudo-locale script (the pseudo-locale is in the runtime, `?lang=pseudo` on a
dev build, no file to generate).

**Key naming.** `<surface>.<thing>[.label|.hint|.title|.placeholder]`, lowerCamel, at most
four segments. Surfaces: `app`, `toolbar`, `ribbon`, `sidebar`, `settings`, `library`,
`worklist`, `history`, `tools`, `pdf`, `home`, `firstRun`, `update`, `toast`, `shortcut`,
`legend`, `compare`, `slide`, `minimap`, `view3d`, `assistant`, `debug`, `desktop`,
`backend`. A key is written once and never renamed to match wording — the wording is in
the value.

**Message syntax** — the ICU subset the formatter implements, nothing more:

```
t('library.folder.count', '{n, plural, one {# file} other {# files}} in {folder}', { n, folder })
ru: {n, plural, one {# файл} few {# файла} many {# файлов} other {# файла}} в {folder}
zh: {folder} 中有 {n} 个文件
t('ribbon.side.title', '{side, select, top {Top side} bottom {Bottom side} other {Both}}', { side })
```

`#` is the count formatted for the language (`1 234` vs `1,234`). Every placeholder in the
English must appear in the translation; `check` enforces it (the fork's one good test).

**Translator notes** (2026-12-01, from a reviewer: "add translator comments before short
labels like Up — libintl shows them in the translation file"): a `// i18n: …` comment on
the line above a `t()`/`msg()` call, or `/* i18n: … */` inline before the call in JSX,
is the note for that key. The extractor writes `locales/en.notes.json`; `fill` sends the
note with the English; `report --list` and the review page show it. Only a comment-only
line above counts, so an inline note on the previous call does not leak onto the next.
62 notes at the start, on every one- or two-word label whose context is not obvious.

**Registries** store refs, not strings:

```ts
label: msg('shortcut.openBoard', 'Open File')     // MessageRef {key, en}
…
<span>{t(shortcut.label)}</span>                   // resolved at render
```

`t()` accepts a key, a key + English default, or a `MessageRef`. The extractor scans for
both `t(` and `msg(` with literal arguments; a computed key is a lint error — if a key must
be built from data (`connector-kinds`, `board-legend` rule ids), the registry lists every
possible key as a `msg()` so extraction sees it.

**Settings search index** stops being a copy. Each setting row declares its key once
(`settings.outline.strokeWidth.label` / `.hint`); the panel and the index both resolve it,
and the index matches against the current language **and** the English (plus the existing
keyword lists), so "Stroke" still finds "Strichbreite". This removes 138 hand-kept
duplicates.

**Formatting** goes through `format.ts` with the current language: decimal comma for de
and ru, `Intl.DateTimeFormat` for dates, `Intl.RelativeTimeFormat` for "3 min ago", bytes
with the right separator. Units (mil, mV, Ω, %) never change. Natural sort of refdes stays
locale-agnostic as it is.

## 4. Runtime behaviour

### 4.1 Choosing the language

Order: `?lang=` in the URL (tests, links) → `localStorage` `boardripper-language` →
`navigator.languages` matched against the available set (`de-AT` → `de`, `zh-TW` → `zh-CN`
*not* assumed: Traditional is a different language, falls to `en`) → `en`. Under WebDriver
with nothing stored: `en`. The picker lives in **Settings ▸ Interface** (next to the
interface scale) and as a **card on the start page** beside the quality cards; not in the
app bar, which carries app-level controls only (proposal C). Switching writes the store,
sets `document.documentElement.lang`, the title, and notifies — no reload. Popout windows
share the JS context and follow.

### 4.2 Fallback

A missing key renders the English default from the code (inline), logs `log.ui.warn` once
per key in dev, never in production. A release never ships a missing translation anyway
(§5), so this is a safety net, not a mode.

### 4.3 Outside React

- Toasts and status text are built when the event happens — `t()` at call time is correct.
- `BoardRenderer`'s hover tooltip and the worklist tooltip build DOM imperatively
  (`innerHTML` at `BoardRenderer.ts:7617`); they call `t()` when they build, and they
  rebuild on hover, so they follow a switch at the next hover. Fine.
- The Canvas2D label overlay draws board text, never interface text. Untouched.
- Slide-mode PNG header: date through `fmtDate`, caption words through `t()`.
- Module-level string constants are the one forbidden shape. `check` flags a `t(` call at
  the top level of a module (outside a function) — the fork's `MOD_LABEL = uiText("Ctrl")`
  is that bug.

### 4.4 Typography

`html[lang^="zh"]` gets a CJK stack (`PingFang SC`, `Microsoft YaHei`, `Noto Sans CJK SC`,
`system-ui`) and line-height 1.5; `html[lang="ru"]` keeps the Latin stack (every bundled
font has Cyrillic — verify once). German is the layout risk, not Chinese: ~30 % longer
words ("Unterseite", "Arbeitsliste", "Einstellungen"). The ribbon pills, the side switch,
the sidebar tab captions and the Settings tab strip (seven 38 px cells) are the places to
look. `pseudo.mjs` builds an `en-XA`-style locale (`[Ţôþ ÿÿ]`, +35 %) so truncation shows
in English with no translator involved; `?lang=pseudo` in dev only.

### 4.5 Content files

- `home/instructions.md` → `instructions.de.md`, `.zh-CN.md`, `.ru.md`; front-matter
  `state: machine | vetted`, `src: <hash of the English file>`. `check` treats them like
  keys. The fork's `instructions.zh-CN.md` is the seed.
- Release notes: English, with `update.notesEnglish` ("Release notes are in English.")
  shown above them in the other languages.
- First-run and welcome text: ordinary keys.

### 4.6 Chrome's own page translation (issue #36)

Stays as it is. A German or Chinese interface means Chrome no longer offers to translate
the page for those users, which removes the trigger for most of them; the guard and the
"one string per element" rule remain for everybody else and for board data.

### 4.7 Backend (phase 3)

Handlers that the frontend echoes get `writeError(w, status, code, params...)` producing
`{"error": "<English>", "code": "archive.noBoards", "params": {"name": "…"}}`. The frontend
keeps `backend.<code>` keys and falls back to `error`. ~140 literal sites, but only the
~10 echoed paths need codes first: upload/archive, cloud retry, library sync, OBD, FZ key,
assistant. The updater's 26 progress lines get codes the same way (`update.step.pull`…).

### 4.8 Desktop (phase 3)

`desktop/main.js` reads the language the renderer saved (settings.json, written over IPC
on switch) and loads `desktop/locales/<lang>.json`, which `extract` emits from the
`desktop.*` keys. Menu `role:` items are already localised by Electron. Update dialogs
take their `reason` texts by key.

### 4.9 Model-facing text

MCP tool descriptions, the technician persona, the kb and the assistant's system prompt
stay English. The assistant prompt gets one line: "Answer in the language tagged `{lang}`"
with the interface language, and the assistant panel's own chrome is ordinary keys.

### 4.10 Vetting aids

- **Debug ▸ Translations**: the current language's `machine` and `stale` entries, key,
  English, current text, with "copy vet command". The same list as `i18n:report`, in the
  app, so a vetter sees it where the text is used.
- No markers inside strings — they break layouts and the text-asserting tests.
- A GitHub issue template "Translation error" with language, key and screenshot.

## 5. The workflow — the language step in every stage

This is the requirement; the tooling exists to make it a two-command habit.

**While building a feature:**

1. New or changed text is written as `t('ns.key', 'English')` or `msg(…)`. Never a bare
   string in JSX, a toast, a title or a registry label. ESLint rule `i18n/no-literal-text`
   on JSX text and the listed attributes (title, aria-label, placeholder, label) makes a
   forgotten one a lint error, with an `// i18n-exempt` escape for identifiers.
2. `npm run i18n:extract` — regenerates `en.json` and `keys.d.ts`. Fails on a key used
   with two different English defaults and on a computed key.
3. `npm run i18n:fill` — for every language, every key that is missing or stale gets a
   machine translation, written with `state: machine`, `src: <hash>`. Batches of ~40 keys
   per request, the glossary and the key path in the prompt, the English of sibling keys
   as context. Idempotent: re-running changes nothing already filled.
4. `npm run i18n:check` — must pass before the change is done. Fails on: a key in code
   missing from `en.json` (extract not run), a key in `en.json` missing from any language,
   a placeholder mismatch, a top-level `t()`, an unused key (dead translation). **Does not
   fail on `machine` or `stale`** — it prints the counts per language. A release can ship
   machine translations; it cannot ship holes.

**Where it is enforced:**

- `release.sh` runs `i18n:check` in the pre-flight beside `tsc -b --noEmit`.
- CI runs it on every push.
- CLAUDE.md gets one rule under Conventions:

  > **Interface text.** Every user-visible string goes through `t()`/`msg()`; a change is
  > not done until `npm run i18n:extract && npm run i18n:fill && npm run i18n:check` pass.
  > Machine translations ship tagged `machine`; vetting is a separate step, never skipped
  > silently and never faked by flipping the state without reading the text.

- The pre-flight on :1234 includes a look at the changed surface in de and zh-CN
  (`?lang=de`), same as the touchscreen look.
- `CHANGELOG.md` gets a "Translations" line per release:
  `de 14 new (machine), 3 vetted · zh-CN 14 new (machine) · ru —`. The line is produced by
  `i18n:report --changelog`, not written by hand.

**Vetting** (built 2026-12-01; a claude.ai artifact was tried first and dropped the same
day: its store takes no writes from anyone who merely has the link — signed-out people
have no store, signed-in outsiders are read-only — and the whole point was "link =
permission to edit", with garbage filtered by the maintainer):

1. The review page is `https://www.ripperdoc.de/boardripper/vet/?lang=<lang>&key=<key>`,
   served by the landing site's shared host (PHP 8.2 on LiteSpeed, confirmed with a probe).
   `tools/i18n-vet/index.html` is the table, `api.php` the entire server side: the
   catalogs, state files, source hashes, notes and `meta.json` are static files under
   `catalog/`; suggestions go to `private/<lang>.jsonl` (append log) and
   `private/<lang>.latest.json` (one document per key), a folder `.htaccess` denies to the
   web; the per-language key in the link is the only credential (`hash_equals`), stored in
   `private/keys.json`. Caps: 16 KB body, 4,000-character text, 20,000 documents. Each
   row: English, translator note, translation, state (machine / approved / English changed
   since), any pending suggestion; Approve / Edit / Withdraw (own suggestions, by a
   per-browser id); placeholder check in the browser; name typed once; the page polls
   every 20 s. A "How to review" box opens on the first visit.
2. Publish / refresh: `scripts/i18n-vet-deploy.sh` stages page + api + catalogs from the
   working tree and uploads over the same FTP path as the lite build (port-21 probe, one
   login); `--links` prints the links, `--rotate <lang>` replaces a leaked key. Keys live in
   `~/.config/boardripper/vet-keys.json`, never in the repo. Run it after every release so
   the table shows the new keys.
3. Pull: `npm run i18n:pull-vetting` fetches `api.php?op=export` per language and runs
   `apply-vetting.mjs` (approve → vetted with name and date; edit → new text + vetted;
   skipped and listed: a key no longer in the code, a placeholder mismatch, an English whose
   hash changed since the reviewer saw it, an approval of a text the catalog no longer
   holds). `--dry-run`, `--save file.json`. Then `i18n:check`, commit, release, redeploy.
4. Who: anyone Alexey sends a link to. Chinese: yueqihe (the fork's author) and a native
   technician are the obvious first asks.

**Corrections from the app** (2026-12-08, test phase). While the interface is not English
and the session has had a board or PDF open (`sessionStorage`, a cheap sign of a real user),
a right-click on translated text offers *Correct this translation*. The runtime remembers
every string `t()` returned with its key (`messageForText`, 6,000 entries, cleared on a
switch), so the clicked element's own text, title, aria-label or placeholder finds its
message; Settings ▸ Language has *Correct a translation…* with a search over everything on
screen, for elements whose right-click belongs to another menu (the app blocks the browser
menu everywhere, so the correction menu waits one frame and opens only if no app menu did).
The dialog shows the translator note, the English, the current text; refuses a dropped
placeholder or a link; takes an optional name for the credits; and posts to
`tools/i18n-vet/contribute.php` (public, CORS `*`, `text/plain` so no preflight). The server
cleans the text (no markup, no control or bidi characters, no links, length cap), requires a
key that exists in the published catalog and identical placeholders, rate-limits per IP hash
(40/h) and overall (3,000/day), drops duplicates, and appends `private/contrib-<lang>.jsonl`.
A failed send waits in `localStorage` and goes with the next one. `?op=stats` is public
(thank-you numbers, rejected entries excluded); `?op=list` needs the language's review key or
the maintainer key; `?op=status` the maintainer key. Review: `npm run i18n:contributions`
lists pending entries, `--accept id,…` merges them through `apply-vetting.mjs` (vetted, credited
as "name (app)") and marks them accepted, `--reject id,…` hides them. E2E
`tests/i18n-correct.spec.ts` (endpoint intercepted).

**Spanish** (2026-12-08): neutral Latin American Spanish, glossary column from pcbcool.com/es
and Spanish-language repair guides (ProZ refuses automated reading). 2,659 keys written by four
agents in parallel, all `machine`.

## 6. Seeding Chinese from the fork

`import-fork.mjs <path to fork clone>`: for each of our keys, normalise the English
default the way the fork did (collapse whitespace, replace `{name}` with `{{i}}` in
order), look it up in the fork's `zh-CN.json`, convert placeholders back, write
`zh-CN.json` + state `machine`, `by: "fork:yueqihe@55d6628"`. Expected hit rate ~90 % of
keys (97 % of the fork's keys match our text; our keys will also split a few of its
fragments). The glossary table is seeded from the fork's term choices (§1.2). The fork's
`instructions.zh-CN.md` seeds ours. AGPL to AGPL, attribution kept.

## 7. Phases

| Phase | What | Size |
|---|---|---|
| 0 | Runtime (`i18n/index.ts`, `format.ts`), the five scripts, the ESLint rule, `keys.d.ts`, unit tests (formatter, plural rules for the four languages, parity, placeholder check, no top-level `t`), tests pinned to `en`, CLAUDE.md rule, `release.sh` gate | one session |
| 1 | Move the strings. Surface by surface, each shippable on its own with the English fallback: ribbon/toolbar/status bar/sidebar/context menu/toasts → Settings (+ search index unification, the one real refactor) → Library/Worklist/History/Tools → Home/first-run/update → Debug chrome/Assistant/3D/Slides. Plurals rewritten to ICU on the way (66 ternaries, ~105 templates); the four formatters merged. | 3–5 sessions; ~2,000 sites, ~130 files |
| 2 | `de` and `zh-CN` catalogs (`fill`, zh seeded from the fork), picker in Settings and on the start page, CJK CSS, pseudo-locale pass over the ribbon/side switch/tab strips, `tests/i18n.spec.ts` (switch, parity of a few surfaces, no missing-key warnings, the Chinese settings search), instructions.md per language. **First language release** (feature release, second digit). | 1–2 sessions + vetting time |
| 3 | Backend error codes on the echoed paths and the updater steps; Electron menu/dialogs; assistant language line | 1–2 sessions |
| 4 | `ru` (fill + Alexey vets); landing page `de`/`zh-CN`/`ru` with `hreflang` — static HTML, separate deploy, later; README stays English | later |

Phase 1 is the cost. It is mechanical and reviewable per surface; the fork did all 120
files in one commit, which is the wrong grain for review.

## 8. Open questions for Alexey

1. **Inline English + extraction** (decision 1) versus hand-written `en.json` keys only.
   Recommendation stands: inline, because it is one file per change.
2. **Fill engine:** Claude API by default, DeepSeek for `zh-CN`? Or one engine for all,
   and the glossary carries the Chinese quality.
3. **Debug panel and Assistant panel chrome** — in scope for phase 1 or left English until
   phase 3? Recommendation: in scope, they are small (70 + 32 sites) and users see them.
4. **Chinese vetting** — invite yueqihe? A reply on their repo before we import, as a
   courtesy, even though the licence allows it.
5. **Picker on the start page** as a card, or only in Settings. Recommendation: both; the
   start page is where a first-time Chinese user needs to find it.
6. **Traditional Chinese** — out of scope; `zh-TW` users get English, not Simplified.
   Confirm.

## 9. Translatability review — every string shape, and how it goes through

Three passes over the code (grep survey, the ESLint rule's 1,826 hits, and an independent
review of the runtime) against one question: can this shape be translated with the system
as built, and if not, what is missing. Status: ✓ handled by the runtime as built, ◐ handled
but needs the migration pass to apply it, ✗ needs a feature (phase noted).

| Shape | Where | Count | Status | How |
|---|---|---|---|---|
| JSX text, `title`, `aria-label`, `placeholder`, `label` attrs | 93 `.tsx` | ~1,300 | ◐ | `t('ns.key', 'English')` at render; `useT()` in the component. The ESLint rule finds every one. |
| Conditional literals `{cond ? 'A' : 'B'}` | everywhere | many | ◐ | two `t()` calls, or `{x, select, …}` when the condition is a value. The rule reports both branches. |
| Concatenated fragments `'Show ' + name`, `{n} item{s}` | 66 + ~105 | ◐ | one message with `{name}` / `{n, plural, …}`; the fork's 81 punctuation-fragment keys are what the alternative looks like. |
| Registry labels evaluated at module load (shortcuts, TABS, slots, themes, presets, legend) | `store/*.ts` | ~400 | ✓ | `msg()` refs, `t(ref)` where shown. `check` fails a top-level `t()`. Proven on `keyboard-shortcuts.ts` (73 refs) and `Sidebar.utils.ts`. |
| Toasts built in stores at event time | 102 + mcp-bridge 12 | ◐ | plain `t()` at call time is correct — the toast is made when the event happens. Proven on the two drop toasts. |
| Dockview tab titles with a fixed word (Worklist, Database Editor) | `dockview-api.ts` | 2 | ✓ | `STATIC_PANEL_TITLES` + `retitleStaticPanels` on add, on switch and on layout restore (a saved layout carries the old language's title). Board and PDF tabs are file names. |
| `window.confirm(...)` texts | 6 | ◐ | `t()` at call time. |
| Imperative DOM (`BoardRenderer` tooltip `innerHTML`, HUD) | 2 sites | ◐ | `t()` when the DOM is built; rebuilt per hover, so a switch shows at the next hover. |
| Keyboard key names (`Space`, `Ctrl`) in `formatShortcut` | 1 registry | ◐ | `t()` inside `formatKeyName` (called at render). Symbols (⌘ ⌥ ⇧) stay. |
| Numbers, dates, sizes, relative times | 48 `toLocale*`/`toFixed`, 4 hand-rolled formatters | ◐ | `fmtNumber` / `fmtDate` / `fmtDateTime` / `fmtRelative` / `fmtBytes` with the current language; `{n, number}` inside messages. Plain `{n}` stays unformatted on purpose (tests match raw counts). |
| Sorting | 25 `localeCompare` | ✓ | names are refdes and files; `natural-sort.ts` stays locale-agnostic by design. No change. |
| Settings search index (duplicate of panel labels) | `search-index.ts` 138 | ✗ phase 1 | rows declare one key, panel and index resolve it, search matches current language + English + keywords. The one real refactor. |
| Markdown content (`instructions.md`) | 1 file, 868 words | ✗ phase 2 | `instructions.<lang>.md` + front-matter state; `check` treats them as keys. |
| Jokes (`rants.ts`), release notes, Debug log lines, MCP/assistant prompts | — | ✓ exempt | English by decision 8; `eslint-disable` on the two files. |
| Backend bodies echoed in toasts | ~10 sites, 162 Go literals | ✗ phase 3 | error codes + `backend.<code>` keys, English body as fallback. |
| Electron menus and dialogs | 50–60 | ✗ phase 3 | `desktop/locales/<lang>.json` from the `desktop.*` keys. |
| PWA manifest `name`/`description` | `vite.config.ts` | 2 | ✓ exempt | build-time, the product name. |
| Canvas-drawn text | glyph/TVW debug overlays only | — | ✓ exempt | developer drawings. Board text is never interface text. |
| `<html lang>`, CJK font stack | `main.tsx`, `index.css` | — | ✓ | `applyDocumentLanguage()` at boot and on switch; `html[lang^="zh"]` stack. |
| Tests asserting English (`toContainText`) | 126 spec files | ✓ | WebDriver ⇒ `en` unless `?lang=`/stored; `tests/i18n.spec.ts` covers the other languages. 33 touched specs pass unchanged. |
| A local variable named `t` beside `useT()` | 33 files use `t` lambdas | ✓ | `check` fails the file; the migration renames the lambda (done in six files). |
| `useCallback`/`useMemo` deps | — | ✓ | `t` is a stable function; the hooks rule wants it listed — add `t` to the deps (one site so far). |
| Right-to-left languages | — | — | out of scope; nothing in the layout assumes it. |

An independent review of the runtime and scripts (2026-11-29) found one real defect in
the slice — `SidebarCycleButton` still read `TAB_LABELS[tab]` as a string and would have
shown `[object Object]` in the tooltip once the rail was hidden; tsc accepts an object in a
template — and fourteen hardening points, all applied: a `MessageRef` used as a string now
prints `[i18n ref <key>]` (and errors in dev) so the same slip can never pass a text
assertion; option tables are prototype-free and parameters are looked up with
`Object.hasOwn` (a `select` on `'constructor'` threw inside a render); `setLanguage`
refuses an unknown id; `useT()` returns a per-language `t` so `[t]` in a memo recomputes;
Dockview panels render through portals, so App's `useT()` does **not** reach them — every
panel root needs its own (the check enforces it); the dockview title listeners are disposed
on re-entry; whitespace between plural options is any whitespace; `'#'` is the one escape
(a literal hash inside a plural body) and `#1` is flagged; the pseudo-locale accents
plural/select bodies too; `fill` writes after every batch and tolerates a preamble; `vet`
works without `--by`; a computed `t()` key is an error; the shadowed-`t` check walks the
AST for a `t` declared inside a scope that binds `useT()`. A parity test now runs the
scripts' placeholder port against the TypeScript parser over every catalog string plus a
hostile corpus (62 unit tests in all).

Three traps found by building, now guarded: (1) `useT()` must be inside the component, not
its props type — a mechanical insert put it between `{` and `}` of a destructured
parameter once; (2) the placeholder check cannot be a regex: `one {Ignored file}` reads as
a placeholder `{Ignored` — the scripts use a port of the parser; (3) a `.tsx` that imports
`t` without `useT()` renders the old language after a switch, which looks fine in every
test that never switches — `check` fails it.

## 10. What was built (phase 0, 2026-11-29)

- Runtime: `src/i18n/index.ts` (t, msg, detection, live switch, pseudo-locale), `format.ts`
  (ICU subset, Intl helpers), `react.ts` (useT, useLanguage). No dependency, no store
  import. 26 unit tests.
- Catalogs: `en.json` generated (120 keys), `de` / `zh-CN` / `ru` complete, all 120 ×3
  tagged `machine` — 96 Chinese from the fork (`by: fork:yueqihe@c192dd3`), the rest and
  all German and Russian by this session (`by: manual:claude-fable-5.1-session`). Nothing
  is vetted. `GLOSSARY.md` seeded.
- Scripts: `extract`, `check`, `fill` (anthropic / deepseek / manual), `vet`, `report`
  (`--list`, `--changelog`, `--progress`), `import-fork`; ESLint rule `i18n/no-literal-text`
  (warn); `npm run i18n:*`; `release.sh` pre-flight gate; CLAUDE.md rule.
- Picker: Settings ▸ Interface ▸ Language (`data-testid="language-select"`, native names,
  pseudo on dev builds). Start-page card: phase 2.
- Proof slice: activity rail, sidebar tabs, status bar, keyboard-shortcut registry and its
  three cheat sheets, board legend keys, Dockview static titles, two drop toasts (plural).
- E2E `tests/i18n.spec.ts`: WebDriver default is English under a German locale; `?lang=de`
  translates rail and status bar; the picker switches live with no navigation and
  persists; `?lang=` overrides the stored choice; the cheat sheet reads the registry in
  German.
- Migration meter at the start: 1,826 literal sites in the `.tsx` files
  (`npm run i18n:report -- --progress`).

### 10.1 Phase 1, first tranche (2026-11-29)

Toolbar (app bar, About, update badge and popover, global search), every ribbon slot
(side switch, transforms, history, find fields, ghosts, dim, net lines, hover info, legend,
PDF follow, fit, minimap, slides, the whole 3D menu), the board and PDF context menus with
their toasts, and the store-made texts behind them (scroll-binding labels, diode-mode
titles, 3D quality presets and board looks). 349 keys, all three catalogs complete and
tagged `machine`. The two surfaces were migrated by two agents in parallel on disjoint
files with the parent running extract/fill/check afterwards — a workable grain: each agent
reported its uncertain spots (a sentence split around a link in the update popover, a
`'worklist'` fallback word fed into another message, a `1 pins` → `1 pin` correction) for
the parent to decide. Chinese: the seed dictionary covered 123 of the 206 new keys and
got the trade vocabulary applied on top (点位图, 信号, 二极体值, 翻面, 适应窗口 — see
GLOSSARY.md); German and Russian were written in-session.

### 10.2 Phase 1, second tranche (2026-12-03)

The board sidebar (Info, Layers, Search, Revisions, Notes, OBD card, pin table), the PDF
viewer (toolbar, search, filter and colour menus, tab link menu, load states, toasts), the
worklist panel and its toasts, and the board panel's overlays (ribbon slot names, legend,
minimap, slide mode, resize popup, load banners, the renderer's hover tooltip). 1,017 keys,
all three catalogs complete, 350 translator notes. Four agents in parallel on disjoint
files; the first run was cut off by the usage limit mid-way and the second picked up from
the partial tree — the "keep tsc clean for your files as you go" rule is what made that
restart cheap. Reviewer-visible English changes: a handful of `1 pins`-type plurals now
read `1 pin`. The seed dictionary covered 512 of 667 new Chinese keys; 53 of those were
rewritten to the trade vocabulary (信号, 点位图, 幻灯片模式), the rest of the Chinese, all
German and all Russian were written in-session. Meter: 1,692 → about 1,000 literal sites,
almost all in Settings, Library, Home, Tools and Debug.

### 10.3 Phase 1, third tranche (2026-12-03)

The Library destination (Board# / Folders / PDF trees, source menu, status strip and
notices, file details, bindings, donors, PDF text search, failed-index list, metadata
editor), the History panel, the folder-library chip and empty state, the first-run and
welcome setup, the session-restore prompt, and the toasts behind them. 1,366 keys, 460
translator notes, all three catalogs complete. History's time column keeps its compact
"3 min" / "2 h" / "yesterday" form through keys rather than `Intl.RelativeTimeFormat`,
which is too wide for a 10 px column. Sentences with a `<code>` or `<em>` in the middle
use one message with a private-use marker split around the emphasised word
(`PdfViewerPanel`'s pattern), so translators move the word freely. Chinese: 239 seed hits,
17 rewritten to the trade words (点位图; donor boards are 参考板, not 捐赠板). Remaining
English: Settings (457 sites), Tools, Debug, Assistant, Integrations, the start page.

Pre-existing, not touched: `board-bar-menu.spec.ts` expects 19 default ribbon slots and
there are 25 in `main` (verified on the committed HEAD); its floating-drag distance
assertion fails too — it measures pixels of a drag, nothing text-related, and was not
re-run against HEAD.
