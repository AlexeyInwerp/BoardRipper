/**
 * The tab's Mirror (⋯ menu, ⌘↑) for the 3D view. The 2D view mirrors by
 * negating the scene root's scale; the 3D view gets a mirrored copy of the
 * board instead, so everything downstream — package estimates, pick boxes,
 * the copper grid, labels — works in one consistent frame and text still
 * reads left to right (a negative scale on the scene would write it
 * backwards). Reflection across the board's centre line, in the file frame,
 * on the board axis the 2D view mirrors (screen X maps to board Y at 90°/270°).
 *
 * A rotation conjugated by a reflection is the opposite rotation, so every
 * angle is negated; pin positions carry the footprint's own mirror.
 */
import type { BoardData, BBox, Point } from '../parsers/types';

export function mirrorAxesFor(mirrorX: boolean, mirrorY: boolean, rotationDeg: number): { x: boolean; y: boolean } {
  const swapped = Math.round((((rotationDeg % 180) + 180) % 180) / 90) === 1;
  return swapped ? { x: mirrorY, y: mirrorX } : { x: mirrorX, y: mirrorY };
}

export function mirrorBoard(board: BoardData, ax: { x: boolean; y: boolean }): BoardData {
  if (!ax.x && !ax.y) return board;
  const b = board.bounds;
  const cx = b.minX + b.maxX, cy = b.minY + b.maxY;
  const P = (p: Point): Point => ({ x: ax.x ? cx - p.x : p.x, y: ax.y ? cy - p.y : p.y });
  const B = (r: BBox): BBox => ({
    minX: ax.x ? cx - r.maxX : r.minX, maxX: ax.x ? cx - r.minX : r.maxX,
    minY: ax.y ? cy - r.maxY : r.minY, maxY: ax.y ? cy - r.minY : r.maxY,
  });
  // one reflection negates angles; two (x and y) are a 180° turn, which adds 180
  const flip = ax.x !== ax.y;
  const A = (a: number | undefined) => (a === undefined ? a : flip ? -a : a + 180);
  return {
    ...board,
    outline: board.outline.map(p => (Number.isNaN(p.x) || Number.isNaN(p.y) ? p : P(p))),
    parts: board.parts.map(pt => ({
      ...pt, origin: P(pt.origin), bounds: B(pt.bounds), angleDeg: A(pt.angleDeg),
      pins: pt.pins.map(q => ({ ...q, position: P(q.position), padBounds: q.padBounds && B(q.padBounds), padAngleDeg: A(q.padAngleDeg), padPolygon: q.padPolygon?.map(P) })),
    })),
    traces: board.traces?.map(t => ({ ...t, start: P(t.start), end: P(t.end) })),
    vias: board.vias?.map(v => ({ ...v, position: P(v.position) })),
    surfaces: board.surfaces?.map(s => ({ ...s, polygon: s.polygon.map(P), voids: s.voids?.map(v => v.map(P)) })),
    pads: board.pads?.map(p => ({ ...p, bounds: B(p.bounds), angleDeg: A(p.angleDeg) })),
    silkscreen: board.silkscreen?.map(s => ({ ...s, points: s.points.map(P) })),
  };
}
