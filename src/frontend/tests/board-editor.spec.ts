/**
 * The board editor end to end on a public sample: adding, turning (any angle),
 * moving, flipping and deleting parts from the right-click menu and the keys;
 * what a half-typed field may do; and that no edit gets lost on the way to a
 * file (review 2026-12-24).
 */
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'fs';
import path from 'path';

const SAMPLE = path.join(process.cwd(), 'public', 'samples', 'tomu-fpga.kicad_pcb');

async function open(page: Page) {
  await page.goto('/');
  test.skip(await page.waitForFunction(() => !!(window as any).__boardStore && !!(window as any).__boardEditStore, undefined, { timeout: 8000 }).then(() => false, () => true), 'stores are DEV-only globals');
  await page.waitForTimeout(400);
  if (await page.getByTestId('session-restore-prompt').count()) await page.getByTestId('session-discard').click();
  if (!(await page.evaluate(() => !!(window as any).__boardStore.board))) {
    await page.evaluate(async text => { await (window as any).__boardStore.loadFile(new File([text], 'tomu-fpga.kicad_pcb', { lastModified: 1 })); }, readFileSync(SAMPLE, 'utf8'));
  }
  await page.waitForSelector('[data-testid="board-canvas"] canvas');
  if (!(await page.getByTestId('edit-chip').count())) await page.locator('[data-sidebar-tab="edit"]').click();
  await expect(page.getByTestId('edit-chip')).toBeVisible();
  await page.waitForTimeout(600);
  // the loading card and the file's notes lie over the board for a moment
  await page.evaluate(() => { const b = (window as any).__boardStore; for (const x of [...b.toasts]) b.dismissToast(x.id); });
  await page.locator('.load-progress-close, .load-overlay-close').first().click({ timeout: 500 }).catch(() => undefined);
  await expect(page.getByText('Loading board')).toHaveCount(0, { timeout: 8000 });
}
const parts = (page: Page) => page.evaluate(() => (window as any).__boardStore.board.parts.map((p: any) => ({ name: p.name, side: p.side, angle: p.angleDeg ?? 0, x: p.origin.x, y: p.origin.y, value: p.meta?.value, pins: p.pins.length })));
const part = async (page: Page, name: string) => (await parts(page)).find((p: any) => p.name === name);
const select = (page: Page, name: string) => page.evaluate(n => { const b = (window as any).__boardStore; b.selectPart(b.board.parts.findIndex((p: any) => p.name === n)); }, name);
const log = (page: Page) => page.evaluate(() => (window as any).__boardEditStore.history().ops.map((o: any) => o.op));
async function spot(page: Page, fx: number, fy: number) {
  const b = (await page.getByTestId('board-canvas').boundingBox())!;
  return { x: b.x + b.width * fx, y: b.y + b.height * fy };
}

test('right-click adds a part where it was clicked, on the side shown', async ({ page }) => {
  await open(page);
  const n = (await parts(page)).length;
  const at = await spot(page, 0.35, 0.6);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await expect(page.getByTestId('edit-menu')).toBeVisible();
  await page.getByTestId('edit-menu-add-R-0603').click();
  await expect(page.getByTestId('edit-menu')).toHaveCount(0);
  const all = await parts(page);
  expect(all.length).toBe(n + 1);
  expect(all.at(-1)).toMatchObject({ name: 'R9001', pins: 2, side: 'top' });
  await expect(page.getByTestId('edit-part-name')).toHaveValue('R9001');
  // the next one of the same kind comes from P, on the pointer
  await page.keyboard.press('p');
  await expect(page.getByTestId('edit-chip')).toHaveAttribute('data-tool', 'place');
  await expect(page.getByTestId('edit-chip')).toContainText('R9002');
});

test('places diagonally, one after the other, and stops on Escape', async ({ page }) => {
  await open(page);
  await page.getByTestId('edit-tool-place').click();
  await page.getByTestId('edit-place-preset').selectOption('U-SOIC8');
  await page.getByTestId('edit-turn-step').selectOption('45');
  const a = await spot(page, 0.35, 0.6), b = await spot(page, 0.7, 0.6);
  await page.mouse.move(a.x, a.y);
  await expect(page.getByTestId('edit-ghost')).toBeAttached();
  const straight = await page.getByTestId('edit-ghost').locator('path').getAttribute('d');
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await page.keyboard.press('r');
  await expect(page.getByTestId('edit-place-rotation')).toHaveValue('45');
  await expect.poll(() => page.getByTestId('edit-ghost').locator('path').getAttribute('d')).not.toBe(straight);
  await page.mouse.click(a.x, a.y);
  await page.mouse.move(b.x, b.y);
  await page.keyboard.press('Shift+R');
  await page.keyboard.press('Shift+R');
  await page.mouse.click(b.x, b.y);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('edit-ghost')).toHaveCount(0);
  await page.mouse.click(b.x + 40, b.y + 30);
  expect(await log(page)).toEqual(['addPart', 'addPart']);
  // the panel shows them as placed: left turn positive, right turn from the other end
  await select(page, 'IC9001');
  await expect(page.getByTestId('edit-part-angle')).toHaveValue('45');
  await select(page, 'IC9002');
  await expect(page.getByTestId('edit-part-angle')).toHaveValue('315');
});

test('keys: turn, type an angle, flip, pick up, duplicate, delete and undo', async ({ page }) => {
  await open(page);
  await select(page, 'U2');
  const before = (await part(page, 'U2'))!;
  await page.getByTestId('edit-turn-step').selectOption('90');
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  const start = Number(await page.getByTestId('edit-part-angle').inputValue());
  await page.keyboard.press('r');
  await expect(page.getByTestId('edit-part-angle')).toHaveValue(String((start + 90) % 360));
  await page.getByTestId('edit-part-angle').fill('30.5');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('edit-part-angle')).toHaveValue('30.5');
  await page.keyboard.press('f');
  expect((await part(page, 'U2'))!.side).not.toBe(before.side);

  await page.mouse.move((await spot(page, 0.5, 0.5)).x, (await spot(page, 0.5, 0.5)).y);
  await page.keyboard.press('m');
  await expect(page.getByTestId('edit-chip')).toHaveAttribute('data-tool', 'carry');
  const to = await spot(page, 0.6, 0.6);
  await page.mouse.move(to.x, to.y);
  await page.mouse.click(to.x, to.y);
  await expect(page.getByTestId('edit-chip')).toHaveAttribute('data-tool', 'select');
  const moved = (await part(page, 'U2'))!;
  expect(Math.hypot(moved.x - before.x, moved.y - before.y)).toBeGreaterThan(5);

  await select(page, 'U2');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+d' : 'Control+d');
  await expect(page.getByTestId('edit-chip')).toContainText('copy of U2');
  await page.keyboard.press('Escape');

  const n = (await parts(page)).length;
  await select(page, 'U2');
  await page.keyboard.press('Delete');
  expect((await parts(page)).length).toBe(n - 1);
  await page.getByRole('button', { name: 'Undo', exact: true }).last().click();
  expect(await part(page, 'U2')).toBeTruthy();
});

test('the app keeps its own keys and menu while the editor is closed', async ({ page }) => {
  await open(page);
  await page.getByTestId('edit-chip-close').click();
  await expect(page.getByTestId('edit-chip')).toHaveCount(0);
  await select(page, 'U2');
  await page.keyboard.press('Delete');
  await page.keyboard.press('r');
  expect(await log(page)).toEqual([]);
});

test('a typed value goes to the part it was typed for, or nowhere', async ({ page }) => {
  await open(page);
  await select(page, 'R9');
  await page.getByTestId('edit-part-value').fill('10K');
  await select(page, 'U9');                                   // from elsewhere, field still focused
  await expect.poll(async () => (await part(page, 'R9'))!.value).toBe('10K');
  expect((await part(page, 'U9'))!.value).not.toBe('10K');
  // Escape gives up
  await page.getByTestId('edit-part-value').fill('nonsense');
  await page.keyboard.press('Escape');
  expect((await part(page, 'U9'))!.value).not.toBe('nonsense');
  // Tab through a net field takes no suggestion
  const n = (await log(page)).length;
  await select(page, 'U2');
  const net = page.locator('[data-testid^="edit-pin-net-"]').first();
  await net.click();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  expect((await log(page)).length).toBe(n);
  // a KiCad net name is a name
  await net.fill('Net-(U5-Pad3)');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('edit-error')).toHaveCount(0);
});

test('edits survive a reload and a second window', async ({ page, context }) => {
  await open(page);
  await select(page, 'R9');
  await page.getByTestId('edit-part-value').fill('FROM-1');
  await page.keyboard.press('Enter');
  const two = await context.newPage();
  await open(two);
  await expect.poll(async () => (await part(two, 'R9'))!.value).toBe('FROM-1');
  await select(two, 'U9');
  await two.getByTestId('edit-part-value').fill('FROM-2');
  await two.keyboard.press('Enter');
  // the first window hears of it
  await expect.poll(async () => (await part(page, 'U9'))!.value).toBe('FROM-2');
  await page.waitForTimeout(300);
  await two.close();
  await page.reload();
  await open(page);
  await expect.poll(() => log(page)).toHaveLength(2);
  expect((await part(page, 'R9'))!.value).toBe('FROM-1');
  expect((await part(page, 'U9'))!.value).toBe('FROM-2');
});

test('re-parsing the file keeps the edits on it', async ({ page }) => {
  await open(page);
  await select(page, 'R9');
  await page.getByTestId('edit-part-value').fill('KEEP');
  await page.keyboard.press('Enter');
  await page.evaluate(() => (window as any).__boardStore.reparseActiveBoard());
  await expect.poll(async () => (await part(page, 'R9'))!.value).toBe('KEEP');
  expect(await page.evaluate(() => (window as any).__boardEditStore.exportKiCad().text.includes('"KEEP"'))).toBe(true);
});

test('saved means the file is out', async ({ page }) => {
  let fail = true;
  await page.route('**/api/upload', r => (fail ? r.fulfill({ status: 500, body: 'disk full' })
    : r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'renamed', name: 'x (2).kicad_pcb', path: 'incoming/x (2).kicad_pcb', id: 77 }) })));
  await open(page);
  const state = page.getByTestId('edit-save-state');
  await expect(state).toContainText('No edits yet');
  await select(page, 'R9');
  await page.getByTestId('edit-part-value').fill('V1');
  await page.keyboard.press('Enter');
  await expect(state).toContainText('1 edit not in a file yet');
  const toLibrary = page.getByTestId('edit-save-library');
  if (await toLibrary.count()) {
    await toLibrary.click();
    await expect(page.getByText('disk full')).toBeVisible();
    await expect(state).toContainText('1 edit not in a file yet');
    fail = false;
    await toLibrary.click();
    await expect(page.getByText('incoming/x (2).kicad_pcb')).toBeVisible();
    await expect(state).toContainText('Every edit is in the last saved file');
  }
  await select(page, 'R9');
  await page.getByTestId('edit-part-value').fill('V2');
  await page.keyboard.press('Enter');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('edit-export').click()]);
  expect(dl.suggestedFilename()).toMatch(/^tomu-fpga\.edited \d{4}-\d\d-\d\d \d{4}\.kicad_pcb$/);
  await expect(state).toContainText('Every edit is in the last saved file');
  // undone and done differently: the file no longer holds these edits
  await page.getByTestId('edit-undo').click();
  await select(page, 'R9');
  await page.getByTestId('edit-part-value').fill('V3');
  await page.keyboard.press('Enter');
  await expect(state).toContainText('differ from the last saved file');
});
