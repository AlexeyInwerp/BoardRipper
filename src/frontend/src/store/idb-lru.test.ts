import { describe, it, expect } from 'vitest';
import { planEviction, sizeFromKey, STAMPS_KEY } from './idb-lru';

describe('sizeFromKey', () => {
  it('reads the size out of name:size:mtime, colons in the name included', () => {
    expect(sizeFromKey('820-02016.bvr:1234:1700000000000')).toBe(1234);
    expect(sizeFromKey('a:b:c.pdf:99:1.5')).toBe(99);
    expect(sizeFromKey('odd')).toBe(0);
    expect(sizeFromKey(STAMPS_KEY)).toBe(0);
  });
});

describe('planEviction', () => {
  const keys = ['a:10:1', 'b:10:1', 'c:10:1', 'd:10:1'];
  it('deletes nothing within the limits', () => {
    expect(planEviction(keys, {}, 'd:10:1', { entries: 4 })).toEqual([]);
  });
  it('deletes the oldest first, entries without a stamp before all others', () => {
    const stamps = { 'a:10:1': 300, 'b:10:1': 100, 'd:10:1': 200 };
    expect(planEviction(keys, stamps, 'd:10:1', { entries: 2 })).toEqual(['c:10:1', 'b:10:1']);
  });
  it('never deletes the entry just written, even when it alone is over the limit', () => {
    expect(planEviction(keys, {}, 'a:10:1', { entries: 1 })).toEqual(['b:10:1', 'c:10:1', 'd:10:1']);
    expect(planEviction(['a:900:1'], {}, 'a:900:1', { entries: 5, bytes: 100 })).toEqual([]);
  });
  it('honours a byte budget besides the count', () => {
    const stamps = { 'a:10:1': 1, 'b:10:1': 2, 'c:10:1': 3, 'd:10:1': 4 };
    expect(planEviction(keys, stamps, 'd:10:1', { entries: 10, bytes: 25 })).toEqual(['a:10:1', 'b:10:1']);
  });
});
