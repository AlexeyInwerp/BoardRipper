import { describe, it, expect } from 'vitest';
import { deriveBoardView } from './derive-board-view';
import type { BoardData, Part } from '../parsers/types';

/** A chip at 30° on the bottom of a folded pack: wherever a view mirrors its
 *  pins, the pads must keep pointing along them. */
function pack(): BoardData {
  const at = (x: number, y: number, deg: number): Part => {
    const r = deg * Math.PI / 180;
    const pin = (n: string, s: number) => ({ name: '', number: n, position: { x: x + s * 20 * Math.cos(r), y: y + s * 20 * Math.sin(r) }, radius: 5, side: 'bottom' as const, net: 'N', padShape: 'rect' as const, padWidth: 10, padHeight: 20, padAngleDeg: deg, padBounds: { minX: 0, maxX: 1, minY: 0, maxY: 1 } });
    return { name: 'R1', side: 'bottom', type: 'smd', origin: { x, y }, pins: [pin('1', -1), pin('2', 1)], bounds: { minX: x - 20, maxX: x + 20, minY: y - 20, maxY: y + 20 }, angleDeg: deg, boardIndex: 0 };
  };
  return {
    format: 'XZZ', outline: [], parts: [at(100, 100, 30)], nails: [], nets: new Map(), bounds: { minX: 0, minY: 0, maxX: 200, maxY: 200 },
    boards: [{ components: [], top: 0, bottom: 1, fold: { dim: 'x', axis: 300, lowerIsBottom: false }, sideSource: 'layout', bounds: { minX: 0, minY: 0, maxX: 200, maxY: 200 }, shift: { dx: 0, dy: 0 } }],
  };
}
const off = (p: Part) => {
  const [a, b] = p.pins, d = Math.atan2(b.position.y - a.position.y, b.position.x - a.position.x) * 180 / Math.PI;
  const q = (((d - (a.padAngleDeg ?? 0)) % 180) + 180) % 180;
  return Math.min(q, 180 - q);
};

describe('deriveBoardView keeps pads along their part', () => {
  it.each([
    ['folded', deriveBoardView(pack(), 'suggested', null)],
    ['sides swapped', deriveBoardView(pack(), 'suggested', null, new Set([0]))],
    ['all sides', deriveBoardView(pack(), 'all-sides', null)],
  ])('%s', (_n, v) => { expect(off(v.parts[0])).toBeLessThan(0.001); });
});
