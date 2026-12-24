# MCP helper kit

Tools for working on a board through BoardRipper's MCP server from a script or
an agent, without a browser automation layer. Standard library Python and the
frontend's `pdfjs-dist`; nothing to install beyond `npm install` in
`src/frontend`.

| File | What it does |
|---|---|
| `br_mcp.py` | Client for `/api/mcp`: list tools, call one, send a list of edit ops in chunks, fetch the whole netlist. Command and module. |
| `pdf-geometry.mjs` | Reads a schematic PDF's drawing: words with positions, line segments, junction dots, one JSON per page. |
| `schematic_page.py` | Turns one page of that drawing into wires, labels, two-pin parts and IC pins. Used by the next one. |
| `schematic_nets.py` | Matches the schematic's netlist to the board's and proposes `renameNet` ops, with where each name comes from; a name made with `--derive` is marked as a suggestion (`markNet`), on the board and in the saved KiCad file. Also finds wrong names, pins counted backwards and nets broken in two. |
| `test_schematic_nets.py` | `python3 scripts/mcp/test_schematic_nets.py`, a few seconds, needs no board. |

## Connect

Turn MCP on in Settings ▸ Integrations and copy a token (a browser's own
pairing token, or the shared one).

```sh
export BOARDRIPPER_MCP_URL=http://<host>:1336/api/mcp
export BOARDRIPPER_MCP_TOKEN=<token>        # or BOARDRIPPER_MCP_TOKEN_FILE=<path>

python3 scripts/mcp/br_mcp.py tools
python3 scripts/mcp/br_mcp.py call board_active
python3 scripts/mcp/br_mcp.py call board_sessions
```

Live tools act on the most recently focused page of the token's browser. When
more than one page is connected, pin every call with `--session <id>` or
`--client <client id prefix>` (both from `board_sessions`), so a script never
edits a board someone else is looking at. Edits need *Let assistants drive the
interface* on; the first one turns the page's board into an edited copy, each
one lands in its list of changes and can be undone (`edit_undo`, or *Changes*
in the Edit panel). Nothing is written to a file before `edit_export_kicad`;
`edit_status` lists the edited copies and what is unsaved, `edit_open` opens
one, or the untouched original. Each file written has a version number in its
name and inside it (`… (edited) v3.kicad_pcb`); saving on renames the library
file to the next one.

## Name nets from a schematic

```sh
node scripts/mcp/pdf-geometry.mjs schematic.pdf 6 28 /tmp/geo       # the drawn pages
python3 scripts/mcp/br_mcp.py netlist > /tmp/parts.json
python3 scripts/mcp/schematic_nets.py --geometry /tmp/geo --parts /tmp/parts.json \
    --out /tmp/ops.json --report /tmp/nets.tsv --check
# read /tmp/nets.tsv and the list --check prints, then
python3 scripts/mcp/br_mcp.py batch /tmp/ops.json
```

The parts need their refdes first: that and the pin numbers are what drawing
and board have in common. Net names already on the board are not used, so a
wrong one shows up in `--check`. Work through what it lists, in this order:

1. **Pin numbers that fit better another way.** Look at pin 1 of one such chip
   in the datasheet and on the board, then put the right reading into the
   corrections file (`{"numbers": {"IC7302": "reversed+0/31"}}`). A low score
   is a guess: the best three are often one apart.
2. **Labels on several board nets.** Mostly one net the board file broke in
   two, at a via or a plane it does not contain. `--join` writes them as
   merges. A signal with two or three pins on each side may as well be a
   mistake in the drawing: look first.
3. **Named nets the drawing calls something else.** Either side can be wrong.
4. Run again with `--corrections`. `--derive` then names the nets the drawing
   gives no label: `1.1V_SOC_PHASE` for the switching side of a coil,
   `<net>_R` behind a series resistor, `IC7107_TRIP` after a pin. These names
   are ours, not the maker's; the report marks them `derived`.

`schematic_nets.py --help` describes the matching and the corrections file.

### Parts without a refdes

Service manuals often have a placement drawing with every refdes at its part.
`pdf_page_words` gives their positions, `part_geometry` those of the parts.
What worked:

- Fit one scale and offset per side from parts that can only be one thing (the
  largest ICs), then correct locally with the neighbours: drawings are not
  exact over a whole board.
- Assign all parts at once for the least total distance, not each to its
  nearest. In a dense field of capacitors the nearest is often the next one's.
- Let the nets decide between equals: a candidate whose two nets are the ones
  drawn beats one that is 5 mil closer.

### Learned on the first board (PS5 EDM-010, 5,950 parts, 23 pages)

- **Pin numbers in a board file are not always the chip's.** Ten QFNs were
  numbered backwards, the M.2 connector counted along one row and back along
  the other, and the SoC's ball names were scrambled. Leave a part like that
  out with `--exclude` until it is understood.
- **Copied sheets keep old labels.** Two NAND pages carried another channel's
  names. The pin names inside the chip were right: `ignore` the labels of that
  page and give them by `pins`.
- **Labels are misspelt or cut off** between pages (`MI_IRQ` and `/HDMI_IRQ`).
  `labels` in the corrections file makes them one.
- **How far it gets:** with only the SoC left out and no corrections it gave
  1,121 nets a printed name, 11 of them wrong or misspelt. With corrections it
  was 1,180, all equal to the names settled by hand and by the SoC's side.

The symbol sizes in `schematic_page.py` follow Sony's drawings. For another
vendor, compare the number of parts found (first line of output) with the
schematic, and give the refdes style with `--refdes` if it is not a letter
and three to five digits.
