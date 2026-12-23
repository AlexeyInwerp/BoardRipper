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
import type { BoardData, Part, Pin, Pad, Point, BBox, PadShape } from '../parsers/types';
import { buildNets, computeBBox } from '../parsers/types';

export type PartKey = string;

export interface NewPin {
  number: string;
  name?: string;
  /** Offset from the part origin, raw frame, mils. */
  dx: number;
  dy: number;
  net?: string;
  /** Pad size, mils. Default 20 × 20. */
  w?: number;
  h?: number;
  shape?: PadShape;
}

export type EditOp =
  | { op: 'renamePart'; part: PartKey; to: string; /** name before, for the log */ was?: string }
  | { op: 'renameNet'; from: string; to: string; merge?: boolean }
  | { op: 'setPartMeta'; part: PartKey; value?: string | null; package?: string | null; description?: string | null; note?: string | null; partType?: string | null; serial?: string | null }
  | { op: 'movePart'; part: PartKey; dx: number; dy: number }
  | { op: 'rotatePart'; part: PartKey; deg: number }
  | { op: 'setPinNet'; part: PartKey; pin: string; net: string }
  | { op: 'setPinName'; part: PartKey; pin: string; name: string }
  | { op: 'addPart'; id: string; name: string; side: 'top' | 'bottom'; origin: Point; pins: NewPin[]; boardIndex?: number; value?: string; package?: string }
  | { op: 'deletePart'; part: PartKey }
  | { op: 'setPartSide'; part: PartKey; side: 'top' | 'bottom' };

/** An op as stored: when and by whom. */
export type LoggedOp = EditOp & { at: number; by?: 'user' | 'mcp' };

export class EditError extends Error {}

/** Give every part of a freshly parsed board its `o:<index>` key. Idempotent;
 *  mutates the parts in place (the key is identity, not content). */
export function ensureEditKeys(board: BoardData): void {
  for (let i = 0; i < board.parts.length; i++) {
    if (!board.parts[i].editKey) board.parts[i].editKey = `o:${i}`;
  }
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

const NET_NAME_RE = /^[^\s()"]{1,120}$/;
const PART_NAME_RE = /^[^\s()"]{1,60}$/;

function checkName(kind: 'net' | 'part', s: string): string {
  const v = String(s ?? '').trim();
  if (!v) throw new EditError(`${kind} name is empty`);
  if (!(kind === 'net' ? NET_NAME_RE : PART_NAME_RE).test(v)) {
    throw new EditError(`${kind} name "${v}" may not contain spaces, quotes or parentheses`);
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

function rotBox(b: BBox, c: Point, cos: number, sin: number): BBox {
  const pts = [
    rotPt({ x: b.minX, y: b.minY }, c, cos, sin), rotPt({ x: b.maxX, y: b.minY }, c, cos, sin),
    rotPt({ x: b.minX, y: b.maxY }, c, cos, sin), rotPt({ x: b.maxX, y: b.maxY }, c, cos, sin),
  ];
  return computeBBox(pts);
}

/** Key of a pin position for matching free pads to the pin they belong to. */
const posKey = (x: number, y: number) => `${Math.round(x * 2)},${Math.round(y * 2)}`;

/**
 * Apply ops to a board. Throws `EditError` on the first op that cannot apply
 * (unknown part, a rename onto an existing name, …) — the caller validates a
 * batch this way before logging any of it.
 */
export function applyEdits(board: BoardData, ops: readonly EditOp[]): BoardData {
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

  /** Composed rename map for the geometry that is not pins. */
  const geomRename = new Map<string, string>();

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
    return (padGrid.get(posKey(x, y)) ?? []).filter(i => pads![i].side === side || pads![i].side === 'both');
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

  for (const op of ops) {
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
        break;
      }
      case 'setPartMeta': {
        const { part } = own(op.part);
        const meta = { ...(part.meta ?? {}) };
        for (const f of ['value', 'package', 'description', 'note', 'partType', 'serial'] as const) {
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
        for (const pin of part.pins) {
          const hits = padsAt(pin.position.x, pin.position.y, pin.side);
          if (hits.length) {
            ownPads();
            for (const i of hits) {
              const pd = pads![i];
              pads![i] = { ...pd, bounds: shiftBox(pd.bounds, dx, dy), ...(pd.polygon ? { polygon: pd.polygon.map(q => ({ x: q.x + dx, y: q.y + dy })) } : {}) };
            }
            padGrid = null;
          }
          pin.position = { x: pin.position.x + dx, y: pin.position.y + dy };
          if (pin.padBounds) pin.padBounds = shiftBox(pin.padBounds, dx, dy);
          if (pin.padPolygon) pin.padPolygon = pin.padPolygon.map(q => ({ x: q.x + dx, y: q.y + dy }));
        }
        part.origin = { x: part.origin.x + dx, y: part.origin.y + dy };
        part.bounds = shiftBox(part.bounds, dx, dy);
        break;
      }
      case 'rotatePart': {
        const deg = Number(op.deg);
        if (!isFinite(deg)) throw new EditError('rotate needs numeric deg');
        if (deg % 360 === 0) break;
        const { part } = own(op.part);
        const rad = deg * Math.PI / 180, cos = Math.cos(rad), sin = Math.sin(rad);
        const c = part.origin;
        for (const pin of part.pins) {
          const hits = padsAt(pin.position.x, pin.position.y, pin.side);
          const np = rotPt(pin.position, c, cos, sin);
          if (hits.length) {
            ownPads();
            for (const i of hits) {
              const pd = pads![i];
              const cx = (pd.bounds.minX + pd.bounds.maxX) / 2, cy = (pd.bounds.minY + pd.bounds.maxY) / 2;
              pads![i] = { ...pd, bounds: shiftBox(rotBox(pd.bounds, { x: cx, y: cy }, cos, sin), np.x - cx, np.y - cy), angleDeg: ((pd.angleDeg ?? 0) + deg + 360) % 360, ...(pd.polygon ? { polygon: pd.polygon.map(q => rotPt(q, c, cos, sin)) } : {}) };
            }
            padGrid = null;
          }
          if (pin.padBounds) {
            const pb = rotBox(pin.padBounds, pin.position, cos, sin);
            pin.padBounds = shiftBox(pb, np.x - pin.position.x, np.y - pin.position.y);
          }
          if (pin.padPolygon) pin.padPolygon = pin.padPolygon.map(q => rotPt(q, c, cos, sin));
          pin.padAngleDeg = (((pin.padAngleDeg ?? 0) + deg) % 360 + 360) % 360;
          pin.position = np;
        }
        part.angleDeg = (((part.angleDeg ?? 0) + deg) % 360 + 360) % 360;
        part.bounds = part.pins.length ? computeBBox(part.pins.map(p => p.position)) : rotBox(part.bounds, c, cos, sin);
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
        addToNet(net, ref);
        break;
      }
      case 'setPinName': {
        const { part } = own(op.part);
        const k = findPinIndex(part, op.pin);
        if (k < 0) throw new EditError(`${part.name} has no pin ${op.pin}`);
        part.pins[k].name = String(op.name ?? '');
        break;
      }
      case 'setPartSide': {
        const { part } = own(op.part);
        if (part.side === op.side) break;
        part.side = op.side;
        for (const pin of part.pins) pin.side = op.side;
        break;
      }
      case 'addPart': {
        const name = checkName('part', op.name);
        const key = `n:${op.id}`;
        if (keyIndex.has(key)) throw new EditError(`part ${key} already added`);
        if (parts.some(p => p.name === name)) throw new EditError(`a part named ${name} already exists`);
        if (!Array.isArray(op.pins) || op.pins.length === 0 || op.pins.length > 4000) throw new EditError('a new part needs 1–4000 pins');
        const seen = new Set<string>();
        const pins: Pin[] = op.pins.map((np, i) => {
          const number = String(np.number ?? i + 1);
          if (seen.has(number)) throw new EditError(`pin number ${number} twice`);
          seen.add(number);
          const w = np.w ?? 20, h = np.h ?? 20;
          const x = op.origin.x + np.dx, y = op.origin.y + np.dy;
          const net = np.net ? checkName('net', np.net) : '';
          return {
            name: np.name ?? '', number, position: { x, y }, radius: Math.min(w, h) / 2,
            side: op.side, net,
            padBounds: { minX: x - w / 2, maxX: x + w / 2, minY: y - h / 2, maxY: y + h / 2 },
            padShape: np.shape ?? 'rect', padWidth: w, padHeight: h,
          };
        });
        const part: Part = {
          name, side: op.side, type: 'smd', origin: { ...op.origin }, pins,
          bounds: computeBBox(pins.map(p => p.position)),
          editKey: key,
          ...(op.boardIndex !== undefined ? { boardIndex: op.boardIndex } : {}),
          meta: { ...(op.value ? { value: op.value } : {}), ...(op.package ? { package: op.package } : {}) },
        };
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
        parts = parts.filter((_, i) => i !== index);
        reindex();
        break;
      }
      default:
        throw new EditError(`unknown edit op ${(op as { op: string }).op}`);
    }
  }

  const out: BoardData = { ...board, parts, nets: buildNets(parts) };
  if (pads !== board.pads) out.pads = pads;
  if (geomRename.size) {
    const rn = (n: string) => geomRename.get(n) ?? n;
    if (board.traces) out.traces = board.traces.map(t => (geomRename.has(t.net) ? { ...t, net: rn(t.net) } : t));
    if (board.vias) out.vias = board.vias.map(v => (geomRename.has(v.net) ? { ...v, net: rn(v.net) } : v));
    if (out.pads) out.pads = out.pads.map(p => (p.net && geomRename.has(p.net) ? { ...p, net: rn(p.net) } : p));
    if (board.surfaces) out.surfaces = board.surfaces.map(s => (s.net && geomRename.has(s.net) ? { ...s, net: rn(s.net) } : s));
    if (board.nails) out.nails = board.nails.map(n => (geomRename.has(n.net) ? { ...n, net: rn(n.net) } : n));
    if (board.netDescriptions) {
      const nd = new Map(board.netDescriptions);
      for (const [from, to] of geomRename) if (nd.has(from)) { nd.set(to, nd.get(from)!); nd.delete(from); }
      out.netDescriptions = nd;
    }
  }
  // Revisions hold their own parts arrays; edits apply to the shown one only.
  if (out.revisions) delete out.revisions;
  return out;
}

/** Pins for a new part from a simple layout, offsets from its centre. */
export function layoutPins(kind: 'row' | 'dual' | 'quad' | 'grid', count: number, pitch: number, padW = 20, padH = 20): NewPin[] {
  const n = Math.max(1, Math.min(4000, Math.floor(count)));
  const pins: NewPin[] = [];
  if (kind === 'row' || n < 4) {
    for (let i = 0; i < n; i++) pins.push({ number: String(i + 1), dx: (i - (n - 1) / 2) * pitch, dy: 0, w: padW, h: padH });
    return pins;
  }
  if (kind === 'dual') {
    const per = Math.ceil(n / 2);
    const span = Math.max(pitch * 3, per * pitch * 0.6);
    for (let i = 0; i < n; i++) {
      const left = i < per;
      const j = left ? i : i - per;
      // Counter-clockwise: down the left side, up the right.
      const y = left ? (j - (per - 1) / 2) * pitch : ((per - 1) / 2 - j) * pitch;
      pins.push({ number: String(i + 1), dx: left ? -span / 2 : span / 2, dy: y, w: padH, h: padW });
    }
    return pins;
  }
  if (kind === 'quad') {
    const per = Math.ceil(n / 4);
    const half = ((per - 1) / 2) * pitch + pitch * 1.5;
    for (let i = 0; i < n; i++) {
      const s = Math.floor(i / per), j = i % per, o = (j - (per - 1) / 2) * pitch;
      const [dx, dy] = s === 0 ? [-half, o] : s === 1 ? [o, half] : s === 2 ? [half, -o] : [-o, -half];
      pins.push({ number: String(i + 1), dx, dy, w: padW, h: padH });
    }
    return pins;
  }
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const letters = 'ABCDEFGHJKLMNPRTUVWY';
  for (let i = 0; i < n; i++) {
    const r = Math.floor(i / cols), c = i % cols;
    const row = r < letters.length ? letters[r] : letters[Math.floor(r / letters.length) - 1] + letters[r % letters.length];
    pins.push({ number: `${row}${c + 1}`, dx: (c - (cols - 1) / 2) * pitch, dy: (r - (rows - 1) / 2) * pitch, w: padW, h: padW, shape: 'round' });
  }
  return pins;
}

/** Short human description of an op, for the history list and toasts. */
export function describeOp(op: EditOp, nameOf: (key: PartKey) => string): string {
  switch (op.op) {
    case 'renamePart': return `${op.was ?? nameOf(op.part)} → ${op.to}`;
    case 'renameNet': return `net ${op.from} → ${op.to}${op.merge ? ' (merge)' : ''}`;
    case 'setPartMeta': {
      const f = (['value', 'package', 'description', 'note', 'partType', 'serial'] as const).filter(k => op[k] !== undefined).map(k => `${k}=${op[k] ?? '∅'}`);
      return `${nameOf(op.part)}: ${f.join(', ')}`;
    }
    case 'movePart': return `move ${nameOf(op.part)} by ${Math.round(op.dx)}, ${Math.round(op.dy)} mil`;
    case 'rotatePart': return `rotate ${nameOf(op.part)} ${op.deg}°`;
    case 'setPinNet': return `${nameOf(op.part)}.${op.pin} → net ${op.net || '∅'}`;
    case 'setPinName': return `${nameOf(op.part)}.${op.pin} named ${op.name}`;
    case 'setPartSide': return `${nameOf(op.part)} to ${op.side}`;
    case 'addPart': return `add ${op.name} (${op.pins.length} pins)`;
    case 'deletePart': return `delete ${nameOf(op.part)}`;
  }
}

/** Typed guard for ops that arrive from outside (MCP, a saved log). */
export function isEditOp(x: unknown): x is EditOp {
  return !!x && typeof x === 'object' && typeof (x as { op?: unknown }).op === 'string';
}

export type { Pad };
