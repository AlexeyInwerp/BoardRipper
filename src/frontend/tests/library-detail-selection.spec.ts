/**
 * The Library's detail pane shows the selected file, whatever order the
 * answers arrive in. It used to show whichever answer came last: two quick
 * clicks on a slow server left the first file's details under the second
 * row, and so did any request about a file nobody had selected.
 * Backend mocked at the route level.
 */
import { test, expect, type Page, type Route } from '@playwright/test';

type Store = {
  files: unknown[];
  fetchFileDetail(id: number): Promise<{ id: number } | null>;
};
const NAMES = ['slow.pdf', 'quick.pdf', 'other.pdf', 'broken.pdf'];
const [SLOW, QUICK, OTHER, BROKEN] = [1, 2, 3, 4];

async function openLibrary(page: Page): Promise<{ answerSlow: () => void }> {
  let answerSlow = () => {};
  const slow = new Promise<void>(resolve => { answerSlow = resolve; });
  const json = (route: Route, body: unknown, status = 200) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const files = NAMES.map((name, i) => ({
    id: i + 1, path: `Lib/${name}`, filename: name, extension: '.pdf', file_type: 'pdf',
    size: 1000, mod_time: 1, scan_time: 1, donor_pool: false, has_preview: false,
  }));
  await page.route('**/api/**', route => json(route, { error: 'not mocked' }, 404));
  await page.route('**/api/config', route => json(route, { _scan_root: '/library' }));
  await page.route('**/api/databank/stats', route => json(route, { boards: 0, pdfs: files.length, bindings: 0, db_size_bytes: 1, last_file_scan_at: 1700000000 }));
  await page.route('**/api/databank/scan/status', route => json(route, { running: false, scanned: 0, total: 0, added: 0, updated: 0, deleted: 0, errors: 0, duration_ms: 0 }));
  await page.route('**/api/databank/files/stream', route => route.fulfill({
    status: 200, contentType: 'application/x-ndjson',
    body: `{"type":"begin","total":${files.length},"signature":"s1"}\n` + files.map(f => JSON.stringify({ type: 'file', ...f })).join('\n') + '\n{"type":"done"}\n',
  }));
  await page.route('**/api/databank/files', route => json(route, files));
  await page.route(/\/api\/databank\/files\/\d+$/, async route => {
    const id = Number(route.request().url().split('/').pop());
    if (id === BROKEN) return json(route, { error: 'boom' }, 500);
    if (id === SLOW) await slow;
    return json(route, { ...files[id - 1], bindings: [] });
  });
  await page.route('**/api/databank/tree', route => json(route, { name: '/', path: '', children: [{ name: 'Lib', path: 'Lib', file_ids: files.map(f => f.id) }] }));
  await page.route('**/api/databank/donors', route => json(route, []));

  await page.goto('/');
  await page.click('[data-sidebar-tab="library"]');
  if (!(await page.locator('.library-panel').isVisible())) await page.click('[data-sidebar-tab="library"]');
  await page.waitForFunction(n =>
    (window as unknown as { __databankStore?: Store }).__databankStore?.files.length === n, NAMES.length, { timeout: 15000 });
  await page.click('[data-library-tab="folders"]');
  const rows = page.locator('.library-panel .library-file-row');
  if (await rows.count() === 0) await page.locator('.library-panel').getByText('Lib', { exact: true }).click();
  await expect(rows).toHaveCount(NAMES.length);
  return { answerSlow };
}

/** Click the file's row, as a user does. */
const select = (page: Page, id: number) =>
  page.locator('.library-panel .library-file-row', { hasText: NAMES[id - 1] }).first().click();

test('a late answer for the file clicked before does not replace the selected one', async ({ page }) => {
  const { answerSlow } = await openLibrary(page);
  const pane = page.getByTestId('library-detail');

  await select(page, SLOW);
  await select(page, QUICK);
  await expect(pane).toContainText('quick.pdf');

  const late = page.waitForResponse(r => r.url().endsWith(`/api/databank/files/${SLOW}`));
  answerSlow();
  await (await late).finished();
  await page.waitForTimeout(200);
  await expect(pane).toContainText('quick.pdf');
  await expect(pane).not.toContainText('slow.pdf');
});

test('asking about another file returns it and leaves the pane alone', async ({ page }) => {
  await openLibrary(page);
  const pane = page.getByTestId('library-detail');
  await select(page, QUICK);
  await expect(pane).toContainText('quick.pdf');

  const got = await page.evaluate(i =>
    (window as unknown as { __databankStore: Store }).__databankStore.fetchFileDetail(i), OTHER);
  expect(got?.id).toBe(OTHER);
  await page.waitForTimeout(100);
  await expect(pane).toContainText('quick.pdf');
});

test('a file whose details cannot be read shows none, not the previous one', async ({ page }) => {
  await openLibrary(page);
  const pane = page.getByTestId('library-detail');
  await select(page, QUICK);
  await expect(pane).toContainText('quick.pdf');
  await select(page, BROKEN);
  await expect(pane).toHaveCount(0);
});
