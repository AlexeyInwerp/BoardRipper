/**
 * BDV (Plain-Text Boardview) Parser
 *
 * Parses the plain-text .brd/.bdv format with these sections:
 *
 *   Line 1:        A number (ignored as a value, but it identifies the writer — see below)
 *   BRDOUT: N W H  Board outline — N vertices, W×H dimensions
 *   NETS: N        Net list — 1-based index + net name per line
 *   PARTS: N       Part catalogue — name x1 y1 x2 y2 pinStartIdx side
 *   PINS: N        Pin positions — x y netIdx side
 *   NAILS: N       Test points — nailIdx x y netIdx side
 *
 * Side encoding: 1 = top, 2 = bottom, 0 (pins only) = through-hole.
 * Coordinates are in mils (thousandths of an inch).
 *
 * ── The frame, for the writer nearly every file comes from ──────────────────
 * A file whose first line is a number alone (505 of the 510 distinct exports
 * measured on the reference share, 2026-12-21) is written in SCREEN coordinates
 * — y grows downwards — and each side is drawn AS SEEN FROM THAT SIDE. For the
 * bottom the board is turned over top-to-bottom, so everything on the bottom is
 * stored as
 *
 *     y_file = H − y        (H = the BRDOUT height; x is unchanged)
 *
 * "Everything on the bottom" is: side-2 pins, side-0 (through-hole) pins
 * whatever side their part is on, the boxes of side-2 parts, and side-2 nails.
 * OpenBoardView's reader (BRD2File.cpp) applies exactly this. Four independent
 * measurements agree, none of 467 files with enough data disagrees:
 *   • a through-hole pin of a top part lands inside its part only when mirrored;
 *   • pins stacked top-over-bottom share a net far more often when mirrored
 *     (213015-1: 54 % against 3 % as stored);
 *   • ICs on both sides wind the same way in the file (each seen from its side);
 *   • the axis that best aligns same-net pins is the BRDOUT height to the mil.
 * Pin order in the file is the pin numbering (checked on SPI flash pinouts),
 * which is what makes the handedness readable at all.
 *
 * This parser used to undo the mirror only for through-hole pins of top parts,
 * and to guess the Y direction from the outline's winding, which says nothing:
 * the bottom side of every such board was upside down against the top, and a
 * board whose outline happened to wind the other way was mirrored as a whole.
 *
 * Other writers (no first line, `0`, or a text line — 5 files on the share) do
 * not follow this and keep the older reading below, unchanged.
 */

import type { BoardData, Part, Pin, Nail, Point, BBox } from './types';
import { computeBBox, buildNets, generateSyntheticOutline, computePartGeometry } from './types';
import { applyXMirrorInPlace } from './mirror-detect';
import { log } from '../store/log-store';

const decoder = new TextDecoder('utf-8');

// ---------------------------------------------------------------------------
// Section reader helper
// ---------------------------------------------------------------------------

interface Sections {
  header: string;
  brdout: { count: number; width: number; height: number };
  outlineVerts: string[];
  nets: string[];
  parts: string[];
  pins: string[];
  nails: string[];
}

function readSections(text: string): Sections {
  const lines = text.split(/\r?\n/);
  const header = lines[0] ?? '';

  let brdout = { count: 0, width: 0, height: 0 };
  const outlineVerts: string[] = [];
  const nets: string[] = [];
  const parts: string[] = [];
  const pins: string[] = [];
  const nails: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i].trim();

    if (line.startsWith('BRDOUT:')) {
      const nums = line.replace('BRDOUT:', '').trim().split(/\s+/).map(Number);
      brdout = { count: nums[0] ?? 0, width: nums[1] ?? 0, height: nums[2] ?? 0 };
      i++;
      // Read outline vertices
      for (let j = 0; j < brdout.count && i < lines.length; j++, i++) {
        const vl = lines[i].trim();
        if (vl && !vl.includes(':')) outlineVerts.push(vl);
        else { i--; break; } // hit next section
      }
      // Skip blank line after outline
      continue;
    }

    if (line.startsWith('NETS:')) {
      const count = parseInt(line.replace('NETS:', '').trim(), 10) || 0;
      i++;
      for (let j = 0; j < count && i < lines.length; j++, i++) {
        nets.push(lines[i]);
      }
      continue;
    }

    if (line.startsWith('PARTS:')) {
      const count = parseInt(line.replace('PARTS:', '').trim(), 10) || 0;
      i++;
      for (let j = 0; j < count && i < lines.length; j++, i++) {
        parts.push(lines[i]);
      }
      continue;
    }

    if (line.startsWith('PINS:')) {
      const count = parseInt(line.replace('PINS:', '').trim(), 10) || 0;
      i++;
      for (let j = 0; j < count && i < lines.length; j++, i++) {
        pins.push(lines[i]);
      }
      continue;
    }

    if (line.startsWith('NAILS:')) {
      const count = parseInt(line.replace('NAILS:', '').trim(), 10) || 0;
      i++;
      for (let j = 0; j < count && i < lines.length; j++, i++) {
        nails.push(lines[i]);
      }
      continue;
    }

    i++;
  }

  return { header, brdout, outlineVerts, nets, parts, pins, nails };
}

// ---------------------------------------------------------------------------
// Writer and bottom-side frame
// ---------------------------------------------------------------------------

interface RawPin { x: number; y: number; netIdx: number; side: number }
interface RawPart {
  name: string;
  x1: number; y1: number; x2: number; y2: number;
  pinStart: number;
  side: number;
}

/**
 * The writer that draws each side as seen from that side puts a number alone
 * on the first line. Its length says nothing (six digits on small boards,
 * seven on large ones); `0` is a different tool, whose bottom side is stored
 * through the board.
 */
export function isOwnSideViewWriter(creator: string): boolean {
  return /^[1-9]\d*$/.test(creator);
}

/**
 * The y that same-net pins on opposite sides point to as the mirror axis:
 * a top pin and a bottom pin of one net at the same x are, more often than
 * anything else, the two ends of one via — and for those `yTop + yBottom` is
 * the axis. Returns the winning sum with its support, or null when there is
 * no clear winner.
 *
 * Used for the axis only when the header carries no board height
 * (`BRDOUT: 5 0 0`), and otherwise as a cross-check written to the Debug log.
 */
export function stackedPinAxis(rawPins: RawPin[]): { axis: number; votes: number; runnerUp: number } | null {
  const perNet = new Map<number, number>();
  for (const p of rawPins) perNet.set(p.netIdx, (perNet.get(p.netIdx) ?? 0) + 1);
  // Rails and ground reach everywhere and would pair by chance.
  const railSize = Math.max(60, rawPins.length * 0.01);
  const usable = (p: RawPin) => p.netIdx > 0 && (perNet.get(p.netIdx) ?? 0) <= railSize;

  const topByXNet = new Map<string, number[]>();
  for (const p of rawPins) {
    if (p.side !== 1 || !usable(p)) continue;
    const k = `${p.x}:${p.netIdx}`;
    const list = topByXNet.get(k);
    if (list) list.push(p.y); else topByXNet.set(k, [p.y]);
  }
  const votes = new Map<number, number>();
  for (const p of rawPins) {
    if (p.side !== 2 || !usable(p)) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const ys = topByXNet.get(`${p.x + dx}:${p.netIdx}`);
      if (!ys) continue;
      for (const ty of ys) votes.set(ty + p.y, (votes.get(ty + p.y) ?? 0) + 1);
    }
  }
  let axis = 0, best = 0, second = 0;
  for (const [sum, n] of votes) {
    if (n > best) { second = best; best = n; axis = sum; }
    else if (n > second) second = n;
  }
  if (best < 5 || best < 2 * second) return null;
  return { axis, votes: best, runnerUp: second };
}

// ---------------------------------------------------------------------------
// Main parser
// ---------------------------------------------------------------------------

export function parseBDV(buffer: ArrayBuffer): BoardData {
  const text = decoder.decode(buffer);
  const sec = readSections(text);
  // Some writers have no first line: the file starts with BRDOUT itself.
  const creator = /^BRDOUT:/i.test(sec.header.trim()) ? '' : sec.header.trim();

  // ---- Board outline -------------------------------------------------------
  const outline: Point[] = [];
  for (const vl of sec.outlineVerts) {
    const cols = vl.trim().split(/\s+/);
    if (cols.length < 2) continue;
    const x = Number(cols[0]);
    const y = Number(cols[1]);
    if (!isNaN(x) && !isNaN(y)) outline.push({ x, y });
  }

  // ---- Net index → name map (1-based) -------------------------------------
  const netNames = new Map<number, string>();
  for (const line of sec.nets) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 2) continue;
    const idx = parseInt(cols[0], 10);
    const name = cols.slice(1).join(' ');
    if (!isNaN(idx)) netNames.set(idx, name);
  }

  // ---- Parse raw pin data (global flat array) ------------------------------
  const rawPins: RawPin[] = [];
  for (const line of sec.pins) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 4) continue;
    rawPins.push({
      x: Number(cols[0]),
      y: Number(cols[1]),
      netIdx: Number(cols[2]),
      side: Number(cols[3]),
    });
  }

  // ---- Parse parts and assign pins ----------------------------------------
  // PARTS columns: name x1 y1 x2 y2 pinStartIdx side
  const rawParts: RawPart[] = [];
  for (const line of sec.parts) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 7) continue;
    rawParts.push({
      name: cols[0],
      x1: Number(cols[1]), y1: Number(cols[2]),
      x2: Number(cols[3]), y2: Number(cols[4]),
      pinStart: Number(cols[5]),
      side: Number(cols[6]),
    });
  }

  const sideStr = (s: number): 'top' | 'bottom' => s === 1 ? 'top' : 'bottom';

  // ---- Bottom-side mirror axis ----------------------------------------------
  // See the file header: this writer stores the bottom turned over
  // top-to-bottom about the BRDOUT height. A file with no height in its header
  // (creator 1457685 = DAG3BEMBCD0 ships `BRDOUT: 5 0 0`) gets the axis from
  // its own vias — same-net pins on opposite sides at one x — and only when
  // those give no clear answer from the highest part edge, which sits a few
  // mils short (11442 against the 11446 the vias give on that board).
  const ownSideViews = isOwnSideViewWriter(creator);
  const stackedAxis = stackedPinAxis(rawPins);
  let mirrorY = sec.brdout.height > 0 ? sec.brdout.height : 0;
  let mirrorYSource = 'BRDOUT height';
  if (mirrorY === 0 && ownSideViews && stackedAxis) {
    mirrorY = stackedAxis.axis;
    mirrorYSource = 'same-net pins on both sides';
  }
  if (mirrorY === 0 && rawParts.length > 0) {
    let maxPartY = 0;
    for (const rp of rawParts) {
      if (rp.y1 > maxPartY) maxPartY = rp.y1;
      if (rp.y2 > maxPartY) maxPartY = rp.y2;
    }
    mirrorY = maxPartY;
    mirrorYSource = 'highest part edge';
  }
  /** The whole bottom side is stored mirrored and is put back here. */
  const unmirrorBottom = ownSideViews && mirrorY > 0;

  const parts: Part[] = [];
  for (let i = 0; i < rawParts.length; i++) {
    const rp = rawParts[i];
    const pinEnd = i + 1 < rawParts.length ? rawParts[i + 1].pinStart : rawPins.length;
    const side = sideStr(rp.side);

    const pins: Pin[] = [];
    // A side=0 pin is a through-hole pin (exits the opposite copper side), so
    // any part carrying one is a through-hole part; absent that signal BDV
    // records no mount style, so we leave it 'unknown' rather than assert 'smd'.
    let hasThruPin = false;
    for (let j = rp.pinStart; j < pinEnd && j < rawPins.length; j++) {
      const rpin = rawPins[j];
      let pinY = rpin.y;
      let pinSide: 'top' | 'bottom' = side;
      if (rpin.side === 0) hasThruPin = true;
      if (unmirrorBottom) {
        // Every pin that is not a top pin is in the bottom view — through-hole
        // pins too, whichever side their part is on (which is why a top part's
        // through-hole pins sat outside it and a bottom part's did not).
        if (rpin.side !== 1) pinY = mirrorY - rpin.y;
        if (rpin.side === 1) pinSide = 'top';
        else if (rpin.side === 2) pinSide = 'bottom';
        else pinSide = side === 'top' ? 'bottom' : 'top'; // soldered on the far side
      } else if (rpin.side === 0) {
        // Other writers: the reading this parser had before the frame was
        // understood. No file of theirs on the share carries a side-0 pin.
        if (rp.side === 1 && mirrorY > 0) {
          pinY = mirrorY - rpin.y;
          pinSide = 'bottom';
        } else if (rp.side === 2) {
          pinSide = 'top';
        }
      }
      pins.push({
        name: String(j - rp.pinStart + 1),
        number: String(j - rp.pinStart + 1),
        position: { x: rpin.x, y: pinY },
        radius: 8,
        side: pinSide,
        net: netNames.get(rpin.netIdx) ?? '',
      });
    }

    // Some BDV writers (notably the ASUS X540 family, 60NB0HF0-MB1020) store
    // `0 0 0 0` for every part's x1/y1/x2/y2 — the file carries NO per-part
    // geometry. Folding those all-zero corners into origin/bounds collapses
    // every part's label to (0,0) and stretches every outline from its pins to
    // the origin, so all silk elements misalign from the (correctly placed)
    // pins. When the file corners are degenerate, derive geometry from the pins
    // alone (matching brd-parser's computePartGeometry). A part that supplies a
    // real position (even a zero-height box like `5424 3451 5455 3451`) is left
    // on the file-bounds path.
    const noFileGeometry = rp.x1 === 0 && rp.y1 === 0 && rp.x2 === 0 && rp.y2 === 0;

    let origin: Point;
    let bounds: BBox;
    if (noFileGeometry) {
      ({ origin, bounds } = computePartGeometry(pins));
    } else {
      // A bottom part's box is in the bottom view like its pins.
      const boxMirrored = unmirrorBottom && rp.side !== 1;
      const y1 = boxMirrored ? mirrorY - rp.y1 : rp.y1;
      const y2 = boxMirrored ? mirrorY - rp.y2 : rp.y2;
      origin = { x: (rp.x1 + rp.x2) / 2, y: (y1 + y2) / 2 };
      // Use file-provided part bounds so outlier pins don't stretch the box
      const fileBounds = {
        minX: Math.min(rp.x1, rp.x2), minY: Math.min(y1, y2),
        maxX: Math.max(rp.x1, rp.x2), maxY: Math.max(y1, y2),
      };
      bounds = pins.length > 0
        ? computeBBox([...pins.map(p => p.position), { x: fileBounds.minX, y: fileBounds.minY }, { x: fileBounds.maxX, y: fileBounds.maxY }])
        : fileBounds;
    }

    parts.push({ name: rp.name, side, type: hasThruPin ? 'throughhole' : 'unknown', origin, pins, bounds });
  }

  // ---- Nails / test points -------------------------------------------------
  // Columns: nailIdx x y netIdx side
  const nails: Nail[] = [];
  for (const line of sec.nails) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5) continue;
    const x = Number(cols[1]);
    const rawSide = Number(cols[4]);
    const y = unmirrorBottom && rawSide !== 1 ? mirrorY - Number(cols[2]) : Number(cols[2]);
    const netIdx = Number(cols[3]);
    const side = sideStr(rawSide);
    if (!isNaN(x) && !isNaN(y)) {
      nails.push({ position: { x, y }, side, net: netNames.get(netIdx) ?? '' });
    }
  }

  if (parts.length === 0 && outline.length === 0) {
    throw new Error('BDV file parsed but contains no parts or outline — file may be corrupt or empty');
  }

  const parserNotes: string[] = [];

  // ---- Which way up ---------------------------------------------------------
  let flipY = false;
  if (ownSideViews) {
    // Screen coordinates, y down — that is the whole answer for this writer,
    // and the outline's winding (it goes round either way, 434 files one way
    // and 70 the other) says nothing about it. The board is handed on turned
    // by half a turn — x negated here, y by `flipY` — because that is how most
    // of these files have always opened here and saved rotations depend on it.
    // Two mirrors are a rotation: the handedness is the file's own.
    flipY = true;
    applyXMirrorInPlace(parts, nails, [], [], outline);
    if (unmirrorBottom) {
      const check = stackedAxis
        ? Math.abs(stackedAxis.axis - mirrorY) <= 2
          ? `, confirmed by ${stackedAxis.votes} same-net pin pairs across the board`
          : ` — but same-net pins across the board point to ${stackedAxis.axis} (${stackedAxis.votes} pairs)`
        : ', too few same-net pin pairs across the board to cross-check';
      const line = `BDV bottom side un-mirrored about y=${mirrorY} (${mirrorYSource})${check} (creator='${creator}')`;
      if (stackedAxis && Math.abs(stackedAxis.axis - mirrorY) > 2) log.parser.warn(line);
      else log.parser.log(line);
    }
  } else {
    // Other writers — the older guess, kept as it was: positive signed area
    // (shoelace) of the outline is read as a y-up file. It is known to be
    // unfounded (both ASUS boards with a readable SPI flash pinout are y-up and
    // wind the other way), but with five such files on the share and three
    // different writers among them there is no rule to put in its place yet.
    if (outline.length >= 3) {
      let signedArea2 = 0;
      for (let i = 0; i < outline.length; i++) {
        const j = (i + 1) % outline.length;
        signedArea2 += outline[i].x * outline[j].y - outline[j].x * outline[i].y;
      }
      if (Math.abs(signedArea2) > 1) {
        flipY = signedArea2 > 0;
      }
    }
    log.parser.log(
      `BDV: creator='${creator}' is not the numbered writer — sides and Y direction read as stored`,
    );
  }

  // ---- primarySide pin-majority heuristic ----------------------------------
  // Matches Allegro/BDV-ASC: when the IC-heavy side ends up tagged 'bottom',
  // flag the board so the renderer swaps scene layers on open. No-op when
  // the file's side encoding already matches reality (>55% pins on 'bottom'
  // is the trigger).
  const pinsOnTop = parts.reduce((n, p) => n + (p.side === 'top' ? p.pins.length : 0), 0);
  const pinsOnBottom = parts.reduce((n, p) => n + (p.side === 'bottom' ? p.pins.length : 0), 0);
  const totalPins = pinsOnTop + pinsOnBottom;
  const primarySide: 'top' | 'bottom' | undefined =
    totalPins > 0 && pinsOnBottom / totalPins > 0.55 ? 'bottom' : undefined;

  // ---- Synthetic outline fallback ------------------------------------------
  // Some files (e.g. DAG3BEMBCD0, creator 1457685) declare `BRDOUT: 5 0 0`
  // with five (0,0) vertices — effectively no outline. Without one the view
  // has nothing to frame the board and parts float against the origin.
  // Generate a rectangular outline around the parts' bbox when this happens.
  let finalOutline = outline;
  const outlineDegenerate =
    outline.length === 0 ||
    (outline.length > 0 &&
      Math.abs(Math.max(...outline.map(p => p.x)) - Math.min(...outline.map(p => p.x))) < 1 &&
      Math.abs(Math.max(...outline.map(p => p.y)) - Math.min(...outline.map(p => p.y))) < 1);
  if (outlineDegenerate && parts.length > 0) {
    const partPoints = parts.flatMap(p => p.pins.map(pin => pin.position));
    if (partPoints.length > 0) {
      finalOutline = generateSyntheticOutline(partPoints, 200);
      parserNotes.push(
        'Board outline was missing in the file — a synthetic rectangular outline was derived from the part positions.',
      );
    }
  }

  // ---- Finalise -------------------------------------------------------------
  const allPoints = [
    ...finalOutline,
    ...parts.flatMap(p => p.pins.map(pin => pin.position)),
  ];
  const bounds = computeBBox(allPoints);
  const nets = buildNets(parts);

  const board: BoardData = {
    format: 'BDV',
    outline: finalOutline,
    parts,
    nails,
    nets,
    bounds,
    flipY,
  };
  if (primarySide) board.primarySide = primarySide;
  if (parserNotes.length > 0) board.parserNotes = parserNotes;
  return board;
}
