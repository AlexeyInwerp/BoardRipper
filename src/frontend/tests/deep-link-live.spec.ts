/**
 * Deep links and the board lookup against a real server: the scanner files
 * the library, `GET /api/lookup` answers from it, the link opens what it
 * names. Nothing is mocked, so this is the one place the whole chain — file
 * names → scanner → lookup → link → open board — is proved together.
 *
 * Opt-in: it needs the throw-away server of `scripts/lookup-live-server.sh`
 * (public KiCad samples under names that exercise the rules):
 *
 *   scripts/lookup-live-server.sh &
 *   LOOKUP_LIVE=1 VITE_PORT=18184 BACKEND_PORT=11437 npx playwright test tests/deep-link-live.spec.ts
 *
 * Spec: docs/specs/2026-12-19-ticket-links-and-board-lookup.md.
 */
import { test, expect, type Page } from '@playwright/test';

test.skip(!process.env.LOOKUP_LIVE, 'needs scripts/lookup-live-server.sh — set LOOKUP_LIVE=1');

type Win = {
  __boardStore: { activeTab: { fileName: string; selection: { highlightedNet: string | null } } | null };
  __boardRenderer?: { board?: unknown };
};

test.beforeAll(async ({ request }) => {
  // The server starts with an empty index; file the library once.
  const stats = await (await request.get('/api/databank/stats')).json();
  if (stats.boards >= 7) return;
  await request.post('/api/databank/scan');
  await expect.poll(async () => (await (await request.get('/api/databank/stats')).json()).boards, { timeout: 30_000 }).toBe(7);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('boardripper-welcome-done', '1');
      localStorage.setItem('boardripper-firstrun-dismissed', '1');
    } catch { /* ignore */ }
  });
});

async function opened(page: Page): Promise<string> {
  await page.waitForFunction(() => !!(window as unknown as Win).__boardRenderer?.board, null, { timeout: 60_000 });
  return page.evaluate(() => (window as unknown as Win).__boardStore.activeTab!.fileName);
}
const noBoard = (page: Page) => page.evaluate(() => !(window as unknown as Win).__boardStore.activeTab);

test('the server describes its own API', async ({ request }) => {
  const index = await (await request.get('/api')).json();
  expect(index.name).toBe('BoardRipper');
  expect(index.features).toEqual(expect.arrayContaining(['lookup', 'link.q', 'link.first-file', 'worklists']));
  const docs = await request.get('/api/docs');
  expect(docs.headers()['content-type']).toContain('text/markdown');
  expect(await docs.text()).toContain('GET /api/lookup?board=<key>');
});

test('lookup: a board number resolves to its model and files, whatever the spelling', async ({ request }) => {
  for (const key of ['820-02016', '820-02016-A', '820-02016-07']) {
    const r = await (await request.get('/api/lookup', { params: { board: key } })).json();
    expect(r.boards.map((b: { board_number: string }) => b.board_number), key).toEqual(['820-02016']);
    expect(r.boards[0]).toMatchObject({ brand: 'Apple', model_number: 'A2337', match: 'board_number', file_count: 2, in_reference_db: true });
    expect(r.direct.file.filename).toBe('820-02016.kicad_pcb');
    expect(r.direct.of).toBe(2);
  }
});

test('lookup: model data resolves to board numbers; two boards for one model are not guessed', async ({ request }) => {
  const air = await (await request.get('/api/lookup', { params: { q: 'MacBook Air A2337', brand: 'Apple' } })).json();
  expect(air.boards.map((b: { board_number: string }) => b.board_number)).toEqual(['820-02016']);
  expect(air.direct.file.filename).toBe('820-02016.kicad_pcb');

  const pro = await (await request.get('/api/lookup', { params: { q: 'MacBook Pro A2338', brand: 'Apple' } })).json();
  expect(pro.boards.map((b: { board_number: string }) => b.board_number)).toEqual(['820-02020', '820-02773']);
  expect(pro.direct).toBeNull();

  // A model the library has no file of still names its boards.
  const t430 = await (await request.get('/api/lookup', { params: { q: 'ThinkPad T430s', brand: 'Lenovo' } })).json();
  expect(t430.boards.length).toBeGreaterThan(0);
  expect(t430.boards.every((b: { file_count: number }) => b.file_count === 0)).toBe(true);
  expect(t430.direct).toBeNull();
});

test('link: an exact board number opens the first of its files and says there are more', async ({ page }) => {
  await page.goto('/?board=820-02016-a&net=gnd');
  expect(await opened(page)).toBe('820-02016.kicad_pcb');
  await expect.poll(() => page.evaluate(() => (window as unknown as Win).__boardStore.activeTab!.selection.highlightedNet)).toBe('GND');
  await expect(page.locator('.toast', { hasText: /one of 2 files for 820-02016/ })).toBeVisible();
  expect(await page.evaluate(() => location.search)).toBe('');
});

test('link: a number written without its hyphen', async ({ page }) => {
  await page.goto('/?board=nmd711');
  expect(await opened(page)).toBe('HY568_NMD711R20_View.kicad_pcb');
});

test('link: model data that means one board opens it', async ({ page }) => {
  await page.goto('/?q=MacBook%20Air%20A2337&brand=Apple');
  expect(await opened(page)).toBe('820-02016.kicad_pcb');
});

test('link: a model code beside words the file name does not carry', async ({ page }) => {
  await page.goto('/?q=ROG%20Zephyrus%20GA503QS&brand=Asus');
  expect(await opened(page)).toBe('GA503QS_2.0.kicad_pcb');
});

test('link: model data that means two boards opens neither; the search lists both and opens the one picked', async ({ page }) => {
  await page.goto('/?q=MacBook%20Pro%20A2338&brand=Apple');
  await expect(page.locator('.toast', { hasText: /matches more than one board/ })).toBeVisible();
  await expect(page.getByTestId('search-input')).toHaveValue('MacBook Pro A2338');
  const boards = page.getByTestId('search-lookup-board');
  await expect(boards).toHaveCount(2);
  await expect(boards.nth(0)).toHaveAttribute('data-board', '820-02020');
  await expect(boards.nth(1)).toHaveAttribute('data-board', '820-02773');
  expect(await noBoard(page)).toBe(true);
  await boards.nth(1).locator('.toolbar-search-file').click();
  expect(await opened(page)).toBe('A2338 820-02773(M2) boardview.kicad_pcb');
});

test('link: the board key first, the text as fallback', async ({ page }) => {
  await page.goto('/?board=820-99999&q=iPhone%2013%20Pro%20Max');
  expect(await opened(page)).toBe('iPhone13ProMax Boardview.kicad_pcb');
});

test('link: nothing found', async ({ page }) => {
  await page.goto('/?board=NM-A251');
  await expect(page.locator('.toast', { hasText: /nothing in the library matches/ })).toBeVisible();
  await expect(page.getByTestId('search-input')).toHaveValue('NM-A251');
  expect(await noBoard(page)).toBe(true);
});
