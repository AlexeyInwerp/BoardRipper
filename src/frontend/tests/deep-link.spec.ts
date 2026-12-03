/**
 * Deep link: `/?board=<key>&net=<name>` and friends open a library board and
 * light what the link names, through the same path a Library click uses.
 * After rilya888/BoardRipper deae5977 (`board` + `net`); `file`, `part`, `pin`
 * and `side` added 2026-12-03. Spec: docs/specs/2026-12-03-deep-link.md.
 *
 * The library backend is mocked: one board row (the public KiCad sample)
 * answers the file list, the key lookup and the download, so this always runs.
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
  await expect(page.locator('.toast', { hasText: /net "NOPE_NET" not found/ })).toBeVisible();
  expect((await state(page)).net).toBeNull();
});

test('a board key with several files asks for a choice', async ({ page }) => {
  await mockLibrary(page, [ROW, { ...TWIN, manufacturer: 'tomu' }]);
  await page.goto('/?board=tomu&net=GND');
  await expect(page.locator('.toast', { hasText: /2 boardview files/ })).toBeVisible();
  await expect.poll(() => page.evaluate(() => !!(window as unknown as Win).__boardStore.activeTab)).toBe(false);
});
