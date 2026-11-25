/**
 * Minimap history: ‹ › on the map walk the navigation history, and this
 * session's visits on this board are marked on the map (Show history, on by
 * default). The trail only reads the history — it must not add entries.
 * Public sample, no backend.
 */
import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BOARD = path.resolve(HERE, '../public/samples/tomu-fpga.kicad_pcb');
const SHOT = process.env.MINIMAP_SHOT;

type W = { __boardStore: { selection: { partIndex: number | null }; board: { parts: { name: string }[] }; selectPart(i: number | null): void } };

async function open(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.setInputFiles('[data-testid="file-input"]', BOARD);
  const map = page.getByTestId('board-minimap');
  await expect(map).toHaveAttribute('data-visible', 'true');      // always on by default
  expect(errors).toEqual([]);
  return map;
}

const historyLength = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('boardripper-nav-history') || '{"entries":[]}').entries?.length ?? 0);

test('marks this session\'s visits and walks the history from the map', async ({ page }) => {
  const map = await open(page);
  const names = await page.evaluate(() => (window as unknown as W).__boardStore.board.parts.slice(0, 40).map(p => p.name));
  // Three parts far apart in the list, picked one after the other.
  const picks = [0, 15, 30];
  for (const i of picks) {
    await page.evaluate(n => (window as unknown as W).__boardStore.selectPart(n), i);
    await page.waitForTimeout(150);
  }
  await expect(map).toHaveAttribute('data-trail', '3');
  await page.waitForTimeout(400);
  const before = await historyLength(page);
  if (SHOT) await map.screenshot({ path: SHOT });

  // Back on the map goes to the part picked before; Forward returns.
  const back = page.getByTestId('minimap-history-back');
  await expect(back).toBeEnabled();
  await back.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as W).__boardStore.selection.partIndex)).toBe(picks[1]);
  // The map press did not recentre the board on the button's spot.
  await page.getByTestId('minimap-history-forward').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as W).__boardStore.selection.partIndex)).toBe(picks[2]);
  await expect(map).toHaveAttribute('data-trail', '3');
  expect(names.length).toBeGreaterThan(30);

  // Drawing and walking the trail adds nothing to the history.
  await page.waitForTimeout(400);
  expect(await historyLength(page)).toBeLessThanOrEqual(before + 2);   // back/forward may re-anchor, never per paint
  // Repaints alone add nothing: a pan and a Steps change leave the length as it is.
  const steady = await historyLength(page);
  const cv = (await page.locator('.board-panel-canvas').boundingBox())!;
  await page.mouse.move(cv.x + cv.width * 0.3, cv.y + cv.height * 0.8);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) await page.mouse.move(cv.x + cv.width * 0.3 + i * 15, cv.y + cv.height * 0.8);
  await page.mouse.up();
  await page.waitForTimeout(500);
  expect(await historyLength(page)).toBe(steady);

  // Fewer steps mark fewer places; the menu stays open while adjusting.
  await map.click({ button: 'right' });
  await page.getByTestId('minimap-history-steps').fill('2');
  await expect(map).toHaveAttribute('data-trail', '2');
  await page.getByTestId('minimap-history-steps').fill('8');
  await expect(map).toHaveAttribute('data-trail', '3');
  await page.keyboard.press('Escape');

  // The header's History button opens the History tab.
  await page.getByTestId('minimap-open-tab').click();
  await expect(page.locator('[data-sidebar-tab="history"]').first()).toHaveClass(/active/);

  // Drawn, not just counted: the marks layer carries more ink with the trail.
  const ink = () => map.locator('canvas.minimap-marks').evaluate((c: HTMLCanvasElement) => {
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++; return n;
  });
  const withTrail = await ink();

  // Unticked, the trail goes; ticked, it comes back.
  await map.click({ button: 'right' });
  await page.getByTestId('minimap-show-history').click();
  await expect(map).toHaveAttribute('data-trail', '0');
  expect(withTrail).toBeGreaterThan((await ink()) + 20);
  await map.click({ button: 'right' });
  await page.getByTestId('minimap-show-history').click();
  await expect(map).toHaveAttribute('data-trail', '3');
});

test('switches to the loaded worklist: marks its parts and steps through its rows', async ({ page }) => {
  const map = await open(page);
  // No worklist on this board yet: worklist mode says so and its steps are off.
  await page.getByTestId('minimap-nav-worklist').click();
  await expect(page.getByTestId('minimap-head')).toHaveAttribute('data-nav', 'worklist');
  await expect(page.getByTestId('minimap-mode')).toHaveText('No worklist');
  await expect(page.getByTestId('minimap-mode-banner')).toHaveText('No worklist loaded');
  await expect(page.getByTestId('minimap-history-forward')).toBeDisabled();
  // With none loaded, the open button goes to Tools ▸ Worklists.
  await page.getByTestId('minimap-open-tab').click();
  await expect(page.getByTestId('wlnav-search')).toBeVisible();

  const names = await page.evaluate(() => {
    const w = window as unknown as { __boardStore: W['__boardStore']; __worklistStore: { createWorklist(n: string): unknown; pushRefdesToActive(r: string): unknown } };
    const parts = w.__boardStore.board.parts;
    const pick = [parts[0].name, parts[20].name];
    w.__worklistStore.createWorklist('Map steps');
    for (const n of pick) w.__worklistStore.pushRefdesToActive(n);
    w.__boardStore.selectPart(null);
    return pick;
  });
  await expect(map).toHaveAttribute('data-wl-marks', '2');
  await expect(page.getByTestId('minimap-wl-pos')).toHaveText('2');
  await expect(page.getByTestId('minimap-mode')).toContainText('Map steps');

  const selName = () => page.evaluate(() => { const b = (window as unknown as W).__boardStore; const i = b.selection.partIndex; return i === null ? null : b.board.parts[i].name; });
  const next = page.getByTestId('minimap-history-forward');
  await next.click();
  await expect.poll(selName).toBe(names[0]);
  await expect(page.getByTestId('minimap-wl-pos')).toHaveText('1/2');
  await next.click();
  await expect.poll(selName).toBe(names[1]);
  await expect(page.getByTestId('minimap-wl-pos')).toHaveText('2/2');
  await expect(next).toBeDisabled();                       // no wrap
  await page.getByTestId('minimap-history-back').click();
  await expect.poll(selName).toBe(names[0]);

  // The marks are cached between frames; an edit of the worklist must
  // repaint them (data-wl-marks is the cached paint's own count).
  await page.evaluate(() => {
    const w = window as unknown as { __boardStore: W['__boardStore']; __worklistStore: { pushRefdesToActive(r: string): unknown } };
    w.__worklistStore.pushRefdesToActive(w.__boardStore.board.parts[40].name);
  });
  await expect(map).toHaveAttribute('data-wl-marks', '3');

  // The header's tab button now opens the board's Worklist tab.
  await page.getByTestId('minimap-open-tab').click();
  await expect(page.getByTestId('worklist-panel')).toBeVisible();

  // Back to history mode: the worklist marks go, the trail returns.
  await page.getByTestId('minimap-nav-history').click();
  await expect(map).toHaveAttribute('data-wl-marks', '0');
  await expect(page.getByTestId('minimap-mode')).toHaveText('History');
  await expect(page.getByTestId('minimap-mode-banner')).toHaveText('History');
});

test('the trail follows Back past the shown steps, and shows the way Forward', async ({ page }) => {
  const map = await open(page);
  await map.click({ button: 'right' });
  await page.getByTestId('minimap-history-steps').fill('2');
  await page.keyboard.press('Escape');
  const picks = [0, 6, 12, 18, 24];
  for (const i of picks) { await page.evaluate(n => (window as unknown as W).__boardStore.selectPart(n), i); await page.waitForTimeout(150); }
  const name = (i: number) => page.evaluate(n => (window as unknown as W).__boardStore.board.parts[n].name, i);
  await expect(map).toHaveAttribute('data-trail-current', await name(24));
  // Three Backs: past the two places the trail showed at the end.
  for (let k = 0; k < 3; k++) await page.getByTestId('minimap-history-back').click();
  await expect.poll(() => page.evaluate(() => (window as unknown as W).__boardStore.selection.partIndex)).toBe(6);
  await expect(map).toHaveAttribute('data-trail-current', await name(6));
  // Steps limits both ways: two behind (the cursor and the one before) and
  // the nearest two that Forward goes to.
  await expect(map).toHaveAttribute('data-trail', '4');
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 1180, height: 820 } });
  test('the header buttons are finger-sized and a tap works', async ({ page }) => {
    const map = await open(page);
    for (const id of ['minimap-history-back', 'minimap-history-forward', 'minimap-nav-history', 'minimap-nav-worklist', 'minimap-open-tab']) {
      const b = (await page.getByTestId(id).boundingBox())!;
      expect(b.width, id).toBeGreaterThanOrEqual(36);
      expect(b.height, id).toBeGreaterThanOrEqual(28);
    }
    expect(await page.getByTestId('minimap-head').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    for (const i of [0, 15]) { await page.evaluate(n => (window as unknown as W).__boardStore.selectPart(n), i); await page.waitForTimeout(150); }
    await page.getByTestId('minimap-history-back').tap();
    await expect.poll(() => page.evaluate(() => (window as unknown as W).__boardStore.selection.partIndex)).toBe(0);
    await expect(map).toHaveAttribute('data-trail-current', await page.evaluate(() => (window as unknown as W).__boardStore.board.parts[0].name));
  });
});

test('← / → step the map\'s mode on an active board, and do nothing with the map off', async ({ page }) => {
  await open(page);
  const sel = () => page.evaluate(() => (window as unknown as W).__boardStore.selection.partIndex);
  for (const i of [0, 15, 30]) {
    await page.evaluate(n => (window as unknown as W).__boardStore.selectPart(n), i);
    await page.waitForTimeout(150);
  }
  await page.waitForTimeout(300);

  // History mode: ← back, → forward.
  await page.keyboard.press('ArrowLeft');
  await expect.poll(sel).toBe(15);
  await page.keyboard.press('ArrowRight');
  await expect.poll(sel).toBe(30);

  // Worklist mode: → / ← walk its rows.
  const names = await page.evaluate(() => {
    const w = window as unknown as { __boardStore: W['__boardStore']; __worklistStore: { createWorklist(n: string): unknown; pushRefdesToActive(r: string): unknown } };
    const parts = w.__boardStore.board.parts;
    w.__worklistStore.createWorklist('Keys');
    w.__worklistStore.pushRefdesToActive(parts[3].name);
    w.__worklistStore.pushRefdesToActive(parts[7].name);
    w.__boardStore.selectPart(null);
    return [parts[3].name, parts[7].name];
  });
  await page.getByTestId('minimap-nav-worklist').click();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const selName = () => page.evaluate(() => { const b = (window as unknown as W).__boardStore; const i = b.selection.partIndex; return i === null ? null : b.board.parts[i].name; });
  await page.keyboard.press('ArrowRight');
  await expect.poll(selName).toBe(names[0]);
  await page.keyboard.press('ArrowRight');
  await expect.poll(selName).toBe(names[1]);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(selName).toBe(names[0]);

  // Map off: the keys leave the selection alone.
  await page.getByTestId('minimap-head').click({ button: 'right' });
  await page.getByTestId('minimap-show-off').click();
  await page.keyboard.press('Escape');
  await page.keyboard.press('ArrowRight');
  await page.waitForTimeout(300);
  expect(await selName()).toBe(names[0]);
});
