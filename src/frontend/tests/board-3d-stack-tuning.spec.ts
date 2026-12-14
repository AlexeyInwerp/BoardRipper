/**
 * 3D settings tuning for the layer stack (2026-12-14, after FlexBV6's "3D
 * Stackup"): Unselected layers (dim of the layers other than the one picked in
 * the Layers tab), Pour opacity, Only the lit net's vias, and an Edge-on camera.
 * Public 4-layer KiCad sample.
 */
import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

test.use({ launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } });
const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(HERE, '../public/samples/tomu-fpga.kicad_pcb');

type R = {
  stack: { layers: { copper: { material: { uniforms: { uAlpha: { value: number } } } } | null; pour: { material: { opacity: number } } | null }[]; vias: { visible: boolean } | null };
  camera: { position: { x: number; y: number; z: number } }; target: { x: number; y: number; z: number };
};
const r3 = (page: Page) => page.evaluate(() => {
  const R = (window as unknown as { __board3d: { renderer: R } }).__board3d.renderer;
  return {
    alphas: R.stack.layers.map(L => L.copper?.material.uniforms.uAlpha.value ?? null),
    pours: R.stack.layers.map(L => L.pour?.material.opacity ?? null),
    vias: R.stack.vias?.visible ?? null,
    elev: (R.camera.position.y - R.target.y) / Math.hypot(R.camera.position.x - R.target.x, R.camera.position.y - R.target.y, R.camera.position.z - R.target.z),
  };
});
const set = (page: Page, p: Record<string, unknown>) => page.evaluate(p => (window as unknown as { __view3dStore?: { setSettings(p: unknown): void } }).__view3dStore!.setSettings(p), p);

test('Unselected layers, Pour opacity, lit-net vias only and Edge-on reach the stack', async ({ page }) => {
  test.setTimeout(120000);
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.setInputFiles('[data-testid="file-input"]', FIXTURE);
  await page.waitForFunction(() => (window as unknown as { __boardStore?: { board: unknown } }).__boardStore?.board, null, { timeout: 60000 });
  await page.getByTestId('view3d-btn').click();
  await page.waitForFunction(() => ((window as unknown as { __board3d?: { renderer: { drawnParts: number } } }).__board3d?.renderer.drawnParts ?? 0) > 0, null, { timeout: 60000 });
  await page.getByTestId('board-3d-settings').click();
  await page.getByTestId('view3d-copperLayers').click();
  if (!(await page.getByTestId('view3d-layerDim').isVisible())) await page.getByTestId('board-3d-settings').click();
  await expect(page.getByTestId('view3d-layerDim')).toBeVisible();
  await expect(page.getByTestId('view3d-pourOpacity')).toBeVisible();
  await page.keyboard.press('Escape');

  // pick layer 0 in the Layers tab: the others take the Unselected-layers strength
  await page.evaluate(() => (window as unknown as { __boardStore: { selectLayer(i: number): void } }).__boardStore.selectLayer(0));
  await set(page, { layerDim: 0.5 });
  await expect.poll(async () => (await r3(page)).alphas.filter(a => a !== null).some(a => Math.abs(a! - 0.5) < 1e-6)).toBe(true);
  await page.evaluate(() => (window as unknown as { __boardStore: { selectLayer(i: number | null): void } }).__boardStore.selectLayer(null));

  // pour opacity: zero hides the fill
  await set(page, { pourOpacity: 0 });
  await expect.poll(async () => (await r3(page)).pours.filter(p => p !== null).every(p => p === 0)).toBe(true);

  // only the lit net's vias
  await set(page, { litViasOnly: true });
  expect((await r3(page)).vias).toBe(true);           // nothing lit: every via shows
  await page.evaluate(() => { const w = window as unknown as { __boardStore: { board: { vias: { net: string }[] }; highlightNet(n: string): void } }; w.__boardStore.highlightNet(w.__boardStore.board.vias.find(v => v.net)!.net); });
  await expect.poll(async () => (await r3(page)).vias).toBe(false);

  // Edge-on: the camera a few degrees above the board's plane
  if (!(await page.getByTestId('view3d-edge').isVisible())) await page.getByTestId('board-3d-settings').click();
  await page.getByTestId('view3d-edge').click();
  await expect.poll(async () => (await r3(page)).elev, { timeout: 5000 }).toBeLessThan(0.15);
  await set(page, { layerDim: 0.2, pourOpacity: 0.35, litViasOnly: false });
});
