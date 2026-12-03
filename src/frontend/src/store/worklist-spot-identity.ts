/**
 * Where a worklist *spot* is, in terms that survive the file.
 *
 * A spot is a point on a physical board ("the corroded via left of U7"),
 * not a part or a net. Its row stores the point as a fraction of the
 * board's bounds plus two identities: the file key the user set it on
 * (`name:size:lastModified`, the board cache's key) and a geometry hash of
 * the physical board — so the spot comes back on a re-export of the same
 * board, on the right sub-board of an XZZ pack, and in a second file of
 * the same board, never on the wrong one.
 *
 * The hash reads only geometry: outline contours (start- and
 * direction-independent), test nails, drill holes, pin pads, free pads and
 * vias, all translation-normalised and quantised to 0.001 board units.
 * Names, nets, paths and format are never read. Identical sub-boards in one
 * pack are told apart by their placement (`#<occurrence>`).
 *
 * Taken from ampereFX/BoardRipper (feature/board-markers: board-identity.ts,
 * subboard-key.ts, subboard-geometry.ts) and folded into one module; the
 * marker store and panel around it were not taken — spots are worklist rows.
 */
import type { BoardData, Pad, Pin, Point, BBox } from '../parsers/types';

export type NormalizedPoint = { x: number; y: number };

/** Same file identity used by board-cache and file-view-prefs. */
export function makeBoardFileKey(name: string, size: number, lastModified: number): string {
  return `${name}:${size}:${lastModified}`;
}

export interface BoardFileIdentitySource { fileName: string; cacheKey: string; fileId?: number }
export interface BoardFileIdentityEntry { fileName: string; fileSize: number; fileLastModified: number }

/** A tab's file key: its cache key, else the open-file triple, else the
 *  library id, else the bare name. */
export function resolveBoardFileKey(tab: BoardFileIdentitySource, entries: readonly BoardFileIdentityEntry[]): string {
  if (tab.cacheKey) return tab.cacheKey;
  const entry = entries.find(e => e.fileName === tab.fileName);
  if (entry && (entry.fileSize > 0 || entry.fileLastModified > 0)) {
    return makeBoardFileKey(entry.fileName, entry.fileSize, entry.fileLastModified);
  }
  if (tab.fileId != null) return `fileId:${tab.fileId}`;
  return `noCache:${tab.fileName}`;
}

function finiteBox(b: BBox): boolean {
  const w = b.maxX - b.minX, h = b.maxY - b.minY;
  return Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0;
}

export function boardPointToRelative(bounds: BBox, point: Point): NormalizedPoint | null {
  if (!finiteBox(bounds)) return null;
  return { x: (point.x - bounds.minX) / (bounds.maxX - bounds.minX), y: (point.y - bounds.minY) / (bounds.maxY - bounds.minY) };
}

export function relativeToBoardPoint(bounds: BBox, point: NormalizedPoint): Point | null {
  if (!finiteBox(bounds)) return null;
  return { x: bounds.minX + point.x * (bounds.maxX - bounds.minX), y: bounds.minY + point.y * (bounds.maxY - bounds.minY) };
}

// ── sub-boards of a pack ─────────────────────────────────────────────────

type PackBoard = NonNullable<BoardData['boards']>[number];

/** A physical board inside a parsed file: the pack member, or the whole
 *  file for a single-board one. */
export interface Subboard { packIndex: number | null; bounds: BBox; board: BoardData }

function pointInBounds(b: BBox, x: number, y: number): boolean {
  const pad = 0.5;
  return x >= b.minX - pad && x <= b.maxX + pad && y >= b.minY - pad && y <= b.maxY + pad;
}

function filterOutlineByBounds(outline: Point[], inSub: (x: number, y: number) => boolean): Point[] {
  const kept: Point[] = [];
  let current: Point[] = [];
  let keep = false;
  const flush = () => {
    if (keep && current.length > 0) {
      if (kept.length > 0) kept.push({ x: NaN, y: NaN });
      kept.push(...current);
    }
    current = []; keep = false;
  };
  for (const p of outline) {
    if (Number.isNaN(p.x) || Number.isNaN(p.y)) { flush(); continue; }
    if (current.length === 0) keep = inSub(p.x, p.y);
    current.push(p);
  }
  flush();
  return kept;
}

function extractSubboard(board: BoardData, entry: PackBoard, index: number): BoardData {
  const bounds = entry.bounds;
  const inSub = (x: number, y: number) => pointInBounds(bounds, x, y);
  return {
    ...board,
    bounds,
    outline: filterOutlineByBounds(board.outline, inSub),
    parts: board.parts.filter(part => (part.boardIndex ?? (inSub(part.origin.x, part.origin.y) ? index : -1)) === index),
    nails: board.nails.filter(n => inSub(n.position.x, n.position.y)),
    vias: board.vias?.filter(v => inSub(v.position.x, v.position.y)),
    pads: board.pads?.filter(p => inSub((p.bounds.minX + p.bounds.maxX) / 2, (p.bounds.minY + p.bounds.maxY) / 2)),
  };
}

export function extractSubboards(board: BoardData): Subboard[] {
  const pack = board.boards ?? [];
  if (pack.length === 0) return [{ packIndex: null, bounds: board.bounds, board }];
  return pack.map((entry, index) => ({ packIndex: index, bounds: entry.bounds, board: extractSubboard(board, entry, index) }));
}

// ── geometry hash ────────────────────────────────────────────────────────

/** One quantisation step is 0.001 board units (usually mil). */
const QUANTIZATION = 1e-3;
type Origin = { x: number; y: number };

const isFinitePoint = (p: Point) => Number.isFinite(p.x) && Number.isFinite(p.y);
function quantize(v: number): number { const r = Math.round(v / QUANTIZATION); return Object.is(r, -0) ? 0 : r; }
const pointKey = (p: Point, o: Origin) => `${quantize(p.x - o.x)},${quantize(p.y - o.y)}`;
const sizeKey = (v: number | undefined) => v === undefined || !Number.isFinite(v) ? null : quantize(Math.abs(v));
function angleKey(v: number | undefined): number | null {
  if (v === undefined || !Number.isFinite(v)) return null;
  return quantize(((v % 360) + 360) % 360);
}
const center = (b: BBox): Point => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });

function allGeometryPoints(board: BoardData): Point[] {
  const pts = board.outline.filter(isFinitePoint);
  for (const n of board.nails) pts.push(n.position);
  for (const v of board.vias ?? []) pts.push(v.position);
  for (const part of board.parts) for (const pin of part.pins) {
    pts.push(pin.position);
    if (pin.padBounds) pts.push({ x: pin.padBounds.minX, y: pin.padBounds.minY }, { x: pin.padBounds.maxX, y: pin.padBounds.maxY });
    for (const p of pin.padPolygon ?? []) pts.push(p);
  }
  for (const pad of board.pads ?? []) {
    pts.push({ x: pad.bounds.minX, y: pad.bounds.minY }, { x: pad.bounds.maxX, y: pad.bounds.maxY });
    for (const p of pad.polygon ?? []) pts.push(p);
  }
  return pts.filter(isFinitePoint);
}

/** The geometric minimum is translation-stable and order-independent; only
 *  differences to it are quantised. */
function geometryOrigin(board: BoardData): Origin {
  const pts = allGeometryPoints(board);
  if (pts.length === 0) return { x: 0, y: 0 };
  let x = Infinity, y = Infinity;
  for (const p of pts) { if (p.x < x) x = p.x; if (p.y < y) y = p.y; }
  return { x, y };
}

function splitOutline(outline: Point[]): Point[][] {
  const out: Point[][] = [];
  let cur: Point[] = [];
  for (const p of outline) {
    if (!isFinitePoint(p)) { if (cur.length) out.push(cur); cur = []; } else cur.push(p);
  }
  if (cur.length) out.push(cur);
  return out;
}

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function rotations(values: string[]): string[] {
  const out: string[] = [];
  for (let s = 0; s < values.length; s++) out.push([...values.slice(s), ...values.slice(0, s)].join(';'));
  return out;
}

/** A contour independent of start point and winding, keeping its sequence. */
function canonicalContour(contour: Point[], o: Origin): string {
  const values = contour.map(p => pointKey(p, o));
  while (values.length > 1 && values.at(-1) === values[0]) values.pop();
  if (values.length <= 1) return values.join(';');
  const cands = [...rotations(values), ...rotations([...values].reverse())];
  cands.sort(cmp);
  return cands[0];
}
const canonicalPolygon = (pts: Point[] | undefined, o: Origin) => pts && pts.length ? canonicalContour(pts, o) : null;

function pinDescriptor(pin: Pin, o: Origin): string {
  const b = pin.padBounds;
  return JSON.stringify([
    pointKey(pin.position, o), sizeKey(pin.radius * 2),
    b ? pointKey(center(b), o) : null, b ? sizeKey(b.maxX - b.minX) : null, b ? sizeKey(b.maxY - b.minY) : null,
    pin.padShape ?? null, sizeKey(pin.padWidth), sizeKey(pin.padHeight), angleKey(pin.padAngleDeg), sizeKey(pin.padCornerRadius),
    canonicalPolygon(pin.padPolygon, o),
  ]);
}
function padDescriptor(pad: Pad, o: Origin): string {
  return JSON.stringify([
    pointKey(center(pad.bounds), o), sizeKey(pad.bounds.maxX - pad.bounds.minX), sizeKey(pad.bounds.maxY - pad.bounds.minY),
    pad.shape ?? null, sizeKey(pad.width), sizeKey(pad.height), angleKey(pad.angleDeg), sizeKey(pad.cornerRadius),
    canonicalPolygon(pad.polygon, o),
  ]);
}

/** Canonical, translation-normalised geometry descriptor. */
function canonicalDescriptor(board: BoardData): string {
  const o = geometryOrigin(board);
  const outline = splitOutline(board.outline).map(c => canonicalContour(c, o)).sort(cmp);
  const nails = board.nails.map(n => pointKey(n.position, o)).sort(cmp);
  const holes = [
    ...board.parts.flatMap(part => part.pins.filter(p => p.drill !== undefined && p.drill > 0).map(p => JSON.stringify([pointKey(p.position, o), sizeKey(p.drill)]))),
    ...(board.pads ?? []).filter(p => p.drill !== undefined && p.drill > 0).map(p => JSON.stringify([pointKey(center(p.bounds), o), sizeKey(p.drill)])),
  ].sort(cmp);
  const pins = board.parts.flatMap(part => part.pins.map(p => pinDescriptor(p, o))).sort(cmp);
  const pads = (board.pads ?? []).map(p => padDescriptor(p, o)).sort(cmp);
  const vias = (board.vias ?? []).map(v => JSON.stringify([pointKey(v.position, o), sizeKey(v.diameter)])).sort(cmp);
  return JSON.stringify({ outline, nails, holes, pins, pads, vias });
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

interface PackEntry { index: number; digest: string; placement: [number, number, number, number] }

function packOrigin(boards: BoardData[]): Origin {
  const bs = boards.map(b => b.bounds).filter(b => Number.isFinite(b.minX) && Number.isFinite(b.minY));
  if (bs.length === 0) return { x: 0, y: 0 };
  return { x: Math.min(...bs.map(b => b.minX)), y: Math.min(...bs.map(b => b.minY)) };
}
function boardPlacement(board: BoardData, o: Origin): [number, number, number, number] {
  const { minX, minY, maxX, maxY } = board.bounds;
  if (![minX, minY, maxX, maxY].every(Number.isFinite)) return [Infinity, Infinity, Infinity, Infinity];
  return [quantize(minX - o.x), quantize(minY - o.y), quantize(maxX - minX), quantize(maxY - minY)];
}
function comparePlacements(a: PackEntry, b: PackEntry): number {
  for (let i = 0; i < a.placement.length; i++) {
    if (a.placement[i] !== b.placement[i]) return a.placement[i] < b.placement[i] ? -1 : 1;
  }
  return a.index - b.index; // exactly coincident duplicates: deterministic tie-break only
}

/** The stable key of each physical board in `boards` (the sub-boards of one
 *  file): `<sha256 of the geometry>#<occurrence>`, where identical boards are
 *  numbered by their placement in the pack. */
export async function computeSubboardKeys(boards: BoardData[]): Promise<string[]> {
  const digests = await Promise.all(boards.map(b => sha256Hex(canonicalDescriptor(b))));
  const o = packOrigin(boards);
  const entries: PackEntry[] = boards.map((b, index) => ({ index, digest: digests[index], placement: boardPlacement(b, o) }));
  entries.sort((a, b) => cmp(a.digest, b.digest) || comparePlacements(a, b));
  const seen = new Map<string, number>();
  const keys = new Array<string>(boards.length);
  for (const e of entries) {
    const n = seen.get(e.digest) ?? 0;
    seen.set(e.digest, n + 1);
    keys[e.index] = `${e.digest}#${n}`;
  }
  return keys;
}

const keyCache = new WeakMap<BoardData, Promise<string[]>>();
const keyReady = new WeakMap<BoardData, string[]>();

/** The sub-board keys of a parsed file, computed once per BoardData. */
export function subboardKeysFor(board: BoardData): Promise<string[]> {
  let p = keyCache.get(board);
  if (!p) {
    p = computeSubboardKeys(extractSubboards(board).map(s => s.board));
    keyCache.set(board, p);
    void p.then(keys => keyReady.set(board, keys), () => {});
  }
  return p;
}

/** The keys when they are already computed, else null (the caller shows the
 *  rows unresolved until `subboardKeysFor` settles and notifies). */
export function subboardKeysNow(board: BoardData): string[] | null {
  return keyReady.get(board) ?? null;
}

/** Which sub-board of `board` contains `point` (its index into
 *  `extractSubboards(board)`), 0 for a single-board file. */
export function subboardIndexAt(board: BoardData, point: Point): number {
  const pack = board.boards ?? [];
  if (pack.length === 0) return 0;
  const i = pack.findIndex(b => pointInBounds(b.bounds, point.x, point.y));
  return i < 0 ? 0 : i;
}
