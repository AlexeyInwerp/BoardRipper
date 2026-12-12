import { describe, it, expect } from 'vitest';
import { mirrorBoard, mirrorAxesFor } from './board-mirror';
import type { BoardData } from '../parsers/types';

const board = {
  bounds: { minX: 0, minY: 0, maxX: 100, maxY: 50 },
  outline: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: NaN, y: NaN }],
  parts: [{ name: 'U1', origin: { x: 10, y: 5 }, bounds: { minX: 5, minY: 0, maxX: 15, maxY: 10 }, angleDeg: 30,
    pins: [{ position: { x: 12, y: 5 }, padAngleDeg: 90 }] }],
  traces: [{ start: { x: 0, y: 10 }, end: { x: 20, y: 10 }, width: 2, net: 'A', layer: 0 }],
  vias: [{ position: { x: 20, y: 10 }, diameter: 5, net: 'A', layers: [] }],
} as unknown as BoardData;

describe('mirrorBoard', () => {
  it('reflects across the centre line on X and negates angles', () => {
    const m = mirrorBoard(board, { x: true, y: false });
    expect(m.parts[0].origin).toEqual({ x: 90, y: 5 });
    expect(m.parts[0].bounds).toEqual({ minX: 85, minY: 0, maxX: 95, maxY: 10 });
    expect(m.parts[0].angleDeg).toBe(-30);
    expect(m.parts[0].pins[0].padAngleDeg).toBe(-90);
    expect(m.traces![0].end).toEqual({ x: 80, y: 10 });
    expect(m.vias![0].position).toEqual({ x: 80, y: 10 });
    expect(Number.isNaN(m.outline[2].x)).toBe(true);   // pen-up kept
  });
  it('is the identity when nothing is mirrored', () => {
    expect(mirrorBoard(board, { x: false, y: false })).toBe(board);
  });
  it('mirrors the board axis the 2D view does at 90°', () => {
    expect(mirrorAxesFor(true, false, 90)).toEqual({ x: false, y: true });
    expect(mirrorAxesFor(true, false, 180)).toEqual({ x: true, y: false });
  });
});
