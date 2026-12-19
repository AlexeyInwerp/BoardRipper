# Ticket links and the board lookup

**Status:** step 1 built 2026-12-19 (this repository). Steps 2 and 3 are
planned; step 2 is work in the CRM (`RipperDoc-CRM`).

## Why

A repair ticket knows the device ("MacBook Pro A2338", sometimes a board
number). The technician then opens BoardRipper and finds the board by hand.
The goal: one button on the ticket's device card opens the boardview, and
later the worklist made during the repair shows up on the ticket.

The existing link (`/?board=…&net=…`, v0.54) could not carry this:

- It opened nothing when a board had more than one file. Measured on the live
  library: 2,827 board numbers, **1,158 of them with several files** (Apple
  820-numbers: 254 of 368). All eight Apple boards tried ended in "pick one".
- It knew board numbers only. A ticket mostly has a model name.
- It downloaded the whole board list (12.8 MB) to find one row.

## Three steps

1. **BoardRipper** — a link opens the first file of a board; `q` takes model
   data; anything ambiguous lands in the search; one server-side lookup
   answers all of it, and outside programs can call it. **Done.**
2. **CRM** — a Boardview button on the device card, a board number per
   device. Planned.
3. **Both** — the link carries the ticket number, the worklist keeps it, the
   device card shows the worklist and saves it as a tech note. Planned.

## Step 1: what was built

### The lookup

`GET /api/lookup` (backend package `lookup`) answers "which board is this and
which library files show it" for

- `board=<key>` — exact: a board number in any spelling, a board alias, a
  model code the library files boards under, a library folder;
- `q=<text>` with optional `brand=` — model data, a file name, a board number
  among other words.

It is the library's own sorting walked from the other end. The scanner files
every board under brand → model → board number with the reference database
(`boards.db`, ~4,000 boards of ~1,500 models) and the names in its path; the
lookup goes from a name to the board through the same two sources. Nothing new
is stored.

Tiers, strongest first:

| `match` | Found because | Source |
|---|---|---|
| `board_number` | the text is or contains this number | reference DB, then the library's own numbers |
| `board_alias` | an alias of the board | reference DB |
| `model_number` | the model number (`A2338`, `E6410`, `Inspiron 5490`) | reference DB |
| `model_alias` | a model identifier (`MacBookPro17,1`) | reference DB |
| `model_name` | every word of the model's name is in the text | reference DB |
| `library_model` | the library files boards under this model code (`GA503QS`), in its model column or as a word of the file name | library |
| `library_key` | a folder or manufacturer bucket of that name | library |
| (loose `files`) | the words are in the path, model, number or manufacturer | library |

Rules that matter:

- Spelling of numbers is ignored (`nmd711` = `NM-D711`); revisions of an Apple
  board (`820-02016-A`, `-07`) are one entry.
- A number that cannot stand alone (`5490`, `T14`) needs brand or family; a
  named family excludes the same number in another family; a named brand
  excludes every other brand, in the reference DB and among files.
- In names a number is a whole number (`13` is not in `820-01300`); brand
  names and filler words are not required; when the full text finds nothing,
  the model codes in it are tried alone (`Vivobook X555QG` → `X555QG`).
- Byte-identical copies count as one file.
- **First file** = the file named exactly after the board, then by name.
- **`direct`** (what a link opens without asking) is set only when one board
  is meant. A model with two different boards (`A2338` → `820-02020`,
  `820-02773`) is never opened by guess; a folder holding several boards
  neither.

Measured on a copy of the live list (120,096 rows, on the Mac): by number
about 7 ms, by name 20–45 ms. One trap: without `ANALYZE` statistics SQLite
walked the `file_type` index for the by-number query (~50 ms), so that query
names its index.

### Links

`parseDeepLink` / `openDeepLink` (`store/file-actions.ts`) ask the lookup
instead of filtering the list in the browser.

| Link | Result |
|---|---|
| `?board=820-02016` | opens `820-02016.bvr`; a notice says "one of 4 files" with **Show all** |
| `?q=MacBook Air A2337&brand=Apple` | one board → opens it |
| `?q=MacBook Pro A2338&brand=Apple` | two boards → nothing opens, the toolbar search lists both |
| `?board=820-99999&q=…` | board first, text as fallback |
| nothing found | a notice, and the text stays in the search field |

`file`, `net`, `part`, `pin`, `side` are unchanged. The toolbar search calls
the same lookup while typing, so "A2338" finds its boards there too
(`search-lookup-board` rows; the file count beside a row lists that board's
files).

### The API describes itself

`GET /api` (JSON: version, `features`, endpoints) and `GET /api/docs`
(Markdown) are served from `src/backend/apidocs/API.md`, compiled into the
binary. Work on the CRM needs the BoardRipper address and nothing from this
repository:

```
curl http://rd-nas:1336/api/docs
```

Settings ▸ Integrations ▸ *Other programs* shows that address. A test keeps
the index and the text in step (`apidocs_test.go`); the rule is: change an
integration endpoint → change `API.md`, and add to `Features` when a caller
has to test for it.

### Tests

- Go: `lookup/lookup_test.go` (every tier and rule on a small reference DB
  and library), `handlers/lookup_test.go`, `apidocs/apidocs_test.go`.
  `BR_LOOKUP_MEASURE=<dir with boards.json, pdfs.json>` runs the lookup over a
  real library dump and prints what each query finds.
- Browser, mocked server: `tests/deep-link.spec.ts` (first file + Show all,
  two boards → search, `q`, fallback, nothing found, search rows).
- Browser, real server: `tests/deep-link-live.spec.ts` with
  `scripts/lookup-live-server.sh` — scanner → lookup → link → open board,
  nothing mocked. Opt-in (`LOOKUP_LIVE=1`).

## Step 2: the CRM side

Everything the CRM needs is in `GET /api/docs`. In outline:

- **Setting:** the BoardRipper base URL (Settings ▸ Integrations in the CRM).
  Calls go from the CRM backend; BoardRipper sends no CORS headers.
- **Device card** (`TicketDeviceCard.tsx`, next to *Apply from KB*): a
  **Boardview** button.
  - board number known → `<base>/?board=<number>&ticket=T-00142`
  - otherwise → `<base>/?q=<model name>&brand=<brand>&ticket=T-00142`
  - sending both `board` and `q` is fine: the text is the fallback.
- **Board number per device.** Today `board_number` is a column of
  `device_models`, typed by hand, shared by every device of the model. One
  A2338 is `820-02020` (M1), the next `820-02773` (M2). It belongs on the
  customer device, with the model's value as a default.
- **Filling it in:** when a device is added, the CRM calls
  `/api/lookup?q=<model>&brand=<brand>`. One board → store it. Several →
  offer them. None → keep linking with `q`. The same answer says whether the
  button will open a board directly (`direct`) or the search.
- **Bulk option:** `/api/boards/hierarchy` is the whole reference database
  (model → boards), if the CRM wants to prefill without one call per device.

`ticket` in the link is ignored by BoardRipper until step 3, so the CRM can
send it from the start.

## Step 3: ticket and worklist

Agreed so far: the reference is the plain ticket number (`T-00142`), and the
first form of "worklist on the ticket" is a tech note.

- BoardRipper reads `ticket` from the link and stamps it on the worklist it
  creates or loads for that board; the worklist shows a `T-00142` chip that
  links back. The CRM needs a route that accepts the number
  (`/tickets/T-00142`); today `/tickets/:id` takes the UUID only.
- The CRM reads worklists from BoardRipper (`GET /api/worklists?since=`) and
  shows the one for the ticket on the device card, with *Save as tech note*
  (a `ticket_events` note with `tech: true` and the device row's id).
- A ticket number does not say which device of a ticket is meant. The note is
  saved from the device card, so the card decides.

Open:

1. Reading from the CRM first, sending from BoardRipper later? Sending needs
   a CRM token stored in BoardRipper, which has no login — the token would
   have to be narrow (write tech notes, read open ticket numbers, no customer
   data) and must not live in `/api/config`, which is readable by anyone on
   the network.
2. One note that keeps updating, or a live view plus one snapshot when the
   repair is done? Recommended: live view plus snapshot — a note that changes
   under the reader is a poor record.

Further links, not planned yet: repair history per board from past worklists,
a replaced part becoming a ticket part "needed", a slide PNG as attachment.

## Not done in step 1

- An MCP tool for the lookup (`board_resolve` exists and covers board
  numbers; a `board_lookup` mirror of `/api/lookup` is small).
- A user preference for which file of a board opens first (format, revision).
- Net search from a ticket: `net=` exists; nobody asked for more.
- Reference data quality is visible in answers (for example `Dell 5490`
  resolving to a daughterboard number). The lookup reports what `boards.db`
  says; fixing rows is curation.
