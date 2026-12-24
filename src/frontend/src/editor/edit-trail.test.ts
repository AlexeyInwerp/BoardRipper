import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import '../parsers';
import { parseKiCadPCB } from '../parsers/kicad-parser';
import { applyEdits, assignEditKeys } from './board-edit';
import { describeLog, refOf, type LoggedOp } from './edit-log';
import { decodeTrail, editedTitle, encodeTrail, readStamp, sniffEdited, splitName, trailStamp, versionedTitle, type EditTrail } from './edit-trail';
import { writeKiCad } from './export-kicad';
import { verifyExport } from './verify-export';

const SAMPLE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'samples', 'tomu-fpga.kicad_pcb');
const parse = (text: string) => parseKiCadPCB(new TextEncoder().encode(text).buffer as ArrayBuffer);
const op = (i: number, extra: object = {}): LoggedOp => ({ op: 'renameNet', from: `N${i}`, to: `/Реле "${i}" \\x`, id: `id${i}`, at: i, by: i % 2 ? 'mcp' : 'user', ...extra } as LoggedOp);
const trail = (n: number): EditTrail => ({ copy: 'abcdefghij', original: { name: '820-02652 "Б".cad', size: 12345 }, savedAt: 99, ops: Array.from({ length: n }, (_, i) => op(i)) });

describe('the edit log in the file', () => {
  it('comes back whole through a saved board, and with it the board', () => {
    const b = parse(readFileSync(SAMPLE, 'utf8'));
    assignEditKeys(b);
    const ops = [{ op: 'renamePart', part: b.parts[0].editKey!, to: 'ZZ1', id: 'q1', at: 5, by: 'user', ref: refOf(b.parts[0]) }] as LoggedOp[];
    const edited = applyEdits(b, ops);
    const t = { ...trail(0), ops };
    const text = writeKiCad(edited, { title: 'x', trail: t }).text;
    expect(verifyExport(edited, text, t)).toMatchObject({ ok: true, problems: [] });
    expect(parse(text).editTrail).toEqual(t);
    expect(verifyExport(edited, writeKiCad(edited).text, t).problems).toContain('the edit log does not read back');
    expect(parse(readFileSync(SAMPLE, 'utf8')).editTrail).toBeUndefined();
  });

  it('splits a long log into lines and reads them in any order', () => {
    const t = trail(20000);
    // noise, so the packed log is long
    t.ops.forEach((o, i) => { (o as { from: string }).from = Math.sin(i).toString(36); });
    const props = encodeTrail(t);
    expect(props.length).toBeGreaterThan(5);
    expect(Math.max(...props.map(([, v]) => v.length))).toBeLessThanOrEqual(60_000);
    // KiCad writes properties sorted by name: log.10 before log.2
    expect(decodeTrail(new Map([...props].sort(([a], [b]) => (a < b ? -1 : 1))))).toEqual(t);
    // a part missing is no log at all, not half a one
    expect(decodeTrail(new Map(props.filter(([k]) => k !== 'BoardRipper.log.2')))).toBeNull();
  });

  it('is recognised from the start of the file', () => {
    const b = parse(readFileSync(SAMPLE, 'utf8')), t = trail(3);
    const head = writeKiCad(b, { trail: t }).text.slice(0, 4096);
    expect(sniffEdited(head)).toEqual({ stamp: trailStamp(t), from: t.original.name });
    expect(sniffEdited(readFileSync(SAMPLE, 'utf8').slice(0, 4096))).toBeNull();
  });

  it('names the copy after the original, once', () => {
    expect(editedTitle('820-02652.cad')).toBe('820-02652 (edited)');
    expect(editedTitle('820-02652.cad', n => !/\d\)$/.test(n))).toBe('820-02652 (edited 2)');
    expect(editedTitle('820-02652 (edited 2).kicad_pcb')).toBe('820-02652 (edited)');
    expect(editedTitle('820-02652 (edited) v4.kicad_pcb')).toBe('820-02652 (edited)');
    // a version in the original's own name is part of that name
    expect(editedTitle('GA503 v2.cad')).toBe('GA503 v2 (edited)');
  });

  it('puts the version into the file and into its name', () => {
    const b = parse(readFileSync(SAMPLE, 'utf8')), t = { ...trail(3), version: 12, savedAt: new Date(2026, 11, 24, 0, 30).getTime() };
    const text = writeKiCad(b, { title: 'x', trail: t }).text;
    expect(text).toContain('(title_block (title "x") (date "2026-12-24") (rev "v12"))');
    expect(parse(text).editTrail).toEqual(t);
    expect(verifyExport(b, text, t).ok).toBe(true);
    expect(verifyExport(b, text, { ...t, version: 13 }).ok).toBe(false);
    const { stamp } = sniffEdited(text.slice(0, 4096))!;
    // the number is not part of what identifies the content
    expect(readStamp(stamp)).toEqual({ key: trailStamp(t), copy: t.copy, version: 12 });
    expect(readStamp('cc 2 b')).toEqual({ key: 'cc 2 b', copy: 'cc' });
    expect(writeKiCad(b, { title: 'x', trail: trail(3) }).text).toContain('(title_block (title "x"))');

    expect(splitName(`${versionedTitle('820-02652 (edited)', 3)}.kicad_pcb`)).toEqual({ title: '820-02652 (edited)', version: 3 });
    expect(splitName('820-02652 (edited) v3 (1).kicad_pcb')).toEqual({ title: '820-02652 (edited)', version: 3 });
    expect(splitName('820-02652 (edited 2).kicad_pcb')).toEqual({ title: '820-02652 (edited 2)' });
    expect(splitName('v2.kicad_pcb')).toEqual({ title: 'v2' });
  });

  it('describes entries with the names the parts had then', () => {
    const ref = { n: 'N1', p: 2, x: 0, y: 0 };
    expect(describeLog([
      { op: 'renamePart', part: 'o:1', to: 'C5', was: 'N1', id: 'a', at: 0, ref },
      { op: 'setPartMeta', part: 'o:1', value: '10uF', id: 'b', at: 0, ref },
      { op: 'addPart', id: 'x9', name: 'R1', side: 'top', origin: { x: 0, y: 0 }, pins: [], at: 0 },
      { op: 'rotatePart', part: 'n:x9', deg: 90, id: 'd', at: 0 },
      // a later session's board has another part under the same number
      { op: 'deletePart', part: 'o:1', id: 'e', at: 0, ref: { ...ref, n: 'U7' } },
    ] as LoggedOp[])).toEqual(['N1 → C5', 'C5: value=10uF', 'add R1 (0 pins)', 'rotate R1 90°', 'delete U7']);
  });
});
