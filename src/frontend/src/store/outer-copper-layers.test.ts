import { describe, it, expect } from 'vitest';
import { outerCopperLayers, createLayerStates, initialLayerStates, layersToSave, applySavedLayers } from './layer-store';

describe('outerCopperLayers', () => {
  it('finds the top and bottom copper layers by name', () => {
    expect(outerCopperLayers(['Top', 'L3', 'L2', 'Bottom'])).toEqual({ top: 0, bottom: 3 });
    expect(outerCopperLayers(['F.Cu', 'In1.Cu', 'In2.Cu', 'B.Cu'])).toEqual({ top: 0, bottom: 3 });
    expect(outerCopperLayers(['TOP', 'GND', 'PWR', 'BOTTOM'])).toEqual({ top: 0, bottom: 3 });
  });
  it('falls back to the first and last layer', () => {
    expect(outerCopperLayers(['Signal1', 'Signal2', 'Signal3'])).toEqual({ top: 0, bottom: 2 });
    expect(outerCopperLayers([])).toEqual({ top: -1, bottom: -1 });
  });
});

describe('createLayerStates with routing following the side', () => {
  it('keeps the outer layers on and starts inner layers off', () => {
    const s = createLayerStates(['Top', 'L3', 'L2', 'Bottom'], undefined, true, true);
    expect(s.map(l => l.visible)).toEqual([true, false, false, true]);
  });
  it('is unchanged with the setting off', () => {
    const s = createLayerStates(['Top', 'L3', 'L2', 'Bottom'], undefined, true, false);
    expect(s.map(l => l.visible)).toEqual([true, true, true, true]);
  });
});

describe('initialLayerStates', () => {
  const names = ['F.Cu', 'In1.Cu', 'In2.Cu', 'B.Cu'];
  const vis = (s: { visible: boolean }[]) => s.map(l => l.visible);
  it('auto keeps the old rule: inner off only while routing follows the side, never on a format with its own layers', () => {
    expect(vis(initialLayerStates(names, 'auto', true, false))).toEqual([true, false, false, true]);
    expect(vis(initialLayerStates(names, 'auto', false, false))).toEqual([true, true, true, true]);
    expect(vis(initialLayerStates(names, 'auto', true, true))).toEqual([true, true, true, true]);
  });
  it('all / outer / none ignore the side rule', () => {
    expect(vis(initialLayerStates(names, 'all', true, false))).toEqual([true, true, true, true]);
    expect(vis(initialLayerStates(names, 'outer', false, true))).toEqual([true, false, false, true]);
    expect(vis(initialLayerStates(names, 'none', true, false))).toEqual([false, false, false, false]);
  });
});

describe('saved layers', () => {
  const names = ['F.Cu', 'In1.Cu', 'In2.Cu', 'B.Cu'];
  it('round-trips switches and keeps only hand-picked colours', () => {
    const fresh = initialLayerStates(names, 'auto', true, false);
    const edited = fresh.map((l, i) => i === 1 ? { ...l, visible: true } : i === 2 ? { ...l, color: 0x123456 } : l);
    const saved = layersToSave(edited);
    expect(saved[0].color).toBeUndefined();
    expect(saved[2].color).toBe(0x123456);
    expect(applySavedLayers(fresh, saved)).toEqual(edited);
  });
  it('matches by name when the layer list changed, and leaves new layers alone', () => {
    const fresh = initialLayerStates(['F.Cu', 'In1.Cu', 'In3.Cu', 'B.Cu'], 'all', true, false);
    const out = applySavedLayers(fresh, [{ name: 'B.Cu', visible: false }, { name: 'In1.Cu', visible: false }, { name: 'In2.Cu', visible: true }]);
    expect(out.map(l => l.visible)).toEqual([true, false, true, false]);
  });
});
