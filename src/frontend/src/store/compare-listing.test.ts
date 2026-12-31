import { describe, it, expect } from 'vitest';
import { compareListing, type DatabankFile } from './databank-store';

const f = (filename: string, manufacturer?: string, board_number?: string) => ({ filename, manufacturer, board_number }) as unknown as DatabankFile;

describe('compareListing', () => {
  it('orders by manufacturer, board number, file name; files without them first', () => {
    const rows = [f('b.brd', 'Dell', 'LA-2'), f('z.pdf'), f('a.brd', 'Dell', 'LA-2'), f('c.brd', 'Apple', '820-2'), f('d.brd', 'Dell'), f('e.brd', 'Apple', '820-1')];
    expect(rows.sort(compareListing).map(r => r.filename)).toEqual(['z.pdf', 'e.brd', 'c.brd', 'd.brd', 'a.brd', 'b.brd']);
  });
  it('compares characters, not locale, like the server: capitals before small letters', () => {
    expect([f('a'), f('B')].sort(compareListing).map(r => r.filename)).toEqual(['B', 'a']);
  });
});
