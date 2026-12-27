import { test, expect, type Page } from '@playwright/test';

const files = [
  { id: 101, path: 'parts/TEST/firmware-a.bin', filename: 'firmware-a.bin', extension: '.bin', file_type: 'bios', size: 4, mod_time: 1, scan_time: 1, board_number: 'TEST', manufacturer: 'Test', model: 'Fixture', format_id: 'BIN', part_count: null, net_count: null, donor_pool: false, has_preview: false, board_manufacturer: 'Test', resolution_status: 'resolved' },
  { id: 102, path: 'parts/TEST/reference-a.svg', filename: 'reference-a.svg', extension: '.svg', file_type: 'image', size: 120, mod_time: 1, scan_time: 1, board_number: 'TEST', manufacturer: 'Test', model: 'Fixture', format_id: 'SVG', part_count: null, net_count: null, donor_pool: false, has_preview: false, board_manufacturer: 'Test', resolution_status: 'resolved' },
  { id: 103, path: 'parts/TEST/firmware-b.bin', filename: 'firmware-b.bin', extension: '.bin', file_type: 'bios', size: 4, mod_time: 1, scan_time: 1, board_number: 'TEST', manufacturer: 'Test', model: 'Fixture', format_id: 'BIN', part_count: null, net_count: null, donor_pool: false, has_preview: false, board_manufacturer: 'Test', resolution_status: 'resolved' },
  { id: 104, path: 'parts/TEST/schematic-a.pdf', filename: 'schematic-a.pdf', extension: '.pdf', file_type: 'pdf', size: 2048, mod_time: 1, scan_time: 1, board_number: 'TEST', manufacturer: 'Test', model: 'Fixture', format_id: 'PDF', part_count: null, net_count: null, donor_pool: false, has_preview: true, board_manufacturer: 'Test', resolution_status: 'resolved' },
  { id: 105, path: 'parts/TEST/schematic-open.pdf', filename: 'schematic-open.pdf', extension: '.pdf', file_type: 'pdf', size: 500, mod_time: 1, scan_time: 1, board_number: 'TEST', manufacturer: 'Test', model: 'Fixture', format_id: 'PDF', part_count: null, net_count: null, donor_pool: false, has_preview: false, board_manufacturer: 'Test', resolution_status: 'resolved' },
  { id: 106, path: 'parts/TEST/test-board.bvr', filename: 'test-board.bvr', extension: '.bvr', file_type: 'board', size: 4096, mod_time: 1, scan_time: 1, board_number: 'TEST', manufacturer: 'Test', model: 'Fixture', format_id: 'BVR', part_count: null, net_count: null, donor_pool: false, has_preview: false, board_manufacturer: 'Test', resolution_status: 'resolved' },
  { id: 107, path: 'parts/TEST/restricted.bin', filename: 'restricted.bin', extension: '.bin', file_type: 'bios', size: 4, mod_time: 1, scan_time: 1, board_number: 'TEST', manufacturer: 'Test', model: 'Fixture', format_id: 'BIN', part_count: null, net_count: null, donor_pool: false, has_preview: false, board_manufacturer: 'Test', resolution_status: 'resolved' },
];

const imageBytes = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>');
const biosBytes = Buffer.from([0x41, 0x42, 0x43, 0x44]);

function minimalPdf(): Buffer {
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << >> >>\nendobj\n',
    '4 0 obj\n<< /Length 0 >>\nstream\n\nendstream\nendobj\n',
  ];
  let body = '%PDF-1.4\n';
  const offsets = [0];
  for (const object of objects) { offsets.push(Buffer.byteLength(body, 'binary')); body += object; }
  const xref = Buffer.byteLength(body, 'binary');
  body += `xref\n0 5\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'binary');
}


async function installLibraryApi(page: Page, delayFirstBios = false, delayFirstImage = false) {
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

    if (path === '/api/central/setup/status') return route.fulfill({ status: 404, body: 'Not configured' });
    if (path === '/api/health') return json({});
    if (path === '/api/databank/files/stream') {
      const body = [
        JSON.stringify({ type: 'begin', total: files.length, signature: 'preview-fixture-v2' }),
        ...files.map(file => JSON.stringify({ type: 'file', ...file })),
        JSON.stringify({ type: 'done' }),
        '',
      ].join('\n');
      return route.fulfill({ status: 200, contentType: 'application/x-ndjson', body });
    }
    if (path === '/api/databank/stats') return json({ boards: 0, pdfs: 0, bindings: 0, db_size_bytes: 0, last_file_scan_at: 1 });
    if (path === '/api/databank/scan/status') return json({ running: false, scanned: files.length, total: files.length, added: files.length, updated: 0, deleted: 0, errors: 0, duration_ms: 1 });
    if (path === '/api/databank/tree') return json({ name: '/', path: '', children: [{ name: 'parts', path: 'parts', children: [] }] });
    if (path === '/api/databank/donors') return json([]);
    if (path === '/api/config') return json({});

    const detailId = path.startsWith('/api/databank/files/') ? Number(path.split('/').pop()) : NaN;
    if (Number.isFinite(detailId)) {
      const file = files.find(item => item.id === detailId);
      return route.fulfill({ status: file ? 200 : 404, contentType: 'application/json', body: JSON.stringify(file ? { ...file, bindings: [] } : {}) });
    }
    if (path === '/api/databank/preview/104') return route.fulfill({ status: 404, contentType: 'text/plain', body: 'Preview unavailable' });
    if (path.startsWith('/api/files/path/')) {
      const filePath = decodeURIComponent(path.slice('/api/files/path/'.length));
      if (delayFirstBios && filePath.endsWith('firmware-a.bin')) await new Promise(resolve => setTimeout(resolve, 350));
      if (delayFirstImage && filePath.endsWith('reference-a.svg')) await new Promise(resolve => setTimeout(resolve, 600));
      if (filePath.endsWith('.svg')) return route.fulfill({ status: 200, contentType: 'image/svg+xml', body: imageBytes });
      if (filePath.endsWith('restricted.bin')) return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'Vault permission denied' }) });
      if (filePath.endsWith('.bin')) return route.fulfill({ status: 200, contentType: 'application/octet-stream', body: biosBytes });
      if (filePath.endsWith('.pdf')) return route.fulfill({ status: 200, contentType: 'application/pdf', body: minimalPdf() });
      if (filePath.endsWith('.bvr')) {
        const sample = await route.fetch({ url: new URL('/samples/test-board.bvr', route.request().url()).toString() });
        return route.fulfill({ response: sample, contentType: 'application/octet-stream' });
      }
    }
    return json({});
  });
}

async function openWorkspace(page: Page) {
  await page.addInitScript(() => { try { localStorage.setItem('boardripper-welcome-done', '1'); } catch { /* test isolation */ } });
  await page.goto('/');
  await page.waitForSelector('.library-tabs-row');
  const streamResponse = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/databank/files/stream';
  }, { timeout: 15000 });
  await page.locator('[data-library-tab="workspace"]').click();
  const stream = await streamResponse;
  expect(stream.ok(), `Library fixture stream returned HTTP ${stream.status()}`).toBeTruthy();
  await expect(page.getByRole('button', { name: /firmware-a\.bin/ })).toBeVisible({ timeout: 15000 });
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

  test('opening a selected BoardView uses the public parser fixture', async ({ page }) => {
    await installLibraryApi(page);
    await openWorkspace(page);

    const fileRequest = page.waitForRequest(request =>
      request.url().includes('/api/files/path/') && decodeURIComponent(new URL(request.url()).pathname).endsWith('parts/TEST/test-board.bvr')
    );
    await page.getByRole('button', { name: /test-board\.bvr/ }).click();
    await page.getByTestId('intelligent-library-workspace').getByRole('button', { name: 'Open in Viewer' }).click();
    await fileRequest;
    await expect(page.locator('.dv-tab', { hasText: 'test-board.bvr' })).toBeVisible({ timeout: 15000 });
  });

  test('opening a selected PDF uses its exact library file path', async ({ page }) => {
    await installLibraryApi(page);
    await openWorkspace(page);

    const fileRequest = page.waitForRequest(request =>
      request.url().includes('/api/files/path/') && decodeURIComponent(new URL(request.url()).pathname).endsWith('parts/TEST/schematic-open.pdf')
    );
    await page.getByRole('button', { name: /schematic-open\.pdf/ }).click();
    await page.getByTestId('intelligent-library-workspace').getByRole('button', { name: 'Open in Viewer' }).click();
    await fileRequest;
    await expect(page.locator('.dv-tab', { hasText: 'schematic-open.pdf' })).toBeVisible({ timeout: 10000 });
  });

  test('file rows can be selected with keyboard Enter', async ({ page }) => {
    await installLibraryApi(page);
    await openWorkspace(page);

    const fileRow = page.getByRole('button', { name: /firmware-a\.bin/ });
    await fileRow.focus();
    await expect(fileRow).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.library-workspace-selected-name')).toHaveText('firmware-a.bin');
  });

  test('three workspace panes stack vertically on a narrow viewport', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installLibraryApi(page);
    await openWorkspace(page);

    const workspace = page.getByTestId('intelligent-library-workspace');
    await expect(workspace.getByRole('complementary', { name: 'Folder Tree' })).toBeVisible();
    await expect(workspace.getByRole('region', { name: 'File List' })).toBeVisible();
    await expect(workspace.getByRole('complementary', { name: 'Preview and Details' })).toBeVisible();
    const columnCount = await workspace.evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length);
    expect(columnCount).toBe(1);
  });

  test('a server-denied BIOS read does not open a local preview', async ({ page }) => {
    await installLibraryApi(page);
    await openWorkspace(page);

    await page.getByRole('button', { name: /restricted\.bin/ }).click();
    await page.getByRole('button', { name: 'Preview BIOS (read-only)' }).click();

    await expect(page.getByRole('alert')).toContainText(/permission denied|403/i);
    await expect(page.getByRole('dialog', { name: 'BIOS read-only viewer' })).toHaveCount(0);
  });

  test('a failed PDF thumbnail is hidden without breaking selected-file details', async ({ page }) => {
    await installLibraryApi(page);
    await openWorkspace(page);

    const failedPreview = page.waitForResponse(response => response.url().endsWith('/api/databank/preview/104') && response.status() === 404);
    await page.getByRole('button', { name: /schematic-a\.pdf/ }).click();
    await failedPreview;
    await expect(page.locator('.library-workspace-selected-name')).toHaveText('schematic-a.pdf');
    await expect(page.getByRole('img', { name: 'Preview of schematic-a.pdf' })).toHaveCount(0);
    await expect(page.getByText('Part / Board No.')).toBeVisible();
    await expect(page.getByTestId('intelligent-library-workspace').getByRole('button', { name: 'Open in Viewer' })).toBeVisible();
  });

  test('a delayed image response cannot replace a newly selected BIOS preview', async ({ page }) => {
    await installLibraryApi(page, false, true);
    await openWorkspace(page);

    await page.getByRole('button', { name: /reference-a\.svg/ }).click();
    await page.getByRole('button', { name: 'Preview Image' }).click();

    await page.getByRole('button', { name: /firmware-b\.bin/ }).click();
    await page.getByRole('button', { name: 'Preview BIOS (read-only)' }).click();
    const biosViewer = page.getByRole('dialog', { name: 'BIOS read-only viewer' });
    await expect(biosViewer.locator('header')).toContainText('firmware-b.bin');
    await expect(biosViewer.getByLabel('BIOS hexadecimal data')).toContainText('41 42 43 44');

    await page.waitForTimeout(700);
    await expect(page.getByRole('dialog', { name: 'Image viewer' })).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'BIOS read-only viewer' })).toBeVisible();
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
