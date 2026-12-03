/**
 * Search tab: sort and group the component list.
 *
 * Two pills in the Components header open one menu; the choice is kept per
 * viewer. Reference order is natural (R2 before R10), a grouping shows
 * fold-able group heads with a count, and a typed query also matches a part's
 * value. After IvanLev/BoardRipper 35a140bf / 1ad58ef7, UI re-done.
 *
 * Uses the checked-in KiCad sample, so it always runs.
 */
import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const BOARD = path.resolve(here, '../../../samples/kicad/tomu-fpga.kicad_pcb');

async function openSearchTab(page: Page) {
  await page.goto('/');
  // After a reload the session-restore dialog offers the previous board back; decline and reopen.
  const prompt = page.getByTestId('session-restore-prompt');
  if (await prompt.count()) await page.getByTestId('session-discard').click();
  await page.getByTestId('file-input').setInputFiles(BOARD);
  await page.waitForFunction(() => !!(window as unknown as { __boardRenderer?: { board?: unknown } }).__boardRenderer?.board, null, { timeout: 30_000 });
  await page.locator('.board-sidebar-toggle').first().click();
  await page.locator('[data-board-tab="search"]').first().click();
  await expect(page.getByTestId('search-order-sort')).toBeVisible();
}

const names = (page: Page) => page.locator('.search-section').first().locator('.part-item .result-name').allInnerTexts();

test.describe('search tab order', () => {
  test('reference order is natural and the pills show the choice', async ({ page }) => {
    await openSearchTab(page);
    const list = await names(page);
    const r = list.filter(n => /^R\d+$/.test(n));
    expect(r.length).toBeGreaterThan(2);
    const sorted = [...r].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    expect(r).toEqual(sorted);
    await expect(page.getByTestId('search-order-sort')).toHaveText(/Reference/);
    await expect(page.getByTestId('search-order-group')).toHaveText(/Group/);
    await expect(page.getByTestId('search-order-group')).not.toHaveClass(/\bon\b/);
  });

  test('pin-count sort leads with the biggest part', async ({ page }) => {
    await openSearchTab(page);
    await page.getByTestId('search-order-sort').click();
    await expect(page.getByTestId('search-order-menu')).toBeVisible();
    await page.getByTestId('search-sort-pins').click();
    const pins = await page.locator('.search-section').first().locator('.part-item .result-pins').allInnerTexts();
    const counts = pins.map(s => Number(/\d+/.exec(s)![0]));
    for (let i = 1; i < counts.length; i++) expect(counts[i - 1]).toBeGreaterThanOrEqual(counts[i]);
    await expect(page.getByTestId('search-order-sort')).toHaveText(/Pin count/);
    await expect(page.getByTestId('search-order-sort')).toHaveClass(/\bon\b/);
  });

  test('grouping by value shows fold-able heads with counts, the value not repeated in rows', async ({ page }) => {
    await openSearchTab(page);
    await page.getByTestId('search-order-group').click();
    await page.getByTestId('search-group-value').click();
    const groups = page.getByTestId('part-group');
    const n = await groups.count();
    expect(n).toBeGreaterThan(2);
    // Counts add up to the Components count.
    const counts = await page.getByTestId('part-group-count').allInnerTexts();
    const total = Number(await page.locator('.search-section').first().locator('.search-section-count').first().innerText());
    expect(counts.map(Number).reduce((a, b) => a + b, 0)).toBe(total);
    // The grouped field is in the head, not in every row.
    const first = groups.first();
    const head = await first.locator('.search-group-name').innerText();
    const rowValues = await first.locator('.part-item .result-value').allInnerTexts();
    expect(rowValues).not.toContain(head);
    // Folding hides the rows, the head stays, the count stays.
    const before = await first.locator('.part-item').count();
    expect(before).toBeGreaterThan(0);
    await first.locator('.search-group-head').click();
    await expect(first.locator('.part-item')).toHaveCount(0);
    await expect(first.getByTestId('part-group-count')).toHaveText(String(before));
    await expect(page.getByTestId('search-order-group')).toHaveClass(/\bon\b/);
  });

  test('the choice survives a reload', async ({ page }) => {
    await openSearchTab(page);
    await page.getByTestId('search-order-group').click();
    await page.getByTestId('search-group-prefix').click();
    await expect(page.getByTestId('search-order-group')).toHaveText(/Type/);
    await openSearchTab(page);
    await expect(page.getByTestId('search-order-group')).toHaveText(/Type/);
    await expect(page.getByTestId('part-group').first()).toBeVisible();
  });

  test('a typed query matches the value too', async ({ page }) => {
    await openSearchTab(page);
    // D5V0L1B2LP3-7 is the value of six diodes on this board; no refdes contains it.
    await page.locator('.search-tab-input').fill('D5V0L1B2');
    const list = await names(page);
    expect(list.length).toBe(6);
    expect(list.every(n => /^D\d+$/.test(n))).toBe(true);
    await expect(page.getByTestId('search-part-value').first()).toContainText('D5V0L1B2LP3-7');
  });
});
