/**
 * The copper that belongs to one route: every trace, via and pour of a net,
 * plus the segments that carry no net name but touch it — through a shared
 * endpoint on the same layer or through a via to another layer. Several
 * formats leave segments unnamed (XZZ `NC`/`UNCONNECTED`, stubs between a
 * via and a pad), and those are exactly the pieces a "show only this trace"
 * view would otherwise drop from the middle of a route.
 *
 * The flood never enters a segment that names a *different* net: two nets
 * crossing on different layers, or running a clearance apart, must not merge.
 * Pure, so it is unit-tested without a renderer.
 */
import type { BoardData } from '../parsers/types';
import { buildTraceGrid, queryTraceGrid, type TraceGrid } from '../renderer/trace-grid';

export interface RouteCopper {
  traces: Set<number>;
  vias: Set<number>;
  surfaces: Set<number>;
}

const grids = new WeakMap<BoardData, TraceGrid>();

function gridFor(board: BoardData): TraceGrid {
  let g = grids.get(board);
  if (!g) {
    const b = board.bounds;
    g = buildTraceGrid(board.traces ?? [], Math.max(b.maxX - b.minX, b.maxY - b.minY, 1) / 200);
    grids.set(board, g);
  }
  return g;
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const abx = bx - ax, aby = by - ay;
  const len2 = abx * abx + aby * aby;
  const u = len2 < 1e-9 ? 0 : Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / len2));
  return Math.hypot(px - (ax + u * abx), py - (ay + u * aby));
}

/**
 * @param net   the lit net ('' or null when the seed is an unnamed segment)
 * @param seedTrace a clicked trace index, or null
 */
export function routeCopper(board: BoardData, net: string | null, seedTrace: number | null = null): RouteCopper {
  const traces = board.traces ?? [];
  const vias = board.vias ?? [];
  const out: RouteCopper = { traces: new Set(), vias: new Set(), surfaces: new Set() };
  const name = net || '';
  const eligible = (n: string | undefined) => !n || (name !== '' && n === name);

  const queue: number[] = [];
  const addTrace = (i: number) => { if (!out.traces.has(i)) { out.traces.add(i); queue.push(i); } };
  if (name) traces.forEach((t, i) => { if (t.net === name) addTrace(i); });
  if (seedTrace != null && seedTrace >= 0 && seedTrace < traces.length) addTrace(seedTrace);
  if (name) vias.forEach((v, i) => { if (v.net === name) out.vias.add(i); });
  if (name) (board.surfaces ?? []).forEach((s, i) => { if (s.net === name) out.surfaces.add(i); });
  if (queue.length === 0) return out;

  const grid = gridFor(board);
  // vias by cell, for the endpoint → via lookup
  const viaCell = Math.max(grid.cellSize, 1);
  const viaGrid = new Map<string, number[]>();
  vias.forEach((v, i) => {
    const k = `${Math.floor(v.position.x / viaCell)},${Math.floor(v.position.y / viaCell)}`;
    (viaGrid.get(k) ?? viaGrid.set(k, []).get(k)!).push(i);
  });
  const viasNear = (x: number, y: number, r: number): number[] => {
    const res: number[] = [];
    const x0 = Math.floor((x - r) / viaCell), x1 = Math.floor((x + r) / viaCell);
    const y0 = Math.floor((y - r) / viaCell), y1 = Math.floor((y + r) / viaCell);
    for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
      const c = viaGrid.get(`${gx},${gy}`); if (c) res.push(...c);
    }
    return res;
  };
  /** Candidate segments in the grid cells under `t`'s bounding box. */
  const segmentsNear = (t: { start: { x: number; y: number }; end: { x: number; y: number }; width?: number }): Set<number> => {
    const r = (t.width || 1) / 2 + grid.maxHalfWidth, cs = grid.cellSize;
    const x0 = Math.floor((Math.min(t.start.x, t.end.x) - r) / cs), x1 = Math.floor((Math.max(t.start.x, t.end.x) + r) / cs);
    const y0 = Math.floor((Math.min(t.start.y, t.end.y) - r) / cs), y1 = Math.floor((Math.max(t.start.y, t.end.y) + r) / cs);
    const res = new Set<number>();
    for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++) {
      const c = grid.cells.get(`${gx},${gy}`); if (c) for (const i of c) res.add(i);
    }
    return res;
  };
  const viaReaches = (vi: number, layer: number | undefined) => {
    const ls = vias[vi].layers;
    if (layer == null || !ls || ls.length === 0) return true;
    return layer >= Math.min(...ls) && layer <= Math.max(...ls);
  };

  const viaQueue: number[] = [];
  const visitedVia = new Set<number>();
  const addVia = (i: number) => { out.vias.add(i); if (!visitedVia.has(i)) { visitedVia.add(i); viaQueue.push(i); } };
  for (const vi of out.vias) { visitedVia.add(vi); viaQueue.push(vi); }

  while (queue.length || viaQueue.length) {
    while (queue.length) {
      const ti = queue.pop()!;
      const t = traces[ti];
      const half = (t.width || 1) / 2;
      // same-layer segments touching this one: an endpoint of either lying on
      // the other's copper (end to end, and T-junctions both ways)
      for (const j of segmentsNear(t)) {
        if (out.traces.has(j)) continue;
        const o = traces[j];
        if ((o.layer ?? 0) !== (t.layer ?? 0) || !eligible(o.net)) continue;
        const reach = Math.max(half, (o.width || 1) / 2);
        if (distToSegment(t.start.x, t.start.y, o.start.x, o.start.y, o.end.x, o.end.y) <= reach
          || distToSegment(t.end.x, t.end.y, o.start.x, o.start.y, o.end.x, o.end.y) <= reach
          || distToSegment(o.start.x, o.start.y, t.start.x, t.start.y, t.end.x, t.end.y) <= reach
          || distToSegment(o.end.x, o.end.y, t.start.x, t.start.y, t.end.x, t.end.y) <= reach) addTrace(j);
      }
      for (const p of [t.start, t.end]) {
        for (const vi of viasNear(p.x, p.y, half + 50)) {
          const v = vias[vi];
          if (!eligible(v.net) || !viaReaches(vi, t.layer)) continue;
          if (Math.hypot(v.position.x - p.x, v.position.y - p.y) <= Math.max(half, v.diameter / 2)) addVia(vi);
        }
      }
    }
    while (viaQueue.length) {
      const vi = viaQueue.pop()!;
      const v = vias[vi];
      const r = Math.max(v.diameter / 2, 1);
      for (const j of queryTraceGrid(grid, v.position.x, v.position.y, r)) {
        if (out.traces.has(j)) continue;
        const o = traces[j];
        if (!eligible(o.net) || !viaReaches(vi, o.layer)) continue;
        const reach = Math.max(r, (o.width || 1) / 2);
        if (Math.hypot(o.start.x - v.position.x, o.start.y - v.position.y) <= reach
          || Math.hypot(o.end.x - v.position.x, o.end.y - v.position.y) <= reach) addTrace(j);
      }
    }
  }
  return out;
}
