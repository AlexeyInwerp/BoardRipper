import { describe, expect, it } from 'vitest';
import { xzzLayerNames } from './xzz-parser';
import { isCopperLayerName } from '../store/copper-layers';
import { outerCopperLayers } from '../store/layer-store';

describe('xzzLayerNames', () => {
  it('names id 16 the bottom copper and keeps every layer in the stack', () => {
    // MacBook Pro 14 (820-02098): thirteen ids and 16, a 14-layer board.
    const names = xzzLayerNames([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 16]);
    expect(names[0]).toBe('L1 Top Copper');
    expect(names[6]).toBe('L7 Inner');
    expect(names[13]).toBe('L14 Bottom Copper');
    expect(names.every(isCopperLayerName)).toBe(true);
    expect(outerCopperLayers(names)).toEqual({ top: 0, bottom: 13 });
  });

  it('copes with a two-layer board and with unused inner layers', () => {
    expect(xzzLayerNames([1, 16])).toEqual(['L1 Top Copper', 'L2 Bottom Copper']);
    expect(xzzLayerNames([1, 3, 4, 16])).toEqual(['L1 Top Copper', 'L3 Inner', 'L4 Inner', 'L5 Bottom Copper']);
  });

  it('leaves silkscreen out of the copper', () => {
    const names = xzzLayerNames([1, 2, 16, 17]);
    expect(names).toEqual(['L1 Top Copper', 'L2 Inner', 'L3 Bottom Copper', 'Silkscreen']);
    expect(names.map(isCopperLayerName)).toEqual([true, true, true, false]);
  });
});
