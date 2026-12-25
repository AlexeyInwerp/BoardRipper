/** A board of ours that KiCad has saved again: KiCad 10 drops the net numbers,
 *  sorts the pads and keeps every property it does not know. */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import '../parsers';
import type { BoardData, DiodeReading } from '../parsers/types';
import { parseKiCadPCB } from '../parsers/kicad-parser';
import { assignEditKeys } from './board-edit';
import { readReadings, writeReadings, READINGS_FIELD } from './diode-readings';
import { readStamp, RESAVED, sniffEdited, trailStamp, type EditTrail } from './edit-trail';
import { writeKiCad } from './export-kicad';

const SAMPLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'samples', 'tomu-fpga.kicad_pcb');
const parse = (text: string): BoardData => parseKiCadPCB(new TextEncoder().encode(text).buffer as ArrayBuffer);
const TRAIL: EditTrail = { copy: 'abcdefghij', original: { name: '820-02652.cad', size: 1 }, savedAt: 1, ops: [], version: 3 } as EditTrail;

/** What KiCad 10 makes of a file, as far as our reader is concerned. */
function resaved(text: string): string {
  const names = new Map([...text.matchAll(/^\s*\(net (\d+) "((?:[^"\\]|\\.)*)"\)$/gm)].map(m => [m[1], m[2]]));
  return text
    .replace('(generator "boardripper")', '(generator "pcbnew") (generator_version "10.0")')
    .replace(/^\s*\(net \d+ "(?:[^"\\]|\\.)*"\)\n/gm, '')
    .replace(/\(net \d+ ("(?:[^"\\]|\\.)*")\)/g, '(net $1)')
    .replace(/\(net (\d+)\)/g, (_, id) => `(net "${names.get(id)}")`)
    // the pads of each footprint the other way round
    .replace(/(?:^ {4}\(pad .*\n)+/gm, block => block.trimEnd().split('\n').reverse().join('\n') + '\n');
}

const pinsOf = (b: BoardData) => new Map(b.parts.flatMap(p => p.pins.map(q => [`${p.name}|${q.number}|${q.position.x.toFixed(1)}|${q.position.y.toFixed(1)}`, `${q.net}|${q.name}|${q.diode?.raw ?? ''}`])));

function board(): BoardData {
  const b = parse(readFileSync(SAMPLE, 'utf8'));
  assignEditKeys(b);
  let n = 300;
  for (const p of b.parts) for (const q of p.pins) if (q.net) q.diode = { raw: n % 7 ? String(n) : 'OL', kind: n++ % 7 ? 'value' : 'open', mv: null, source: 'xzz-pcb' } as DiodeReading;
  return b;
}

describe('a board KiCad has saved again', () => {
  it('keeps nets, pin names, layer names and diode readings', () => {
    const text = writeKiCad(board(), { trail: TRAIL }).text, before = parse(text), after = parse(resaved(text));
    expect(resaved(text)).not.toMatch(/\(net \d+/);
    const order = (b: BoardData) => b.parts.flatMap(p => p.pins.map(q => q.number)).join();
    expect(order(after)).not.toBe(order(before)); // the pads really are in another order
    expect(after.nets.size).toBe(before.nets.size);
    expect(pinsOf(after)).toEqual(pinsOf(before));
    expect(after.layerNames).toEqual(before.layerNames);
    expect(after.traces!.map(t => t.net)).toEqual(before.traces!.map(t => t.net));
    expect(after.vias!.map(v => v.net)).toEqual(before.vias!.map(v => v.net));
    expect(after.editTrail).toEqual(before.editTrail);
  });

  it('a net called by a number is that net, not a place in a table', () => {
    const pad = (n: string, net: string) => `(pad "${n}" smd rect (at ${n} 0) (size 1 1) (layers "F.Cu") (net "${net}"))`;
    const b = parse(`(kicad_pcb (version 20260206) (generator "pcbnew") (layers (0 "F.Cu" signal) (2 "B.Cu" signal))
      (footprint "R" (layer "F.Cu") (at 0 0) (property "Reference" "R1") ${pad('1', '2')} ${pad('2', '/GND')})
      (segment (start 0 0) (end 1 0) (width 0.2) (layer "F.Cu") (net "/GND")))`);
    expect(b.parts[0].pins.map(p => p.net)).toEqual(['2', 'GND']);
    expect(b.traces![0].net).toBe('GND');
  });

  it('readings an older version wrote by pad order are left out, and said to be', () => {
    const text = writeKiCad(board(), { trail: TRAIL }).text.replace(new RegExp(`"${READINGS_FIELD}" "[^"]*"`, 'g'), '"Diode" "0=359 1=OL"');
    const ours = parse(text), theirs = parse(resaved(text));
    expect(ours.parts[2].pins[0].diode?.raw).toBe('359');
    expect(ours.parserNotes!.join()).not.toMatch(/left out/);
    expect(theirs.parts.some(p => p.pins.some(q => q.diode))).toBe(false);
    expect(theirs.parserNotes!.join()).toMatch(/Diode readings of \d+ parts left out/);
  });

  it('is not taken for the content its stamp names', () => {
    const text = writeKiCad(board(), { trail: TRAIL }).text;
    const own = sniffEdited(text)!.stamp, kicad = sniffEdited(resaved(text))!.stamp;
    expect(readStamp(own).key).toBe(trailStamp(TRAIL));
    expect(readStamp(kicad)).toEqual({ ...readStamp(own), key: trailStamp(TRAIL) + RESAVED });
  });
});

describe('diode readings by pad number', () => {
  const pads = [{ number: '1', x: 0, y: 0 }, { number: 'S', x: 5, y: 1 }, { number: 'A 1=#', x: 2, y: 0 }, { number: 'S', x: 5, y: 0 }, { number: 'G', x: 7, y: 0 }, { number: 'G', x: 8, y: 0 }];
  it('survive any order, also where pads share a number', () => {
    const raw = ['359', '12', 'OL', undefined, '0', '0'], text = writeReadings(pads, raw);
    expect(text).toBe('1=359 S#2=12 A%201%3d%23=OL G=0');
    expect(readReadings(pads, text)).toEqual(raw);
    const order = [5, 3, 0, 4, 2, 1];
    expect(readReadings(order.map(i => pads[i]), text)).toEqual(order.map(i => raw[i]));
    expect(writeReadings(pads, pads.map(() => undefined))).toBe('');
  });
});
