import { test, expect } from '@playwright/test';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import type { BoardData, Part } from '../src/parsers/types';

/**
 * Plain-text BDV on real boards. The rules themselves are unit-tested on a
 * synthetic board (`src/parsers/bdv-sides.test.ts`); this file holds the
 * measurements that found them, on files that are not redistributed —
 * `samples/incoming/bdv/`, copied from the reference share. Each test skips
 * when its file is absent.
 *
 * What is measured, on the parser's output:
 *   • stacked nets — of the bottom pins that have a top pin within 20 mils,
 *     the share that carries the same net (ground left out). A bottom side
 *     that is not under the top scores a few per cent; the right one 25–55 %.
 *   • winding — pin numbering runs counter-clockwise seen from a component's
 *     own top, so on screen a top IC is counter-clockwise and a bottom IC,
 *     seen through the board, clockwise. A mirrored board reads the other way.
 *
 * `scripts/bdv-side-frames.ts` prints the same for any file or folder.
 */

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DIR = path.resolve(__dirname, '../../../samples/incoming/bdv');
const has = (name: string) => fs.existsSync(path.join(DIR, name));

async function parseFile(name: string): Promise<BoardData> {
  const { parseBDV } = await import('../src/parsers/bdv-parser');
  const buf = fs.readFileSync(path.join(DIR, name));
  return parseBDV(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
}

const GROUND = /^(GND|AGND|DGND|PGND|VSS)/i;

/** Same-net share of bottom pins lying under a top pin. */
function stackedNets(board: BoardData): { same: number; pairs: number; share: number } {
  const cell = 20;
  const grid = new Map<string, { x: number; y: number; net: string }[]>();
  const bottom: { x: number; y: number; net: string }[] = [];
  for (const part of board.parts) for (const pin of part.pins) {
    if (!pin.net || GROUND.test(pin.net)) continue;
    const rec = { x: pin.position.x, y: pin.position.y, net: pin.net };
    if (pin.side === 'top') {
      const k = `${Math.floor(rec.x / cell)},${Math.floor(rec.y / cell)}`;
      const list = grid.get(k);
      if (list) list.push(rec); else grid.set(k, [rec]);
    } else bottom.push(rec);
  }
  let pairs = 0, same = 0;
  for (const p of bottom) {
    const cx = Math.floor(p.x / cell), cy = Math.floor(p.y / cell);
    let best: string | null = null, bd = cell * cell + 1;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const t of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
        const d = (t.x - p.x) ** 2 + (t.y - p.y) ** 2;
        if (d < bd) { bd = d; best = t.net; }
      }
    }
    if (best !== null) { pairs++; if (best === p.net) same++; }
  }
  return { same, pairs, share: pairs ? same / pairs : 0 };
}

/** +1 counter-clockwise on screen, -1 clockwise, 0 when the pins are not a clean walk round the part. */
function turnOnScreen(part: Part, flipY: boolean): number {
  if (part.pins.length < 8 || part.pins.some(p => p.side !== part.side)) return 0;
  const pts = part.pins.map(p => p.position);
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const box = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
  if (box === 0) return 0;
  let a = 0;
  for (let i = 0; i < pts.length; i++) { const j = (i + 1) % pts.length; a += pts[i].x * pts[j].y - pts[j].x * pts[i].y; }
  a /= 2;
  if (Math.abs(a) / box < 0.5) return 0;
  return (a > 0 ? 1 : -1) * (flipY ? 1 : -1);
}

function windings(board: BoardData) {
  let topRight = 0, topWrong = 0, bottomRight = 0, bottomWrong = 0;
  for (const part of board.parts) {
    const t = turnOnScreen(part, !!board.flipY);
    if (t === 0) continue;
    if (part.side === 'top') { if (t > 0) topRight++; else topWrong++; }
    else { if (t < 0) bottomRight++; else bottomWrong++; }
  }
  return { topRight, topWrong, bottomRight, bottomWrong };
}

test.describe('BDV plain-text parser — numbered writer, real boards', () => {
  test('213015-1 (ThinkPad X1 Extreme Gen 4): the bottom side lies under the top', async () => {
    test.skip(!has('213015-1.brd'), 'sample not present');
    const board = await parseFile('213015-1.brd');
    expect(board.format).toBe('BDV');

    // 503 of 926 with the bottom put back; 12 of 369 as the file stores it.
    const s = stackedNets(board);
    expect(s.pairs).toBeGreaterThan(500);
    expect(s.share).toBeGreaterThan(0.4);

    const w = windings(board);
    expect(w.topRight).toBeGreaterThan(10 * Math.max(1, w.topWrong));
    expect(w.bottomRight).toBeGreaterThan(10 * Math.max(1, w.bottomWrong));

    // Every through-hole pin is inside its own part — 94 of them belong to top
    // parts and sat a board-height away before they were un-mirrored.
    let outside = 0, thru = 0;
    for (const part of board.parts) {
      if (part.type !== 'throughhole') continue;
      for (const pin of part.pins) {
        thru++;
        const b = part.bounds;
        if (pin.position.x < b.minX - 1 || pin.position.x > b.maxX + 1 || pin.position.y < b.minY - 1 || pin.position.y > b.maxY + 1) outside++;
      }
    }
    expect(thru).toBeGreaterThan(100);
    expect(outside).toBe(0);
  });

  test('LA-L978P: opens the same way round as before, through-hole pin on the BRDOUT axis', async () => {
    test.skip(!has('LA-L978P_r1A.brd'), 'sample not present');
    const board = await parseFile('LA-L978P_r1A.brd');
    // Half a turn of the file's screen coordinates: x negated, y by flipY.
    expect(board.flipY).toBe(true);
    const uc1 = board.parts.find(p => p.name === 'UC1');
    expect(uc1).toBeTruthy();
    expect(uc1!.origin.x).toBeLessThan(0);

    // Mounting hole H2: part at Y=166 (top) with a side-0 pin stored at
    // Y=7166. About the BRDOUT height 7333 that is 167 — the part's centre.
    const h2 = board.parts.find(p => p.name === 'H2');
    expect(h2).toBeTruthy();
    expect(h2!.pins.length).toBe(1);
    expect(h2!.pins[0].side).toBe('bottom');
    expect(Math.abs(h2!.pins[0].position.y - 167)).toBeLessThan(2);

    expect(stackedNets(board).share).toBeGreaterThan(0.25);
    const w = windings(board);
    expect(w.bottomRight).toBeGreaterThan(5 * Math.max(1, w.bottomWrong));
  });

  test('820-2301: an outline written the other way round does not mirror the board', async () => {
    test.skip(!has('820-2301_cw-outline.brd'), 'sample not present');
    const board = await parseFile('820-2301_cw-outline.brd');
    // Its outline winds clockwise where most wind counter-clockwise; the old
    // Y-direction guess read that as another frame and every top IC came out
    // clockwise (0 right, 38 wrong).
    const w = windings(board);
    expect(w.topRight).toBeGreaterThan(30);
    expect(w.topWrong).toBe(0);
    expect(w.bottomWrong).toBe(0);
    expect(stackedNets(board).share).toBeGreaterThan(0.3);
  });

  test('820-2299 audio board: a six-digit first line is the same writer', async () => {
    test.skip(!has('820-2299_6digit.brd'), 'sample not present');
    const board = await parseFile('820-2299_6digit.brd');
    const w = windings(board);
    expect(w.topRight).toBeGreaterThanOrEqual(6);
    expect(w.topWrong).toBe(0);
    const s = stackedNets(board);
    expect(s.same).toBeGreaterThanOrEqual(10);
  });

  test('DAG3BEMBCD0: no board height in the header — outline made up, bottom placed from its vias', async () => {
    test.skip(!has('DAG3BEMBCD0_no-brdout.brd'), 'sample not present');
    const board = await parseFile('DAG3BEMBCD0_no-brdout.brd');
    expect(board.parserNotes?.some(n => /synthetic/i.test(n))).toBe(true);
    // The file's `BRDOUT: 5 0 0` is five coincident (0,0) vertices.
    const xs = board.outline.map(p => p.x);
    const ys = board.outline.map(p => p.y);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(1000);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(1000);
    // 226 of 882 by the via axis (11446); the highest part edge (11442) is
    // 4 mils short and loses a third of those.
    const s = stackedNets(board);
    expect(s.same).toBeGreaterThan(200);
    const w = windings(board);
    expect(w.topWrong).toBe(0);
    expect(w.bottomWrong).toBe(0);
  });
});

test.describe('BDV plain-text parser — other writers, read as stored', () => {
  test('WISTRON 16924-2 (text first line): coordinates untouched, primary side from the pin majority', async () => {
    test.skip(!has('16924-2_text-creator.brd'), 'sample not present');
    const board = await parseFile('16924-2_text-creator.brd');
    expect(board.format).toBe('BDV');
    // CPU1 as the file has it: 3464 1891 4355 3491, side 2.
    const cpu1 = board.parts.find(p => p.name === 'CPU1');
    expect(cpu1?.side).toBe('bottom');
    expect(cpu1!.bounds.minX).toBeGreaterThanOrEqual(3400);
    expect(cpu1!.bounds.minY).toBeGreaterThanOrEqual(1800);
    expect(cpu1!.bounds.maxY).toBeLessThanOrEqual(3600);
    // The file labels the CPU side 'bottom'; the renderer opens on it.
    expect(board.primarySide).toBe('bottom');
  });

  test('ASUS X540 (no first line, all-zero part boxes): origin and box derived from pins', async () => {
    test.skip(!has('X540UV_asus-no-header.brd'), 'sample not present');
    // This writer stores `0 0 0 0` for every part's x1 y1 x2 y2, so the file
    // carries no per-part geometry. Without the fallback every part's label
    // collapses to (0,0) and its outline stretches from its pins to the origin.
    const board = await parseFile('X540UV_asus-no-header.brd');
    expect(board.format).toBe('BDV');

    // U4201 is a 6-pin part whose pins sit near (-490, 6960) — far from origin.
    const u = board.parts.find(p => p.name === 'U4201');
    expect(u).toBeTruthy();
    const pinCx = u!.pins.reduce((a, p) => a + p.position.x, 0) / u!.pins.length;
    const pinCy = u!.pins.reduce((a, p) => a + p.position.y, 0) / u!.pins.length;
    expect(Math.abs(u!.origin.x - pinCx)).toBeLessThan(200);
    expect(Math.abs(u!.origin.y - pinCy)).toBeLessThan(200);
    expect(u!.bounds.minY).toBeGreaterThan(6000);
    expect(u!.bounds.minX).toBeLessThan(0); // pins are in negative-X space here

    const stretched = board.parts.filter(p =>
      p.pins.length > 0 &&
      p.bounds.minX <= 0 && p.bounds.maxX >= 0 &&
      p.bounds.minY <= 0 && p.bounds.maxY >= 0 &&
      // a genuinely origin-spanning part would have pins on both sides of 0
      !p.pins.some(pin => pin.position.y < 200),
    );
    expect(stretched.length).toBe(0);

    // The bottom side of this writer is stored through the board already.
    expect(stackedNets(board).same).toBeGreaterThan(100);
  });
});
