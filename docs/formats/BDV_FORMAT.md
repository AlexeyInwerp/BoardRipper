# BDV (Plain-Text Boardview) File Format Specification

> Reverse-engineered from sample files and the [OpenBoardView](https://github.com/OpenBoardView/OpenBoardView) source.

---

## Overview

BDV is a plain-text boardview format commonly distributed with `.brd` or `.bdv` file extensions.
Unlike the binary-obfuscated BRD (Apple/Mac) or Cadence Allegro BRD, this is readable ASCII text
with keyword-prefixed sections.

| Property | Value |
|----------|-------|
| Extension | `.brd`, `.bdv` |
| Detection | ASCII text containing `BRDOUT:` within first 512 bytes |
| Encoding | ASCII / UTF-8 |
| Field separator | Whitespace (spaces/tabs) |
| Coordinate unit | Mils (thousandths of an inch) |
| Side encoding | `1` = top, `2` = bottom, `0` (pins only) = through-hole |
| Frame | Screen coordinates (y down), **each side as seen from that side** — see [Frame](#frame-each-side-as-seen-from-that-side) |

---

## File Structure

```
<number>                         ← Line 1: a number alone — identifies the writer (see Frame)
BRDOUT: <N> <W> <H>             ← Board outline: N vertices, W×H dimensions
<x1> <y1>                        ← N outline vertex lines
<x2> <y2>
...

NETS: <N>                        ← Net list: N entries
<index> <net_name>               ← 1-based index + net name

PARTS: <N>                       ← Part catalogue: N entries
<name> <x1> <y1> <x2> <y2> <pinStartIdx> <side>

PINS: <N>                        ← Pin positions: N entries (flat global array)
<x> <y> <netIdx> <side>

NAILS: <N>                       ← Test points: N entries
<nailIdx> <x> <y> <netIdx> <side>
```

---

## Sections

### BRDOUT

Defines the board outline as a polygon.

```
BRDOUT: 4 5000 3000
0 0
5000 0
5000 3000
0 3000
```

- `N` — number of vertices
- `W`, `H` — board width and height (informational)
- Each subsequent line is an `x y` vertex pair

### NETS

Net name lookup table. Indices are 1-based and referenced by PINS and NAILS.

```
NETS: 3
1 VCC
2 GND
3 SDA
```

### PARTS

Component catalogue. Each part defines a bounding box and a starting index into the global PINS array.

```
PARTS: 2
U1 100 200 300 400 0 1
R1 500 600 550 650 8 1
```

| Field | Description |
|-------|-------------|
| `name` | Reference designator (e.g., `U1`, `R1`) |
| `x1 y1 x2 y2` | Bounding box corners |
| `pinStartIdx` | Index into the global PINS array (0-based) |
| `side` | `1` = top, `2` = bottom |

Pin ownership is determined by index ranges: part `i` owns pins from its `pinStartIdx` to the next part's `pinStartIdx` (exclusive).

### PINS

Global flat array of pin positions. Each pin belongs to the part whose index range covers it.

```
PINS: 10
150 250 1 1
200 250 2 1
...
```

| Field | Description |
|-------|-------------|
| `x y` | Pin position in mils |
| `netIdx` | 1-based index into NETS |
| `side` | `1` = top, `2` = bottom |

### NAILS

Test points / via probes.

```
NAILS: 2
1 400 300 2 1
2 600 500 3 2
```

| Field | Description |
|-------|-------------|
| `nailIdx` | Nail/probe identifier |
| `x y` | Position in mils |
| `netIdx` | 1-based index into NETS |
| `side` | `1` = top, `2` = bottom |

---

## Frame: each side as seen from that side

This is the part of the format that is not visible in a single line of the file, and the parser had it wrong until
2026-12-21 (reported on `213015-1.brd`, ThinkPad X1 Extreme Gen 4: "the back side is mirrored vertically").

The writer nearly every file comes from — **first line a number alone**, 505 of the 510 distinct exports on the
reference share — writes

- **screen coordinates**: y grows downwards;
- **each side as you would look at it**: the top from the top, the bottom from the bottom, with the board turned
  over **top-to-bottom**. So for everything on the bottom

  ```
  y_file = H − y          H = the BRDOUT height, x unchanged
  ```

"Everything on the bottom" is:

| Record | Stored mirrored when |
|--------|----------------------|
| PINS | `side` is `2` **or `0`** — a through-hole pin is in the bottom view whichever side its part is on |
| PARTS box | `side` is `2` |
| NAILS | `side` is `2` |

OpenBoardView's reader (`BRD2File.cpp`) applies exactly this rule.

### How it was measured

Four independent checks on 510 distinct files; of the 505 with a numeric first line, 467 carry enough data to decide
and **none disagrees** (`scripts/bdv-side-frames.ts` repeats the first two on any file):

1. **Through-hole pins against their part.** A `side 0` pin of a *top* part lies inside the part's box only when
   mirrored (213015-1: 94 of 94; 13 as stored). A `side 0` pin of a *bottom* part lies inside its box as stored
   (23 of 23) — both are in the bottom view. This is the observation the old parser turned into "mirror the
   through-hole pins of top parts only".
2. **Stacked nets.** A bottom pin lying under a top pin very often shares its net (decoupling under a BGA, a via's two
   ends). 213015-1: 503 of 926 pairs with the bottom mirrored, 12 of 369 as stored.
3. **Winding.** Pin numbering runs counter-clockwise seen from a component's own top. In the file, ICs on *both*
   sides wind the same way — each drawn from its own side — and clockwise in a y-up reading, i.e. the file is y-down.
   Pin order in the file is the real pin numbering (SPI flash pinouts: CS, SO, WP, GND, SI, CLK, HOLD, VCC).
4. **The axis, to the mil.** For same-net pins on opposite sides at one x, `y_top + y_bottom` is the mirror axis.
   Its most common value equals the BRDOUT height exactly (6152 on 213015-1, 7088 on LA-L191P, 10498 on G37D,
   7000 on 820-2301).

### What does not tell you anything

- **The outline's winding.** It runs counter-clockwise in 434 files and clockwise in 70 of the same writer, same
  frame. The parser used to read it as the Y direction and compensated with an X mirror for "7-digit first line and
  a rectangular outline". That came out right only for a 7-digit file wound counter-clockwise; a 7-digit file wound
  the other way (51 files, e.g. 820-2301) and a 6-digit file wound counter-clockwise (69, e.g. the 820-2299 audio
  board) were drawn mirrored as a whole — 120 of 505, confirmed by IC winding on the 70 that have enough ICs.
- **The length of the first-line number.** Six digits on small boards, seven on large ones; same writer.

### No board height in the header

One export (`BRDOUT: 5 0 0`, DAG3BEMBCD0) has no height. The axis is then taken from check 4 — the file's own vias —
which gives 11446; the highest part edge (11442), used before, is 4 mils short.

### Other writers

Five files on the share have a different first line and a different frame. They keep the older reading (bottom as
stored, Y direction guessed from the outline's winding) because three writers with one to three files each do not
make a rule:

| First line | Files | Bottom side | Notes |
|------------|-------|-------------|-------|
| none — the file starts with `BRDOUT:` (ASUS) | 3 | stored through the board — correct as read | y-up by the flash pinout; the outline guess reads it as y-down, so the board is mirrored as a whole. All part boxes are `0 0 0 0`. |
| `0` (NM-F311) | 1 | stored through the board — correct as read | pin order is not the pin numbering, so its handedness is not known |
| text (`3BATE/GREAT_GUO/RAIN_HE`, Wistron 16924-2) | 1 | mirrored **left-to-right** (`W − x`) — not corrected | y-down; mirrored as a whole by the outline guess |

---

## Parser Notes

- All coordinates are in mils — no conversion needed for BoardRipper's internal coordinate system.
- Pin names are synthetic (sequential `1`, `2`, ...) since the format does not include pin names.
- **`side=0` pins** are through-hole pins. For the numbered writer they are in the bottom view (see Frame) and are drawn on the side their part is *not* on; a part with one is typed `throughhole`.
- **Orientation handed to the renderer:** the numbered writer's board is passed on turned by half a turn — x negated and `flipY: true` — which is how most of these files have always opened here, so saved rotations stay valid. Two mirrors are a rotation; the handedness is the file's own.
- **The Debug log says what was done** for every file: `BDV bottom side un-mirrored about y=6152 (BRDOUT height), confirmed by 49 same-net pin pairs across the board`. A warning in its place means the file's own vias point to a different axis — the first thing to read when a board of this format looks wrong.
- **Part boxes of `0 0 0 0`** (ASUS writer): origin and box are derived from the pins.
- **Synthetic outline:** a file whose outline is degenerate (`BRDOUT: 5 0 0`) gets a rectangle around its parts.
