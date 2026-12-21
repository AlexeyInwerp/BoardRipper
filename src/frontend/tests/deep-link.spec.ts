/**
 * Deep link: `/?board=<key>&net=<name>`, `/?q=<model data>` and friends open
 * a library board and light what the link names, through the same path a
 * Library click uses. After rilya888/BoardRipper deae5977 (`board` + `net`);
 * `file`, `part`, `pin` and `side` added 2026-12-03
 * (docs/specs/2026-12-03-deep-link.md); the server lookup, "a board with
 * several files opens its first one", `q` and the search fallback 2026-12-19
 * (docs/specs/2026-12-19-ticket-links-and-board-lookup.md).
 *
 * The library backend is mocked: the public KiCad sample answers the file
 * list, the lookup and the download, so this always runs. The mock's lookup
 * is a small stand-in — the real rules are tested in Go (backend/lookup).
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BOARD = path.resolve(HERE, '../../../samples/kicad/tomu-fpga.kicad_pcb');
const BYTES = fs.readFileSync(BOARD);

const ROW = {
  id: 7, path: 'tomu/tomu-fpga.kicad_pcb', filename: 'tomu-fpga.kicad_pcb', extension: '.kicad_pcb',
  file_type: 'board', size: BYTES.length, mod_time: 1700000000, scan_time: 1700000001,
  board_number: 'TOMU-1', manufacturer: 'tomu', model: '', format_id: 'KICAD', part_count: 56, net_count: 60,
  donor_pool: false, has_preview: false, board_manufacturer: '', resolution_status: '',
};
const TWIN = { ...ROW, id: 8, path: 'twin/tomu-fpga-rev2.kicad_pcb', filename: 'tomu-fpga-rev2.kicad_pcb', board_number: 'TWIN', manufacturer: 'twin' };

type Row = typeof ROW;

/** What `GET /api/lookup` answers for these rows: an exact key groups files
 *  by board number; free text finds files by the words in their names. */
function lookupAnswer(rows: Row[], params: URLSearchParams) {
  const file = (r: Row) => ({
    id: r.id, filename: r.filename, path: r.path, file_type: 'board', size: r.size,
    board_number: r.board_number, manufacturer: r.manufacturer, model: r.model, open_url: `/?file=${r.id}`,
  });
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const board = params.get('board');
  const q = params.get('q');
  let hits: Row[] = [];
  let match = 'board_number';
  if (board) {
    hits = rows.filter(r => same(r.board_number, board));
    if (hits.length === 0) {
      hits = rows.filter(r => same(r.manufacturer, board) || same(r.path.split('/')[0], board));
      match = 'library_key';
    }
  } else if (q) {
    const words = q.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
    hits = rows.filter(r => words.every(w => `${r.filename} ${r.board_number} ${r.model}`.toUpperCase().includes(w)));
    // A word that is a board number names that board; anything else is files by name.
    const typed = q.toUpperCase().split(/\s+/);
    const numbered = rows.filter(r => typed.includes(r.board_number.toUpperCase()));
    if (numbered.length === 0) {
      const files = hits.map(file);
      return {
        query: { q }, boards: [], files, file_count: files.length,
        direct: files.length === 1 ? { file: files[0], of: 1 } : null,
      };
    }
    hits = numbered;
  }
  const byNumber = new Map<string, Row[]>();
  for (const r of hits) byNumber.set(r.board_number, [...(byNumber.get(r.board_number) ?? []), r]);
  const boards = [...byNumber.entries()].map(([number, list]) => ({
    board_number: number, in_reference_db: false, match, score: 100,
    files: list.map(file), file_count: list.length, pdfs: [], pdf_count: 0,
    open_url: `/?board=${encodeURIComponent(number)}`,
  }));
  return {
    query: board ? { board } : { q }, boards, files: [], file_count: 0,
    direct: boards.length === 1 ? { file: boards[0].files[0], board_number: boards[0].board_number, of: boards[0].file_count } : null,
  };
}

async function mockLibrary(page: Page, rows = [ROW]) {
  const json = (route: Route, body: unknown) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    const p = url.pathname;
    if (p === '/api/databank/files/stream') {
      const lines = [`{"type":"begin","total":${rows.length},"signature":"t"}`, ...rows.map(r => JSON.stringify({ type: 'file', ...r })), '{"type":"done"}'];
      return route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: lines.join('\n') + '\n' });
    }
    if (p === '/api/databank/stats') return json(route, { boards: rows.length, pdfs: 0, total_files: rows.length, total_size: BYTES.length, last_file_scan_at: 1, db_size: 0 });
    if (p === '/api/databank/scan/status') return json(route, { running: false, scanned: 0, total: 0, added: 0, updated: 0, deleted: 0, errors: 0, duration_ms: 1 });
    if (p === '/api/databank/tree') return json(route, { name: '/', path: '' });
    if (p === '/api/databank/donors') return json(route, []);
    if (p === '/api/lookup') return json(route, lookupAnswer(rows, url.searchParams));
    if (p === '/api/databank/files') {
      const man = url.searchParams.get('manufacturer');
      const ids = url.searchParams.get('ids');
      let out = rows;
      if (man) out = rows.filter(r => r.manufacturer === man);
      if (ids) out = rows.filter(r => ids.split(',').map(Number).includes(r.id));
      return json(route, out);
    }
    const detail = /^\/api\/databank\/files\/(\d+)$/.exec(p);
    if (detail) {
      const r = rows.find(x => x.id === Number(detail[1]));
      return r ? json(route, { ...r, bindings: [] }) : route.fulfill({ status: 404, body: 'no' });
    }
    if (p.startsWith('/api/files/path/')) return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: BYTES });
    if (p === '/api/config') return json(route, { _scan_root: '/library' });
    if (p === '/api/health') return json(route, { ok: true });
    return json(route, {});
  });
  await page.addInitScript(() => { try { localStorage.setItem('boardripper-welcome-done', '1'); } catch { /* ignore */ } });
}

type Win = {
  __boardStore: {
    activeTab: { fileName: string; selection: { partIndex: number | null; pinIndex: number | null; highlightedNet: string | null }; board: { parts: { name: string; pins: { name: string; number?: string }[] }[] } } | null;
    showTop: boolean; showBottom: boolean;
  };
  __boardRenderer?: { board?: unknown };
};

// Everything below reads __boardStore / __boardRenderer, which only a DEV
// build exposes. A deployed production build (`scripts/devdeploy.sh --test`
// points this suite at one) has nothing to read: the spec skips there, as the
// pdf-touch cases that read __pdfStore do. Asked once per worker, in a
// context of its own so the probe leaves nothing in the test's storage.
let devHooks: boolean | null = null;
test.beforeEach(async ({ browser, baseURL }) => {
  if (devHooks === null) {
    const context = await browser.newContext();
    const probe = await context.newPage();
    await probe.goto(baseURL ?? '/');
    devHooks = await probe
      .waitForFunction(() => '__boardStore' in (window as unknown as Record<string, unknown>), null, { timeout: 5_000 })
      .then(() => true, () => false);
    await context.close();
  }
  test.skip(!devHooks, 'the board store is a DEV-only global; this build does not expose it');
});

async function openWith(page: Page, query: string) {
  await page.goto(`/?${query}`);
  await page.waitForFunction(() => !!(window as unknown as Win).__boardRenderer?.board, null, { timeout: 60_000 });
}

const state = (page: Page) => page.evaluate(() => {
  const w = window as unknown as Win;
  const tab = w.__boardStore.activeTab!;
  const sel = tab.selection;
  const part = sel.partIndex != null ? tab.board.parts[sel.partIndex] : null;
  const pin = part && sel.pinIndex != null ? part.pins[sel.pinIndex] : null;
  return { file: tab.fileName, part: part?.name ?? null, pin: pin ? (pin.name || pin.number) : null, net: sel.highlightedNet, top: w.__boardStore.showTop, bottom: w.__boardStore.showBottom, url: location.search };
});

test('board key + net opens the board and lights the net; the parameters leave the address bar', async ({ page }) => {
  await mockLibrary(page);
  await openWith(page, 'board=tomu&net=gnd');
  await expect.poll(async () => (await state(page)).net).toBe('GND');
  const s = await state(page);
  expect(s.file).toBe('tomu-fpga.kicad_pcb');
  expect(s.url).toBe('');
});

test('file id + part + pin selects that pin', async ({ page }) => {
  await mockLibrary(page);
  await openWith(page, 'file=7&part=u1&pin=1');
  await expect.poll(async () => (await state(page)).part).toBe('U1');
  expect((await state(page)).pin).toBe('1');
});

test('side=bottom shows the bottom side', async ({ page }) => {
  await mockLibrary(page);
  await openWith(page, 'board=TOMU-1&side=bottom');
  await expect.poll(async () => (await state(page)).bottom).toBe(true);
  expect((await state(page)).top).toBe(false);
});

test('an unknown net is a toast, not a blank screen', async ({ page }) => {
  await mockLibrary(page);
  await openWith(page, 'board=tomu&net=NOPE_NET');
  await expect(page.locator('.toast', { hasText: /net .NOPE_NET. not found/ })).toBeVisible();
  expect((await state(page)).net).toBeNull();
});

test('a board with several files opens the first one and offers the others', async ({ page }) => {
  await mockLibrary(page, [ROW, { ...TWIN, board_number: 'TOMU-1' }]);
  await openWith(page, 'board=tomu-1&net=GND');
  await expect.poll(async () => (await state(page)).net).toBe('GND');
  expect((await state(page)).file).toBe('tomu-fpga.kicad_pcb');
  const toast = page.locator('.toast', { hasText: /one of 2 files for TOMU-1/ });
  await expect(toast).toBeVisible();
  // "Show all" lists the board's files in the toolbar search.
  await toast.getByRole('button', { name: 'Show all' }).click();
  await expect(page.getByTestId('search-input')).toHaveValue('TOMU-1');
  await expect(page.getByTestId('search-library-file')).toHaveCount(2);
});

test('a key that means two different boards opens neither and lists them in the search', async ({ page }) => {
  await mockLibrary(page, [ROW, { ...TWIN, manufacturer: 'tomu' }]);
  await page.goto('/?board=tomu&net=GND');
  await expect(page.locator('.toast', { hasText: /matches more than one board/ })).toBeVisible();
  await expect(page.getByTestId('search-input')).toHaveValue('tomu');
  // Both files are listed once the library list is in, whichever arrived
  // first: the lookup's rows or the library's own.
  await expect(page.getByTestId('search-library-file')).toHaveCount(2);
  await expect(page.getByTestId('search-lookup-file')).toHaveCount(0);
  expect(await page.evaluate(() => !!(window as unknown as Win).__boardStore.activeTab)).toBe(false);
  expect(await page.evaluate(() => location.search)).toBe('');
});

test('free text that names one file opens it', async ({ page }) => {
  await mockLibrary(page, [ROW, TWIN]);
  await openWith(page, 'q=tomu%20fpga%20rev2&brand=tomu&net=gnd');
  await expect.poll(async () => (await state(page)).net).toBe('GND');
  expect((await state(page)).file).toBe('tomu-fpga-rev2.kicad_pcb');
});

test('free text is the fallback when the board key finds nothing', async ({ page }) => {
  await mockLibrary(page, [ROW, TWIN]);
  await openWith(page, 'board=820-99999&q=rev2');
  expect((await state(page)).file).toBe('tomu-fpga-rev2.kicad_pcb');
});

test('nothing found says so and leaves the text in the search', async ({ page }) => {
  await mockLibrary(page);
  await page.goto('/?q=MacBook%20Pro%20A2338');
  await expect(page.locator('.toast', { hasText: /nothing in the library matches/ })).toBeVisible();
  await expect(page.getByTestId('search-input')).toHaveValue('MacBook Pro A2338');
  expect(await page.evaluate(() => !!(window as unknown as Win).__boardStore.activeTab)).toBe(false);
});

test('the toolbar search lists the boards the lookup finds and opens one', async ({ page }) => {
  // Two files of one board, found by a board number the file names do not carry.
  const A = { ...ROW, board_number: 'NM-D711' };
  const B = { ...TWIN, board_number: 'NM-D711' };
  await mockLibrary(page, [A, B]);
  await page.goto('/');
  await page.getByTestId('search-input').fill('legion nm-d711');
  const board = page.getByTestId('search-lookup-board');
  await expect(board).toHaveCount(1);
  await expect(board).toHaveAttribute('data-board', 'NM-D711');
  await expect(page.getByTestId('search-lookup-board-files')).toHaveText('2 files');
  await board.locator('.toolbar-search-file').click();
  await page.waitForFunction(() => !!(window as unknown as Win).__boardRenderer?.board, null, { timeout: 60_000 });
  expect((await state(page)).file).toBe('tomu-fpga.kicad_pcb');
});
