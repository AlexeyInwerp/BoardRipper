import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BoardData, Pin } from '../parsers/types';
import { parseKiCadPCB } from '../parsers/kicad-parser';
import { writeKiCad, FILLER_LAYER } from './export-kicad';
import { kicadProblems } from './kicad-rules';
import { newCopyId } from './edit-trail';

const pin = (n: string, x: number, y: number, over: Partial<Pin> = {}): Pin => ({ name: n, number: n, position: { x, y }, radius: 10, side: 'top', net: 'N' + n, ...over });
/** A little of everything the exporter writes. */
function board(over: Partial<BoardData> = {}): BoardData {
  const pins = [pin('1', 100, 100), pin('2', 200, 100, { drill: 20, padWidth: 40, padHeight: 30, padShape: 'roundrect', name: 'VIN', nameIsFunction: true }),
    pin('3', 300, 100, { padShape: 'poly', padPolygon: [{ x: 290, y: 90 }, { x: 310, y: 90 }, { x: 300, y: 115 }], diode: { kind: 'value', raw: '455' } as Pin['diode'] })];
  return {
    format: 'XZZ', flipY: true, nails: [], nets: new Map([['N1', {}], ['N2', {}], ['N3', {}]]) as unknown as BoardData['nets'], bounds: { minX: 0, minY: 0, maxX: 1000, maxY: 500 },
    outline: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 1000, y: 500 }, { x: 0, y: 500 }, { x: 0, y: 0 }],
    parts: [{ name: 'U1', side: 'bottom', type: 'smd', origin: { x: 200, y: 100 }, pins, bounds: { minX: 100, minY: 100, maxX: 300, maxY: 100 }, angleDeg: 30, meta: { value: 'a "b" \\ c\r\nd', package: 'QFN<1>:x', note: 'n', suggested: 'why' } }],
    layerNames: ['TOP', 'L2', 'BOT'],
    traces: [{ start: { x: 100, y: 100 }, end: { x: 200, y: 200 }, width: 5, net: 'N1', layer: 0 }, { start: { x: 0, y: 9 }, end: { x: 9, y: 9 }, width: 5, net: 'N2', layer: 2 }],
    vias: [{ position: { x: 200, y: 200 }, diameter: 12, net: 'N1', layers: [0, 2] }, { position: { x: 210, y: 200 }, diameter: 12, net: 'N1', layers: [0, 1] }] as BoardData['vias'],
    surfaces: [{ polygon: Array.from({ length: 60_000 }, (_, i) => ({ x: 500 + 200 * Math.cos(i / 9549), y: 250 + 200 * Math.sin(i / 9549) })), layer: 1, net: 'N2' }] as BoardData['surfaces'],
    silkscreen: [{ points: [{ x: 90, y: 90 }, { x: 310, y: 90 }, { x: 310, y: 110 }], side: 'bottom' }],
    suggestedNets: new Map([['N1', 'a guess']]),
    ...over,
  } as BoardData;
}
const trail = { copy: newCopyId(), original: { name: 'x.pcb', size: 1 }, savedAt: Date.now(), version: 2, ops: [] };
const read = (t: string) => parseKiCadPCB(new TextEncoder().encode(t).buffer as ArrayBuffer);

describe('KiCad\'s own rules', () => {
  it('hold for everything the exporter writes', () => {
    expect(kicadProblems(writeKiCad(board(), { title: 't "1"', trail }).text)).toEqual([]);
  });
  it('a track with its net\'s name, which our reader takes and KiCad does not', () => {
    const t = writeKiCad(board()).text, bad = t.replace(/^( {2}\(segment .*\(net 1)\)\)/m, '$1 "N1"))');
    expect(bad).not.toBe(t);
    expect(read(bad).traces).toHaveLength(2);
    expect(kicadProblems(bad).join()).toContain('one word too many');
  });
  it('an odd number of copper layers gets one more in the file and none on the board', () => {
    const t = writeKiCad(board()).text;
    expect(t).toContain(`"In2.Cu" signal "${FILLER_LAYER}"`);
    const b = read(t);
    expect(b.layerNames).toEqual(['TOP', 'L2', 'BOT']);
    expect(b.traces!.map(x => x.layer)).toEqual([0, 2]);
    expect(b.vias!.map(v => v.layers)).toEqual([[], [0, 1]]); // none = through the whole board
    expect(kicadProblems(t.replace(/^ *\(2 "In2.Cu".*\n/m, '')).join()).toContain('even number');
  });
  it('a board with one copper layer, or without layer names, has the two KiCad needs', () => {
    for (const layerNames of [['TOP'], undefined, []]) {
      const t = writeKiCad(board({ layerNames, traces: [{ start: { x: 0, y: 9 }, end: { x: 9, y: 9 }, width: 5, net: 'N2', layer: 0 }], vias: [], surfaces: [] })).text;
      expect(kicadProblems(t)).toEqual([]);
      expect(t).toMatch(/\(segment .*"F\.Cu"/); expect(t).toContain('(31 "B.Cu"'); expect(t).not.toContain('In0.Cu');
    }
  });
  it('says that a via ends inside the board', () => {
    expect(writeKiCad(board()).text.match(/\(via blind /g)).toHaveLength(1);
  });
  it('body outlines go to the Fab layer and come back as outlines, print stays print', () => {
    const t = writeKiCad(board()).text, b = read(t);
    expect(t).toMatch(/gr_line .*"B\.Fab"/); expect(t).not.toMatch(/gr_line .*SilkS/);
    expect(b.silkscreen).toEqual([expect.objectContaining({ side: 'bottom', assembly: true })]);
    const again = writeKiCad({ ...b, silkscreen: [...b.silkscreen!, { points: [{ x: 0, y: 0 }, { x: 9, y: 0 }], side: 'top' }] }).text;
    expect(again).toMatch(/gr_line .*"B\.Fab"/); expect(again).toMatch(/gr_line .*"F\.SilkS"/);
  });
  it('a file from before says outlines were print; its original tells', () => {
    const old = writeKiCad(board(), { trail }).text.replace(/"([FB])\.Fab"\)\)$/gm, '"$1.SilkS"))');
    expect(old).toMatch(/gr_line .*SilkS/);
    expect(read(old).silkscreen![0].assembly).toBe(true);
  });
  const sample = join(__dirname, '../../public/samples/tomu-fpga.kicad_pcb');
  it('a real KiCad board, saved by us', () => {
    const b = parseKiCadPCB(readFileSync(sample).buffer as ArrayBuffer);
    expect(kicadProblems(writeKiCad(b, { trail }).text)).toEqual([]);
  });
});
