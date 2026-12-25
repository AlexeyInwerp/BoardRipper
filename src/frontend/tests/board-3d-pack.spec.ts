/**
 * A board pack opens in 2D as its file draws it, the two halves side by side.
 * The 3D model is one board with parts on both faces, not a board twice as
 * long with an empty half. Needs a proprietary XZZ sample; skips without it.
 */
import { test, expect } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const SAMPLE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../samples/incoming/consoles/ps5-EDM-010.pcb');
test.use({ launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } });
test.skip(!fs.existsSync(SAMPLE), 'proprietary sample not present');

type B = { bounds: { minX: number; maxX: number }; parts: unknown[] };
type W = { __boardStore: { board: B; activeTab: { id: number; foldMode: string; board: B }; solidBoardFor(id: number): B }; __board3d?: { renderer: { drawnParts: number } } };

test('a pack shown side by side in 2D is folded in 3D', async ({ page }) => {
  test.setTimeout(180000);
  await page.goto('/'); await page.setInputFiles('[data-testid="file-input"]', SAMPLE);
  await page.waitForFunction(() => (window as unknown as W).__boardStore?.board, null, { timeout: 90000 });
  await page.getByTestId('view3d-btn').click();
  await page.waitForFunction(() => ((window as unknown as W).__board3d?.renderer.drawnParts ?? 0) > 0, null, { timeout: 90000 });
  const r = await page.evaluate(() => {
    const s = (window as unknown as W).__boardStore, w = (b: B) => b.bounds.maxX - b.bounds.minX, solid = s.solidBoardFor(s.activeTab.id);
    return { mode: s.activeTab.foldMode, flat: w(s.board), solid: w(solid), parts: [s.board.parts.length, solid.parts.length], stable: solid === s.solidBoardFor(s.activeTab.id) };
  });
  expect(r.mode).toBe('all-sides');
  expect(r.solid).toBeLessThan(r.flat * 0.6);
  expect(r.parts[0]).toBe(r.parts[1]);
  expect(r.stable).toBe(true);
});
