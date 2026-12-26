# GenCAD (.cad) File Format Specification

> Based on the GenCAD 1.4 specification and the [OpenBoardView](https://github.com/OpenBoardView/OpenBoardView) source (`GenCADFile.cpp`).

---

## Overview

GenCAD is a plain-text PCB interchange format designed for transferring board data between
CAD/CAM systems. BoardRipper parses the subset needed for boardview rendering.

| Property | Value |
|----------|-------|
| Extension | `.cad` |
| Detection | File starts with `$HEADER` and contains `GENCAD` |
| Encoding | ASCII / UTF-8 |
| Coordinate unit | Defined by `UNITS USER <n>` — typically mils |

---

## File Structure

GenCAD files are organized into named sections delimited by `$SECTION` / `$ENDSECTION` markers:

```
$HEADER
GENCAD 1.4
UNITS USER 1000
$ENDHEADER

$SHAPES
SHAPE QFP48
  PIN 1 PAD1 10 20 TOP 0 NO
  PIN 2 PAD1 30 20 TOP 0 NO
  INSERT SMD
$ENDSHAPES

$COMPONENTS
COMPONENT U1
  PLACE 1500 2000
  LAYER TOP
  ROTATION 90
  SHAPE QFP48
  DEVICE IC1
$ENDCOMPONENTS

$SIGNALS
SIGNAL VCC
  NODE U1 1
  NODE R1 1
SIGNAL GND
  NODE U1 2
$ENDSIGNALS
```

---

## Sections

### $HEADER

```
$HEADER
GENCAD 1.4
UNITS USER 1000
ORIGIN 0 0
$ENDHEADER
```

- `GENCAD <version>` — format identifier and version
- `UNITS USER <n>` — coordinate divisor. `1000` means 1000 units/inch = mils

### $SHAPES (Footprint Definitions)

Defines pin templates for each footprint.

```
SHAPE <name>
  PIN <pin_name> <padstack> <x> <y> <side> <rotation> <mirror>
  INSERT <type>
```

| Field | Description |
|-------|-------------|
| `name` | Footprint/shape name |
| `pin_name` | Pin identifier |
| `padstack` | Pad type reference |
| `x`, `y` | Pin position relative to shape origin |
| `side` | `TOP` or `BOTTOM` |
| `rotation` | Rotation in degrees |
| `mirror` | Mirror flag |
| `INSERT` | `SMD` or `TH` (through-hole) |

### $COMPONENTS (Placements)

```
COMPONENT <refdes>
  PLACE <x> <y>
  LAYER <TOP|BOTTOM>
  ROTATION <degrees>
  SHAPE <shape_name> [<mirror>] [<flip>]
  DEVICE <device_name>
```

| Field | Description |
|-------|-------------|
| `refdes` | Reference designator (e.g., `U1`) |
| `PLACE x y` | Component origin position |
| `LAYER` | `TOP` or `BOTTOM` |
| `ROTATION` | Placement rotation in degrees |
| `SHAPE` | Reference to a $SHAPES definition, plus optional mirror/flip tokens (see below) |
| `DEVICE` | Device type identifier |

#### SHAPE mirror / flip tokens

When the referenced shape is defined in **shape-local** coordinates (pins
relative to the component origin, as Allegro2CAD v0.2 emits), the placement
transform is **mirror → rotate (`ROTATION`) → translate (`PLACE`)**. The
optional 2nd/3rd tokens on the `SHAPE` line carry the mirror:

| Token | Meaning |
|-------|---------|
| `0 0` | No mirror (typical top-side part) |
| `MIRRORY` | Reflect the footprint across the Y axis → **negate local X**, applied before rotation |
| `MIRRORX` | Reflect the footprint across the X axis → **negate local Y**, applied before rotation |
| `FLIP` | Side marker for bottom-mounted parts; redundant with `LAYER BOTTOM`, no extra coordinate transform |

Allegro2CAD v0.2 tags every bottom-side component `SHAPE <name> MIRRORY FLIP`.
**The mirror token must be applied** — dropping it renders all bottom-side
footprints X-flipped about their placement origin (pins on the wrong side;
asymmetric parts shift bodily to the wrong location). World-coordinate
exporters instead bake pins into absolute coords with `PLACE 0 0`,
`ROTATION 0` and `SHAPE <name> 0 0`, so no mirror is needed there.

### $SIGNALS (Net Connectivity)

```
SIGNAL <net_name>
  NODE <component> <pin>
```

- Each `SIGNAL` block names a net
- `NODE` entries list component.pin pairs belonging to that net

### $DEVICES (BOM Info)

```
DEVICE <name>
  ...
```

Currently not parsed — BoardData has no BOM field.

---

### $ROUTES (Traces, Arcs, Vias)

```
ROUTE <net_name>
  LAYER <layer_name>
  TRACK <track_name>
  LINE x1 y1 x2 y2
  ARC  x1 y1 x2 y2 xc yc
  VIA  <padstack> x y
```

- `ROUTE` opens one block per net. `LAYER` and `TRACK` are stateful: they apply to every
  record that follows until the next one.
- `TRACK` names an entry in `$TRACKS`, which carries the width. Unknown names fall back to
  5 mils.
- `VIA` diameter comes from the padstack's drill size.
- Multi-revision exports concatenate every revision inside one `ROUTE` block. The parser
  keeps only the last pass, detected by a `VIA` whose position already appeared earlier in
  the same block (same rule as the component pass detection).

#### Arc direction — counter-clockwise from `(x1, y1)` to `(x2, y2)`

An `ARC` record has seven fields and nothing more. There is no radius and no direction
column, in any exporter seen so far (24,450 records in one file, 13,136 in another, all
seven fields). The two endpoints plus the centre name **two** arcs, the counter-clockwise
one and the clockwise one. They share their endpoints exactly, so the sweep normalisation
is the choice of which one is drawn, and the midpoint is the only thing that shows a wrong
choice.

GenCAD arcs run counter-clockwise from `(x1, y1)` to `(x2, y2)`. The parser takes the
`atan2` angle of each endpoint about the centre and lifts a negative difference into
`[0, 2π)`. It never reduces:

```ts
sweep = endAngle - startAngle
if (sweep < 0) sweep += 2π         // lift; never clamp into ±π
```

The rule that must **not** be used is the shortest-arc clamp into `(−π, +π]`. It fails
twice:

1. **Major arcs render as their complement.** Around 2,000 of the arcs in a typical
   graphics-card export sweep past 180°. The widest, 350.9°, becomes a 9.1° sliver on the
   far side of the circle.
2. **Full circles lose a half.** Exporters draw a circle as **two** `ARC` records sharing a
   centre with the endpoints swapped. Both are exactly 180°, so the clamp leaves one at
   `+π` and the other at `−π`, and walking `−π` backwards from the far endpoint retraces
   the **same** half. Every such circle renders as a doubled semicircle with the other side
   missing. Roughly 3,000 records per file are these twins.

Both failures were the shipped behaviour until v0.36.1 (issue #33).

The endpoint-swapped twins are also the evidence for the convention. An exporter has no
reason to emit the identical half-circle twice and every reason to emit two complementary
halves. Under `[0, 2π)` the pair tiles the circle; under the clamp it is one half stroked
twice. That comes from the file structure, not from rendering. XZZ, Allegro and Altium use
the same counter-clockwise convention.

The rule changes only arcs whose true sweep is 180° or more. No arc below 180° moves, so
no board that rendered correctly before can change.

**Test vector** — `2080.cad`, one full circle of r = 85.04 centred on (8714.567, 4274.409),
emitted as two records back to back:

```
ARC 8799.606 4274.409 8629.527 4274.409 8714.567 4274.409
ARC 8629.527 4274.409 8799.606 4274.409 8714.567 4274.409
```

| record | sweep | midpoint y | half |
|--------|-------|-----------|------|
| first, either rule | 180° | 4359.448 | upper |
| second, shortest-arc clamp | −180° | 4359.449 | upper again, lower never drawn |
| second, `[0, 2π)` | 180° | 4189.369 | lower ✓ |

The unit test is `src/frontend/tests/arc-sweep.spec.ts`; the rule lives in
`gencadArcSweepRad`. Arcs are tessellated into straight `Trace` segments at 10° steps
before they leave the parser, with fresh endpoint objects per segment.

### Copper pours: outlines drawn with a zero-width pen

GenCAD has no pour record. Allegro2CAD-style exporters write every copper pour as its
**outline** inside the net's `ROUTE`, under a track whose `$TRACKS` width is ≤ 1 mil
(`TRACK 0 1.000`, and 0.984 / 0.315 / 0.039 variants), as `LINE`/`ARC` pieces in no
particular order and with many arcs written end-first. A clearance around a foreign pad
or via is a small loop inside the pour; an island inside a clearance is a loop inside that.

| file | outline segments | pours | clearance holes |
|------|-----------------|-------|-----------------|
| NVIDIA4090.cad (RTX 4090) | 492,419 of 515,390 drawn segments | 6,906 | 3,874 |
| MSI MS-V385 Rev 1.0 | 179,764 | 3,687 | 1,332 |
| MSI_RX_580_V341-1.3 | 24,709 | 165 | 365 |

Read as traces, these were stroked one by one and nothing looked like copper; lighting
the 4090's FBVDDQ (203,707 outline segments, 795 real traces) took seconds.
`parseRoutes` marks every segment drawn with a pen ≤ `POUR_PEN_MAX_MILS` (1.05), leaves
it in `traces` through the X-mirror and the butterfly fold, and when the board is built
`joinOutlineLoops` (`parsers/gencad-pours.ts`) joins the marked segments per net and
layer by endpoint, nests the closed loops by containment (depth even = copper, odd = a
hole of its container; the measured winding — outer CW, clearances CCW — is not relied
on) and emits `Surface { polygon, voids, net, layer }`. Every endpoint in the file has
even degree, so every loop closes — provided the outline segments are **not deduplicated**:
an outline can draw a piece twice, and the multi-revision dedupe used to drop one copy and
leave 16,832 segments open on the 4090. Unclosed segments stay traces. Multi-pass files
keep the outlines as traces (revision assignment knows nothing of surfaces). 2D draws the
pours under *Copper fills* (off by default) without punching the holes, as for every format;
3D draws them with their holes.

---

## Coordinate System

- `UNITS USER 1000` → 1000 units per inch → coordinates are in mils
- Pin positions in $SHAPES are relative to the shape origin
- Final pin positions = shape pin rotated by component rotation + component PLACE offset

### Rotation

Component rotation is applied to shape-relative pin positions:
```
x' = x·cos(θ) - y·sin(θ) + place_x
y' = x·sin(θ) + y·cos(θ) + place_y
```

---

## Parser Notes

- Board outline: generated as a synthetic rectangle around the pin bounding
  box (20-mil margin). The `$BOARD` section is not used as the outline — across
  exporters it variously holds a clean edge loop, unordered edge soup, or
  `ARTWORK` silkscreen blocks, with no reliable way to distinguish the board
  edge, so a robust stitch-and-select pass would be needed before trusting it.
- `primarySide`: a pin-count majority heuristic (shared with the Allegro/BDV
  parsers) sets `primarySide='bottom'` when >55% of pins sit on the declared
  `bottom` side. Allegro2CAD `.cad` files inherit the same inverted layer
  labelling the Allegro `.brd` parser corrects, so without this the `.cad`
  renders top/bottom swapped relative to its source `.brd`.
- The `flipY` flag is enabled for this format.
- Pin radius defaults to 6 mils.
- `$ROUTES` arcs are counter-clockwise and the sweep is lifted into `[0, 2π)`, never
  clamped into `±π`. See [$ROUTES](#routes-traces-arcs-vias).


## Part values from `$DEVICES`

`PART` is the value (`//` splits off the manufacturer block into `meta.serial`).
Exporter quirks handled in `parseDevices`:
- **Refdes appended** — Lenovo Legion Pro 5 writes `DEVICE CA1` / `PART 2.2U_0402_6.3V6M CA1` (4,110 of 5,376); a trailing ` <device>` is stripped.
- **Placeholders** — ASUS TUF-RTX3080 writes `PART Device2949` for every device; such `PART == DEVICE == DeviceNNNN` records and a component's inline device name that only repeats its refdes (Apple 820 files) give no value.
- **`TOL <n>`** (NVIDIA 4090, 3,055 parts, before or after `PART`) is appended as `±n%` on passives (refdes R, C, L, FB, with an optional P prefix) unless the value already carries a `%` — on an IC it is a library default.
- `ROTATION` is also shown as `meta.angleDeg`.

## `$BOARD` artwork

`ARTWORK <name> <layer>` (also `MASK`, `TEXT`, `FID`) opens a sub-block of drawing on
the board — silk, logos, edge-finger copper — that runs to the next sub-block keyword.
It is not the edge and is not used for the outline; `CUTOUT` / `OUTLINE` blocks are.
MSI V385, RX 580 and the RTX 4090 have only artwork in `$BOARD` (298 / 209 / 873
blocks), so they get the pin rectangle — before, their artwork was drawn as 14–16k
points of board edge and cutouts, and the 4090's "edge" left its pins at x > 7000
outside the board. Drawing artwork as silkscreen is a todo: it would have to follow
the parser's X-mirror, butterfly fold and shape recentring.
