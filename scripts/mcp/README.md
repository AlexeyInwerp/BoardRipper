# MCP helper kit

Tools for working on a board through BoardRipper's MCP server from a script or
an agent, without a browser automation layer. Standard library Python and the
frontend's `pdfjs-dist`; nothing to install beyond `npm install` in
`src/frontend`.

| File | What it does |
|---|---|
| `br_mcp.py` | Client for `/api/mcp`: list tools, call one, send a list of edit ops in chunks, fetch the whole netlist. Command and module. |
| `pdf-geometry.mjs` | Reads a schematic PDF's drawing: words with positions, line segments, junction dots, one JSON per page. |
| `schematic_nets.py` | Follows the drawn wires from IC pins, capacitors and resistors to net labels and proposes `renameNet` ops for the board's unnamed nets, with the evidence for each. |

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
one, or the untouched original.

## Name nets from a schematic

```sh
node scripts/mcp/pdf-geometry.mjs schematic.pdf 5 31 /tmp/geo
python3 scripts/mcp/br_mcp.py netlist > /tmp/parts.json
python3 scripts/mcp/schematic_nets.py --geometry /tmp/geo --parts /tmp/parts.json \
    --out /tmp/ops.json --report /tmp/nets.tsv --check
# read /tmp/nets.tsv, then
python3 scripts/mcp/br_mcp.py batch /tmp/ops.json
```

Repeat the last three steps until no new renames come out: each named net
settles which way round the two-pin parts beside it sit.

The part names have to be on the board first: the matcher joins the drawing
to the board by refdes and pin number. On a boardview without refdes, name
the parts first (e.g. from a placement drawing, using `part_geometry` and
`pdf_page_words`).

Things learned on the first board (PS5 EDM-010, Sony service manual,
2026-12):

- **Check the board's own pin names.** That XZZ file named the SoC's BGA balls
  partly wrong. Its nets disagreed with the GDDR6 side wherever both
  existed. Leave such a part out with `--exclude IC1002` and use `--check` to
  list named nets the drawing contradicts. JEDEC parts (DRAM, NAND) are the
  reliable side.
- **Rail sections behind a fuse or a jumper** are separate nets on the board
  but one label in the schematic. The matcher gives the label to the
  strongest net and holds the rest back ("wins on several nets") rather than
  guessing a suffix.
- **Overbars and split words.** A label drawn as `S50_/NAND_CH1_WE` can come
  out of the PDF as `NAND_CH1_WE`. Prefer the full form where the drawing
  has it elsewhere.
- **About 40 % of a board's nets have no label at all** (a pin to a passive
  and nothing else). They stay `NetNNN`; that is the drawing, not a miss.

Symbol sizes (`CAP_PLATE`, `CAP_GAP`, `RES_BOX`) are tuned to Sony's drawing
style. Another vendor's schematics may need them changed. Run with
`--report` and look at how many capacitors and resistors were found.
