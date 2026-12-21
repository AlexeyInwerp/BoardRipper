/**
 * Are both sides of a parsed board in one frame, and is that frame the right way round?
 *
 * Two facts a board has to satisfy whatever its file format, measured on the parser's output:
 *
 *   1. Pin numbering runs counter-clockwise seen from the component's own top. Seen from the top of the board a
 *      top-side IC is therefore CCW and a bottom-side one (seen through the board) CW. `top` / `bottom` below count
 *      ICs as "right / wrong"; a board whose top is mostly wrong is drawn mirrored as a whole.
 *   2. A pin on the bottom that lies directly under a pin on the top very often shares its net (decoupling under a
 *      BGA, via-in-pad). `stacked` is same-net / pairs found for the bottom side as parsed, then for the bottom
 *      mirrored top-to-bottom (Y), left-to-right (X) and turned 180° about the board. As parsed has to win clearly.
 *
 * Written for the plain-text BDV bottom-side fault (2026-12-21): the writer stores the bottom as seen from the
 * bottom, and the parser left it that way. Works on any format the registry opens.
 *
 *   cd src/frontend && npx vite-node ../../scripts/bdv-side-frames.ts -- <board or folder> [...]
 */
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, basename } from 'path';
import { parseBoardFile } from '../src/frontend/src/parsers';
import type { BoardData, Part } from '../src/frontend/src/parsers/types';

const EXT = /\.(brd|bdv)$/i;
const files: string[] = [];
const walk = (d: string) => {
  for (const n of readdirSync(d)) {
    const q = join(d, n);
    if (statSync(q).isDirectory()) walk(q);
    else if (EXT.test(n)) files.push(q);
  }
};
for (const a of process.argv.slice(2).filter(a => a !== '--')) statSync(a).isDirectory() ? walk(a) : files.push(a);

function hullArea(pts: { x: number; y: number }[]): number {
  const p = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  if (p.length < 3) return 0;
  const cross = (o: typeof p[0], a: typeof p[0], b: typeof p[0]) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lo: typeof p = [];
  for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  const up: typeof p = [];
  for (const q of [...p].reverse()) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  const h = [...lo.slice(0, -1), ...up.slice(0, -1)];
  let a = 0;
  for (let i = 0; i < h.length; i++) { const j = (i + 1) % h.length; a += h[i].x * h[j].y - h[j].x * h[i].y; }
  return Math.abs(a) / 2;
}

/** +1 when the part's pins run counter-clockwise on screen, -1 clockwise, 0 when it is not a clean perimeter walk. */
function visualTurn(part: Part, flipY: boolean): number {
  if (part.pins.length < 8) return 0;
  if (part.pins.some(p => p.side !== part.side)) return 0;
  const pts = part.pins.map(p => p.position);
  if (new Set(pts.map(p => p.x)).size < 2 || new Set(pts.map(p => p.y)).size < 2) return 0;
  const hull = hullArea(pts);
  if (hull === 0) return 0;
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const j = (i + 1) % pts.length; a += pts[i].x * pts[j].y - pts[j].x * pts[i].y; }
  a /= 2;
  if (Math.abs(a) / hull < 0.6) return 0;
  // Data with flipY is y-up (positive area = CCW on screen); without it y is down and the sign reads the other way.
  return (a > 0 ? 1 : -1) * (flipY ? 1 : -1);
}

const GROUND = /^(GND|AGND|DGND|PGND|VSS)/i;

function stacked(board: BoardData) {
  const cell = 20, reach = 20;
  const grid = new Map<string, { x: number; y: number; net: string }[]>();
  const bottom: { x: number; y: number; net: string }[] = [];
  for (const part of board.parts) for (const pin of part.pins) {
    if (!pin.net || GROUND.test(pin.net)) continue;
    const rec = { x: pin.position.x, y: pin.position.y, net: pin.net };
    if (pin.side === 'top') {
      const k = `${Math.floor(rec.x / cell)},${Math.floor(rec.y / cell)}`;
      (grid.get(k) ?? grid.set(k, []).get(k)!).push(rec);
    } else bottom.push(rec);
  }
  const b = board.bounds;
  const sx = b.minX + b.maxX, sy = b.minY + b.maxY;
  const score = (tf: (x: number, y: number) => [number, number]) => {
    let hit = 0, same = 0;
    for (const p of bottom) {
      const [x, y] = tf(p.x, p.y);
      const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
      let best: string | null = null, bd = reach * reach + 1;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        for (const t of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          const d = (t.x - x) ** 2 + (t.y - y) ** 2;
          if (d < bd) { bd = d; best = t.net; }
        }
      }
      if (best !== null) { hit++; if (best === p.net) same++; }
    }
    return `${same}/${hit}`;
  };
  return {
    parsed: score((x, y) => [x, y]),
    Y: score((x, y) => [x, sy - y]),
    X: score((x, y) => [sx - x, y]),
    R180: score((x, y) => [sx - x, sy - y]),
  };
}

for (const f of files) {
  let board: BoardData;
  try {
    const buf = readFileSync(f);
    board = await parseBoardFile(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, f);
  } catch (e) {
    console.log(`${basename(f)}\tERROR ${(e as Error).message}`);
    continue;
  }
  let topOk = 0, topBad = 0, botOk = 0, botBad = 0;
  for (const part of board.parts) {
    const t = visualTurn(part, !!board.flipY);
    if (t === 0) continue;
    if (part.side === 'top') { if (t > 0) topOk++; else topBad++; }
    else { if (t < 0) botOk++; else botBad++; }
  }
  const s = stacked(board);
  console.log([
    basename(f).slice(0, 44).padEnd(44),
    board.format.padEnd(5),
    `flipY=${board.flipY ? 1 : 0}`,
    `top right/wrong ${topOk}/${topBad}`.padEnd(24),
    `bottom right/wrong ${botOk}/${botBad}`.padEnd(27),
    `stacked parsed ${s.parsed}  Y ${s.Y}  X ${s.X}  R180 ${s.R180}`,
  ].join('  '));
}
