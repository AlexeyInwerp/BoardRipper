/**
 * The tab's Mirror reaches the 3D view (2026-12-12): before, a mirrored board
 * opened in 3D unmirrored. The 3D view rebuilds from a mirrored copy of the
 * board (three3d/board-mirror.ts), so a part's centre moves to the other side
 * of the board's centre line. Public KiCad sample.
 */
import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
test.use({ launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } });
const FIXTURE = path.resolve(HERE, '../public/samples/tomu-fpga.kicad_pcb');

const centreX = (page: Page, i: number) => page.evaluate((i) => {
  const r = (window as unknown as { __board3d?: { renderer: { partCentre(i: number): [number, number, number] | null; stackInfo(): unknown } } }).__board3d?.renderer;
  return r?.partCentre(i)?.[0] ?? null;
}, i);

test('Mirror applies in the 3D view', async ({ page }) => {
  test.setTimeout(120000);
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.setInputFiles('[data-testid="file-input"]', FIXTURE);
  await page.waitForFunction(() => (window as unknown as { __boardStore?: { board: unknown } }).__boardStore?.board, null, { timeout: 60000 });
  await page.getByTestId('view3d-btn').click();
  await page.waitForFunction(() => ((window as unknown as { __board3d?: { renderer: { drawnParts: number } } }).__board3d?.renderer.drawnParts ?? 0) > 0, null, { timeout: 60000 });
  // the drawn part farthest from the centre line
  const idx = await page.evaluate(() => {
    const w = window as unknown as { __boardStore: { board: { parts: unknown[] } }; __board3d: { renderer: { partCentre(i: number): [number, number, number] | null } } };
    let best = -1, bx = 0;
    w.__boardStore.board.parts.forEach((_, i) => { const c = w.__board3d.renderer.partCentre(i); if (c && Math.abs(c[0]) > bx) { bx = Math.abs(c[0]); best = i; } });
    return best;
  });
  expect(idx).toBeGreaterThanOrEqual(0);
  const before = (await centreX(page, idx))!;
  expect(Math.abs(before)).toBeGreaterThan(0.5);
  await page.evaluate(() => (window as unknown as { __boardStore: { flipHorizontal(): void } }).__boardStore.flipHorizontal());
  await expect.poll(async () => (await centreX(page, idx)) ?? NaN, { timeout: 30000 }).toBeCloseTo(-before, 0);
  await page.evaluate(() => (window as unknown as { __boardStore: { flipHorizontal(): void } }).__boardStore.flipHorizontal());
  await expect.poll(async () => (await centreX(page, idx)) ?? NaN, { timeout: 30000 }).toBeCloseTo(before, 0);
});
