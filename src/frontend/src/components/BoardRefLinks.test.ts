import { describe, it, expect } from 'vitest';
import { boardRefIndex, resolveRef } from './BoardRefLinks';
import type { BoardData } from '../parsers';

const board = {
  parts: [{ name: 'U2' }, { name: 'PQ1900' }, { name: 'C1' }],
  nets: new Map([['PP3V3_S5', {}], ['GND', {}], ['reset', {}], ['MEM_A<7>', {}]]),
} as unknown as BoardData;

describe('resolveRef', () => {
  const ix = boardRefIndex(board);
  it('finds parts and nets by exact name', () => {
    expect(resolveRef('U2', ix)).toEqual({ kind: 'part', name: 'U2' });
    expect(resolveRef('PP3V3_S5', ix)).toEqual({ kind: 'net', name: 'PP3V3_S5' });
    expect(resolveRef('MEM_A<7>', ix)).toEqual({ kind: 'net', name: 'MEM_A<7>' });
  });
  it('takes a refdes in another case, but only with a digit', () => {
    expect(resolveRef('pq1900', ix)).toEqual({ kind: 'part', name: 'PQ1900' });
  });
  it('does not link ordinary words', () => {
    expect(resolveRef('reset', ix)).toBeNull();      // a net, but lower-case prose
    expect(resolveRef('the', ix)).toBeNull();
    expect(resolveRef('U3', ix)).toBeNull();         // not on this board
  });
});
