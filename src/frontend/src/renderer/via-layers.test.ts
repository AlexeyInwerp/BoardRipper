import { describe, it, expect } from 'vitest';
import { viaLayersFromTraces } from './board-scene';

type T = { net?: string; layer?: number; start: { x: number; y: number }; end: { x: number; y: number } };
type V = { net?: string; position: { x: number; y: number } };

/** The scan viaLayersFromTraces replaced: every endpoint of the via's net. */
function bruteForce(traces: T[], vias: V[]): number[][] {
  return vias.map(v => {
    const s = new Set<number>();
    for (const t of traces) {
      if (!t.net || t.layer == null || t.net !== v.net) continue;
      for (const p of [t.start, t.end]) {
        const dx = p.x - v.position.x, dy = p.y - v.position.y;
        if (dx * dx + dy * dy < 225) s.add(t.layer);
      }
    }
    return [...s].sort((a, b) => a - b);
  });
}

describe('viaLayersFromTraces', () => {
  it('matches the full scan on random boards, negative coordinates and cell edges included', () => {
    let seed = 7;
    const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    for (let round = 0; round < 20; round++) {
      const nets = ['GND', 'PP1V8', 'N1', 'N2'];
      const traces: T[] = [];
      for (let i = 0; i < 2000; i++) {
        const x = (rnd() - 0.5) * 600, y = (rnd() - 0.5) * 600;
        traces.push({ net: nets[Math.floor(rnd() * 4)], layer: Math.floor(rnd() * 14),
          start: { x, y }, end: { x: x + (rnd() - 0.5) * 60, y: y + (rnd() - 0.5) * 60 } });
      }
      traces.push({ net: 'GND', layer: undefined, start: { x: 0, y: 0 }, end: { x: 1, y: 1 } });
      const vias: V[] = [];
      for (let i = 0; i < 300; i++) vias.push({ net: rnd() < 0.05 ? undefined : nets[Math.floor(rnd() * 4)], position: { x: (rnd() - 0.5) * 600, y: (rnd() - 0.5) * 600 } });
      // Exactly 15 mil away (excluded) and just under (included), across a cell edge.
      vias.push({ net: 'N1', position: { x: 29.99, y: -0.01 } });
      traces.push({ net: 'N1', layer: 3, start: { x: 44.99, y: -0.01 }, end: { x: 100, y: 100 } });
      traces.push({ net: 'N1', layer: 5, start: { x: 15.0, y: -0.01 }, end: { x: 100, y: 100 } });
      expect(viaLayersFromTraces(traces, vias)).toEqual(bruteForce(traces, vias));
    }
  });

  it('a via with no net or no traces on its net has no layers', () => {
    expect(viaLayersFromTraces([], [{ position: { x: 0, y: 0 } }, { net: 'X', position: { x: 0, y: 0 } }])).toEqual([[], []]);
  });
});
