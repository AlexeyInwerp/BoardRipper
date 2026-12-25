/**
 * Board edits as an operation log over the parsed file.
 *
 * A file the viewer opens is never changed in place: every edit is one
 * `EditOp`, the log is kept per file (`store/board-edit-store.ts`), and the
 * board the user sees is `applyEdits(parsed, log)`. That is what makes undo
 * exact (replay one op fewer), lets the log outlive the session without a new
 * file format, and lets the same log be written out as a KiCad board
 * (`editor/export-kicad.ts`) at any point.
 *
 * Parts are named by `Part.editKey` (`o:<index in the parsed file>` or
 * `n:<id>` for added parts), never by refdes or array index — a rename
 * changes the first, an added or deleted part the second.
 *
 * Coordinates in an op are the raw board frame (`tab.board`), not the view
 * (`deriveBoardView` unfolds XZZ packs); the store maps between them.
 *
 * Pure: no stores, no DOM. Copy-on-write — the input board is never mutated,
 * parts that no op touched are shared with it.
 */
import type { BoardData, Part, Pin, Point, BBox, PadShape, SilkscreenPath } from '../parsers/types';
import { buildNets, computeBBox } from '../parsers/types';

export type PartKey = string;

export interface NewPin {
  number: string;
  /** What the pin does; its number stays the label. */
  name?: string;
  /** Offset from the part origin, raw frame, mils. */
  dx: number;
  dy: number;
  net?: string;
  /** Pad size, mils. Default 20 × 20. */
  w?: number;
  h?: number;
  shape?: PadShape;
  /** The pad's own turn against the part, raw frame, degrees. */
  angle?: number;
}

export type EditOp =
  | { op: 'renamePart'; part: PartKey; to: string; /** name before, for the log */ was?: string }
  /** `suggested`: the new name is a suggestion, and why. Without it the name is taken as certain. */
  | { op: 'renameNet'; from: string; to: string; merge?: boolean; suggested?: string }
  /** Mark a net's name as a suggestion (why), or as certain (null). */
  | { op: 'markNet'; net: string; suggested: string | null }
  | { op: 'setPartMeta'; part: PartKey; value?: string | null; package?: string | null; description?: string | null; note?: string | null; partType?: string | null; serial?: string | null; suggested?: string | null }
  | { op: 'movePart'; part: PartKey; dx: number; dy: number }
  | { op: 'rotatePart'; part: PartKey; deg: number }
  | { op: 'setPinNet'; part: PartKey; pin: string; net: string }
  | { op: 'setPinName'; part: PartKey; pin: string; name: string }
  | { op: 'addPart'; id: string; name: string; side: 'top' | 'bottom'; origin: Point; pins: NewPin[]; /** Turn of the whole part about its origin, raw frame. */ angleDeg?: number; boardIndex?: number; value?: string; package?: string }
  | { op: 'deletePart'; part: PartKey }
  /** `mirror`: turn the part over (its pads mirror left–right) as a real part
   *  moved to the other side does; without it only the side label changes. */
  | { op: 'setPartSide'; part: PartKey; side: 'top' | 'bottom'; mirror?: boolean };

export class EditError extends Error {}

/** What `setPartMeta` can set. */
export const META_FIELDS = ['value', 'package', 'description', 'note', 'partType', 'serial', 'suggested'] as const;

/** Give every part of a freshly parsed board its `o:<index>` key. Mutates the
 *  parts in place (the key is identity, not content). A part that already has
 *  one keeps it — unless two parts claim the same, which happens when parts
 *  hidden while keys were given out come back. */
export function ensureEditKeys(board: BoardData): void {
  const seen = new Set<string>();
  let clash = false;
  for (let i = 0; i < board.parts.length; i++) {
    const p = board.parts[i];
    if (!p.editKey) p.editKey = `o:${i}`;
    if (seen.has(p.editKey)) { clash = true; break; }
    seen.add(p.editKey);
  }
  if (clash) assignEditKeys(board);
}

/** Keys from scratch, for a board that just became the base of an edit log. */
export function assignEditKeys(board: BoardData): void {
  board.parts.forEach((p, i) => { p.editKey = `o:${i}`; });
}

/** Which pin of a part an op means: by pin number, then by name, then by
 *  1-based position (`#3`). */
export function findPinIndex(part: Part, pin: string): number {
  const want = String(pin);
  let i = part.pins.findIndex(p => p.number === want);
  if (i < 0) i = part.pins.findIndex(p => p.name && p.name === want);
  if (i < 0 && /^#\d+$/.test(want)) {
    const k = Number(want.slice(1)) - 1;
    if (k >= 0 && k < part.pins.length) i = k;
  }
  if (i < 0) {
    const lw = want.toLowerCase();
    i = part.pins.findIndex(p => p.number.toLowerCase() === lw || (!!p.name && p.name.toLowerCase() === lw));
  }
  return i;
}

// KiCad names nets `Net-(U5-Pad3)`; spaces and quotes only ever come in by accident.
const NET_NAME_RE = /^[^\s"]{1,120}$/;
const PART_NAME_RE = /^[^\s"]{1,60}$/;

function checkName(kind: 'net' | 'part', s: string): string {
  const v = String(s ?? '').trim();
  if (!v) throw new EditError(`${kind} name is empty`);
  if (!(kind === 'net' ? NET_NAME_RE : PART_NAME_RE).test(v)) {
    throw new EditError(`${kind} name "${v}" may not contain spaces or quotes`);
  }
  return v;
}

function shiftBox(b: BBox, dx: number, dy: number): BBox {
  return { minX: b.minX + dx, minY: b.minY + dy, maxX: b.maxX + dx, maxY: b.maxY + dy };
}

function rotPt(p: Point, c: Point, cos: number, sin: number): Point {
  const x = p.x - c.x, y = p.y - c.y;
  return { x: c.x + x * cos - y * sin, y: c.y + x * sin + y * cos };
}

/** 0 ≤ angle < 360, with the float dust of repeated turns removed. */
export function normDeg(a: number): number {
  const v = ((a % 360) + 360) % 360;
  const r = Math.round(v * 1e6) / 1e6;
  return r === 360 ? 0 : r;
}
/** Distance of an angle from the nearest multiple of 90°. */
const offAxis = (a: number) => { const m = ((a % 90) + 90) % 90; return Math.min(m, 90 - m); };

/** The box around a w × h pad turned by `deg` about its centre. A box is
 *  always taken from the pad's own size: turning a box turns its corners
 *  outward, so a part turned 45° twice would come back with pads 2× as big. */
function padBox(c: Point, w: number, h: number, deg: number, round: boolean): BBox {
  const r = deg * Math.PI / 180, cos = Math.abs(Math.cos(r)), sin = Math.abs(Math.sin(r));
  let hw: number, hh: number;
  if (round) { // a circle, or a stadium when w ≠ h
    const s = Math.min(w, h), l = Math.max(w, h) - s, alongX = w >= h;
    hw = (l * (alongX ? cos : sin) + s) / 2;
    hh = (l * (alongX ? sin : cos) + s) / 2;
  } else {
    hw = (w * cos + h * sin) / 2;
    hh = (w * sin + h * cos) / 2;
  }
  return { minX: c.x - hw, maxX: c.x + hw, minY: c.y - hh, maxY: c.y + hh };
}

const silkBoxes = new WeakMap<SilkscreenPath, BBox>();
function silkBox(s: SilkscreenPath): BBox {
  let b = silkBoxes.get(s);
  if (!b) { b = computeBBox(s.points.filter(p => Number.isFinite(p.x) && Number.isFinite(p.y))); silkBoxes.set(s, b); }
  return b;
}

/** The corners of a w × h pad turned by `deg` about its centre. */
export function padCorners(c: Point, w: number, h: number, deg: number): Point[] {
  const r = deg * Math.PI / 180, cos = Math.cos(r), sin = Math.sin(r);
  return [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => ({ x: c.x + (x * cos - y * sin) / 2, y: c.y + (x * sin + y * cos) / 2 }));
}

/** A pad's own width and height. Files that give only the box have it
 *  axis-aligned; null when nothing says. */
function padDims(b: BBox | undefined, w: number | undefined, h: number | undefined, deg: number): { w: number; h: number } | null {
  if (w && h) return { w, h };
  if (!b || offAxis(deg) > 0.01) return null;
  const bw = b.maxX - b.minX, bh = b.maxY - b.minY;
  if (!(bw > 0 && bh > 0)) return null;
  return Math.round(normDeg(deg) / 90) % 2 ? { w: bh, h: bw } : { w: bw, h: bh };
}

/**
 * The angle a part sits at, raw frame, 0–360. The file's own where it has
 * one; otherwise read from the pins, because plenty of formats store none and
 * still hold parts placed diagonally: a two-pin part points from pin 1 to
 * pin 2, a larger one takes the turn of its pads when the pins agree with it,
 * or the direction in which the pin field is most compact.
 */
export function partAngle(part: Pick<Part, 'angleDeg' | 'pins'>): number {
  if (part.angleDeg !== undefined) return normDeg(part.angleDeg);
  const pins = part.pins;
  if (pins.length < 2) return pins.length ? normDeg(pins[0].padAngleDeg ?? 0) : 0;
  const snap = (a: number) => normDeg(offAxis(a) < 1 ? Math.round(a / 90) * 90 : a);
  const dir = (a: Point, b: Point) => Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI;
  if (pins.length === 2) {
    const [a, b] = pins;
    return Math.hypot(b.position.x - a.position.x, b.position.y - a.position.y) < 0.5 ? 0 : snap(dir(a.position, b.position));
  }
  // Area of the pin field's box with the axes turned by `deg`.
  const grow = 2 * Math.max(...pins.map(p => p.radius || 1));
  const area = (deg: number) => {
    const r = deg * Math.PI / 180, c = Math.cos(r), sn = Math.sin(r);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const { position: q } of pins) {
      const u = q.x * c + q.y * sn, v = q.y * c - q.x * sn;
      if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v;
    }
    return (u1 - u0 + grow) * (v1 - v0 + grow);
  };
  const m90 = (a: number) => ((a % 90) + 90) % 90;
  const straight = area(0);
  // Pads with a direction of their own (not round, not unknown) say it.
  const votes = new Map<number, number>();
  let voters = 0;
  for (const p of pins) {
    if (!p.padShape || p.padShape === 'round' || p.padShape === 'poly' || !p.padWidth || !p.padHeight) continue;
    const k = Math.round(m90(p.padAngleDeg ?? 0) * 10) / 10 % 90;
    votes.set(k, (votes.get(k) ?? 0) + 1); voters++;
  }
  if (voters >= pins.length * 0.5) {
    const [best, n] = [...votes].sort((a, b) => b[1] - a[1])[0];
    if (n >= voters * 0.7) {
      if (offAxis(best) < 1) return 0;
      // Some files draw straight chips with turned pads; the pins decide.
      return area(best) <= straight * 1.35 ? best : 0;
    }
  }
  if (pins.length === 3) {
    // SOT: the two pins the third is equally far from make the side.
    let best = Infinity, ang = 0;
    for (const [i, j, k] of [[0, 1, 2], [1, 2, 0], [2, 0, 1]]) {
      const a = pins[i].position, b = pins[j].position, c = pins[k].position;
      const d = Math.abs(Math.hypot(c.x - a.x, c.y - a.y) - Math.hypot(c.x - b.x, c.y - b.y));
      if (d < best - 1e-6) { best = d; ang = dir(a, b); }
    }
    return offAxis(ang) < 3 ? 0 : normDeg(m90(ang));
  }
  let best = straight, ang = 0;
  for (let d = 1; d < 90; d++) { const a = area(d); if (a < best) { best = a; ang = d; } }
  if (best > straight * 0.85) return 0;
  for (let d = ang - 0.9; d < ang + 0.95; d += 0.1) { const a = area(d); if (a < best) { best = a; ang = d; } }
  // Compact is not enough: an L-shaped connector is compact at 45° too. The
  // pins must also stand in rows along that angle, as well as they do straight.
  const inRows = (deg: number) => {
    const r = deg * Math.PI / 180, c = Math.cos(r), sn = Math.sin(r);
    let n = 0;
    for (const f of [(q: Point) => q.x * c + q.y * sn, (q: Point) => q.y * c - q.x * sn]) {
      const v = pins.map(p => f(p.position)).sort((x, y) => x - y);
      v.forEach((x, i) => { if ((i > 0 && x - v[i - 1] < 1) || (i + 1 < v.length && v[i + 1] - x < 1)) n++; });
    }
    return n / (2 * pins.length);
  };
  if (inRows(ang) < Math.max(pins.length < 12 ? 0.9 : 0.6, inRows(0) * 0.95)) return 0;
  return normDeg(Math.round(ang * 10) / 10);
}

/** Key of a pin position for matching free pads to the pin they belong to. */
const posKey = (x: number, y: number) => `${Math.floor(x)},${Math.floor(y)}`;

/**
 * Apply ops to a board. Throws `EditError` on the first op that cannot apply
 * (unknown part, a rename onto an existing name, …). With `onError` a refused
 * op is reported by its index and the rest still apply, in the same pass —
 * every op checks before it changes anything.
 */
export function applyEdits(board: BoardData, ops: readonly EditOp[], onError?: (index: number, e: Error) => void): BoardData {
  if (ops.length === 0) return board;
  ensureEditKeys(board);

  let parts = board.parts.slice();
  const owned = new Set<Part>();
  const keyIndex = new Map<string, number>();
  parts.forEach((p, i) => keyIndex.set(p.editKey!, i));
  const reindex = () => { keyIndex.clear(); parts.forEach((p, i) => keyIndex.set(p.editKey!, i)); };

  /** Net name → pins that carry it, kept current as ops run. */
  const netIndex = new Map<string, Set<string>>();
  const pinRef = (pi: number, k: number) => `${parts[pi].editKey}#${k}`;
  const addToNet = (net: string, ref: string) => {
    if (!net) return;
    let s = netIndex.get(net);
    if (!s) { s = new Set(); netIndex.set(net, s); }
    s.add(ref);
  };
  parts.forEach((p, pi) => p.pins.forEach((pin, k) => addToNet(pin.net, pinRef(pi, k))));
  /** Names known to the board's other geometry (traces/vias) — a rename onto
   *  one of them is a merge too. */
  const geomNets = new Set<string>();
  for (const t of board.traces ?? []) if (t.net) geomNets.add(t.net);
  for (const v of board.vias ?? []) if (v.net) geomNets.add(v.net);
  const netExists = (n: string) => (netIndex.get(n)?.size ?? 0) > 0 || geomNets.has(n);

  /** Net names that are suggestions, copied before the first change. */
  let marks = board.suggestedNets ?? new Map<string, string>();
  const ownMarks = () => { if (marks === board.suggestedNets) marks = new Map(marks); return marks; };

  /** Composed rename map for the geometry that is not pins. */
  const geomRename = new Map<string, string>();

  /** Pins given another net: the copper under them follows, at the end. */
  const netTouched = new Set<string>();

  let pads = board.pads;
  let padsOwned = false;
  let padGrid: Map<string, number[]> | null = null;
  const ownPads = () => {
    if (!padsOwned && pads) { pads = pads.slice(); padsOwned = true; }
  };
  const padsAt = (x: number, y: number, side: Pin['side']): number[] => {
    if (!pads) return [];
    if (!padGrid) {
      padGrid = new Map();
      pads.forEach((pd, i) => {
        const k = posKey((pd.bounds.minX + pd.bounds.maxX) / 2, (pd.bounds.minY + pd.bounds.maxY) / 2);
        const arr = padGrid!.get(k);
        if (arr) arr.push(i); else padGrid!.set(k, [i]);
      });
    }
    const out: number[] = [];
    for (let gx = -1; gx <= 1; gx++) for (let gy = -1; gy <= 1; gy++) {
      for (const i of padGrid.get(posKey(x + gx, y + gy)) ?? []) {
        const b = pads[i].bounds;
        if (Math.abs((b.minX + b.maxX) / 2 - x) > 0.5 || Math.abs((b.minY + b.maxY) / 2 - y) > 0.5) continue;
        if (pads[i].side === side || pads[i].side === 'both') out.push(i);
      }
    }
    return out;
  };

  const own = (key: PartKey): { part: Part; index: number } => {
    const index = keyIndex.get(key);
    if (index === undefined) throw new EditError(`no part with key ${key}`);
    let part = parts[index];
    if (!owned.has(part)) {
      part = { ...part, pins: part.pins.map(p => ({ ...p })), meta: part.meta ? { ...part.meta } : undefined };
      parts[index] = part;
      owned.add(part);
    }
    return { part, index };
  };

  let silk = board.silkscreen;
  /** Silkscreen drawn for a part: the file keeps no link, so it is what lies
   *  within the part's own box on its side — and not within a smaller part's,
   *  so a shield does not take the outlines of what stands under it. */
  const silkOf = (part: Part): Set<SilkscreenPath> => {
    const out = new Set<SilkscreenPath>();
    if (!silk?.length || !part.pins.length) return out;
    // The pads' own extent plus the clearance silkscreen is drawn with.
    const reach = (p: Part): BBox => {
      const r = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
      for (const { position: q, padBounds: b, radius } of p.pins) {
        r.minX = Math.min(r.minX, b ? b.minX : q.x - radius); r.maxX = Math.max(r.maxX, b ? b.maxX : q.x + radius);
        r.minY = Math.min(r.minY, b ? b.minY : q.y - radius); r.maxY = Math.max(r.maxY, b ? b.maxY : q.y + radius);
      }
      return { minX: r.minX - 15, minY: r.minY - 15, maxX: r.maxX + 15, maxY: r.maxY + 15 };
    };
    const within = (a: BBox, b: BBox) => a.minX >= b.minX && a.maxX <= b.maxX && a.minY >= b.minY && a.maxY <= b.maxY;
    const size = (b: BBox) => (b.maxX - b.minX) * (b.maxY - b.minY);
    const own = reach(part);
    for (const path of silk) if (path.side === part.side && within(silkBox(path), own)) out.add(path);
    if (!out.size) return out;
    for (const q of parts) {
      if (q === part || q.side !== part.side || !q.pins.length || q.editKey === part.editKey) continue;
      if (q.bounds.minX - 200 > own.maxX || q.bounds.maxX + 200 < own.minX || q.bounds.minY - 200 > own.maxY || q.bounds.maxY + 200 < own.minY) continue;
      const r = reach(q);
      if (size(r) >= size(own)) continue;
      for (const path of [...out]) if (within(silkBox(path), r)) out.delete(path);
    }
    return out;
  };

  /**
   * Move a part's pins and the free pads under them through one rigid map.
   * `pt` maps a point, `ang` a pad angle; `side` puts the copper on that side.
   * The pads are looked up before anything moves, so a pad that lands where a
   * later pin still sits is not taken for that pin's.
   */
  const transform = (part: Part, pt: (p: Point) => Point, ang: (a: number) => number, side?: 'top' | 'bottom') => {
    const turned = ang(0) !== 0 || ang(1) !== 1;
    const art = silkOf(part);
    if (art.size) silk = silk!.map(s => (art.has(s) ? { ...s, points: s.points.map(q => (Number.isNaN(q.x) ? q : pt(q))), side: side ?? s.side } : s));
    const under = part.pins.map(pin => padsAt(pin.position.x, pin.position.y, pin.side));
    const box = (b: BBox, c: Point, nc: Point, dims: { w: number; h: number } | null, a: number, round: boolean, poly?: Point[]): BBox => {
      if (!turned) return shiftBox(b, nc.x - c.x, nc.y - c.y);
      if (poly && poly.length > 2) return computeBBox(poly);
      if (dims) return padBox(nc, dims.w, dims.h, a, round);
      return computeBBox([{ x: b.minX, y: b.minY }, { x: b.maxX, y: b.minY }, { x: b.minX, y: b.maxY }, { x: b.maxX, y: b.maxY }].map(pt));
    };
    part.pins.forEach((pin, k) => {
      if (under[k].length) ownPads();
      for (const i of under[k]) {
        const pd = pads![i];
        const c = { x: (pd.bounds.minX + pd.bounds.maxX) / 2, y: (pd.bounds.minY + pd.bounds.maxY) / 2 };
        const dims = turned ? padDims(pd.bounds, pd.width, pd.height, pd.angleDeg ?? 0) : null;
        const a = normDeg(ang(pd.angleDeg ?? 0));
        const polygon = pd.polygon?.map(pt);
        pads![i] = {
          ...pd,
          bounds: box(pd.bounds, c, pt(c), dims, a, pd.shape === 'round', pd.shape === 'poly' ? polygon : undefined),
          ...(turned ? { angleDeg: a, shape: pd.shape ?? 'rect', ...(dims ? { width: dims.w, height: dims.h } : {}) } : {}),
          ...(polygon ? { polygon } : {}),
          ...(side && pd.side !== 'both' ? { side } : {}),
        };
      }
      const np = pt(pin.position);
      const a0 = pin.padAngleDeg ?? 0, a1 = normDeg(ang(a0));
      const dims = turned ? padDims(pin.padBounds, pin.padWidth, pin.padHeight, a0) : null;
      if (pin.padPolygon) pin.padPolygon = pin.padPolygon.map(pt);
      if (pin.padBounds) {
        const b = pin.padBounds;
        const c = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
        pin.padBounds = box(b, c, pt(c), dims, a1, pin.padShape === 'round', pin.padShape === 'poly' ? pin.padPolygon : undefined);
        if (turned) {
          pin.padShape ??= 'rect';
          if (dims) { pin.padWidth = dims.w; pin.padHeight = dims.h; }
        }
      }
      if (turned) pin.padAngleDeg = a1;
      if (side) pin.side = side;
      pin.position = np;
    });
    if (under.some(u => u.length)) padGrid = null;
    part.origin = pt(part.origin);
    part.bounds = part.pins.length ? computeBBox(part.pins.map(p => p.position)) : shiftBox(part.bounds, 0, 0);
  };
  const turn = (part: Part, deg: number) => {
    const rad = deg * Math.PI / 180, c = { ...part.origin };
    // exact at right angles, so four quarter turns come back to the same place
    const q = Math.round(deg / 90), right = Math.abs(deg - q * 90) < 1e-9;
    const cos = right ? [1, 0, -1, 0][((q % 4) + 4) % 4] : Math.cos(rad);
    const sin = right ? [0, 1, 0, -1][((q % 4) + 4) % 4] : Math.sin(rad);
    const angle = partAngle(part);
    transform(part, p => rotPt(p, c, cos, sin), a => a + deg);
    part.angleDeg = normDeg(angle + deg);
  };

  const applyOne = (op: EditOp) => {
    switch (op.op) {
      case 'renamePart': {
        const to = checkName('part', op.to);
        const { part, index } = own(op.part);
        if (part.name === to) break;
        const clash = parts.findIndex((p, i) => i !== index && p.name === to);
        if (clash >= 0) throw new EditError(`a part named ${to} already exists`);
        part.name = to;
        break;
      }
      case 'renameNet': {
        const from = String(op.from ?? '');
        const to = checkName('net', op.to);
        if (from === to) break;
        if (!netExists(from)) throw new EditError(`no net named ${from}`);
        if (netExists(to) && !op.merge) throw new EditError(`a net named ${to} already exists — renaming onto it would merge the two nets (pass merge to do that)`);
        const refs = netIndex.get(from);
        if (refs) {
          for (const ref of [...refs]) {
            const [key, k] = ref.split('#');
            const { part } = own(key);
            part.pins[Number(k)].net = to;
            addToNet(to, ref);
          }
          netIndex.delete(from);
        }
        for (const [k, v] of geomRename) if (v === from) geomRename.set(k, to);
        if (!geomRename.has(from)) geomRename.set(from, to);
        if (geomNets.has(from)) { geomNets.delete(from); geomNets.add(to); }
        // Whoever gives a name says how sure it is; merged into a net, that net's own mark stands.
        if (marks.has(from)) ownMarks().delete(from);
        if (op.suggested) ownMarks().set(to, op.suggested);
        break;
      }
      case 'markNet': {
        const net = String(op.net ?? '');
        if (!netExists(net)) throw new EditError(`no net named ${net}`);
        if (op.suggested) ownMarks().set(net, String(op.suggested)); else if (marks.has(net)) ownMarks().delete(net);
        break;
      }
      case 'setPartMeta': {
        const { part } = own(op.part);
        const meta = { ...(part.meta ?? {}) };
        for (const f of META_FIELDS) {
          const v = op[f];
          if (v === undefined) continue;
          if (v === null || v === '') delete meta[f]; else meta[f] = String(v);
        }
        part.meta = meta;
        break;
      }
      case 'movePart': {
        const dx = Number(op.dx), dy = Number(op.dy);
        if (!isFinite(dx) || !isFinite(dy)) throw new EditError('move needs numeric dx, dy');
        if (dx === 0 && dy === 0) break;
        const { part } = own(op.part);
        const before = part.bounds;
        transform(part, p => ({ x: p.x + dx, y: p.y + dy }), a => a);
        part.bounds = shiftBox(before, dx, dy);
        break;
      }
      case 'rotatePart': {
        const deg = Number(op.deg);
        if (!isFinite(deg)) throw new EditError('rotate needs numeric deg');
        if (deg % 360 === 0) break;
        turn(own(op.part).part, deg);
        break;
      }
      case 'setPinNet': {
        const net = op.net === '' ? '' : checkName('net', op.net);
        const { part, index } = own(op.part);
        const k = findPinIndex(part, op.pin);
        if (k < 0) throw new EditError(`${part.name} has no pin ${op.pin}`);
        const ref = pinRef(index, k);
        const old = part.pins[k].net;
        if (old) netIndex.get(old)?.delete(ref);
        part.pins[k].net = net;
        netTouched.add(ref);
        addToNet(net, ref);
        break;
      }
      case 'setPinName': {
        const { part } = own(op.part);
        const k = findPinIndex(part, op.pin);
        if (k < 0) throw new EditError(`${part.name} has no pin ${op.pin}`);
        part.pins[k].name = String(op.name ?? '');
        if (part.pins[k].name && part.pins[k].name !== part.pins[k].number) part.pins[k].nameIsFunction = true; else delete part.pins[k].nameIsFunction;
        break;
      }
      case 'setPartSide': {
        const { part } = own(op.part);
        if (part.side === op.side) break;
        if (op.mirror) {
          const cx = part.origin.x, angle = partAngle(part);
          transform(part, p => ({ x: 2 * cx - p.x, y: p.y }), a => -a, op.side);
          part.angleDeg = normDeg(-angle);
        } else {
          transform(part, p => p, a => a, op.side);
        }
        part.side = op.side;
        break;
      }
      case 'addPart': {
        const name = checkName('part', op.name);
        const key = `n:${op.id}`;
        if (keyIndex.has(key)) throw new EditError(`part ${key} already added`);
        if (parts.some(p => p.name === name)) throw new EditError(`a part named ${name} already exists`);
        if (!Array.isArray(op.pins) || op.pins.length === 0 || op.pins.length > 4000) throw new EditError('a new part needs 1–4000 pins');
        const pins: Pin[] = op.pins.map((np, i) => {
          const number = String(np.number ?? i + 1);
          const w = np.w ?? 20, h = np.h ?? 20;
          const x = op.origin.x + np.dx, y = op.origin.y + np.dy;
          const net = np.net ? checkName('net', np.net) : '';
          return {
            name: np.name ?? '', ...(np.name && np.name !== number ? { nameIsFunction: true as const } : {}), number, position: { x, y }, radius: Math.min(w, h) / 2,
            side: op.side, net,
            padBounds: padBox({ x, y }, w, h, np.angle ?? 0, np.shape === 'round'),
            padShape: np.shape && np.shape !== 'poly' ? np.shape : 'rect', padWidth: w, padHeight: h,
            ...(np.angle ? { padAngleDeg: normDeg(np.angle) } : {}),
          };
        });
        const part: Part = {
          name, side: op.side, type: 'smd', origin: { ...op.origin }, pins,
          bounds: computeBBox(pins.map(p => p.position)),
          editKey: key,
          ...(op.boardIndex !== undefined ? { boardIndex: op.boardIndex } : {}),
          meta: { ...(op.value ? { value: op.value } : {}), ...(op.package ? { package: op.package } : {}) },
        };
        const deg = Number(op.angleDeg ?? 0);
        if (!isFinite(deg)) throw new EditError('a new part needs a numeric angle');
        part.angleDeg = 0;
        // Its pins carry their own pads: no free pad under them is its.
        if (deg % 360 !== 0) { const free = pads, art = silk; pads = undefined; silk = undefined; turn(part, deg); pads = free; silk = art; }
        parts.push(part);
        owned.add(part);
        keyIndex.set(key, parts.length - 1);
        pins.forEach((p, k) => addToNet(p.net, pinRef(parts.length - 1, k)));
        break;
      }
      case 'deletePart': {
        const index = keyIndex.get(op.part);
        if (index === undefined) throw new EditError(`no part with key ${op.part}`);
        const gone = parts[index];
        gone.pins.forEach((p, k) => p.net && netIndex.get(p.net)?.delete(`${gone.editKey}#${k}`));
        const art = silkOf(gone);
        if (art.size) silk = silk!.filter(s => !art.has(s));
        // Its own copper goes with it; a pad the file says stands alone stays.
        if (pads) {
          const drop = new Set<number>();
          for (const p of gone.pins) {
            const under = padsAt(p.position.x, p.position.y, p.side), its = under.filter(i => pads![i].attached);
            for (const i of its.length ? its : under) drop.add(i);
          }
          if (drop.size) { pads = pads.filter((_, i) => !drop.has(i)); padsOwned = true; padGrid = null; }
        }
        parts = parts.filter((_, i) => i !== index);
        reindex();
        break;
      }
      default:
        throw new EditError(`unknown edit op ${(op as { op: string }).op}`);
    }
  };
  ops.forEach((op, i) => {
    if (!onError) { applyOne(op); return; }
    try { applyOne(op); } catch (e) { onError(i, e as Error); }
  });

  const out: BoardData = { ...board, parts, nets: buildNets(parts) };
  if (marks.size) out.suggestedNets = marks; else delete out.suggestedNets;
  if (geomRename.size) {
    const rn = (n: string) => geomRename.get(n) ?? n;
    if (board.traces) out.traces = board.traces.map(t => (geomRename.has(t.net) ? { ...t, net: rn(t.net) } : t));
    if (board.vias) out.vias = board.vias.map(v => (geomRename.has(v.net) ? { ...v, net: rn(v.net) } : v));
    if (pads) { pads = pads.map(p => (p.net && geomRename.has(p.net) ? { ...p, net: rn(p.net) } : p)); padsOwned = true; }
    if (board.surfaces) out.surfaces = board.surfaces.map(s => (s.net && geomRename.has(s.net) ? { ...s, net: rn(s.net) } : s));
    if (board.nails) out.nails = board.nails.map(n => (geomRename.has(n.net) ? { ...n, net: rn(n.net) } : n));
    if (board.netDescriptions) {
      const nd = new Map(board.netDescriptions);
      for (const [from, to] of geomRename) if (nd.has(from)) { nd.set(to, nd.get(from)!); nd.delete(from); }
      out.netDescriptions = nd;
    }
  }
  for (const ref of netTouched) {
    const [key, k] = ref.split('#');
    const i = keyIndex.get(key);
    const pin = i === undefined ? undefined : parts[i].pins[Number(k)];
    if (!pin) continue;
    const under = padsAt(pin.position.x, pin.position.y, pin.side);
    if (under.length) ownPads();
    for (const j of under) pads![j] = { ...pads![j], net: pin.net };
  }
  if (pads !== board.pads) out.pads = pads;
  if (silk !== board.silkscreen) out.silkscreen = silk;
  return out;
}

/** Short human description of an op, for the history list and toasts. */
export function describeOp(op: EditOp, nameOf: (key: PartKey) => string): string {
  switch (op.op) {
    case 'renamePart': return `${op.was ?? nameOf(op.part)} → ${op.to}`;
    case 'renameNet': return `net ${op.from} → ${op.to}${op.merge ? ' (merge)' : ''}${op.suggested ? ' (suggestion)' : ''}`;
    case 'markNet': return `net ${op.net} ${op.suggested ? 'is a suggestion' : 'is certain'}`;
    case 'setPartMeta': {
      const f = META_FIELDS.filter(k => op[k] !== undefined).map(k => `${k}=${op[k] ?? '∅'}`);
      return `${nameOf(op.part)}: ${f.join(', ')}`;
    }
    case 'movePart': return `move ${nameOf(op.part)} by ${Math.round(op.dx)}, ${Math.round(op.dy)} mil`;
    case 'rotatePart': return `rotate ${nameOf(op.part)} ${Math.round(op.deg * 10) / 10}°`;
    case 'setPinNet': return `${nameOf(op.part)}.${op.pin} → net ${op.net || '∅'}`;
    case 'setPinName': return `${nameOf(op.part)}.${op.pin} named ${op.name}`;
    case 'setPartSide': return op.mirror ? `flip ${nameOf(op.part)} to ${op.side}` : `${nameOf(op.part)} is on ${op.side}`;
    case 'addPart': return `add ${op.name} (${op.package ? op.package + ', ' : ''}${op.pins.length} pins)`;
    case 'deletePart': return `delete ${nameOf(op.part)}`;
  }
}

/** Typed guard for ops that arrive from outside (MCP, a saved log). */
export function isEditOp(x: unknown): x is EditOp {
  return !!x && typeof x === 'object' && typeof (x as { op?: unknown }).op === 'string';
}

