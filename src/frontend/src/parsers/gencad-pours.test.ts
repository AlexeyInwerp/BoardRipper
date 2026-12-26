import { describe, it, expect } from 'vitest';
import { joinOutlineLoops } from './gencad-pours';
import type { Trace } from './types';

const seg = (x1: number, y1: number, x2: number, y2: number, net = 'GND', layer = 0): Trace =>
  ({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, width: 1, net, layer });

/** A closed square as four segments, optionally reversed and shuffled. */
function square(x: number, y: number, s: number, opts: { reverse?: number[]; net?: string; layer?: number } = {}): Trace[] {
  const c = [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
  return c.map((p, i) => {
    const q = c[(i + 1) % 4];
    return opts.reverse?.includes(i)
      ? seg(q[0], q[1], p[0], p[1], opts.net, opts.layer)
      : seg(p[0], p[1], q[0], q[1], opts.net, opts.layer);
  });
}

describe('joinOutlineLoops', () => {
  it('joins pieces in any order and direction into one pour', () => {
    const pieces = square(0, 0, 100, { reverse: [1, 3] });
    const { surfaces, open } = joinOutlineLoops([pieces[2], pieces[0], pieces[3], pieces[1]]);
    expect(open).toHaveLength(0);
    expect(surfaces).toHaveLength(1);
    expect(surfaces[0].polygon).toHaveLength(4);
    expect(surfaces[0].net).toBe('GND');
    expect(surfaces[0].voids).toBeUndefined();
  });

  it('a loop inside an outer is a hole; a loop inside the hole is copper again', () => {
    const { surfaces } = joinOutlineLoops([...square(0, 0, 100), ...square(30, 30, 40), ...square(45, 45, 10)]);
    expect(surfaces).toHaveLength(2);
    const outer = surfaces.find(s => s.polygon.some(p => p.x === 0))!;
    expect(outer.voids).toHaveLength(1);
    expect(outer.voids![0].some(p => p.x === 30)).toBe(true);
    const island = surfaces.find(s => s.polygon.some(p => p.x === 45))!;
    expect(island.voids).toBeUndefined();
  });

  it('nests by containment, never across nets or layers', () => {
    const { surfaces } = joinOutlineLoops([...square(0, 0, 100), ...square(30, 30, 40, { net: 'VDD' }), ...square(30, 30, 40, { layer: 1 })]);
    expect(surfaces).toHaveLength(3);
    expect(surfaces.every(s => !s.voids)).toBe(true);
  });

  it('a piece drawn there and back (a slit, or the same piece twice) does not open the loop', () => {
    const pieces = square(0, 0, 100);
    const { surfaces, open } = joinOutlineLoops([...pieces, seg(50, 0, 50, 20), seg(50, 20, 50, 0), seg(0, 0, 100, 0), seg(0, 0, 100, 0)]);
    expect(open).toHaveLength(0);
    expect(surfaces).toHaveLength(1);
    expect(surfaces[0].polygon.length).toBeGreaterThanOrEqual(4);
  });

  it('pieces that never close are handed back as traces', () => {
    const { surfaces, open } = joinOutlineLoops([seg(0, 0, 10, 0), seg(10, 0, 10, 10), seg(50, 50, 60, 50)]);
    expect(surfaces).toHaveLength(0);
    expect(open).toHaveLength(3);
  });
});
