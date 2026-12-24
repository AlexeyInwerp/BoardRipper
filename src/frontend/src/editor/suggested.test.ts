import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import '../parsers';
import { parseKiCadPCB } from '../parsers/kicad-parser';
import { applyEdits, assignEditKeys, type EditOp } from './board-edit';
import { writeKiCad } from './export-kicad';
import { verifyExport } from './verify-export';
import { decodeSuggested, encodeSuggested } from './suggested';

const SAMPLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'samples', 'tomu-fpga.kicad_pcb');
const parse = (text: string) => parseKiCadPCB(new TextEncoder().encode(text).buffer as ArrayBuffer);
const sample = () => { const b = parse(readFileSync(SAMPLE, 'utf8')); assignEditKeys(b); return b; };
const nets = (b: ReturnType<typeof sample>) => [...b.nets.keys()].filter(Boolean);

describe('suggested names', () => {
  it('come back from the saved file, and KiCad finds them as a net class', () => {
    const b = sample(), [n1, n2, n3] = nets(b), part = b.parts[0].editKey!;
    const e = applyEdits(b, [
      { op: 'renameNet', from: n1, to: 'X_PHASE', suggested: 'coil side of "X"' },
      { op: 'markNet', net: n2, suggested: '?' },
      { op: 'renameNet', from: n3, to: 'SURE' },
      { op: 'setPartMeta', part, suggested: 'type read from a photo' },
    ]);
    expect(e.suggestedNets).toEqual(new Map([['X_PHASE', 'coil side of "X"'], [n2, '?']]));
    const { text } = writeKiCad(e);
    expect(verifyExport(e, text)).toMatchObject({ ok: true, problems: [] });
    const back = parse(text);
    expect(back.suggestedNets).toEqual(e.suggestedNets);
    expect(back.parts[0].meta!.suggested).toBe('type read from a photo');
    // one class, after the net table and before the first footprint
    expect(text.split('(net_class ').length).toBe(2);
    const at = (s: string) => text.indexOf(s);
    expect(at('(net_class "Suggested"')).toBeGreaterThan(text.lastIndexOf('\n  (net '));
    expect(at('(net_class "Suggested"')).toBeLessThan(at('(footprint '));
    expect(text).toContain('(add_net "X_PHASE")');
    expect(text).not.toContain('(add_net "SURE")');
    // the check notices a mark that went missing
    expect(verifyExport({ ...e, suggestedNets: new Map([['SURE', 'x']]) }, text).ok).toBe(false);
    expect(parse(writeKiCad(b).text).suggestedNets).toBeUndefined();
    expect(writeKiCad(b).text).not.toContain('net_class');
  });

  it('a given name is certain unless said otherwise; the source board is untouched', () => {
    const b = sample(), [n1, n2] = nets(b);
    const run = (from: ReturnType<typeof sample>, ...ops: EditOp[]) => applyEdits(from, ops);
    const one = run(b, { op: 'markNet', net: n1, suggested: 'why' });
    expect(b.suggestedNets).toBeUndefined();
    expect(run(one, { op: 'renameNet', from: n1, to: 'KNOWN' }).suggestedNets).toBeUndefined();
    expect(one.suggestedNets!.size).toBe(1);
    expect(run(one, { op: 'markNet', net: n1, suggested: null }).suggestedNets).toBeUndefined();
    // merged into it, the net keeps its own mark
    expect(run(one, { op: 'renameNet', from: n2, to: n1, merge: true }).suggestedNets).toEqual(new Map([[n1, 'why']]));
    expect(() => run(b, { op: 'markNet', net: 'nowhere', suggested: 'x' })).toThrow(/no net named/);
  });

  it('writes only nets the board has, in lines of bounded length, and skips a damaged line', () => {
    const m = new Map(Array.from({ length: 4000 }, (_, i) => [`N${i}`, i % 2 ? 'odd' : 'even'] as const));
    const props = encodeSuggested(m, n => n !== 'N7');
    expect(props.length).toBe(3);
    const back = decodeSuggested(new Map(props))!;
    expect(back.size).toBe(3999);
    expect(back.get('N8')).toBe('even');
    props[1][1] = '{broken';
    expect(decodeSuggested(new Map(props))!.size).toBe(2499);
    expect(encodeSuggested(undefined, () => true)).toEqual([]);
  });
});
