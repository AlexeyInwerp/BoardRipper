/**
 * Route view ("Route only" ribbon button, 2026-12-12): every trace, via and
 * pour is hidden except the lit net's route, which `renderSelection` draws at
 * its real widths. Nothing lit ⇒ the board draws as usual and a toast says
 * how to pick a route. The connectivity rules are unit-tested in
 * `store/trace-connectivity.test.ts`; this asserts the wiring on a public
 * KiCad sample with traces and vias.
 */
import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(HERE, '../public/samples/tomu-fpga.kicad_pcb');

async function vis(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as {
      __boardRenderer?: { activeScene?: { traceLayerContainers: ({ visible: boolean } | null)[]; surfacesLayer: { visible: boolean } | null; traceLayer: { alpha: number } | null } };
      __boardStore: { traceSolo: boolean; selection: { highlightedNet: string | null } };
    };
    const S = w.__boardRenderer?.activeScene;
    return {
      traces: (S?.traceLayerContainers ?? []).filter(Boolean).map(c => c!.visible),
      surfaces: S?.surfacesLayer ? S.surfacesLayer.visible : null,
      alpha: S?.traceLayer ? S.traceLayer.alpha : 1,
      solo: w.__boardStore.traceSolo,
      net: w.__boardStore.selection.highlightedNet,
    };
  });
}

test('route only: hides the rest of the copper while a net is lit and puts it back', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.setInputFiles('[data-testid="file-input"]', FIXTURE);
  const btn = page.getByTestId('trace-solo-btn');
  await expect(btn).toBeVisible({ timeout: 15000 });
  await expect.poll(async () => (await vis(page)).traces.some(v => v), { timeout: 15000 }).toBe(true);
  const before = await vis(page);

  // On with nothing lit: the board is unchanged and a toast explains.
  await btn.click();
  await expect(btn).toHaveClass(/active/);
  await expect(page.locator('.toast-info', { hasText: /Route view/ })).toBeVisible();
  expect((await vis(page)).traces).toEqual(before.traces);

  // Light a routed net: the scene copper steps aside.
  await page.evaluate(() => {
    const w = window as unknown as { __boardStore: { activeTab: { board: { traces: { net?: string }[] } }; highlightNet(n: string): void } };
    w.__boardStore.highlightNet(w.__boardStore.activeTab.board.traces.find(t => t.net)!.net!);
  });
  await expect.poll(async () => (await vis(page)).traces.every(v => !v)).toBe(true);
  if (before.surfaces !== null) expect((await vis(page)).surfaces).toBe(false);

  // Second press: the rest comes back, dimmed, around the route.
  await btn.click();
  await expect(btn).toHaveAttribute('data-mode', 'dim');
  await expect.poll(async () => (await vis(page)).traces).toEqual(before.traces);
  expect((await vis(page)).alpha).toBeLessThan(0.5);

  // Third: off, exactly what was there before.
  await btn.click();
  await expect(btn).not.toHaveClass(/active/);
  await expect.poll(async () => (await vis(page)).alpha).toBe(1);
  await expect.poll(async () => (await vis(page)).traces).toEqual(before.traces);
});
