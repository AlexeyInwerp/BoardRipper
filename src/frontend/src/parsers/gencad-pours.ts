import type { Point, Surface, Trace } from './types';

/**
 * GenCAD has no copper-pour record: exporters (Allegro2CAD and friends —
 * RTX 4090, MSI MS-V385, MSI RX 580) write each pour as its OUTLINE, drawn in
 * `$ROUTES` with a zero-width pen (`TRACK 0 1.000`, ≤ 1 mil), as LINE/ARC
 * pieces in no particular order and with arcs often written end-first. Read as
 * traces they were 490,496 of the 4090's 515,390 segments: nothing on screen
 * looked like a fill, every outline piece was stroked, and lighting a rail
 * like FBVDDQ (203,707 of them) cost seconds.
 *
 * This joins those segments back into closed loops by their endpoints, nests
 * the loops (a loop inside an outer is a clearance hole, a loop inside a hole
 * is copper again), and returns one Surface per outer loop with its holes as
 * `voids`. Measured on the 4090: the large loops wind clockwise and the
 * ~24-mil clearance loops counter-clockwise, but nesting is decided by
 * containment, never by winding. Segments that do not close stay traces.
 */
export function joinOutlineLoops(segs: Trace[]): { surfaces: Surface[]; open: Trace[] } {
  const groups = new Map<string, Trace[]>();
  for (const t of segs) {
    const k = `${t.net}\u0001${t.layer ?? -1}`;
    const g = groups.get(k);
    if (g) g.push(t); else groups.set(k, [t]);
  }
  const surfaces: Surface[] = [];
  const open: Trace[] = [];
  for (const g of groups.values()) {
    const { loops, rest } = joinGroup(g);
    open.push(...rest);
    surfaces.push(...nestLoops(loops, g[0].net, g[0].layer));
  }
  return { surfaces, open };
}

/** Endpoint key: 0.01-mil grid. Pieces of one outline share their exported
 *  coordinates exactly; the grid only absorbs float noise from unit scaling. */
const key = (p: Point) => `${Math.round(p.x * 100)},${Math.round(p.y * 100)}`;

function joinGroup(segs: Trace[]): { loops: Point[][]; rest: Trace[] } {
  const at = new Map<string, number[]>();
  const add = (k: string, i: number) => { const a = at.get(k); if (a) a.push(i); else at.set(k, [i]); };
  const ks: [string, string][] = segs.map((t, i) => {
    const a = key(t.start), b = key(t.end);
    add(a, i); add(b, i);
    return [a, b];
  });
  const used = new Uint8Array(segs.length);
  const loops: Point[][] = [];
  const rest: Trace[] = [];
  /** An unused segment touching `k`, and the endpoint it leads to. */
  const next = (k: string): { i: number; far: Point; farKey: string } | null => {
    for (const i of at.get(k) ?? []) {
      if (used[i]) continue;
      const [a, b] = ks[i];
      if (a === k) return { i, far: segs[i].end, farKey: b };
      if (b === k) return { i, far: segs[i].start, farKey: a };
    }
    return null;
  };
  for (let s = 0; s < segs.length; s++) {
    if (used[s]) continue;
    used[s] = 1;
    const chain: number[] = [s];
    const pts: Point[] = [segs[s].start, segs[s].end];
    const startKey = ks[s][0];
    let endKey = ks[s][1];
    let closed = false;
    while (true) {
      if (endKey === startKey) { closed = true; break; }
      const n = next(endKey);
      if (!n) break;
      used[n.i] = 1; chain.push(n.i); pts.push(n.far); endKey = n.farKey;
    }
    if (closed && pts.length >= 4) {
      pts.pop(); // the closing point repeats the first
      loops.push(pts);
    } else if (!closed) {
      // Gather the rest of an open chain backwards too, then give it all back.
      let backKey = startKey;
      for (let n = next(backKey); n; n = next(backKey)) { used[n.i] = 1; chain.push(n.i); backKey = n.farKey; }
      for (const i of chain) rest.push(segs[i]);
    }
    // A closed loop of fewer than three distinct points is a degenerate sliver: dropped.
  }
  return { loops, rest };
}

interface Loop { pts: Point[]; area: number; minX: number; minY: number; maxX: number; maxY: number; depth: number; parent: Loop | null; voids: Point[][] }

function nestLoops(raw: Point[][], net: string, layer: number | undefined): Surface[] {
  const loops: Loop[] = [];
  for (const pts of raw) {
    let a = 0, minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      a += p.x * q.y - q.x * p.y;
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
    }
    const area = Math.abs(a / 2);
    if (area < 1) continue; // under a square mil: no copper to draw
    loops.push({ pts, area, minX, minY, maxX, maxY, depth: 0, parent: null, voids: [] });
  }
  // Largest first: a loop's container is always larger, so it is placed first.
  loops.sort((p, q) => q.area - p.area);
  for (let i = 0; i < loops.length; i++) {
    const L = loops[i];
    // A probe point strictly inside the loop's first edge's neighbourhood:
    // the midpoint of its first edge. Clearance loops never share an edge
    // with their outer, so this lies inside every loop that contains L.
    const probe = { x: (L.pts[0].x + L.pts[1].x) / 2, y: (L.pts[0].y + L.pts[1].y) / 2 };
    // Smallest containing loop = the last one in descending-area order that contains the probe.
    for (let j = i - 1; j >= 0; j--) {
      const C = loops[j];
      if (probe.x < C.minX || probe.x > C.maxX || probe.y < C.minY || probe.y > C.maxY) continue;
      if (pointInPolygon(probe, C.pts)) { L.parent = C; L.depth = C.depth + 1; break; }
    }
  }
  const out: Surface[] = [];
  for (const L of loops) {
    if (L.depth % 2 === 1) { L.parent!.voids.push(L.pts); }
  }
  for (const L of loops) {
    if (L.depth % 2 !== 0) continue;
    const s: Surface = { polygon: L.pts, net };
    if (layer !== undefined) s.layer = layer;
    if (L.voids.length) s.voids = L.voids;
    out.push(s);
  }
  return out;
}

function pointInPolygon(p: Point, poly: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
