/**
 * Worklist spot rows: a right-click on a bare place of the board offers
 * "Mark this spot"; the spot becomes a worklist row with a round mark, is
 * drawn on the board at the exact point, says its name on hover, and is
 * kept with the worklist document across a reload.
 *
 * Public KiCad sample, so this always runs. The point is found by sampling
 * the board for a place no part covers — where the parts are depends on the
 * sample, where the spot goes must not.
 */
import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BOARD = path.resolve(HERE, '../../../samples/kicad/tomu-fpga.kicad_pcb');

type Win = {
  __boardRenderer: {
    board: { bounds: { minX: number; minY: number; maxX: number; maxY: number } };
    activeScene: { root: { toGlobal(p: { x: number; y: number }): { x: number; y: number } } };
    hitTestStack(w: { x: number; y: number }): unknown[];
    sceneToWorld(p: { x: number; y: number }, root: unknown): { x: number; y: number };
    containerEl: HTMLElement;
  };
  __worklistStore: {
    activeWorklist: { spotEntries: { id: string; name: string; point?: { x: number; y: number }; unresolved?: boolean; mark: string }[] } | null;
    summaries(): { spots: number }[];
  };
};

async function open(page: Page) {
  await page.goto('/');
  const prompt = page.getByTestId('session-restore-prompt');
  if (await prompt.count()) await page.getByTestId('session-discard').click();
  await page.getByTestId('file-input').setInputFiles(BOARD);
  await page.waitForFunction(() => !!(window as unknown as Win).__boardRenderer?.board, null, { timeout: 60_000 });
  await page.waitForTimeout(400);
}

/** Screen position (client px) of a place on the board no part covers. */
async function barePoint(page: Page) {
  return page.evaluate(() => {
    const r = (window as unknown as Win).__boardRenderer;
    const b = r.board.bounds;
    const rect = r.containerEl.querySelector('canvas')!.getBoundingClientRect();
    for (let i = 2; i < 30; i++) for (let j = 2; j < 30; j++) {
      const pt = { x: b.minX + (b.maxX - b.minX) * i / 31, y: b.minY + (b.maxY - b.minY) * j / 31 };
      const world = r.sceneToWorld(pt, r.activeScene.root);
      if (r.hitTestStack(world).length) continue;
      const g = r.activeScene.root.toGlobal(pt);
      if (g.x < 20 || g.y < 60 || g.x > rect.width - 20 || g.y > rect.height - 20) continue;
      return { x: rect.left + g.x, y: rect.top + g.y, board: pt };
    }
    throw new Error('no bare point found');
  });
}

const spots = (page: Page) => page.evaluate(() => (window as unknown as Win).__worklistStore.activeWorklist?.spotEntries ?? []);

test('right-click on bare board marks a spot: row, mark on the board, tooltip', async ({ page }) => {
  await open(page);
  const p = await barePoint(page);
  await page.mouse.move(p.x, p.y);
  await page.mouse.click(p.x, p.y, { button: 'right' });
  const item = page.getByTestId('menu-mark-spot');
  await expect(item).toBeVisible();
  await expect(item).toContainText(/Mark this spot/);
  await item.click();

  // The row, in the Worklist tab the add opened.
  const row = page.getByTestId('worklist-spot-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Spot');
  // Resolved on this board at the clicked point.
  await expect.poll(async () => (await spots(page)).length).toBe(1);
  const [sp] = await spots(page);
  expect(sp.unresolved).toBeFalsy();
  expect(sp.point!.x).toBeCloseTo(p.board.x, 0);
  expect(sp.point!.y).toBeCloseTo(p.board.y, 0);

  // Hovering the mark names it.
  await page.mouse.move(p.x + 40, p.y + 40);
  await page.mouse.move(p.x, p.y);
  await expect(page.locator('.pin-net-tooltip')).toBeVisible();
  await expect(page.locator('.pin-net-tooltip')).toContainText('Spot');

  // The mark cycles like a part's.
  await row.locator('.wl-mark').click();
  await expect.poll(async () => (await spots(page))[0].mark).toBe('replaced');
});

test('right-click on a part offers the spot too, named after the part', async ({ page }) => {
  await open(page);
  // The biggest part on the shown (top) side, right-clicked at its centre.
  const hit = await page.evaluate(() => {
    const r = (window as unknown as Win).__boardRenderer as unknown as { board: { parts: { name: string; side: string; bounds: { minX: number; minY: number; maxX: number; maxY: number } }[] }; activeScene: { root: { toGlobal(p: { x: number; y: number }): { x: number; y: number } } }; containerEl: HTMLElement };
    const area = (b: { minX: number; minY: number; maxX: number; maxY: number }) => (b.maxX - b.minX) * (b.maxY - b.minY);
    const part = r.board.parts.filter(p => p.side === 'top').sort((a, b) => area(b.bounds) - area(a.bounds))[0];
    const c = { x: (part.bounds.minX + part.bounds.maxX) / 2, y: (part.bounds.minY + part.bounds.maxY) / 2 };
    const g = r.activeScene.root.toGlobal(c);
    const rect = r.containerEl.querySelector('canvas')!.getBoundingClientRect();
    return { name: part.name, x: rect.left + g.x, y: rect.top + g.y };
  });
  await page.mouse.click(hit.x, hit.y, { button: 'right' });
  await expect(page.getByTestId('context-menu-header').first()).toBeVisible();
  await page.getByTestId('menu-mark-spot').click();
  await expect(page.getByTestId('worklist-spot-row')).toContainText(`Near ${hit.name}`);
});

test('the spot survives a reload with the worklist document', async ({ page }) => {
  await open(page);
  const p = await barePoint(page);
  await page.mouse.click(p.x, p.y, { button: 'right' });
  await page.getByTestId('menu-mark-spot').click();
  await expect(page.getByTestId('worklist-spot-row')).toHaveCount(1);
  await page.waitForTimeout(600); // the store's write to IndexedDB
  await page.reload();
  await page.waitForFunction(() => !!(window as unknown as Win).__worklistStore, null, { timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => (window as unknown as Win).__worklistStore.summaries().map(s => s.spots)), { timeout: 15_000 }).toEqual([1]);
});
