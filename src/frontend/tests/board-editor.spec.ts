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

async function open(page: Page, file?: { name: string; text: string }) {
  await page.goto('/');
  test.skip(await page.waitForFunction(() => !!(window as any).__boardStore && !!(window as any).__boardEditStore, undefined, { timeout: 8000 }).then(() => false, () => true), 'stores are DEV-only globals');
  await page.waitForTimeout(400);
  if (await page.getByTestId('session-restore-prompt').count()) await page.getByTestId('session-discard').click();
  if (!(await page.evaluate(() => !!(window as any).__boardStore.board))) {
    await page.evaluate(async f => { await (window as any).__boardStore.loadFile(new File([f.text], f.name, { lastModified: 1 })); }, file ?? { name: 'tomu-fpga.kicad_pcb', text: readFileSync(SAMPLE, 'utf8') });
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
const parts = (page: Page) => page.evaluate(() => (window as any).__boardStore.board?.parts.map((p: any) => ({ name: p.name, side: p.side, angle: p.angleDeg ?? 0, x: p.origin.x, y: p.origin.y, value: p.meta?.value, pins: p.pins.length })));
const part = async (page: Page, name: string) => (await parts(page))?.find((p: any) => p.name === name);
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

const draftId = (page: Page) => page.evaluate(() => (window as any).__boardStore.activeTab?.draft?.id as string | undefined);
const openCopy = async (page: Page) => { await page.getByTestId('edit-open-copy').first().click(); await expect.poll(() => draftId(page)).toBeTruthy(); };

test('the first change makes a copy; the original opens clean beside it', async ({ page }) => {
  await open(page);
  const card = page.getByTestId('edit-card');
  await expect(card).toHaveAttribute('data-state', 'file');
  await expect(page.getByTestId('edit-title')).toHaveText('tomu-fpga.kicad_pcb');
  await expect(page.getByTestId('edit-export')).toBeDisabled();
  const before = (await part(page, 'R9'))!.value;
  await select(page, 'R9');
  await page.getByTestId('edit-part-value').fill('EDITED');
  await page.keyboard.press('Enter');
  await expect(card).toHaveAttribute('data-state', 'unsaved');
  await expect(page.getByTestId('edit-title')).toHaveText('tomu-fpga (edited)');
  await expect(page.locator('.dv-default-tab-content', { hasText: 'tomu-fpga (edited)' })).toBeVisible();
  await expect(page.getByTestId('board-tab-unsaved')).toBeVisible();

  await page.getByTestId('edit-open-original').click();
  await expect.poll(() => page.evaluate(() => (window as any).__boardStore.tabs.length)).toBe(2);
  await expect.poll(() => draftId(page)).toBeFalsy();
  await expect.poll(async () => (await part(page, 'R9'))?.value).toBe(before);
  // the original says there is a copy, and leads to it
  await openCopy(page);
  expect((await part(page, 'R9'))!.value).toBe('EDITED');
  expect(await page.evaluate(() => (window as any).__boardStore.tabs.length)).toBe(2);
  // undoing everything leaves the original again, and no copy
  await page.getByTestId('edit-undo').click();
  await expect(card).toHaveAttribute('data-state', 'file');
  await expect(page.getByTestId('board-tab-edited')).toHaveCount(0);
  await expect(page.getByTestId('edit-open-copy')).toHaveCount(0);
});

test('a copy survives a reload and a second window', async ({ page, context }) => {
  await open(page);
  await select(page, 'R9');
  await page.getByTestId('edit-part-value').fill('FROM-1');
  await page.keyboard.press('Enter');
  const two = await context.newPage();
  await open(two);
  expect((await part(two, 'R9'))!.value).not.toBe('FROM-1');   // a file opens as it is
  await openCopy(two);
  await expect.poll(async () => (await part(two, 'R9'))!.value).toBe('FROM-1');
  await select(two, 'U9');
  await two.getByTestId('edit-part-value').fill('FROM-2');
  await two.keyboard.press('Enter');
  // the first window hears of it
  await expect.poll(async () => (await part(page, 'U9'))!.value).toBe('FROM-2');
  await page.waitForTimeout(300);
  await two.close();
  await page.reload();
  // the session brings the copy back, not its original
  await page.getByTestId('session-reopen').click();
  await expect.poll(() => draftId(page)).toBeTruthy();
  await expect.poll(() => log(page)).toHaveLength(2);
  expect((await part(page, 'R9'))!.value).toBe('FROM-1');
  expect((await part(page, 'U9'))!.value).toBe('FROM-2');
  // and without the session it is in the library's group
  await page.evaluate(() => { const b = (window as any).__boardStore; b.closeTab(b.activeTabId); });
  await page.locator('[data-sidebar-tab="library"]').click();
  const row = page.getByTestId('edited-board').filter({ hasText: 'tomu-fpga (edited)' });
  await expect(row).toContainText('tomu-fpga (edited)');
  await expect(row).toContainText('2 changes, only in this browser');
  await row.click();
  await expect.poll(async () => (await part(page, 'U9'))?.value).toBe('FROM-2');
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

test('saved means the file is out, and later saves go into it', async ({ page }) => {
  let answer: { status: number; body: unknown } = { status: 500, body: 'disk full' };
  const sent: string[] = [];
  await page.route('**/api/incoming', r => r.fulfill({ json: { state: 'ok', path: '/library/incoming', container: true } }));
  await page.route('**/api/upload', r => {
    const m = /name="replace"\r\n\r\n(\d+)/.exec(r.request().postDataBuffer()!.toString('latin1'));
    const body = r.request().postDataBuffer()!.toString('latin1'), v = /filename="tomu-fpga \(edited\) v(\d+)\.kicad_pcb"/.exec(body)?.[1];
    // the name, KiCad's revision and our own mark say the same
    expect(body).toContain(`(rev "v${v}")`);
    expect(/BoardRipper\.copy" "\S+ \d+ \S+ v(\d+)"/.exec(body)?.[1]).toBe(v);
    sent.push(`${m ? `replace ${m[1]}` : 'new'} v${v}`);
    return r.fulfill({ status: answer.status, contentType: 'application/json', body: typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body) });
  });
  await open(page);
  const state = page.getByTestId('edit-save-state'), toLibrary = page.getByTestId('edit-save-library');
  await expect(state).toContainText('This file itself is never changed');
  const type = async (v: string) => { await select(page, 'R9'); await page.getByTestId('edit-part-value').fill(v); await page.keyboard.press('Enter'); };
  await type('V1');
  await expect(state).toContainText('1 change kept in this browser, not saved to a file yet');
  test.skip(!(await toLibrary.count()), 'this build has no server');
  await expect(toLibrary).toHaveText('Save to Incoming');
  await toLibrary.click();
  await expect(page.getByText('disk full')).toBeVisible();
  await expect(state).toContainText('1 change kept in this browser');
  await expect(page.getByTestId('edit-next-version')).toHaveText('The next file is v1.');
  answer = { status: 200, body: { status: 'ok', name: 'tomu-fpga (edited) v1.kicad_pcb', path: 'incoming/edited/tomu-fpga (edited) v1.kicad_pcb', id: 77, size: 1000, mod_time: 5 } };
  await toLibrary.click();
  await expect(page.getByText('incoming/edited/tomu-fpga (edited) v1.kicad_pcb')).toBeVisible();
  await expect(page.getByTestId('edit-title')).toHaveText('tomu-fpga (edited) v1');
  await expect(page.getByTestId('board-tab-version')).toHaveText('v1');
  await expect(page.getByTestId('edit-next-version')).toHaveCount(0);
  await expect(state).toContainText('Every change is saved in the library');
  await expect(toLibrary).toBeDisabled();
  await expect(page.getByTestId('edit-log-mark')).toContainText('Saved in the library · v1');
  await expect(page.getByTestId('board-tab-unsaved')).toHaveCount(0);

  await type('V2');
  await expect(state).toContainText('1 change not in the file yet');
  answer = { status: 200, body: { status: 'replaced', name: 'tomu-fpga (edited) v2.kicad_pcb', path: 'incoming/edited/tomu-fpga (edited) v2.kicad_pcb', id: 77, size: 1001, mod_time: 6 } };
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await expect(state).toContainText('Every change is saved in the library');
  // somebody else changed the file: a new one beside it, never over it
  await type('V3');
  answer = { status: 409, body: { status: 'conflict' } };
  await toLibrary.click();
  await expect.poll(() => sent.length).toBe(5);
  expect(sent).toEqual(['new v1', 'new v1', 'replace 77 v2', 'replace 77 v3', 'new v3']);
  await expect(state).toContainText('1 change not in the file yet');
  // what the file has was taken back
  await page.getByTestId('edit-undo').click();
  await page.getByTestId('edit-undo').click();
  await expect(state).toContainText('You took back changes the file still has');
});

test('a long name is cut, its version never', async ({ page }) => {
  await open(page, { name: '820-02098 A2442 MacBook Pro 14 M1 Pro PCB layer rebuilt.kicad_pcb', text: readFileSync(SAMPLE, 'utf8') });
  await select(page, 'R9');
  await page.getByTestId('edit-part-value').fill('V1');
  await page.keyboard.press('Enter');
  await Promise.all([page.waitForEvent('download'), page.getByTestId('edit-export').click()]);
  const seen = async (l: import('@playwright/test').Locator) => {
    await expect(l).toHaveText('v1');
    return l.evaluate(el => {
      const r = el.getBoundingClientRect();
      for (let p = el.parentElement; p; p = p.parentElement) {
        const q = p.getBoundingClientRect();
        if (getComputedStyle(p).overflowX !== 'visible' && (r.right > q.right + 1 || r.left < q.left - 1)) return `cut by ${p.className}`;
      }
      return r.width > 5 ? 'whole' : 'no width';
    });
  };
  expect(await seen(page.getByTestId('edit-title').locator('b'))).toBe('whole');
  expect(await seen(page.getByTestId('board-tab-version'))).toBe('whole');
  await page.locator('[data-sidebar-tab="library"]').click();
  expect(await seen(page.getByTestId('edited-board').locator('b'))).toBe('whole');
  await page.screenshot({ path: test.info().outputPath('long.png') });
});

test('a suggestion is marked on the board and in the saved file', async ({ page }) => {
  await open(page);
  await select(page, 'R9');
  await page.getByTestId('edit-part-value').fill('4K7');
  await page.keyboard.press('Enter');
  await page.getByTestId('edit-part-suggested').check();
  await page.getByTestId('edit-part-suggested-why').fill('measured');
  await page.keyboard.press('Enter');
  const net = await page.evaluate(() => { const b = (window as any).__boardStore; b.focusNet('+3V3'); return b.board.nets.has('+3V3') ? '+3V3' : ''; });
  expect(net).toBe('+3V3');
  await page.getByTestId('edit-net-suggested').check();
  const marks = await page.evaluate(() => { const b = (window as any).__boardStore.board; return { part: b.parts.find((p: any) => p.name === 'R9').meta.suggested, net: b.suggestedNets?.get('+3V3') }; });
  expect(marks).toEqual({ part: 'measured', net: '?' });
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('edit-export').click()]);
  const text = readFileSync((await dl.path())!, 'utf8');
  expect(text).toMatch(/\(net_class "Suggested"[^]*?\(add_net "\+3V3"\)/);
  expect(text).toContain('(property "Suggested" "measured"');
});

test('a downloaded copy brings its history along', async ({ page, browser }, info) => {
  await open(page);
  await select(page, 'R9');
  await page.getByTestId('edit-part-name').fill('R900');
  await page.keyboard.press('Enter');
  await page.getByTestId('edit-part-value').fill('4K7');
  await page.keyboard.press('Enter');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('edit-export').click()]);
  expect(dl.suggestedFilename()).toBe('tomu-fpga (edited) v1.kicad_pcb');
  // the same content again is the same version
  const [twice] = await Promise.all([page.waitForEvent('download'), page.getByTestId('edit-export').click()]);
  expect(twice.suggestedFilename()).toBe('tomu-fpga (edited) v1.kicad_pcb');
  const file = info.outputPath('copy.kicad_pcb');
  await dl.saveAs(file);
  const text = readFileSync(file, 'utf8');
  const load = (p: Page) => p.evaluate(async t => { await (window as any).__boardStore.loadFile(new File([t], 'tomu-fpga (edited) v1.kicad_pcb', { lastModified: 9 })); }, text);

  // here it is the copy itself: everything can be undone
  await page.evaluate(() => { const b = (window as any).__boardStore; b.closeTab(b.activeTabId); });
  await load(page);
  await expect.poll(() => draftId(page)).toBeTruthy();
  await expect.poll(() => log(page)).toHaveLength(2);

  // elsewhere the file says what was done to it, and by a new edit goes on
  const ctx = await browser.newContext(), far = await ctx.newPage();
  await open(far, { name: 'tomu-fpga (edited) v1.kicad_pcb', text });
  const card = far.getByTestId('edit-card');
  await expect(card).toHaveAttribute('data-state', 'saved');
  await expect(card).toContainText('Original tomu-fpga.kicad_pcb is untouched');
  await expect(far.getByTestId('edit-title')).toHaveText('tomu-fpga (edited) v1');
  await expect(card.getByTestId('edit-count')).toHaveText('2');
  await expect(card.getByTestId('edit-log')).toContainText('R9 → R900');
  await expect(far.getByTestId('edit-undo')).toBeDisabled();
  await select(far, 'U9');
  await far.getByTestId('edit-part-value').fill('NEXT');
  await far.keyboard.press('Enter');
  await expect(card.getByTestId('edit-count')).toHaveText('3');
  await expect(card).toHaveAttribute('data-state', 'unsaved');
  const again = await far.evaluate(() => (window as any).__boardEditStore.exportKiCad().fileName);
  expect(again).toBe('tomu-fpga (edited) v2.kicad_pcb');
  await ctx.close();
});

test('a copy KiCad has saved since opens as KiCad left it', async ({ page }) => {
  await open(page);
  await select(page, 'R9');
  await page.getByTestId('edit-part-name').fill('R900');
  await page.keyboard.press('Enter');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByTestId('edit-export').click()]);
  const text = readFileSync((await dl.path())!, 'utf8');
  await page.evaluate(() => { const b = (window as any).__boardStore; b.closeTab(b.activeTabId); });
  // KiCad keeps our properties, the stamp among them, and signs the file itself
  const kicad = text.replace('(generator "boardripper")', '(generator "pcbnew")').replace('"R900"', '"R777"');
  await page.evaluate(async t => { await (window as any).__boardStore.loadFile(new File([t], 'tomu-fpga (edited) v1.kicad_pcb', { lastModified: 9 })); }, kicad);
  await expect.poll(async () => !!(await part(page, 'R777'))).toBe(true);
  expect(await part(page, 'R900')).toBeUndefined();
  expect(await draftId(page)).toBeFalsy();
  await expect(page.getByTestId('edit-card').getByTestId('edit-log')).toContainText('R9 → R900');
});
