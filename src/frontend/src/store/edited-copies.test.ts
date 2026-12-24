import { describe, it, expect } from 'vitest';
import { mergeEdited } from './edited-copies';
import { markWith, unsavedSince, type Draft, type SavedMark } from './edit-drafts';
import type { DatabankFile } from './databank-store';
import type { LoggedOp } from '../editor/edit-log';

const ops = (...ids: string[]) => ids.map(id => ({ id, op: 'setPart', part: 'R1', at: 1 }) as unknown as LoggedOp);
const mark = (n: number, id: string, more: Partial<SavedMark> = {}): SavedMark => ({ id, n, at: 10, file: 'b (edited).kicad_pcb', where: 'library', fileId: 7, size: 100, modTime: 50, ...more });
const draft = (more: Partial<Draft> = {}): Draft => ({
  id: 'd1', copy: 'cc', title: 'b (edited)', base: { name: 'b.cad', size: 1, lastModified: 1 }, original: { name: 'b.cad', size: 1 },
  past: [], ops: ops('a', 'b'), saved: null, downloaded: null, updatedAt: 5, rev: 1, ...more,
});
const row = (stamp: string, more: Partial<DatabankFile> = {}) => ({ id: 7, filename: 'b (edited).kicad_pcb', path: 'incoming/edited/b (edited).kicad_pcb', edited_copy: stamp, edited_from: 'b.cad', mod_time: 50, ...more }) as DatabankFile;

describe('what is not in a file yet', () => {
  it('counts from the mark', () => {
    expect(unsavedSince(ops('a', 'b'), null)).toEqual({ n: 2, diverged: false });
    expect(unsavedSince(ops('a', 'b', 'c'), mark(2, 'b'))).toEqual({ n: 1, diverged: false });
    expect(unsavedSince(ops('a', 'b'), mark(2, 'b'))).toEqual({ n: 0, diverged: false });
  });
  it('an undo past the save counts as a change', () => {
    expect(unsavedSince(ops('a'), mark(2, 'b'))).toEqual({ n: 1, diverged: true });
    expect(unsavedSince(ops('a', 'x'), mark(2, 'b'))).toEqual({ n: 1, diverged: true });
  });
  it('knows the file by its stamp, with what the base already held', () => {
    const d = draft({ past: ops('p'), saved: mark(1, 'a'), downloaded: mark(2, 'b', { where: 'download' }) });
    expect(markWith(d, 'cc 2 a')).toBe(d.saved);
    expect(markWith(d, 'cc 3 b')).toBe(d.downloaded);
    expect(markWith(d, 'cc 3 z')).toBeUndefined();
  });
});

describe('edited boards', () => {
  it('a copy and the file it was saved to are one entry', () => {
    const [e, ...rest] = mergeEdited([draft({ saved: mark(2, 'b') })], [row('cc 2 b')]);
    expect(rest).toEqual([]);
    expect(e).toMatchObject({ key: 'd1', unsaved: 0, original: 'b.cad' });
    expect(e.row?.id).toBe(7);
  });
  it('stays one while the row is a moment behind the save', () => {
    expect(mergeEdited([draft({ saved: mark(2, 'b', { modTime: 60 }) })], [row('cc 1 a')])).toHaveLength(1);
  });
  it('a download put into the library is the same copy', () => {
    const list = mergeEdited([draft({ downloaded: mark(2, 'b', { where: 'download', fileId: undefined }) })], [row('cc 2 b', { id: 9 })]);
    expect(list).toHaveLength(1);
    expect(list[0].row?.id).toBe(9);
  });
  it('a file another device saved on into stands for a copy with nothing of its own', () => {
    const list = mergeEdited([draft({ saved: mark(2, 'b') })], [row('cc 3 z', { mod_time: 90 })]);
    expect(list).toHaveLength(1);
    expect(list[0].draft).toBeUndefined();
    expect(list[0].row?.id).toBe(7);
  });
  it('… and stands beside one that has unsaved changes', () => {
    const list = mergeEdited([draft({ ops: ops('a', 'b', 'c'), saved: mark(2, 'b') })], [row('cc 3 z', { mod_time: 90 })]);
    expect(list.map(e => [e.key, e.unsaved, !!e.row])).toEqual([['f7', 0, true], ['d1', 1, false]]);
  });
  it('a file from elsewhere is listed by its own marks', () => {
    expect(mergeEdited([], [row('zz 4 q')])).toMatchObject([{ key: 'f7', title: 'b (edited)', original: 'b.cad', unsaved: 0 }]);
  });
});
