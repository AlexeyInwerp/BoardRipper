/**
 * The way of an edited copy through a real server and a second browser: open
 * from the library → change → Save to Incoming → the library's "Edited boards"
 * → save again into the same file → another browser opens it, reads the log
 * and saves on into it → the first browser gets the newer file, and never
 * writes over it. Nothing is mocked.
 *
 * Opt-in, because it writes into the library's incoming folder — run it only
 * against the throw-away server of `scripts/lookup-live-server.sh`, freshly
 * started:
 *
 *   PORT=11437 scripts/lookup-live-server.sh &
 *   BOARDRIPPER_BACKEND_PORT=11437 npx vite --port 18184 --strictPort &
 *   LOOKUP_LIVE=1 VITE_PORT=18184 BACKEND_PORT=11437 npx playwright test tests/board-editor-live.spec.ts
 */
import { test, expect, type APIRequestContext, type Page } from '@playwright/test';

test.skip(!process.env.LOOKUP_LIVE, 'needs scripts/lookup-live-server.sh — set LOOKUP_LIVE=1');

const ORIGINAL = 'GA503QS_2.0.kicad_pcb', COPY = 'GA503QS_2.0 (edited)';

type Row = { id: number; filename: string; path: string; size: number; edited_copy?: string; edited_from?: string };
async function rows(request: APIRequestContext): Promise<Row[]> {
  const text = await (await request.get('/api/databank/files')).text();
  try { const j = JSON.parse(text); return (Array.isArray(j) ? j : j.files) as Row[]; }
  catch { return text.split('\n').filter(Boolean).map(l => JSON.parse(l)).flatMap(x => x.files ?? (x.id ? [x] : [])); }
}
const copies = async (r: APIRequestContext) => (await rows(r)).filter(f => f.edited_copy);

async function start(page: Page) {
  await page.addInitScript(() => { try { localStorage.setItem('boardripper-welcome-done', '1'); localStorage.setItem('boardripper-firstrun-dismissed', '1'); } catch { /* ignore */ } });
  await page.goto('/');
  await page.waitForFunction(() => !!(window as any).__boardEditStore);
  await page.waitForTimeout(500);
  if (await page.getByTestId('session-restore-prompt').count()) await page.getByTestId('session-discard').click();
}
const library = (page: Page) => page.evaluate(() => { const el = document.querySelector<HTMLElement>('[data-sidebar-tab="library"]')!; if (!el.classList.contains('active')) el.click(); });
const edit = (page: Page) => page.evaluate(() => { const el = document.querySelector<HTMLElement>('[data-sidebar-tab="edit"]')!; if (!el.classList.contains('active')) el.click(); });
const value = (page: Page, name: string) => page.evaluate(n => (window as any).__boardStore.board?.parts.find((p: any) => p.name === n)?.meta?.value, name);
async function type(page: Page, name: string, v: string) {
  await page.evaluate(n => { const b = (window as any).__boardStore; b.selectPart(b.board.parts.findIndex((p: any) => p.name === n)); }, name);
  await page.getByTestId('edit-part-value').fill(v);
  await page.keyboard.press('Enter');
  await expect.poll(() => value(page, name)).toBe(v);
}
const save = async (page: Page, state = 'Every change is saved in the library') => {
  await page.getByTestId('edit-save-library').click();
  await expect(page.getByTestId('edit-save-state')).toContainText(state);
};

test.use({ actionTimeout: 8000 });

test('an edited copy goes round: library, second save, another browser, back', async ({ page, browser, request }) => {
  test.setTimeout(120_000);
  if (!(await rows(request)).length) await request.post('/api/databank/scan');
  await expect.poll(async () => (await rows(request)).some(f => f.filename === ORIGINAL), { timeout: 30_000 }).toBe(true);
  expect(await copies(request), 'start the server on a fresh folder').toEqual([]);
  const original = (await rows(request)).find(f => f.filename === ORIGINAL)!;

  // from the library, changed, saved
  await start(page);
  await page.evaluate(id => import('/src/store/file-actions.ts' as string).then((m: any) => m.openLibraryFileById(id)), original.id);
  await edit(page);
  await type(page, 'R9', 'FIRST');
  await save(page);
  let [f, ...more] = await copies(request);
  expect(more).toEqual([]);
  expect(f).toMatchObject({ path: `incoming/edited/${COPY} v1.kicad_pcb`, edited_from: ORIGINAL });
  expect((await rows(request)).find(x => x.id === original.id)!.size).toBe(original.size);

  // listed on top of the library, and the original is marked
  await library(page);
  const entry = page.getByTestId('edited-board');
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText(`${COPY} v1`);
  await expect(entry).toContainText('saved in the library');
  await page.screenshot({ path: test.info().outputPath('library.png') });

  // saved on: the same file under its next number, still one entry
  await edit(page);
  await type(page, 'U9', 'SECOND');
  await save(page);
  const id = f.id;
  [f, ...more] = await copies(request);
  expect(more).toEqual([]);
  expect(f.id).toBe(id);
  expect(f.edited_copy).toMatch(/^\S+ 2 \S+ v2$/);
  expect(f.path).toBe(`incoming/edited/${COPY} v2.kicad_pcb`);
  await library(page);
  await expect(entry).toHaveCount(1);
  await expect(entry).toContainText(`${COPY} v2`);

  // another browser finds it, reads what was done, and goes on in the same file
  const ctx = await browser.newContext(), far = await ctx.newPage();
  await start(far);
  await library(far);
  await expect(far.getByTestId('edited-board')).toHaveCount(1);
  await far.getByTestId('edited-board').click();
  await expect.poll(() => value(far, 'U9')).toBe('SECOND');
  await edit(far);
  await expect(far.getByTestId('edit-card')).toHaveAttribute('data-state', 'saved');
  await expect(far.getByTestId('edit-count')).toHaveText('2');
  await far.screenshot({ path: test.info().outputPath('other-browser.png') });
  await type(far, 'R10', 'THIRD');
  await save(far);
  [f, ...more] = await copies(request);
  expect(more).toEqual([]);
  expect(f.id).toBe(id);
  expect(f.edited_copy).toMatch(/^\S+ 3 \S+ v3$/);
  expect(f.filename).toBe(`${COPY} v3.kicad_pcb`);
  await ctx.close();

  // the first browser: its copy has nothing of its own, so the entry is the file
  await start(page);
  await library(page);
  await expect(entry).toHaveCount(1);
  await entry.click();
  await expect.poll(() => value(page, 'R10')).toBe('THIRD');
  await edit(page);
  await expect(page.getByTestId('edit-count')).toHaveText('3');

  // the file changes behind an open copy: a new file, nothing overwritten
  await type(page, 'R9', 'MINE');
  await page.evaluate(() => { const b = (window as any).__boardEditStore, s = b.sessions.get((window as any).__boardStore.activeTabId); s.saved = { ...s.saved, size: 1 }; });
  await save(page);
  const all = await copies(request);
  expect(all).toHaveLength(2);
  expect(all.find(x => x.id === id)!.edited_copy).toBe(f.edited_copy);
  expect(all.map(x => x.filename).sort()).toEqual([`${COPY} v3.kicad_pcb`, `${COPY} v4.kicad_pcb`]);
});
