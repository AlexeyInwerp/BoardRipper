import { describe, it, expect } from 'vitest';
import { newDoc, mergeDocs, normalizeDoc, type StoredSpot } from './worklist-doc';

const spot = (id: string, at: number, extra: Partial<StoredSpot> = {}): StoredSpot =>
  ({ id, name: 'Spot ' + id, mark: 'none', note: '', side: 'top', x: 0.5, y: 0.5, at, ...extra });

describe('worklist spot rows in the document', () => {
  it('a new document has an empty spot list; an old one reads as empty', () => {
    expect(newDoc('w', 'b').spotEntries).toEqual([]);
    const old = normalizeDoc({ id: 'x', entries: [], netEntries: [] });
    expect(old?.spotEntries).toEqual([]);
    const junk = normalizeDoc({ id: 'x', entries: [], netEntries: [], spotEntries: [null, { name: 'no id' }, spot('a', 1)] });
    expect(junk?.spotEntries?.map(s => s.id)).toEqual(['a']);
  });

  it('merges spot rows by id, newest change wins, removals included', () => {
    const base = newDoc('w', 'b', undefined, 1000);
    const local = { ...base, spotEntries: [spot('a', 2000, { note: 'local' }), spot('b', 1500)] };
    const server = { ...base, rev: 3, spotEntries: [spot('a', 1800, { note: 'server' }), spot('b', 1600, { removed: 1700 }), spot('c', 1900)] };
    const out = mergeDocs(local, server);
    const byId = Object.fromEntries(out.spotEntries!.map(s => [s.id, s]));
    expect(byId.a.note).toBe('local');       // newer local edit
    expect(byId.b.removed).toBe(1700);       // newer server removal
    expect(byId.c).toBeDefined();            // only on the server
    expect(out.rev).toBe(3);
  });
});
