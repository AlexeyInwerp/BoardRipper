import { test, expect, type Page } from '@playwright/test';

const files = [
  { id: 101, path: 'parts/TEST/firmware-a.bin', filename: 'firmware-a.bin', extension: '.bin', file_type: 'bios', size: 4, mod_time: 1, scan_time: 1, board_number: 'TEST', manufacturer: 'Test', model: 'Fixture', format_id: 'BIN', part_count: null, net_count: null, donor_pool: false, has_preview: false, board_manufacturer: 'Test', resolution_status: 'resolved' },
  { id: 102, path: 'parts/TEST/reference-a.svg', filename: 'reference-a.svg', extension: '.svg', file_type: 'image', size: 120, mod_time: 1, scan_time: 1, board_number: 'TEST', manufacturer: 'Test', model: 'Fixture', format_id: 'SVG', part_count: null, net_count: null, donor_pool: false, has_preview: false, board_manufacturer: 'Test', resolution_status: 'resolved' },
  { id: 103, path: 'parts/TEST/firmware-b.bin', filename: 'firmware-b.bin', extension: '.bin', file_type: 'bios', size: 4, mod_time: 1, scan_time: 1, board_number: 'TEST', manufacturer: 'Test', model: 'Fixture', format_id: 'BIN', part_count: null, net_count: null, donor_pool: false, has_preview: false, board_manufacturer: 'Test', resolution_status: 'resolved' },
];

const imageBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>');
const biosBytes = Buffer.from([0x41, 0x42, 0x43, 0x44]);

async function installLibraryApi(page: Page, delayFirstBios = false) {
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

    if (path === '/api/central/setup/status') return route.fulfill({ status: 404, body: 'Not configured' });
    if (path === '/api/health') return json({});
    if (path === '/api/databank/files/stream') {
      const body = [
        JSON.stringify({ type: 'begin', total: files.length, signature: 'preview-fixture-v1' }),
        ...files.map(file => JSON.stringify({ type: 'file', ...file })),
        JSON.stringify({ type: 'done' }),
        '',
      ].join('\n');
      return route.fulfill({ status: 200, contentType: 'application/x-ndjson', body });
    }
    if (path === '/api/databank/stats') return json({ boards: 0, pdfs: 0, bindings: 0, db_size_bytes: 0, last_file_scan_at: 1 });
    if (path === '/api/databank/scan/status') return json({ running: false, scanned: 3, total: 3, added: 3, updated: 0, deleted: 0, errors: 0, duration_ms: 1 });
    if (path === '/api/databank/tree') return json({ name: '/', path: '', children: [{ name: 'parts', path: 'parts', children: [] }] });
    if (path === '/api/databank/donors') return json([]);
    if (path === '/api/config') return json({});

    const detailId = path.startsWith('/api/databank/files/') ? Number(path.split('/').pop()) : NaN;
    if (Number.isFinite(detailId)) {
      const file = files.find(item => item.id === detailId);
      return route.fulfill({ status: file ? 200 : 404, contentType: 'application/json', body: JSON.stringify(file ? { ...file, bindings: [] } : {}) });
    }
    if (path.startsWith('/api/files/path/')) {
      const filePath = decodeURIComponent(path.slice('/api/files/path/'.length));
      if (delayFirstBios && filePath.endsWith('firmware-a.bin')) await new Promise(resolve => setTimeout(resolve, 350));
      if (filePath.endsWith('.svg')) return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: imageBytes });
      if (filePath.endsWith('.bin')) return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: biosBytes });
    }
    return json({});
  });
}

async function openWorkspace(page: Page) {
  await page.addInitScript(() => { try { localStorage.setItem('boardripper-welcome-done', '1'); } catch { /* test isolation */ } });
  await page.goto('/');
  await page.waitForSelector('.library-tabs-row');
  await page.locator('[data-library-tab="workspace"]').click();
  await expect(page.getByRole('button', { name: /firmware-a\.bin/ })).toBeVisible();
}

test.describe('Intelligent Library preview regression', () => {
  test('BIOS viewer loads the selected file data and updates on BIOS switch', async ({ page }) => {
    await installLibraryApi(page);
    await openWorkspace(page);

    await page.getByRole('button', { name: /firmware-a\.bin/ }).click();
    await page.getByRole('button', { name: 'Preview BIOS (read-only)' }).click();
    let viewer = page.getByRole('dialog', { name: 'BIOS read-only viewer' });
    await expect(viewer.getByLabel('BIOS hexadecimal data')).toContainText('41 42 43 44');
    await viewer.getByRole('button', { name: 'Close viewer' }).click();

    await page.getByRole('button', { name: /firmware-b\.bin/ }).click();
    await page.getByRole('button', { name: 'Preview BIOS (read-only)' }).click();
    viewer = page.getByRole('dialog', { name: 'BIOS read-only viewer' });
    await expect(viewer.locator('header')).toContainText('firmware-b.bin');
    await expect(viewer.getByLabel('BIOS hexadecimal data')).toContainText('41 42 43 44');
  });

  test('a delayed BIOS response cannot replace a newly selected image preview', async ({ page }) => {
    await installLibraryApi(page, true);
    await openWorkspace(page);

    await page.getByRole('button', { name: /firmware-a\.bin/ }).click();
    await page.getByRole('button', { name: 'Preview BIOS (read-only)' }).click();

    await page.getByRole('button', { name: /reference-a\.svg/ }).click();
    await page.getByRole('button', { name: 'Preview Image' }).click();
    const imageViewer = page.getByRole('dialog', { name: 'Image viewer' });
    await expect(imageViewer.locator('header')).toContainText('reference-a.svg');

    await page.waitForTimeout(450);
    await expect(page.getByRole('dialog', { name: 'BIOS read-only viewer' })).toHaveCount(0);
    await expect(imageViewer.locator('img')).toHaveAttribute('alt', 'reference-a.svg');
  });
});
