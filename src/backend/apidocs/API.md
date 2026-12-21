# BoardRipper integration API

How another program — a ticket system, a wiki, a script — sends a user to a
board in BoardRipper and asks BoardRipper which board a device has.

This text is served by BoardRipper itself at `GET /api/docs`, so it always
describes the server you are talking to. `GET /api` returns the same facts as
JSON: the version and a `features` list to test before relying on anything
that was added later.

```
curl http://<host>:<port>/api        # version, features, endpoint list (JSON)
curl http://<host>:<port>/api/docs   # this document (Markdown)
```

## Ground rules

- **Base URL** is wherever the user opens BoardRipper, for example
  `http://rd-nas:1336`. All paths below are relative to it. BoardRipper does
  not know its own public address; `open_url` values in answers are paths
  (`/?board=820-02016`) for you to put your base URL in front of.
- **No login.** The server trusts its network. Do not expose it to the
  internet, and do not store secrets in it.
- **Call it from your server, not from your pages.** There are no CORS
  headers, so a browser page of another origin cannot read these answers.
  Links are the exception: they are ordinary navigations.
- **Writes** (`PUT`, `POST`, `DELETE`) are refused with 403 when they carry
  an `Origin` or `Referer` header of another host. A server-side client that
  sends neither is accepted.
- Answers are JSON (UTF-8) unless stated otherwise. Lists are `[]` when
  empty, never `null`.

## 1. Links — open a board in the user's browser

A link is the BoardRipper address with query parameters. BoardRipper opens
the board, lights what the link names, and removes the parameters from the
address bar.

| Parameter | Meaning |
|---|---|
| `board` | Exact board key: a board number in any spelling (`820-02016`, `820-02016-A`, `nmd711`), a board alias, a model code the library files boards under (`GA503QS`), or a library folder name. |
| `q` | Free text: model data (`MacBook Pro A2338`, `Lenovo Legion 5 Pro 16ITH6H`), a file name, a board number among other words. Used when `board` is absent or finds nothing. |
| `brand` | Optional hint for `q`: the device's brand (`Apple`). A model of another brand is then never chosen. |
| `file` | Library id of one exact file (`file=2212`). Wins over `board` and `q`. Ids are stable until the library database is reset; prefer `board`. |
| `net` | Net to light on the opened board (case and `_`/`-` ignored). |
| `part` | Part to select (`U7800`). With `net`, the net is lit and the part selected. |
| `pin` | Pin of `part` (name or number). |
| `side` | `top` or `bottom`. |
| `ticket` | Reserved for a ticket reference (`T-00142`). Ignored by this version; see `features`. |

What happens:

- **One board, one or more files** → the first file opens. With several
  files a notice says "one of N" and offers the list. "First" is the file
  named exactly after the board, then by name; identical copies count once.
- **More than one board, or none** → nothing opens; the toolbar search is
  filled with the text and lists the candidates.
- **No library server** (the hosted lite page, the desktop app without its
  server) → the link is ignored.

`GET /api/lookup` with the same `board` / `q` / `brand` tells you beforehand
which of these a link will do (`direct`).

```
/?board=820-02016
/?board=820-02016&net=PP3V3_S5_AON
/?board=820-02016&part=U7800&pin=B12&side=bottom
/?q=MacBook%20Pro%20A2338&brand=Apple
/?board=820-02020&q=MacBook%20Pro%20A2338&brand=Apple     (board first, text as fallback)
/?file=2212&net=GND
```

Suggested use from a ticket: if the device has a board number, link
`?board=<number>`; otherwise link `?q=<model name>&brand=<brand>`. Sending
both is fine.

## 2. Lookup — which board is this, and which files show it

```
GET /api/lookup?board=<key>
GET /api/lookup?q=<text>[&brand=<brand>]
     optional: &limit=<n>    files per board and loose files, default 20, max 100
```

`board` and `q` mean what they mean in a link. Give one of them (`board`
wins when both are given); neither is a 400 with `{"error": …}`.

The lookup is the library's own sorting used the other way round. The
library files every board under brand, model and board number using a
reference database (about 4,000 boards of 1,500 models) and the names in each
file's path; the lookup walks the same data from a name to the board.

### Answer

```json
{
  "query":  { "q": "MacBook Air A2337", "brand": "Apple" },
  "direct": { "file": { "id": 2212, "filename": "820-02016.bvr", "…": "…" },
              "board_number": "820-02016", "of": 2 },
  "boards": [
    {
      "board_number": "820-02016",
      "numbers": ["820-02016-A"],
      "brand": "Apple",
      "family": "MacBook Air",
      "model": "MacBook Air 13\" M1 Late 2020",
      "model_number": "A2337",
      "odm": "",
      "in_reference_db": true,
      "match": "model_number",
      "score": 95,
      "files": [
        { "id": 2212, "filename": "820-02016.bvr", "path": "mac/820-02016.bvr",
          "file_type": "board", "format_id": "BVR3", "size": 3037855,
          "board_number": "820-02016", "manufacturer": "Apple",
          "model": "MacBook Air 13\" M1 Late 2020",
          "copies": 3, "open_url": "/?file=2212" }
      ],
      "file_count": 2,
      "pdfs": [ { "id": 2213, "filename": "820-02016.pdf", "file_type": "pdf", "open_url": "/?file=2213", "…": "…" } ],
      "pdf_count": 10,
      "open_url": "/?board=820-02016"
    }
  ],
  "files": [],
  "file_count": 0
}
```

| Field | Meaning |
|---|---|
| `direct` | The file a link with this query opens without asking, or `null` when the link opens the search instead. `of` = how many distinct files the board has. |
| `boards[]` | Boards found, best first. A board is listed even when the library has no file of it (`files: []`) — that is how you learn a model's board number. |
| `boards[].board_number` | The number to store and to link with. Revisions of one Apple board (`820-02016-A`, `-07`) are folded into the base number and listed in `numbers`. |
| `boards[].brand` / `family` / `model` / `model_number` | The device model the board belongs to. `other_models` lists further models that carry the same board. From the library's own columns when `in_reference_db` is false. |
| `boards[].match` | How it was found — see below. |
| `boards[].score` | 0–100, only for ordering. |
| `boards[].files` | Boardview files, the one a link opens first. Byte-identical copies are one entry; `copies` counts the others. Cut to `limit`; `file_count` is the full number. |
| `boards[].pdfs` | Schematics and other PDFs filed under the same board number (at most 10; `pdf_count` is the full number). `?file=<id>` opens a PDF too. |
| `files[]` | Boardview files found by the words in their names that belong to no entry of `boards` — phones, consoles, graphics cards and everything else the library knows only by name. Closest name first; `file_count` is the full number. |
| `open_url` | Path of the link that opens this board or file. |

`match` values:

| Value | Found because |
|---|---|
| `board_number` | the query is, or contains, this board number |
| `board_alias` | … or an alias of it (a project code, a short form) |
| `model_number` | the query names the model number (`A2338`, `E6410`, `Inspiron 5490`) |
| `model_alias` | the query names a model identifier (`MacBookPro17,1`) |
| `model_name` | every word of the model's name is in the query (`Legion 5 Pro 16ITH6H`); for a model filed under a code and named by a description, the query names the family and otherwise says only what the name says — a size, a chip, a year inside the span (`MacBook Pro 15 2018` → A1990) |
| `library_model` | the library files boards under this model code and has no board number for them (`GA503QS`) |
| `library_key` | a library folder or manufacturer bucket has this name |

### Rules worth knowing

- Case, hyphens, dots and spaces in numbers do not matter: `nmd711` is
  `NM-D711`.
- A model number that is only digits or very short (`5490`, `T14`) needs its
  brand or family beside it, in the text or as `brand`; once the text names a
  family, a model of another family with the same number is dropped
  (`Inspiron 5490` is not the Latitude 5490).
- A brand named in the text or in `brand` excludes every other brand's
  models.
- In names, a number matches whole numbers only (`13` is not found in
  `820-01300`), brand names and words like "laptop" or "boardview" are not
  required, and when the full text finds nothing the model codes in it are
  tried alone (`Vivobook X555QG` → `X555QG`).
- `direct` is set when exactly one board is meant: one board by number,
  alias, model number or model code; otherwise one board by model name;
  otherwise exactly one file by name. A model with two different boards
  (`A2338` → `820-02020` and `820-02773`) is never opened by guess.

### Examples

```
GET /api/lookup?board=820-02016            → one board, direct = 820-02016.bvr
GET /api/lookup?board=nmd711               → NM-D711
GET /api/lookup?q=MacBook Pro A2338&brand=Apple
                                           → 820-02020 and 820-02773, direct = null
GET /api/lookup?q=MacBookPro17,1           → the same two boards (model_alias)
GET /api/lookup?q=ThinkPad T480&brand=Lenovo
                                           → NM-B501
GET /api/lookup?q=ASUS GA503QS             → GA503QS (library_model)
GET /api/lookup?q=iPhone 13 Pro Max        → boards: [], files: the iPhone 13 Pro Max boardviews
```

Typical use in a ticket system: when a device is added, call the lookup with
its model name and brand. One board → store `board_number` on the device.
Several → offer them to the user. None → keep linking with `?q=`.

## 3. The reference database

```
GET /api/boards/resolve?q=<board number or file name>
```

The classifier the library scanner uses, for one string: finds board numbers
by their manufacturers' patterns and resolves the first one the reference
database knows.

```json
{ "extracted": [ { "number": "820-02016", "odm": "Apple", "type": "apple_820" } ],
  "match": { "uuid": "…", "board_number": "820-02016", "brand": "Apple", "family": "MacBook Air",
             "model": "MacBook Air 13\" M1 Late 2020", "model_number": "A2337", "odm": "…",
             "aliases": ["…"], "model_aliases": ["MacBookAir10,1"] } }
```

`match` is `null` when no extracted number is known. It resolves board
numbers and board aliases only — for model data use `/api/lookup`.

```
GET /api/boards/hierarchy
```

The whole reference database as one tree — `{"available": true, "brands":
[{name, families: [{name, models: [{model_number, display_name, aliases,
boards: [{board_number, board_name, odm, aliases}]}]}]}]}` — about 1 MB.
Use it to import board numbers per model in bulk. `GET /api/boards/stats`
returns the counts.

## 4. Library files

```
GET /api/databank/files/{id}
```

One file's row plus its links to other files: `bindings[]` pairs a boardview
with its schematics (`board_file_id`, `pdf_file_id`, `board_filename`,
`pdf_filename`, `category`, `auto_open`).

```
GET /api/databank/files?ids=12,15,99
GET /api/databank/files?type=board&manufacturer=<exact manufacturer>
```

Rows by id, or by exact manufacturer. Without a filter this returns the whole
library (tens of MB on a large one) — use `/api/lookup` to find files.

A row: `id`, `path` (relative to the library root), `filename`, `extension`,
`file_type` (`board` | `pdf`), `size`, `mod_time` (Unix seconds),
`board_number`, `manufacturer`, `model`, `board_manufacturer` (the ODM),
`format_id`, `part_count`, `net_count`, `resolution_status` (`resolved` |
`pattern_matched` | `unresolved`), `content_hash` (equal for byte-identical
files).

```
GET /api/files/path/<path, each segment URL-encoded>          the file's bytes
GET /api/databank/preview/{id}                                PNG preview, 404 when none
```

A file on cloud storage that is not downloaded yet answers 503 with
`Retry-After`; retry after that many seconds.

## 5. Worklists

A worklist is the repair record a technician keeps on a board: parts and nets
with a mark and a note, measurements, marked spots. One JSON document each,
shared by every browser of the install.

```
GET    /api/worklists?since=<ms>     {"docs": [<document>…], "now": <ms>}   changed after <ms>; 0 or absent = all
GET    /api/worklists/{id}           the document, 404 when unknown
PUT    /api/worklists/{id}           body = the whole document; 200 = stored copy, 409 = the server's newer copy
DELETE /api/worklists/{id}?rev=<n>   200 = tombstone, 409 = the server's newer copy
```

`docs` holds whole documents, oldest change first, deleted ones included.
Poll with `since` set to the `now` of the previous answer. A document:

```json
{ "id": "wl-mb3k2x9f1a", "rev": 7, "createdAt": 1766000000000, "updatedAt": 1766003600000,
  "name": "No power", "board": "820-02016", "tags": ["A2337", "water"], "note": "",
  "entries":    [ { "refdes": "U7800", "mark": "replaced", "note": "shorted", "waterdamage": true, "at": 1766003000000 } ],
  "netEntries": [ { "netName": "PP3V3_S5", "mark": "short", "note": "", "surge": false, "at": 1766003100000,
                    "measurements": { "…": "…" } } ],
  "spotEntries": [ { "id": "…", "name": "corroded via", "mark": "cleaned", "note": "", "side": "top", "x": 0.41, "y": 0.63, "at": 1766003200000 } ],
  "origin": { "fileName": "820-02016.bvr", "boardNumber": "820-02016", "fileId": 2212 },
  "metaAt": 1766000000000 }
```

- Part and spot marks: `none`, `replaced`, `reworked`, `cleaned`. Net marks:
  `none`, `short`, `solved`, `absent`.
- A row with `removed` (a time) is deleted; a document with `deleted` is
  deleted. Skip both when showing a worklist.
- Times are Unix milliseconds. `board` and `tags` are free text set by the
  user.
- To write: send the document with the `rev` you read. The server stores it
  with `rev + 1`. On 409 take the returned copy, apply your change to it and
  send again. Ids match `^[A-Za-z0-9_-]{1,80}$`. Unknown fields are kept, so a
  field of your own survives the app's edits only if the app's merge keeps it
  — ask before relying on that.

Reading worklists from a ticket system is the supported direction today.
Linking a worklist to a ticket (the `ticket` link parameter, a ticket field
on the document) is planned; it will appear in `features` as `link.ticket`.

## 6. Health and version

```
GET /api/health     {"status": "ok"}
GET /api            {"name": "BoardRipper", "version": "v0.57.0", "features": [...], "docs": "/api/docs", "endpoints": [...]}
```

## 7. Features

`GET /api` lists what this server can do. Test for a feature instead of
comparing versions.

| Feature | Meaning |
|---|---|
| `link.board`, `link.file`, `link.net`, `link.part`, `link.pin`, `link.side` | the link parameters of section 1 |
| `link.q` | the `q` and `brand` link parameters |
| `link.first-file` | a board with several files opens its first one (before: nothing opened) |
| `lookup` | `GET /api/lookup` |
| `boards.resolve`, `boards.hierarchy` | section 3 |
| `files` | section 4 |
| `worklists` | section 5 |

Not here yet: `link.ticket`.

## 8. Also available: MCP

For an AI assistant rather than a program, BoardRipper has an MCP server at
`/api/mcp` (off by default; Settings ▸ Integrations shows the address and
token). It can search the library and PDFs, read the open board's nets and
parts, drive the view, and read worklists.
