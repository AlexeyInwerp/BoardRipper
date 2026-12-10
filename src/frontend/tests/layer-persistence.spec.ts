/**
 * Layer switches are kept per board (renderSettings.rememberLayers) and come
 * back after a reload — the session restore reopens the board from the cache,
 * which did not apply the file's saved view prefs before. `layersOnOpen` sets
 * what a board with nothing saved shows; the Layers tab's folded "Layer
 * defaults" block edits both and resets one board.
 * Public KiCad sample (F.Cu, In1.Cu, In2.Cu, B.Cu), so this always runs.
 */
import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BOARD = path.resolve(HERE, '../../../samples/kicad/tomu-fpga.kicad_pcb');

type W = {
  __boardStore: {
    activeTab: { layerStates: { visible: boolean; color: number }[]; layersSaved: boolean; showVias: boolean; showLabels: boolean; showTraces: boolean } | null;
    toggleVias(): void; toggleLabels(): void;
    toggleLayer(i: number): void; setLayerColor(i: number, c: number): void; resetLayers(): void;
  };
  __renderSettings: { globalSnapshot(): object; applyGlobal(s: object): void; settings: Record<string, unknown> };
  __boardRenderer?: { board?: unknown };
};

const boardUp = (page: Page) => page.waitForFunction(() => !!(window as unknown as W).__boardRenderer?.board
  && ((window as unknown as W).__boardStore.activeTab?.layerStates.length ?? 0) > 0, null, { timeout: 60_000 });

async function open(page: Page, settings: Record<string, unknown> = {}) {
  await page.goto('/');
  const prompt = page.getByTestId('session-restore-prompt');
  if (await prompt.count()) await page.getByTestId('session-discard').click();
  if (Object.keys(settings).length) {
    await page.evaluate((patch) => {
      const rs = (window as unknown as W).__renderSettings;
      rs.applyGlobal({ ...rs.globalSnapshot(), ...patch });
    }, settings);
  }
  await page.getByTestId('file-input').setInputFiles(BOARD);
  await boardUp(page);
}

const layers = (page: Page) => page.evaluate(() => {
  const t = (window as unknown as W).__boardStore.activeTab!;
  return { visible: t.layerStates.map(l => l.visible), colors: t.layerStates.map(l => l.color), saved: t.layersSaved, vias: t.showVias, labels: t.showLabels, traces: t.showTraces };
});

/** The saved record in IndexedDB, so a reload does not race the write. */
const savedLayers = (page: Page, field: 'layers' | 'visibility' = 'layers') => page.evaluate((field) => new Promise<unknown>((resolve) => {
  const req = indexedDB.open('boardripper-file-view-prefs');
  req.onsuccess = () => {
    const all = req.result.transaction('prefs', 'readonly').objectStore('prefs').getAll();
    all.onsuccess = () => resolve((all.result as ({ fileKey: string } & Record<string, unknown>)[]).find(r => r.fileKey.startsWith('tomu-fpga'))?.[field] ?? null);
    all.onerror = () => resolve(null);
  };
  req.onerror = () => resolve(null);
}), field);

async function reloadAndReopen(page: Page) {
  await page.reload();
  await page.getByTestId('session-reopen').click();
  await boardUp(page);
}

test('switched layers and a picked colour survive a reload', async ({ page }) => {
  await open(page);
  expect((await layers(page)).visible).toEqual([true, false, false, true]);
  await page.evaluate(() => { const s = (window as unknown as W).__boardStore; s.toggleLayer(1); s.toggleLayer(3); s.setLayerColor(2, 0x123456); });
  await expect.poll(() => savedLayers(page)).toEqual([
    { name: 'F.Cu', visible: true }, { name: 'In1.Cu', visible: true },
    { name: 'In2.Cu', visible: false, color: 0x123456 }, { name: 'B.Cu', visible: false },
  ]);

  await reloadAndReopen(page);
  await expect.poll(async () => (await layers(page)).visible).toEqual([true, true, false, false]);
  const after = await layers(page);
  expect(after.colors[2]).toBe(0x123456);
  expect(after.saved).toBe(true);

  // Reset: back to the default, and nothing comes back on the next reload.
  await page.evaluate(() => (window as unknown as W).__boardStore.resetLayers());
  expect((await layers(page)).visible).toEqual([true, false, false, true]);
  await expect.poll(() => savedLayers(page)).toBeNull();
  await reloadAndReopen(page);
  await page.waitForTimeout(500);
  expect(await layers(page)).toMatchObject({ visible: [true, false, false, true], saved: false });
});

test('remember off: nothing is saved', async ({ page }) => {
  await open(page, { rememberLayers: false });
  await page.evaluate(() => (window as unknown as W).__boardStore.toggleLayer(1));
  await page.waitForTimeout(400);
  expect(await savedLayers(page)).toBeNull();
  expect((await layers(page)).saved).toBe(false);
});

for (const [mode, want] of [['all', [true, true, true, true]], ['outer', [true, false, false, true]], ['none', [false, false, false, false]]] as const) {
  test(`layers on open: ${mode}`, async ({ page }) => {
    await open(page, { layersOnOpen: mode, routingFollowsSide: false });
    expect((await layers(page)).visible).toEqual(want);
  });
}

test('the Layers tab edits the defaults and resets the board', async ({ page }) => {
  await open(page);
  const sidebar = page.locator('.board-sidebar');
  if (!(await sidebar.isVisible())) await page.locator('.board-sidebar-toggle').first().click();
  await page.locator('[data-board-tab="layers"]').click();
  const block = page.getByTestId('layer-defaults');
  await block.locator('summary').click();
  await expect(page.getByTestId('layers-reset')).toBeDisabled();

  await page.getByTestId('layers-on-open').selectOption('outer');
  expect(await page.evaluate(() => (window as unknown as W).__renderSettings.settings.layersOnOpen)).toBe('outer');

  await page.locator('.layer-visibility').nth(1).click();
  await expect(page.getByTestId('layers-reset')).toBeEnabled();
  await page.getByTestId('layers-reset').click();
  expect((await layers(page)).visible).toEqual([true, false, false, true]);
  await expect(page.getByTestId('layers-reset')).toBeDisabled();

  await page.getByTestId('layers-remember').uncheck();
  expect(await page.evaluate(() => (window as unknown as W).__renderSettings.settings.rememberLayers)).toBe(false);
});

test('content switches (vias, labels …) survive a reload and reset with the layers', async ({ page }) => {
  await open(page);
  expect(await layers(page)).toMatchObject({ vias: false, labels: true, traces: true });
  await page.evaluate(() => { const s = (window as unknown as W).__boardStore; s.toggleVias(); s.toggleLabels(); });
  await expect.poll(async () => ((await savedLayers(page, 'visibility')) as Record<string, boolean> | null)?.showVias).toBe(true);

  await reloadAndReopen(page);
  await expect.poll(async () => (await layers(page)).vias).toBe(true);
  expect(await layers(page)).toMatchObject({ labels: false, traces: true, saved: true });

  await page.evaluate(() => (window as unknown as W).__boardStore.resetLayers());
  expect(await layers(page)).toMatchObject({ vias: false, labels: true, saved: false });
  await expect.poll(() => savedLayers(page, 'visibility')).toBeNull();
});
