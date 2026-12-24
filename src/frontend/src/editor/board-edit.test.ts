import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import { parseKiCadPCB } from '../parsers/kicad-parser';
import { applyEdits, ensureEditKeys, partAngle, EditError, type EditOp } from './board-edit';
import { exportToKiCad } from './export-kicad';
import { footprintPins, PRESETS } from './part-presets';
import { pinDisplayId, type BoardData } from '../parsers/types';

const here = path.dirname(fileURLToPath(import.meta.url));
const SAMPLE = path.join(here, '..', '..', 'public', 'samples', 'tomu-fpga.kicad_pcb');

function load(): BoardData {
  const b = readFileSync(SAMPLE);
  const board = parseKiCadPCB(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
  ensureEditKeys(board);
  return board;
}
const reparse = (text: string) => parseKiCadPCB(new TextEncoder().encode(text).buffer as ArrayBuffer);
const keyOf = (b: BoardData, name: string) => b.parts.find(p => p.name === name)!.editKey!;

describe('applyEdits', () => {
  it('renames a part and leaves the parsed board alone', () => {
    const base = load();
    const name = base.parts[0].name;
    const out = applyEdits(base, [{ op: 'renamePart', part: keyOf(base, name), to: 'U900' }]);
    expect(out.parts[0].name).toBe('U900');
    expect(base.parts[0].name).toBe(name);
    // untouched parts are shared, not copied
    expect(out.parts[1]).toBe(base.parts[1]);
  });

  it('refuses a rename onto a name another part has', () => {
    const base = load();
    expect(() => applyEdits(base, [{ op: 'renamePart', part: base.parts[0].editKey!, to: base.parts[1].name }])).toThrow(EditError);
  });

  it('renames a net on pins, traces and vias, and refuses a silent merge', () => {
    const base = load();
    const net = [...base.nets.values()].sort((a, b) => b.pinIndices.length - a.pinIndices.length)[1].name;
    const other = [...base.nets.keys()].find(n => n !== net)!;
    const out = applyEdits(base, [{ op: 'renameNet', from: net, to: '/MY_NET' }]);
    expect(out.nets.has('/MY_NET')).toBe(true);
    expect(out.nets.has(net)).toBe(false);
    expect(out.traces!.some(t => t.net === net)).toBe(false);
    expect(out.nets.get('/MY_NET')!.pinIndices.length).toBe(base.nets.get(net)!.pinIndices.length);
    expect(() => applyEdits(base, [{ op: 'renameNet', from: net, to: other }])).toThrow(/merge/);
    const merged = applyEdits(base, [{ op: 'renameNet', from: net, to: other, merge: true }]);
    expect(merged.nets.get(other)!.pinIndices.length).toBe(base.nets.get(net)!.pinIndices.length + base.nets.get(other)!.pinIndices.length);
  });

  it('applies a batch in order: a later op may name the net an earlier op created', () => {
    const base = load();
    const part = base.parts.find(p => p.pins.length >= 2)!;
    const ops: EditOp[] = [
      { op: 'setPinNet', part: part.editKey!, pin: part.pins[0].number, net: 'FRESH' },
      { op: 'renameNet', from: 'FRESH', to: 'FRESH2' },
    ];
    const out = applyEdits(base, ops);
    const p = out.parts.find(x => x.editKey === part.editKey)!;
    expect(p.pins[0].net).toBe('FRESH2');
  });

  it('moves a part with its pads, and adds and deletes parts', () => {
    const base = load();
    const part = base.parts[0];
    const moved = applyEdits(base, [{ op: 'movePart', part: part.editKey!, dx: 100, dy: -50 }]);
    const mp = moved.parts[0];
    expect(mp.origin.x).toBeCloseTo(part.origin.x + 100);
    expect(mp.pins[0].position.y).toBeCloseTo(part.pins[0].position.y - 50);
    const pad = moved.pads!.find(pd => Math.abs((pd.bounds.minX + pd.bounds.maxX) / 2 - mp.pins[0].position.x) < 0.5 && Math.abs((pd.bounds.minY + pd.bounds.maxY) / 2 - mp.pins[0].position.y) < 0.5);
    expect(pad).toBeTruthy();

    const added = applyEdits(base, [{ op: 'addPart', id: 't1', name: 'R9001', side: 'top', origin: { x: 0, y: 0 }, pins: footprintPins(PRESETS.find(p => p.id === 'R-0402')!.spec).map((p, i) => ({ ...p, net: i === 0 ? 'NEWNET' : undefined })) }]);
    expect(added.parts.length).toBe(base.parts.length + 1);
    expect(added.nets.get('NEWNET')!.pinIndices).toHaveLength(1);
    const gone = applyEdits(added, [{ op: 'deletePart', part: 'n:t1' }]);
    expect(gone.parts.length).toBe(base.parts.length);
  });
});

describe('diagonal parts', () => {
  const w = (b: { minX: number; maxX: number }) => b.maxX - b.minX;
  const h = (b: { minY: number; maxY: number }) => b.maxY - b.minY;
  const add = (over: Partial<Extract<EditOp, { op: 'addPart' }>> = {}): EditOp =>
    ({ op: 'addPart', id: 'd1', name: 'IC9001', side: 'top', origin: { x: 5000, y: 5000 }, pins: footprintPins(PRESETS.find(p => p.id === 'U-SOIC8')!.spec), ...over });
  const at = (b: BoardData) => b.parts.find(p => p.name === 'IC9001')!;

  it('two 45° turns are one 90° turn: pads do not grow', () => {
    const base = load();
    const twice = at(applyEdits(base, [add(), { op: 'rotatePart', part: 'n:d1', deg: 45 }, { op: 'rotatePart', part: 'n:d1', deg: 45 }]));
    const once = at(applyEdits(base, [add(), { op: 'rotatePart', part: 'n:d1', deg: 90 }]));
    twice.pins.forEach((p, i) => {
      expect(p.position.x).toBeCloseTo(once.pins[i].position.x, 6);
      expect(w(p.padBounds!)).toBeCloseTo(w(once.pins[i].padBounds!), 6);
      expect(h(p.padBounds!)).toBeCloseTo(h(once.pins[i].padBounds!), 6);
    });
    expect(twice.angleDeg).toBe(90);
    // and 8 × 45° is where it started
    const full = at(applyEdits(base, [add(), ...Array.from({ length: 8 }, () => ({ op: 'rotatePart', part: 'n:d1', deg: 45 }) as EditOp)]));
    const start = at(applyEdits(base, [add()]));
    full.pins.forEach((p, i) => expect(Math.hypot(p.position.x - start.pins[i].position.x, p.position.y - start.pins[i].position.y)).toBeLessThan(1e-6));
    expect(full.angleDeg).toBe(0);
  });

  it('a part placed at an angle is the straight one turned by it', () => {
    const base = load();
    const placed = at(applyEdits(base, [add({ angleDeg: 30 })]));
    const turned = at(applyEdits(base, [add(), { op: 'rotatePart', part: 'n:d1', deg: 30 }]));
    placed.pins.forEach((p, i) => { expect(p.position).toEqual(turned.pins[i].position); expect(p.padAngleDeg).toBe(30); });
    expect(placed.angleDeg).toBe(30);
  });

  it('turns the free pads under a real part with it, keeping their size', () => {
    const base = load();
    const part = base.parts.find(p => p.pins.length >= 4 && p.pins.every(q => q.padShape === 'rect' || q.padShape === 'roundrect'))!;
    const i = base.parts.indexOf(part);
    const out = applyEdits(base, [{ op: 'rotatePart', part: part.editKey!, deg: 45 }]);
    expect(out.pads!.length).toBe(base.pads!.length);
    for (const pin of out.parts[i].pins) {
      const pad = out.pads!.find(pd => Math.abs((pd.bounds.minX + pd.bounds.maxX) / 2 - pin.position.x) < 1e-6 && Math.abs((pd.bounds.minY + pd.bounds.maxY) / 2 - pin.position.y) < 1e-6)!;
      expect(pad, `pad under pin ${pin.number}`).toBeTruthy();
      expect(pad.angleDeg).toBe(pin.padAngleDeg);
      expect(w(pad.bounds)).toBeCloseTo(w(pin.padBounds!), 6);
    }
  });

  it('takes the silkscreen of the part along, and leaves the neighbours alone', () => {
    const base = load();
    const u = base.parts.find(p => p.name === 'U2')!, r = base.parts.find(p => p.name === 'R9')!;
    const frame = (p: typeof u) => ({ side: p.side as 'top' | 'bottom', points: [{ x: p.bounds.minX, y: p.bounds.minY }, { x: p.bounds.maxX, y: p.bounds.minY }, { x: p.bounds.maxX, y: p.bounds.maxY }] });
    base.silkscreen = [frame(u), frame(r)];
    const moved = applyEdits(base, [{ op: 'movePart', part: u.editKey!, dx: 40, dy: 0 }]);
    expect(moved.silkscreen![0].points[0].x).toBeCloseTo(u.bounds.minX + 40);
    expect(moved.silkscreen![1]).toBe(base.silkscreen[1]);
    const gone = applyEdits(base, [{ op: 'deletePart', part: u.editKey! }]);
    expect(gone.silkscreen).toEqual([base.silkscreen[1]]);
    expect(gone.pads!.length).toBe(base.pads!.length - u.pins.length);
  });

  it('reads the angle of a diagonal part whose file stores none', () => {
    const base = load();
    for (const id of ['R-0402', 'Q-SOT23', 'U-SOIC8', 'U-QFN16', 'U-BGA']) {
      for (const deg of [0, 30, 45, 72]) {
        const p = at(applyEdits(base, [add({ pins: footprintPins(PRESETS.find(x => x.id === id)!.spec), angleDeg: deg })]));
        const got = partAngle({ pins: p.pins });
        const off = Math.abs((((got - deg) % 90) + 90) % 90);
        expect(Math.min(off, 90 - off), `${id} at ${deg}° read as ${got}°`).toBeLessThan(1);
      }
    }
  });

  it('flips a part over: mirrored, on the other side, its pads too', () => {
    const base = load();
    const part = base.parts.find(p => p.side === 'top' && p.pins.length >= 2 && p.pins.every(q => !q.drill))!;
    const i = base.parts.indexOf(part);
    const out = applyEdits(base, [{ op: 'setPartSide', part: part.editKey!, side: 'bottom', mirror: true }]);
    const f = out.parts[i];
    expect(f.side).toBe('bottom');
    f.pins.forEach((p, k) => {
      expect(p.side).toBe('bottom');
      expect(p.position.x).toBeCloseTo(2 * part.origin.x - part.pins[k].position.x, 6);
      expect(p.position.y).toBeCloseTo(part.pins[k].position.y, 6);
      expect(out.pads!.some(pd => pd.side === 'bottom' && Math.abs((pd.bounds.minX + pd.bounds.maxX) / 2 - p.position.x) < 1e-6 && Math.abs((pd.bounds.minY + pd.bounds.maxY) / 2 - p.position.y) < 1e-6)).toBe(true);
    });
    // twice is where it was
    const back = applyEdits(out, [{ op: 'setPartSide', part: part.editKey!, side: 'top', mirror: true }]).parts[i];
    back.pins.forEach((p, k) => expect(p.position.x).toBeCloseTo(part.pins[k].position.x, 6));
  });

  it('survives the KiCad file at any angle, on both sides', () => {
    const base = load();
    for (const side of ['top', 'bottom'] as const) for (const deg of [30, 45, 135, 200.5]) {
      const edited = applyEdits(base, [add({ side, angleDeg: deg })]);
      const a = at(edited), b = at(reparse(exportToKiCad(edited)));
      expect(b.angleDeg!).toBeCloseTo(deg, 2);
      a.pins.forEach((p, i) => {
        expect(Math.hypot(b.pins[i].position.x - p.position.x, b.pins[i].position.y - p.position.y)).toBeLessThan(0.05);
        expect(((b.pins[i].padAngleDeg! - p.padAngleDeg!) % 360 + 360) % 360 % 180).toBeCloseTo(0, 2);
        expect(w(b.pins[i].padBounds!)).toBeCloseTo(w(p.padBounds!), 1);
      });
    }
  });
});

describe('footprintPins', () => {
  it('lays a BGA out by rows and columns with JEDEC row letters and an empty centre', () => {
    const pins = footprintPins({ layout: 'grid', count: 0, rows: 10, cols: 10, pitch: 30, padW: 16, padH: 16, hole: 4 });
    expect(pins).toHaveLength(100 - 16);
    expect(pins[0].number).toBe('A1');
    expect(pins.some(p => p.number.startsWith('I'))).toBe(false);
    expect(pins.find(p => p.number === 'K10')).toBeTruthy();
  });
  it('numbers a SOIC counter-clockwise', () => {
    const pins = footprintPins({ layout: 'dual', count: 8, pitch: 50, padW: 60, padH: 24, span: 210 });
    expect(pins[0].dx).toBeLessThan(0);
    expect(pins[4].dx).toBeGreaterThan(0);
    expect(pins[0].dy).toBeLessThan(pins[3].dy);
    expect(pins[4].dy).toBeGreaterThan(pins[7].dy);
  });
});

describe('exportToKiCad', () => {
  it('reads back as the same board, edits included', () => {
    const base = load();
    const big = base.parts.reduce((m, p) => (p.pins.length > m.pins.length ? p : m));
    const net = big.pins.find(p => p.net)!.net;
    const edited = applyEdits(base, [
      { op: 'renamePart', part: big.editKey!, to: 'U_EDITED' },
      { op: 'renameNet', from: net, to: '/ACTIVE_LOW' },
      { op: 'setPartMeta', part: big.editKey!, value: 'CHIP-1', note: 'checked' },
      { op: 'setPinName', part: big.editKey!, pin: big.pins[0].number, name: 'VDD' },
    ]);
    const back = reparse(exportToKiCad(edited));
    expect(back.parts.length).toBe(edited.parts.length);
    expect(back.layerNames).toEqual(edited.layerNames);
    expect(back.traces?.length).toBe(edited.traces?.length);
    expect(back.surfaces?.length).toBe(edited.surfaces?.length);
    const u = back.parts.find(p => p.name === 'U_EDITED')!;
    expect(u.meta?.value).toBe('CHIP-1');
    expect(u.meta?.note).toBe('checked');
    const vdd = u.pins.find(p => p.number === big.pins[0].number)!;
    expect(vdd.name).toBe('VDD');
    // what the pin does is not which pin it is: the pad keeps its number
    expect(pinDisplayId(edited.parts.find(p => p.name === 'U_EDITED')!.pins[0], 0)).toBe(big.pins[0].number);
    expect(pinDisplayId(vdd, 0)).toBe(big.pins[0].number);
    // the leading slash is kept: the file is ours
    expect(back.nets.has('/ACTIVE_LOW')).toBe(true);
    // every pin where it was, every net the same
    let drift = 0;
    for (const p of edited.parts) {
      const q = back.parts.find(x => x.name === p.name)!;
      for (const pin of p.pins) {
        const qs = q.pins.filter(x => x.number === pin.number);
        if (qs.length !== 1) continue;
        drift = Math.max(drift, Math.hypot(qs[0].position.x - pin.position.x, qs[0].position.y - pin.position.y));
        expect(qs[0].net).toBe(pin.net);
      }
    }
    expect(drift).toBeLessThan(0.05);
  });
});
