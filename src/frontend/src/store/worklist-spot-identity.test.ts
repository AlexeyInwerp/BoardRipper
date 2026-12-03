import { describe, expect, it } from 'vitest';
import type { BoardData } from '../parsers/types';
import {
  computeSubboardKeys, extractSubboards, boardPointToRelative, makeBoardFileKey,
  relativeToBoardPoint, resolveBoardFileKey, subboardIndexAt,
} from './worklist-spot-identity';

function board(): BoardData {
  return {
    format: 'test', outline: [{ x: 10, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 40 }, { x: 10, y: 40 }],
    parts: [], nails: [], nets: new Map(),
    bounds: { minX: 10, minY: 20, maxX: 30, maxY: 40 },
  } as unknown as BoardData;
}

describe('worklist spot identity', () => {
  it('uses the board-cache file identity format', () => {
    expect(makeBoardFileKey('layout.brd', 1234, 99)).toBe('layout.brd:1234:99');
  });

  it('prefers the cache key, then the open-file triple, then the library id', () => {
    const tab = { fileName: 'layout.brd', cacheKey: '', fileId: 42 };
    expect(resolveBoardFileKey(tab, [])).toBe('fileId:42');
    expect(resolveBoardFileKey(tab, [{ fileName: 'layout.brd', fileSize: 1234, fileLastModified: 99 }])).toBe('layout.brd:1234:99');
    expect(resolveBoardFileKey({ ...tab, cacheKey: 'layout.brd:88:7' }, [{ fileName: 'layout.brd', fileSize: 1234, fileLastModified: 99 }])).toBe('layout.brd:88:7');
  });

  it('converts board points to and from fractions of the bounds', () => {
    const b = board().bounds;
    expect(boardPointToRelative(b, { x: 20, y: 30 })).toEqual({ x: 0.5, y: 0.5 });
    expect(relativeToBoardPoint(b, { x: 0.5, y: 0.5 })).toEqual({ x: 20, y: 30 });
    expect(boardPointToRelative({ minX: 0, minY: 0, maxX: 0, maxY: 0 }, { x: 1, y: 1 })).toBeNull();
  });

  it('the geometry key ignores translation and point order, and tells sub-boards apart', async () => {
    const a = board();
    const shifted = { ...a, outline: a.outline.map(p => ({ x: p.x + 100, y: p.y - 7 })), bounds: { minX: 110, minY: 13, maxX: 130, maxY: 33 } } as BoardData;
    const reordered = { ...a, outline: [a.outline[2], a.outline[3], a.outline[0], a.outline[1]] } as BoardData;
    const [ka] = await computeSubboardKeys([a]);
    const [ks] = await computeSubboardKeys([shifted]);
    const [kr] = await computeSubboardKeys([reordered]);
    expect(ks).toBe(ka);
    expect(kr).toBe(ka);
    const other = { ...a, nails: [{ position: { x: 15, y: 30 }, side: 'top', net: 'A' }] } as BoardData;
    expect((await computeSubboardKeys([other]))[0]).not.toBe(ka);
  });

  it('a pack yields one key per sub-board, identical boards numbered by placement', async () => {
    const packed = {
      ...board(),
      nails: [{ position: { x: 15, y: 30 }, side: 'top', net: 'A' }, { position: { x: 25, y: 30 }, side: 'top', net: 'B' }],
      boards: [
        { components: [], top: 0, sideSource: 'single', bounds: { minX: 0, minY: 0, maxX: 20, maxY: 20 }, shift: { dx: 0, dy: 0 } },
        { components: [], top: 1, sideSource: 'single', bounds: { minX: 20, minY: 0, maxX: 40, maxY: 20 }, shift: { dx: 0, dy: 0 } },
      ],
    } as unknown as BoardData;
    const subs = extractSubboards(packed);
    expect(subs).toHaveLength(2);
    const keys = await computeSubboardKeys(subs.map(s => s.board));
    expect(keys[0]).not.toBe(keys[1]);
    expect(subboardIndexAt(packed, { x: 25, y: 5 })).toBe(1);
    expect(subboardIndexAt(board(), { x: 25, y: 5 })).toBe(0);
  });
});
