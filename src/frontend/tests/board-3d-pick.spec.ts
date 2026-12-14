/**
 * Clicking parts in the 3D view at an angle (2026-12-13). Pick boxes were
 * world-aligned and tagged with their side, so every re-apply of the stack set
 * each box's position.y to the face offset — 0 unexploded — sinking it to the
 * board's mid-plane; an angled click on a part's top found the wrong part 32
 * times of 38 on this board. Clicks aimed at each top part's top centre must
 * find that part from the top, turned, angled and angled-turned (every
 * part on this board is on the face the presets look at).
 */
import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

test.use({ launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } });
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(HERE, '../public/samples/tomu-fpga.kicad_pcb');

const score = (page: Page) => page.evaluate(() => {
  type V = { x: number; y: number; z: number };
  const R = (window as unknown as { __board3d: { renderer: {
    camera: { position: V & { constructor: new () => V } }; target: V; canvas: HTMLCanvasElement;
    partByIndex: Map<number, { box: { getCenter(v: V): V; max: V } }>;
    screenOfWorld(x: number, y: number, z: number): [number, number]; pickAt(x: number, y: number): { part: number | null };
  } } }).__board3d.renderer;
  const rect = R.canvas.getBoundingClientRect();
  let n = 0, ok = 0;
  for (const [idx, e] of R.partByIndex) {
    const c = e.box.getCenter(new R.camera.position.constructor());
    const [sx, sy] = R.screenOfWorld(c.x, e.box.max.y, c.z);
    if (sx < 20 || sy < 120 || sx > rect.width - 20 || sy > rect.height - 20) continue;
    n++; if (R.pickAt(rect.left + sx, rect.top + sy).part === idx) ok++;
  }
  return { n, ok };
});

test('angled clicks find the part under the pointer', async ({ page }) => {
  test.setTimeout(120000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.setInputFiles('[data-testid="file-input"]', FIXTURE);
  await page.waitForFunction(() => (window as unknown as { __boardStore?: { board: unknown } }).__boardStore?.board, null, { timeout: 60000 });
  await page.getByTestId('view3d-btn').click();
  await page.waitForFunction(() => ((window as unknown as { __board3d?: { renderer: { drawnParts: number } } }).__board3d?.renderer.drawnParts ?? 0) > 0, null, { timeout: 60000 });
  type R3 = { view(p: string, a: boolean): void; turnBy(dx: number, dy: number, p: unknown): void; target: { clone(): unknown } };
  for (const [preset, turn] of [['top', 0], ['top', 300], ['iso', 0], ['iso', 250]] as const) {
    await page.evaluate(([preset, turn]) => { const R = (window as unknown as { __board3d: { renderer: R3 } }).__board3d.renderer; R.view(preset, false); if (turn) R.turnBy(turn, 0, R.target.clone()); }, [preset, turn] as const);
    await page.waitForTimeout(600);
    const { n, ok } = await score(page);
    expect(n, `${preset} ${turn}`).toBeGreaterThan(20);
    expect(ok / n, `${preset} turned ${turn}: ${ok}/${n}`).toBeGreaterThanOrEqual(0.95);
  }
});

test('a click on a via lights its net (vias were not clickable)', async ({ page }) => {
  test.setTimeout(120000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.setInputFiles('[data-testid="file-input"]', FIXTURE);
  await page.waitForFunction(() => (window as unknown as { __boardStore?: { board: unknown } }).__boardStore?.board, null, { timeout: 60000 });
  await page.getByTestId('view3d-btn').click();
  await page.waitForFunction(() => ((window as unknown as { __board3d?: { renderer: { drawnParts: number } } }).__board3d?.renderer.drawnParts ?? 0) > 0, null, { timeout: 60000 });
  await page.evaluate(() => (window as unknown as { __view3dStore: { setSettings(p: unknown): void } }).__view3dStore.setSettings({ copperLayers: true, parts: 'off' }));
  await page.waitForTimeout(500);
  const r = await page.evaluate(() => {
    type Via = { x: number; z: number; net: string; l0: number; l1: number };
    const R = (window as unknown as { __board3d: { renderer: {
      view(p: string, a: boolean): void; canvas: HTMLCanvasElement; model: { vias: Via[]; layerNames: string[] }; layerY(i: number, n: number): number;
      screenOfWorld(x: number, y: number, z: number): [number, number]; pickAt(x: number, y: number): { net: string | null };
    } } }).__board3d.renderer;
    R.view('top', false);
    const rect = R.canvas.getBoundingClientRect(); let n = 0, ok = 0;
    for (const v of R.model.vias) {
      if (!v.net) continue;
      // at the via's own mid-height: a blind or buried via sits inside the board, and under perspective the top face's
      // point is beside it
      const nL = R.model.layerNames.length, y = (R.layerY(v.l0, nL) + R.layerY(v.l1, nL)) / 2;
      const [sx, sy] = R.screenOfWorld(v.x, y, v.z);
      if (sx < 20 || sy < 120 || sx > rect.width - 20 || sy > rect.height - 20) continue;
      n++; if (R.pickAt(rect.left + sx, rect.top + sy).net === v.net) ok++;
    }
    return { n, ok };
  });
  expect(r.n).toBeGreaterThan(5);
  expect(r.ok / r.n, `${r.ok}/${r.n}`).toBeGreaterThanOrEqual(0.9);
  await page.evaluate(() => (window as unknown as { __view3dStore: { setSettings(p: unknown): void } }).__view3dStore.setSettings({ copperLayers: false, parts: 'solid' }));
});
