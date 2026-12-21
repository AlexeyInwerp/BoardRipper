/**
 * Plain-text BDV: both sides in one frame.
 *
 * The writer that puts a number on the first line draws each side as seen from
 * that side — the bottom is the board turned over top-to-bottom, so everything
 * on the bottom is stored at `H − y`. The fixture below is written the way
 * that writer writes it, from a board whose real geometry is known: a
 * capacitor sits on the bottom exactly under two pins of a top IC, and a
 * bottom nail under a third. If the parser leaves the bottom as stored, none
 * of them line up.
 *
 * Reported on 213015-1.brd (ThinkPad X1 Extreme Gen 4), 2026-12-21: the back of
 * the board was upside down against the front. Measured on 510 distinct files:
 * `scripts/bdv-side-frames.ts`.
 */
import { describe, it, expect } from 'vitest';
import { parseBDV, isOwnSideViewWriter, stackedPinAxis } from './bdv-parser';
import type { Part } from './types';

const H = 600;
const W = 1000;

/** Real positions, seen from the top, y down. `bottom` rows are written at H − y. */
function fixture(firstLine: string | null, brdout = `BRDOUT: 5 ${W} ${H}\n0 0\n${W} 0\n${W} ${H}\n0 ${H}\n0 0`): ArrayBuffer {
  const nets = ['GND', 'NET_A', 'NET_B', 'NET_C', 'NET_D', 'V1', 'V2', 'V3', 'V4', 'V5', 'V6'];
  const net = (n: string) => nets.indexOf(n) + 1;
  const b = (y: number) => H - y; // how this writer stores a bottom y

  interface P { name: string; box: [number, number, number, number]; side: 1 | 2; pins: [number, number, string, 0 | 1 | 2][] }
  const parts: P[] = [
    // Top SOIC-8: 1–4 down the left edge, 5–8 up the right — counter-clockwise on a y-down screen.
    { name: 'U1', box: [200, 100, 300, 250], side: 1, pins: [
      [200, 100, 'NET_A', 1], [200, 150, 'NET_B', 1], [200, 200, 'NET_C', 1], [200, 250, 'GND', 1],
      [300, 250, 'NET_D', 1], [300, 200, 'GND', 1], [300, 150, 'GND', 1], [300, 100, 'GND', 1],
    ] },
    // Bottom capacitor exactly under U1 pins 1 and 2.
    { name: 'C1', box: [190, b(90), 210, b(160)], side: 2, pins: [
      [200, b(100), 'NET_A', 2], [200, b(150), 'NET_B', 2],
    ] },
    // Bottom SOIC-8, numbered counter-clockwise in its own (bottom) view.
    { name: 'U2', box: [600, 100, 700, 250], side: 2, pins: [
      [600, 100, 'NET_C', 2], [600, 150, 'GND', 2], [600, 200, 'GND', 2], [600, 250, 'GND', 2],
      [700, 250, 'GND', 2], [700, 200, 'GND', 2], [700, 150, 'GND', 2], [700, 100, 'NET_D', 2],
    ] },
    // Through-hole connector mounted on top: real pins at y = 450.
    { name: 'J1', box: [800, 400, 900, 500], side: 1, pins: [
      [820, b(450), 'NET_A', 0], [880, b(450), 'GND', 0],
    ] },
    // Through-hole connector mounted on the bottom: real box y 400–500, real pins at y = 450.
    { name: 'J2', box: [400, b(400), 500, b(500)], side: 2, pins: [
      [420, b(450), 'NET_B', 0], [480, b(450), 'GND', 0],
    ] },
  ];
  // Six vias: a test point on each side at the same real place (real y = 320).
  for (let i = 1; i <= 6; i++) {
    const x = 50 + i * 40;
    parts.push({ name: `TT${i}`, box: [x, 320, x, 320], side: 1, pins: [[x, 320, `V${i}`, 1]] });
    parts.push({ name: `TB${i}`, box: [x, b(320), x, b(320)], side: 2, pins: [[x, b(320), `V${i}`, 2]] });
  }

  const lines: string[] = [];
  if (firstLine !== null) lines.push(firstLine);
  lines.push(brdout, '');
  lines.push(`NETS: ${nets.length}`, ...nets.map((n, i) => `${i + 1} ${n}`), '');
  let pinStart = 0;
  lines.push(`PARTS: ${parts.length}`);
  for (const p of parts) { lines.push(`${p.name} ${p.box.join(' ')} ${pinStart} ${p.side}`); pinStart += p.pins.length; }
  lines.push('', `PINS: ${pinStart}`);
  for (const p of parts) for (const [x, y, n, s] of p.pins) lines.push(`${x} ${y} ${net(n)} ${s}`);
  // A top nail on U1 pin 1 and a bottom nail under U1 pin 3.
  lines.push('', 'NAILS: 2', `1 200 100 ${net('NET_A')} 1`, `2 200 ${b(200)} ${net('NET_C')} 2`, '');
  return new TextEncoder().encode(lines.join('\r\n')).buffer as ArrayBuffer;
}

const part = (parts: Part[], name: string) => parts.find(p => p.name === name)!;

/** Twice the signed area of the pin walk in data coordinates. */
function turn(p: Part): number {
  let a = 0;
  for (let i = 0; i < p.pins.length; i++) {
    const q = p.pins[i].position, r = p.pins[(i + 1) % p.pins.length].position;
    a += q.x * r.y - r.x * q.y;
  }
  return a;
}

describe('BDV — which writer', () => {
  it('is the own-side-view writer when the first line is a number', () => {
    expect(isOwnSideViewWriter('1677864')).toBe(true); // 213015-1.brd
    expect(isOwnSideViewWriter('443140')).toBe(true);  // six digits: a small board, same writer
    expect(isOwnSideViewWriter('0')).toBe(false);      // NM-F311: bottom stored through the board
    expect(isOwnSideViewWriter('')).toBe(false);       // ASUS: no first line at all
    expect(isOwnSideViewWriter('3BATE/GREAT_GUO/RAIN_HE')).toBe(false);
  });
});

describe('BDV numbered writer — the bottom side is put back under the top', () => {
  const board = parseBDV(fixture('1677864'));

  it('puts a bottom pin exactly under the top pin it is under on the board', () => {
    const u1 = part(board.parts, 'U1'), c1 = part(board.parts, 'C1');
    expect(c1.side).toBe('bottom');
    expect(c1.pins[0].position).toEqual(u1.pins[0].position);
    expect(c1.pins[1].position).toEqual(u1.pins[1].position);
    expect(c1.pins[0].net).toBe('NET_A');
  });

  it('moves a bottom part box with its pins', () => {
    const c1 = part(board.parts, 'C1');
    for (const pin of c1.pins) {
      expect(pin.position.y).toBeGreaterThanOrEqual(c1.bounds.minY);
      expect(pin.position.y).toBeLessThanOrEqual(c1.bounds.maxY);
    }
    expect(c1.bounds.minY).toBe(90);
    expect(c1.bounds.maxY).toBe(160);
    const u2 = part(board.parts, 'U2');
    expect(u2.bounds.minY).toBe(H - 250);
    expect(u2.bounds.maxY).toBe(H - 100);
  });

  it('keeps through-hole pins inside their part on either side', () => {
    for (const name of ['J1', 'J2']) {
      const j = part(board.parts, name);
      expect(j.type).toBe('throughhole');
      for (const pin of j.pins) {
        expect(pin.position.y).toBe(450);
        expect(pin.position.x).toBeGreaterThanOrEqual(j.bounds.minX);
        expect(pin.position.x).toBeLessThanOrEqual(j.bounds.maxX);
      }
      expect(j.bounds.minY).toBe(400);
      expect(j.bounds.maxY).toBe(500);
    }
    // A through-hole pin is soldered on the side its part is not on.
    expect(part(board.parts, 'J1').pins[0].side).toBe('bottom');
    expect(part(board.parts, 'J2').pins[0].side).toBe('top');
  });

  it('puts a bottom nail back under the top', () => {
    const u1 = part(board.parts, 'U1');
    const top = board.nails.find(n => n.side === 'top')!;
    const bottom = board.nails.find(n => n.side === 'bottom')!;
    expect(top.position).toEqual(u1.pins[0].position);
    expect(bottom.position).toEqual(u1.pins[2].position);
  });

  it('is not mirrored: a top IC is numbered counter-clockwise, a bottom one clockwise seen through the board', () => {
    // flipY = y-up data, so a positive area is counter-clockwise on screen.
    expect(board.flipY).toBe(true);
    expect(turn(part(board.parts, 'U1'))).toBeGreaterThan(0);
    expect(turn(part(board.parts, 'U2'))).toBeLessThan(0);
  });

  it('does not depend on which way round the outline is written', () => {
    const reversed = parseBDV(fixture('1677864', `BRDOUT: 5 ${W} ${H}\n0 0\n0 ${H}\n${W} ${H}\n${W} 0\n0 0`));
    expect(reversed.flipY).toBe(true);
    expect(part(reversed.parts, 'U1').pins.map(p => p.position)).toEqual(part(board.parts, 'U1').pins.map(p => p.position));
    expect(part(reversed.parts, 'C1').pins.map(p => p.position)).toEqual(part(board.parts, 'C1').pins.map(p => p.position));
  });

  it('reads a six-digit first line the same way', () => {
    const small = parseBDV(fixture('443140'));
    expect(part(small.parts, 'C1').pins[0].position).toEqual(part(small.parts, 'U1').pins[0].position);
    expect(turn(part(small.parts, 'U1'))).toBeGreaterThan(0);
  });
});

describe('BDV numbered writer — no board height in the header', () => {
  const degenerate = 'BRDOUT: 5 0 0\n0 0\n0 0\n0 0\n0 0\n0 0';

  it('finds the axis from pins of one net on both sides at one x', () => {
    const pins = [
      ...[1, 2, 3, 4, 5, 6].map(i => ({ x: 50 + i * 40, y: 320, netIdx: 10 + i, side: 1 })),
      ...[1, 2, 3, 4, 5, 6].map(i => ({ x: 50 + i * 40, y: H - 320, netIdx: 10 + i, side: 2 })),
    ];
    expect(stackedPinAxis(pins)?.axis).toBe(H);
    // Nothing to go on: no answer rather than a guess.
    expect(stackedPinAxis(pins.slice(0, 6))).toBeNull();
  });

  it('places the bottom by that axis, not by the highest part edge', () => {
    const board = parseBDV(fixture('1457685', degenerate));
    // The highest part edge in the fixture is 510 — 90 short of the real 600.
    expect(part(board.parts, 'C1').pins[0].position).toEqual(part(board.parts, 'U1').pins[0].position);
    for (let i = 1; i <= 6; i++) {
      expect(part(board.parts, `TB${i}`).pins[0].position).toEqual(part(board.parts, `TT${i}`).pins[0].position);
    }
  });
});

describe('BDV other writers — left as stored', () => {
  it('does not move the bottom side of a file with no first line', () => {
    const board = parseBDV(fixture(null));
    const c1 = part(board.parts, 'C1');
    expect(c1.pins[0].position).toEqual({ x: 200, y: H - 100 });
    expect(part(board.parts, 'U1').pins[0].position).toEqual({ x: 200, y: 100 });
    expect(board.nails.find(n => n.side === 'bottom')!.position).toEqual({ x: 200, y: H - 200 });
  });

  it('does not move the bottom side of a file whose first line is 0 or text', () => {
    for (const first of ['0', '3BATE/GREAT_GUO/RAIN_HE']) {
      const board = parseBDV(fixture(first));
      expect(part(board.parts, 'C1').pins[0].position).toEqual({ x: 200, y: H - 100 });
    }
  });
});
