import { describe, it, expect } from 'vitest';
import { routeCopper } from './trace-connectivity';
import type { BoardData } from '../parsers/types';

const seg = (x1: number, y1: number, x2: number, y2: number, net: string, layer = 0, width = 4) =>
  ({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, width, net, layer });

function board(traces: ReturnType<typeof seg>[], vias: { x: number; y: number; net: string; layers?: number[] }[] = []): BoardData {
  return {
    parts: [], nets: [], outline: [],
    bounds: { minX: 0, minY: 0, maxX: 1000, maxY: 1000 },
    traces,
    vias: vias.map(v => ({ position: { x: v.x, y: v.y }, diameter: 10, net: v.net, layers: v.layers ?? [] })),
  } as unknown as BoardData;
}

describe('routeCopper', () => {
  it('takes the whole net and the unnamed stubs joined to it, through a via onto another layer', () => {
    const b = board([
      seg(0, 0, 100, 0, 'A'),          // 0 named
      seg(100, 0, 200, 0, ''),         // 1 unnamed, end to end with 0
      seg(200, 0, 200, 100, '', 1),    // 2 unnamed, other layer, reached only through the via at (200,0)
      seg(150, -50, 150, 0, ''),       // 3 unnamed T-junction onto the middle of 1
      seg(500, 500, 600, 500, 'A'),    // 4 same net, elsewhere
    ], [{ x: 200, y: 0, net: '' }]);
    const r = routeCopper(b, 'A');
    expect([...r.traces].sort()).toEqual([0, 1, 2, 3, 4]);
    expect([...r.vias]).toEqual([0]);
  });

  it('never crosses into another named net', () => {
    const b = board([seg(0, 0, 100, 0, 'A'), seg(100, 0, 200, 0, 'B'), seg(50, -50, 50, 50, 'A', 1)]);
    expect([...routeCopper(b, 'A').traces].sort()).toEqual([0, 2]);
  });

  it('does not join layers without a via', () => {
    const b = board([seg(0, 0, 100, 0, 'A'), seg(100, 0, 200, 0, '', 1)]);
    expect([...routeCopper(b, 'A').traces]).toEqual([0]);
  });

  it('a blind via reaches only its own layers', () => {
    const b = board([seg(0, 0, 100, 0, 'A', 0), seg(100, 0, 200, 0, '', 2)], [{ x: 100, y: 0, net: '', layers: [0, 1] }]);
    expect([...routeCopper(b, 'A').traces]).toEqual([0]);
  });

  it('starts from a clicked unnamed segment when no net is lit', () => {
    const b = board([seg(0, 0, 100, 0, ''), seg(100, 0, 200, 0, ''), seg(300, 0, 400, 0, '')]);
    expect([...routeCopper(b, null, 0).traces].sort()).toEqual([0, 1]);
  });
});
