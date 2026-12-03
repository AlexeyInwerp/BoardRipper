/**
 * Board side settings (after IvanLev/BoardRipper 36aef600, 2026-12-03):
 *  - renderSettings.bottomFlip decides how a newly opened board turns over.
 *    The default 'vertical' is a top–bottom mirror (what every install had);
 *    'horizontal' turns it over like a page. Measured on screen, so it holds
 *    whatever auto-rotation the board got;
 *  - on a layered board each side shows only its own copper layer's routing
 *    (renderSettings.routingFollowsSide), and turning the setting off shows
 *    every layer again.
 * Public KiCad sample (4 copper layers: F.Cu, In1.Cu, In2.Cu, B.Cu), so this
 * always runs.
 */
import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BOARD = path.resolve(HERE, '../../../samples/kicad/tomu-fpga.kicad_pcb');

type Pt = { x: number; y: number };
interface Probe {
  tabId: number;
  flipAxis: string;
  traceVisible: boolean[];
  screen: Pt[]; // projections of board points W, E, N, S
}

async function open(page: Page, settings: Record<string, unknown> = {}) {
  await page.goto('/');
  const prompt = page.getByTestId('session-restore-prompt');
  if (await prompt.count()) await page.getByTestId('session-discard').click();
  if (Object.keys(settings).length) {
    await page.evaluate((patch) => {
      const rs = (window as unknown as { __renderSettings: { globalSnapshot(): object; applyGlobal(s: object): void } }).__renderSettings;
      rs.applyGlobal({ ...rs.globalSnapshot(), ...patch });
    }, settings);
  }
  await page.getByTestId('file-input').setInputFiles(BOARD);
  await page.waitForFunction(() => !!(window as unknown as { __boardRenderer?: { board?: unknown } }).__boardRenderer?.board, null, { timeout: 60_000 });
  await page.waitForTimeout(300);
}

async function probe(page: Page): Promise<Probe> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __boardStore: { activeTabId: number; flipAxis: string; activeTab: { board: { bounds: { minX: number; minY: number; maxX: number; maxY: number } } } };
      __boardRenderer: { activeScene: {
        root: { toGlobal(p: Pt): Pt };
        traceLayerContainers: ({ visible: boolean } | null)[];
      } };
    };
    type Pt = { x: number; y: number };
    const b = w.__boardStore.activeTab.board.bounds;
    const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
    const S = w.__boardRenderer.activeScene;
    const pts: Pt[] = [{ x: b.minX, y: cy }, { x: b.maxX, y: cy }, { x: cx, y: b.minY }, { x: cx, y: b.maxY }];
    return {
      tabId: w.__boardStore.activeTabId,
      flipAxis: w.__boardStore.flipAxis,
      traceVisible: S.traceLayerContainers.filter(Boolean).map(c => c!.visible),
      screen: pts.map(p => { const g = S.root.toGlobal(p); return { x: g.x, y: g.y }; }),
    };
  });
}

const setSide = (page: Page, tabId: number, top: boolean, bottom: boolean) =>
  page.evaluate(([id, t, bt]) => (window as unknown as {
    __boardStore: { setSideVisibility(id: number, t: boolean, b: boolean): void };
  }).__boardStore.setSideVisibility(id as number, t as boolean, bt as boolean), [tabId, top, bottom]);

/** Screen vectors W→E and N→S of the board on the top side and the bottom side. */
async function flipVectors(page: Page) {
  const top = await probe(page);
  await setSide(page, top.tabId, false, true);
  await expect.poll(async () => JSON.stringify((await probe(page)).screen)).not.toBe(JSON.stringify(top.screen));
  const bottom = await probe(page);
  return [[0, 1], [2, 3]].map(([a, b]) => ({
    top: { x: top.screen[b].x - top.screen[a].x, y: top.screen[b].y - top.screen[a].y },
    bottom: { x: bottom.screen[b].x - bottom.screen[a].x, y: bottom.screen[b].y - bottom.screen[a].y },
  }));
}

test('by default the bottom side is a top–bottom mirror of the top', async ({ page }) => {
  await open(page);
  for (const v of await flipVectors(page)) {
    // A top–bottom mirror negates the vertical component and keeps the horizontal one.
    expect(v.bottom.x).toBeCloseTo(v.top.x, 0);
    expect(v.bottom.y).toBeCloseTo(-v.top.y, 0);
  }
});

test('with bottomFlip = horizontal the bottom side is a left–right mirror', async ({ page }) => {
  await open(page, { bottomFlip: 'horizontal' });
  for (const v of await flipVectors(page)) {
    expect(v.bottom.x).toBeCloseTo(-v.top.x, 0);
    expect(v.bottom.y).toBeCloseTo(v.top.y, 0);
  }
});

test('each side shows only its own layer’s routing', async ({ page }) => {
  await open(page);
  const top = await probe(page);
  // Containers in layer order: F.Cu, In1.Cu, In2.Cu, B.Cu. Inner layers start
  // hidden (switchable in the Layers tab).
  expect(top.traceVisible).toEqual([true, false, false, false]);

  await setSide(page, top.tabId, false, true);
  await expect.poll(async () => (await probe(page)).traceVisible).toEqual([false, false, false, true]);

  await setSide(page, top.tabId, true, true);                 // both sides
  await expect.poll(async () => (await probe(page)).traceVisible).toEqual([true, false, false, true]);

  // The Layers tab says so and offers the setting.
  await page.locator('.board-sidebar-toggle').first().click();
  await page.locator('[data-board-tab="layers"]').first().click();
  await expect(page.getByTestId('layers-side-hint')).toBeVisible();

  // Setting off: the side no longer decides — both outer layers show on Top.
  await setSide(page, top.tabId, true, false);
  await page.evaluate(() => {
    const rs = (window as unknown as { __renderSettings: { globalSnapshot(): object; applyGlobal(s: object): void } }).__renderSettings;
    rs.applyGlobal({ ...rs.globalSnapshot(), routingFollowsSide: false });
  });
  await expect.poll(async () => (await probe(page)).traceVisible).toEqual([true, false, false, true]);
  await expect(page.getByTestId('layers-side-hint')).toHaveCount(0);
});

test('with the setting off a fresh board opens with every layer on', async ({ page }) => {
  await open(page, { routingFollowsSide: false });
  expect((await probe(page)).traceVisible).toEqual([true, true, true, true]);
});
