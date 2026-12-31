/**
 * Loading a large library shows progress from the first files on (2026-12-31).
 *
 * On a NAS with a cold disk the panel stood at "0 / 121 (0%)" for 36 s: the
 * total was cut out of the wrong field of the version tag, the server sorted
 * 120,000 rows before it sent the first, and the client held rows back until it
 * had 2,048. A scan was as silent: 51–94 s of walking folders without a number.
 * The server half is Go: handlers/databank_stream_test.go. Mocked server here.
 */
import { test, expect, type Page } from '@playwright/test';

type W = { __drip: { more(): void } };

/** Files 1…n; the stream sends `first` of them, then waits for `__drip.more()`. */
async function open(page: Page, opts: { n?: number; first?: number; scan?: object } = {}) {
  const { n = 0, first = 0, scan = {} } = opts;
  await page.route('**/api/**', (route) => {
    const url = route.request().url();
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.includes('/databank/stats')) return json({ boards: n, pdfs: 0, last_file_scan_at: 5, files_rev: 7, db_size_bytes: 0 });
    if (url.includes('/databank/scan/status')) return json({ running: false, scanned: 0, total: 0, added: 0, updated: 0, deleted: 0, errors: 0, duration_ms: 1, ...scan });
    if (url.includes('/databank/tree')) return json({ name: '/', path: '' });
    if (url.includes('/databank/donors') || url.includes('/databank/files')) return json([]);
    if (url.includes('/api/config')) return json({ _scan_root: '/library' });
    return json({});
  });
  await page.addInitScript(({ n, first }) => {
    localStorage.setItem('boardripper-welcome-done', '1');
    let release = () => {};
    const gate = new Promise<void>(r => { release = r; });
    (window as unknown as W).__drip = { more: () => release() };
    const real = window.fetch;
    window.fetch = (input, init) => {
      if (!String(input instanceof Request ? input.url : input).includes('/databank/files/stream')) return real(input, init);
      const enc = new TextEncoder();
      // Newest first: nothing like the order the list is shown in.
      const row = (i: number) => JSON.stringify({ type: 'file', id: i, path: `Dell/b${String(n - i).padStart(5, '0')}.brd`, filename: `b${String(n - i).padStart(5, '0')}.brd`, file_type: 'board', manufacturer: 'Dell', model: 'X', board_number: 'LA-1' }) + '\n';
      const rows = (a: number, b: number) => { let s = ''; for (let i = a; i < b; i++) s += row(i); return enc.encode(s); };
      return Promise.resolve(new Response(new ReadableStream({
        async start(c) {
          c.enqueue(enc.encode(JSON.stringify({ type: 'begin', signature: `5:${n}:7`, total: n }) + '\n'));
          await new Promise(r => setTimeout(r, 300));
          c.enqueue(rows(0, first));
          await gate;
          c.enqueue(rows(first, n));
          c.enqueue(enc.encode(JSON.stringify({ type: 'done', count: n }) + '\n'));
          c.close();
        },
      }), { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } }));
    };
  }, { n, first });
  await page.goto('/');
  const content = page.locator('.library-content');
  if (!(await content.isVisible())) await page.locator('[data-sidebar-tab="library"]').first().click();
  await page.locator('[data-library-tab="metadata"]').click().catch(() => {});
}

test('the first files count at once, against the real total, and the list ends up sorted', async ({ page }) => {
  await open(page, { n: 5000, first: 100 });
  await expect(page.locator('.library-loadstrip-counter')).toHaveText('100 / 5,000 (2%)', { timeout: 15000 });
  await page.evaluate(() => (window as unknown as W).__drip.more());
  await expect(page.locator('.library-loadstrip')).toHaveCount(0, { timeout: 15000 });
  const names = await page.evaluate(() => (window as unknown as { __databankStore: { files: { filename: string }[] } }).__databankStore.files.map(f => f.filename));
  expect(names).toHaveLength(5000);
  expect(names).toEqual([...names].sort());
});

test('a scan that is still walking the folders says how many files it has found', async ({ page }) => {
  await open(page, { scan: { running: true, found: 41234, phase: 'Walking filesystem', last_file: 'xzz/a.pcb' } });
  await expect(page.locator('.library-statsbar-summary')).toContainText('41,234 found', { timeout: 15000 });
});
