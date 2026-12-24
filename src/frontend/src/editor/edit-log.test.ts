import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import '../parsers';
import { parseKiCadPCB } from '../parsers/kicad-parser';
import type { BoardData, Point } from '../parsers/types';
import { applyEdits, assignEditKeys, type EditOp } from './board-edit';
import { mergeLogs, newOpId, refOf, replayLog, type LoggedOp } from './edit-log';
import { fracture, writeKiCad } from './export-kicad';
import { verifyExport } from './verify-export';

const SAMPLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'samples', 'tomu-fpga.kicad_pcb');
function load(): BoardData {
  const b = readFileSync(SAMPLE);
  const board = parseKiCadPCB(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
  assignEditKeys(board);
  return board;
}
const logged = (base: BoardData, op: EditOp): LoggedOp => {
  const i = 'part' in op ? Number(/^o:(\d+)$/.exec(op.part)?.[1] ?? -1) : -1;
  return { ...op, id: newOpId(), at: 0, ...(i >= 0 ? { ref: refOf(base.parts[i]) } : {}) };
};
const named = (b: BoardData, n: string) => b.parts.find(p => p.name === n)!;

describe('replayLog', () => {
  it('finds a part again when the parser lists the parts in another order', () => {
    const base = load();
    const u2 = named(base, 'U2');
    const ops = [logged(base, { op: 'setPartMeta', part: u2.editKey!, value: 'MINE' }), logged(base, { op: 'deletePart', part: named(base, 'U1').editKey! })];
    const next = load();
    next.parts = [...next.parts.slice(20), ...next.parts.slice(0, 20)];
    assignEditKeys(next);
    const r = replayLog(next, ops);
    expect(r.held).toBe(0);
    expect(named(r.board, 'U2').meta?.value).toBe('MINE');
    expect(r.board.parts.filter(p => p.meta?.value === 'MINE')).toHaveLength(1);
    expect(r.board.parts.some(p => p.name === 'U1')).toBe(false);
    expect(r.board.parts).toHaveLength(base.parts.length - 1);
  });

  it('holds an edit whose part is gone, applies the rest, and takes it back when the part returns', () => {
    const base = load();
    const ops = [
      logged(base, { op: 'setPartMeta', part: named(base, 'U1').editKey!, value: 'A' }),
      logged(base, { op: 'setPartMeta', part: named(base, 'U2').editKey!, value: 'B' }),
    ];
    const less = load();
    less.parts = less.parts.filter(p => p.name !== 'U1');
    assignEditKeys(less);
    const r = replayLog(less, ops);
    expect(r.held).toBe(1);
    expect(r.ops[0].held).toMatch(/U1/);
    expect(named(r.board, 'U2').meta?.value).toBe('B');
    const back = replayLog(load0(), r.ops);
    expect(back.held).toBe(0);
    expect(named(back.board, 'U1').meta?.value).toBe('A');
  });
  const load0 = load;

  it('one entry that no longer applies does not take the others with it', () => {
    const base = load();
    const ops = [logged(base, { op: 'renameNet', from: 'NO_SUCH_NET', to: 'X' }), logged(base, { op: 'renamePart', part: named(base, 'U2').editKey!, to: 'U200' })];
    const r = replayLog(base, ops);
    expect(r.ops.map(o => !!o.held)).toEqual([true, false]);
    expect(named(r.board, 'U200')).toBeTruthy();
  });
});

describe('mergeLogs', () => {
  const op = (id: string): LoggedOp => ({ op: 'renameNet', from: id, to: `${id}x`, id, at: 0 });
  const ids = (l: LoggedOp[]) => l.map(o => o.id).join('');
  it('keeps what both windows added', () => {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map(op);
    expect(ids(mergeLogs([a, b, c], [a, b], [a, b, d]))).toBe('abcd');
  });
  it('an undo in either window stays undone', () => {
    const [a, b, c] = ['a', 'b', 'c'].map(op);
    expect(ids(mergeLogs([a], [a, b], [a, b, c]))).toBe('ac');      // undone there
    expect(ids(mergeLogs([a, b, c], [a, b], [a]))).toBe('ac');      // undone here
  });
  it('a window that never read the log does not wipe it', () => {
    const [a, b, c] = ['a', 'b', 'c'].map(op);
    expect(ids(mergeLogs([a, b], [], [c]))).toBe('abc');
  });
});

describe('writeKiCad', () => {
  /** The same board as a format that draws Y up holds it: the flip is on the
   *  FORMAT, not on the board — what GenCAD, Allegro, TVW and XZZ do. */
  function yUp(b: BoardData): BoardData {
    const p = (q: Point) => ({ x: q.x, y: -q.y });
    const box = (q: { minX: number; minY: number; maxX: number; maxY: number }) => ({ minX: q.minX, maxX: q.maxX, minY: -q.maxY, maxY: -q.minY });
    return {
      ...b, format: 'CAD', flipY: undefined, outline: b.outline.map(p),
      parts: b.parts.map(t => ({ ...t, origin: p(t.origin), bounds: box(t.bounds), angleDeg: -(t.angleDeg ?? 0), pins: t.pins.map(q => ({ ...q, position: p(q.position), padBounds: q.padBounds && box(q.padBounds), padAngleDeg: -(q.padAngleDeg ?? 0) })) })),
      pads: b.pads?.map(q => ({ ...q, bounds: box(q.bounds), angleDeg: -(q.angleDeg ?? 0) })),
      traces: b.traces?.map(t => ({ ...t, start: p(t.start), end: p(t.end) })), vias: b.vias?.map(v => ({ ...v, position: p(v.position) })),
      surfaces: undefined,
    };
  }

  it('a board whose format draws Y up is not written mirrored', () => {
    const down = load(), up = yUp(down);
    const text = writeKiCad(up).text;
    expect(verifyExport(up, text)).toMatchObject({ ok: true, problems: [] });
    // on screen it is the board it was made from
    const back = parseKiCadPCB(new TextEncoder().encode(text).buffer as ArrayBuffer);
    back.parts.forEach((p, i) => p.pins.forEach((q, k) => {
      expect(q.position.x).toBeCloseTo(down.parts[i].pins[k].position.x, 1);
      expect(q.position.y).toBeCloseTo(down.parts[i].pins[k].position.y, 1);
    }));
  });

  it('the check notices a mirrored, a moved and a renamed file', () => {
    const b = load(), text = writeKiCad(b).text;
    expect(verifyExport(yUp(b), writeKiCad(yUp(b)).text).ok).toBe(true);
    expect(verifyExport({ ...yUp(b), flipY: false }, writeKiCad(yUp(b)).text).ok).toBe(false);
    expect(verifyExport(applyEdits(b, [{ op: 'movePart', part: b.parts[3].editKey!, dx: 5, dy: 0 }]), text).ok).toBe(false);
    expect(verifyExport(applyEdits(b, [{ op: 'renamePart', part: b.parts[3].editKey!, to: 'ZZ1' }]), text).ok).toBe(false);
  });

  it('keeps diode readings, free copper, via sizes and the user-facing sides', () => {
    const b = load();
    b.parts[0].pins[0].diode = { raw: '359', kind: 'value', mv: 359, source: 'xzz-pcb' };
    b.parts[0].pins[1].diode = { raw: 'OL', kind: 'open', mv: null, source: 'xzz-pcb' };
    b.pads = [...b.pads!, { bounds: { minX: 9000, maxX: 9040, minY: 9000, maxY: 9020 }, side: 'top', shape: 'rect', net: 'GND', attached: false }];
    const p = parseKiCadPCB(new TextEncoder().encode(writeKiCad({ ...b, primarySide: 'bottom' }).text).buffer as ArrayBuffer);
    expect(p.parts[0].pins[0].diode?.mv).toBe(359);
    expect(p.parts[0].pins[1].diode?.kind).toBe('open');
    expect(p.parts).toHaveLength(b.parts.length);
    expect(p.pads!.filter(q => !q.attached)).toHaveLength(1);
    expect(p.vias![0].diameter).toBeCloseTo(b.vias![0].diameter, 2);
    expect(p.parts[0].side).toBe(b.parts[0].side === 'top' ? 'bottom' : 'top');
  });

  it('stitches holes into a pour so they stay open', () => {
    const sq = (x: number, y: number, s: number): Point[] => [{ x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s }];
    const ring = fracture(sq(0, 0, 100), [sq(10, 10, 10), sq(60, 60, 20)]);
    const inside = (x: number, y: number) => {
      let c = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) if ((ring[i].y > y) !== (ring[j].y > y) && x < (ring[j].x - ring[i].x) * (y - ring[i].y) / (ring[j].y - ring[i].y) + ring[i].x) c = !c;
      return c;
    };
    expect([inside(15, 15.3), inside(70, 70.7), inside(40, 41.1), inside(95, 5.5)]).toEqual([false, false, true, true]);
  });
});
