/**
 * Tools ▸ VRAM marking decoder: type what a graphics-memory chip prints and
 * read off the part, type, capacity, speed and the total for the board.
 * The matching rules and the catalog are unit-tested (src/tools/vram.test.ts,
 * vram-catalog.test.ts); this drives the sidebar tool itself. No board, no
 * backend — it runs on a bare checkout.
 */
import { test, expect, type Page } from '@playwright/test';
import fs from 'fs';

async function openTool(page: Page, query = '') {
  await page.addInitScript(() => { try { localStorage.setItem('boardripper-welcome-done', '1'); } catch { /* ignore */ } });
  // Relative, so the same spec runs against a build served under a sub-path (the hosted lite page).
  await page.goto(query ? `./${query}` : '.');
  await page.locator('[data-sidebar-tab="tools"]').first().click();
  await page.getByTestId('tools-entry-vram').click();
  await expect(page.getByTestId('vram-tool')).toBeVisible();
}

const rows = (page: Page) => page.getByTestId('vram-row');
const codes = (page: Page) => rows(page).evaluateAll(els => els.map(el => (el as HTMLElement).dataset.code));

test('the tool is in the Tools list and opens with the whole catalog', async ({ page }) => {
  await openTool(page);
  await expect(page.getByTestId('vram-tool')).toContainText('349 codes including 52 engineering samples');
  await expect(page.getByTestId('vram-count')).toContainText('349 of 349 codes');
  await expect(page.getByTestId('vram-count')).toContainText('Total for 8 equal chips');
  await expect(rows(page)).toHaveCount(349);
  await expect(page.getByTestId('vram-detail')).toHaveCount(0);
  await page.getByTestId('tools-back').click();
  await expect(page.getByTestId('tools-entry-vram')).toBeVisible();
});

test('a Micron code decodes to its part, and the chip count gives the board total', async ({ page }) => {
  await openTool(page);
  await page.getByTestId('vram-search').fill('d8bgx');
  await expect(rows(page)).toHaveCount(1);
  // The only result unfolds by itself.
  const detail = page.getByTestId('vram-detail');
  await expect(detail).toContainText('MT61K256M32JE-21:T');
  await expect(detail).toContainText('Micron · GDDR6X');
  await expect(detail).toContainText('8 Gb');
  await expect(detail).toContainText('256M × 32');
  await expect(detail).toContainText('180-ball BGA');
  await expect(detail).toContainText('21 Gb/s per pin');
  await expect(detail).toContainText('1.35 V');
  await expect(page.getByTestId('vram-detail-total')).toHaveText('8 × 1 GB = 8 GB with equal packages.');
  await expect(page.getByTestId('vram-row-total')).toHaveText('8 chips · 8 GB');

  await page.getByTestId('vram-chips').fill('24');
  await expect(page.getByTestId('vram-detail-total')).toHaveText('24 × 1 GB = 24 GB with equal packages.');
  await expect(page.getByTestId('vram-row-total')).toHaveText('24 chips · 24 GB');
  // Changing the count does not fold the row.
  await expect(detail).toBeVisible();

  // No usable count: no totals anywhere, and the tool says what it wants.
  await page.getByTestId('vram-chips').fill('0');
  await expect(page.getByTestId('vram-count')).toContainText('Enter 1–128 chips');
  await expect(page.getByTestId('vram-row-total')).toHaveCount(0);
  await expect(page.getByTestId('vram-detail-total')).toHaveCount(0);
});

test('a part number is found whatever its spaces and hyphens, and ? stands for one character', async ({ page }) => {
  await openTool(page);
  await page.getByTestId('vram-search').fill('k4zaf325bc sc20');
  expect(await codes(page)).toEqual(['K4ZAF325BC-SC20']);
  await expect(page.getByTestId('vram-detail')).toContainText('Samsung · GDDR6');
  await expect(page.getByTestId('vram-detail-total')).toHaveText('8 × 2 GB = 16 GB with equal packages.');

  await page.getByTestId('vram-search').fill('D8B?X');
  expect(await codes(page)).toEqual(['D8BGX', 'D8BTX']);
  // Two results: neither unfolds until one is picked; a second click folds it.
  await expect(page.getByTestId('vram-detail')).toHaveCount(0);
  await rows(page).nth(1).locator('.vram-row-head').click();
  await expect(page.getByTestId('vram-detail')).toContainText('MT61M256M32KPA-14 AAT:A');
  await expect(page.getByTestId('vram-detail')).toContainText('Specialty grade.');
  await expect(page.getByTestId('vram-detail')).toContainText('voltage unverified');
  await rows(page).nth(1).locator('.vram-row-head').click();
  await expect(page.getByTestId('vram-detail')).toHaveCount(0);

  // A Micron package prints two lines; the code is the second.
  await page.getByTestId('vram-search').fill('9YA77 D9WCR');
  expect(await codes(page)).toEqual(['D9WCR']);
});

test('filters narrow the list; a filter that leaves nothing says so', async ({ page }) => {
  await openTool(page);
  await page.getByTestId('vram-filter-vendor').selectOption('Samsung');
  await page.getByTestId('vram-filter-gen').selectOption('GDDR7');
  const samsung7 = await codes(page);
  expect(samsung7.length).toBe(5);
  expect(samsung7.every(c => c!.startsWith('K4V'))).toBe(true);

  await page.getByTestId('vram-with-boards').check();
  expect((await codes(page)).length).toBe(3);

  await page.getByTestId('vram-filter-mb').selectOption({ label: '128 MB' });
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByTestId('vram-empty')).toHaveText('No codes match these filters. Clear a filter or reset.');
  await expect(page.getByTestId('vram-export')).toBeDisabled();

  await page.getByTestId('vram-reset').click();
  await expect(rows(page)).toHaveCount(349);
  await expect(page.getByTestId('vram-filter-vendor')).toHaveValue('');
  await expect(page.getByTestId('vram-with-boards')).not.toBeChecked();
});

test('an unknown marking and a disputed code each get their own answer', async ({ page }) => {
  await openTool(page);
  await page.getByTestId('vram-search').fill('ZZZZZ');
  const empty = page.getByTestId('vram-empty');
  await expect(empty).toContainText('No match. Try a shorter stem');
  const link = empty.getByRole('link', { name: 'Micron decoder' });
  await expect(link).toHaveAttribute('href', 'https://www.micron.com/sales-support/design-tools/fbga-parts-decoder');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');

  await page.getByTestId('vram-search').fill('D8JCK');
  await expect(empty).toContainText('Published capacity listings disagree for this code.');
});

test('a permitted faster grade is a link to that part', async ({ page }) => {
  await openTool(page);
  await page.getByTestId('vram-search').fill('D9SXC');
  await expect(page.getByTestId('vram-donors')).toContainText('Micron permits a faster grade at the original limits');
  await expect(page.getByTestId('vram-donor')).toHaveText(['D9SXD', 'D9TCB']);
  await expect(page.locator('.vram-donor-list')).toHaveText(/D9SXC →\s*D9SXD\s*\/\s*D9TCB/);
  await page.getByTestId('vram-donor').nth(1).click();
  await expect(page.getByTestId('vram-search')).toHaveValue('D9TCB');
  await expect(page.getByTestId('vram-detail')).toContainText('MT51J256M32HF-80:A');
});

test('the list sorts by speed in both directions', async ({ page }) => {
  await openTool(page);
  await expect(page.getByTestId('vram-sort-dir')).toBeDisabled();
  await page.getByTestId('vram-sort').selectOption({ label: 'Speed' });
  await expect(rows(page).first()).toHaveAttribute('data-code', 'K4J55323QG-BC20'); // 1 Gb/s
  await page.getByTestId('vram-sort-dir').click();
  await expect(rows(page).first()).toHaveAttribute('data-code', 'D8JCM'); // 40 Gb/s
});

test('the reading guide opens with its markings as code and its sources as links', async ({ page }) => {
  await openTool(page);
  await expect(page.getByTestId('vram-guide')).toHaveCount(0);
  await page.getByTestId('vram-guide-toggle').click();
  const guide = page.getByTestId('vram-guide');
  await expect(guide).toContainText('16 Gb × 6 chips ÷ 8 = 12 GB');
  await expect(guide.locator('code', { hasText: 'D9WCR' }).first()).toBeVisible();
  // Backticks are markup, never shown.
  await expect(guide).not.toContainText('`');
  // The faster-grade table is built from the catalog.
  await expect(guide).toContainText('MT51J256M32HF :A');
  await expect(guide).toContainText('D9SXC → D9SXD / D9TCB');
  for (const a of await guide.getByRole('link').all()) {
    expect(await a.getAttribute('href')).toMatch(/^https:\/\//);
    expect(await a.getAttribute('rel')).toBe('noopener noreferrer');
  }
  await page.getByTestId('vram-guide-toggle').click();
  await expect(page.getByTestId('vram-guide')).toHaveCount(0);
});

test('Export writes exactly the listed rows, in the listed order, as CSV', async ({ page }) => {
  await openTool(page);
  // A search, a filter and a sort order: the file has to follow all three,
  // not just the search.
  await page.getByTestId('vram-search').fill('K4ZAF');
  await page.getByTestId('vram-with-boards').check();
  await page.getByTestId('vram-sort').selectOption({ label: 'Speed' });
  await page.getByTestId('vram-sort-dir').click();
  await page.getByTestId('vram-chips').fill('6');
  const listed = await codes(page);
  expect(listed).toEqual(['K4ZAF325BC-SC20', 'K4ZAF325BM-HC18', 'K4ZAF325BM-HC16', 'K4ZAF325BM-HC14']);

  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('vram-export').click()]);
  expect(download.suggestedFilename()).toBe('VRAM-markings.csv');
  const text = fs.readFileSync(await download.path(), 'utf8');
  expect(text.charCodeAt(0)).toBe(0xfeff);
  const lines = text.slice(1).split('\r\n');
  expect(lines[0].startsWith('"Marking","Part number","Vendor","Memory","Density","MB per chip"')).toBe(true);
  expect(lines.slice(1).map(l => l.split('","')[0].slice(1))).toEqual(listed);
  // Chip count 6 × 2048 MB.
  expect(lines[1]).toContain('"6","12288"');
});

test('the detail links go where they say, in a new tab', async ({ page }) => {
  await openTool(page);
  await page.getByTestId('vram-search').fill('D8BGX');
  const detail = page.getByTestId('vram-detail');
  const href = (name: string | RegExp) => detail.getByRole('link', { name }).getAttribute('href');
  expect(await href('Part reference')).toBe('https://datasheet.octopart.com/MT61K256M32JE-21%3AT-Micron-datasheet-180658313.pdf');
  expect(await href('Micron decoder')).toBe('https://www.micron.com/sales-support/design-tools/fbga-parts-decoder?fbga=D8BGX');
  expect(await href('FBGA index')).toBe('https://xdevs.com/article/micron_fbga/');
  expect(await href(/RTX 3090 24 GB/)).toBe('https://www.kitguru.net/components/graphic-cards/dominic-moass/gigabyte-rtx-3090-eagle-oc-review/all/1/');
  await expect(detail.getByRole('link', { name: /RTX 3090 24 GB/ })).toHaveText('RTX 3090 24 GB · Gigabyte Eagle OC · 19.5 Gb/s');
  await expect(detail.getByRole('link', { name: 'Timing tables' })).toHaveCount(0);
  for (const a of await detail.getByRole('link').all()) {
    expect(await a.getAttribute('target')).toBe('_blank');
    expect(await a.getAttribute('rel')).toBe('noopener noreferrer');
  }

  // A Samsung part has no Micron decoder; this one has timing tables.
  await page.getByTestId('vram-search').fill('K4Z80325BC-HC14');
  await expect(detail.getByRole('link', { name: 'Micron decoder' })).toHaveCount(0);
  await expect(detail.getByRole('link', { name: 'FBGA index' })).toHaveCount(0);
  expect(await href('Timing tables')).toContain('#page=157');
});

test('samples and secondary-source entries are flagged in the list and explained in the detail', async ({ page }) => {
  await openTool(page);
  await page.getByTestId('vram-search').fill('Z8BGT');
  await expect(rows(page).first().locator('.vram-flag')).toHaveText('ES');
  await expect(page.getByTestId('vram-detail')).toContainText('Engineering sample. Confirm the final specification separately.');
  await expect(page.getByTestId('vram-detail')).toContainText('voltage unverified');
  // No ball count known: the package is not stated at all.
  await expect(page.getByTestId('vram-detail')).not.toContainText('ball BGA');

  await page.getByTestId('vram-search').fill('D8GWD');
  await expect(rows(page).first().locator('.vram-flag')).toHaveText('Check');
  await expect(page.getByTestId('vram-detail')).toContainText('Secondary cross-reference only. Confirm the FBGA code with Micron.');

  // An ordinary part has neither flag nor sentence.
  await page.getByTestId('vram-search').fill('D8BGW');
  await expect(rows(page).first().locator('.vram-flag')).toHaveCount(0);
  await expect(page.getByTestId('vram-detail')).not.toContainText('Engineering sample');
});

test('a new sort order folds the open row; Reset restores everything and takes the cursor', async ({ page }) => {
  await openTool(page);
  await page.getByTestId('vram-search').fill('D8B?X');
  await rows(page).first().locator('.vram-row-head').click();
  await expect(page.getByTestId('vram-detail')).toBeVisible();
  await page.getByTestId('vram-sort').selectOption({ label: 'Speed' });
  await expect(page.getByTestId('vram-detail')).toHaveCount(0);
  await rows(page).first().locator('.vram-row-head').click();
  await expect(page.getByTestId('vram-detail')).toBeVisible();
  await page.getByTestId('vram-sort-dir').click();
  await expect(page.getByTestId('vram-detail')).toHaveCount(0);

  await page.getByTestId('vram-chips').fill('24');
  await page.getByTestId('vram-reset').click();
  await expect(page.getByTestId('vram-search')).toHaveValue('');
  await expect(page.getByTestId('vram-search')).toBeFocused();
  await expect(page.getByTestId('vram-chips')).toHaveValue('8');
  await expect(page.getByTestId('vram-sort')).toHaveValue('');
  await expect(page.getByTestId('vram-sort-dir')).toBeDisabled();
  await expect(rows(page)).toHaveCount(349);
});

for (const lang of ['en', 'ru', 'de']) {
  test(`nothing runs out of the sidebar (${lang})`, async ({ page }) => {
    await openTool(page, `?lang=${lang}`);
    const overflow = () => page.evaluate(() => {
      const panel = document.querySelector('.tools-panel') as HTMLElement;
      const wide: string[] = [];
      const limit = panel.getBoundingClientRect().right + 0.5;
      for (const el of panel.querySelectorAll<HTMLElement>('.vram-tool *')) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.right > limit) wide.push(`${el.className || el.tagName}: ${el.textContent?.slice(0, 40)}`);
      }
      return { scrolls: panel.scrollWidth > panel.clientWidth + 1, wide: wide.slice(0, 5) };
    });
    expect(await overflow()).toEqual({ scrolls: false, wide: [] });
    await page.getByTestId('vram-search').fill('K4ZAF325BC SC20');
    await expect(page.getByTestId('vram-detail')).toBeVisible();
    expect(await overflow()).toEqual({ scrolls: false, wide: [] });
    await page.getByTestId('vram-guide-toggle').click();
    expect(await overflow()).toEqual({ scrolls: false, wide: [] });
  });
}

// The interface scale is `body { zoom }`: getBoundingClientRect() answers in
// viewport pixels, scrollTop counts the zoomed body's own. A scroll computed
// from one and applied as the other overshoots at every scale but 100 %.
for (const scale of ['1.5', '0.8']) {
  test(`unfolding a long row keeps its own head on screen at interface scale ${scale}`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 760 });
    await page.addInitScript(s => { try { localStorage.setItem('boardripper-ui-scale', s); } catch { /* ignore */ } }, scale);
    await openTool(page);
    await page.getByTestId('vram-search').fill('K4ZAF325BC');
    // SC20 lists sixteen boards: its detail is taller than the panel.
    const row = page.locator('[data-testid="vram-row"][data-code="K4ZAF325BC-SC20"]');
    await row.locator('.vram-row-head').click();
    await expect(row.getByTestId('vram-detail')).toBeVisible();
    const gap = await page.evaluate(() => {
      const panel = document.querySelector('.tools-panel') as HTMLElement;
      const head = document.querySelector('[data-code="K4ZAF325BC-SC20"] .vram-row-head') as HTMLElement;
      return head.getBoundingClientRect().top - panel.getBoundingClientRect().top;
    });
    // On screen: at or below the panel's top edge (a pixel of rounding allowed).
    expect(gap).toBeGreaterThanOrEqual(-1.5);
  });
}

test('a failed load of the tool says so, leaves the Tools panel usable, and can be tried again', async ({ page }) => {
  let failing = true;
  await page.route(/VramDecoderTool/, route => (failing ? route.abort() : route.continue()));
  await page.addInitScript(() => { try { localStorage.setItem('boardripper-welcome-done', '1'); } catch { /* ignore */ } });
  await page.goto('.');
  await page.locator('[data-sidebar-tab="tools"]').first().click();
  await page.getByTestId('tools-entry-vram').click();
  await expect(page.getByTestId('tools-load-failed')).toBeVisible();
  // The panel itself did not crash: the way back and the other tools still work.
  await expect(page.locator('.panel-error-title')).toHaveCount(0);
  await page.getByTestId('tools-back').click();
  await page.getByTestId('tools-entry-smd').click();
  await expect(page.getByTestId('smd-readout')).toBeVisible();
  await page.getByTestId('tools-back').click();

  // Still failing: Try again says so again, it does not hang or crash.
  await page.getByTestId('tools-entry-vram').click();
  await expect(page.getByTestId('tools-load-failed')).toBeVisible();
  await page.getByTestId('tools-load-retry').click();
  await expect(page.getByTestId('tools-load-failed')).toBeVisible();

  // The connection is back: Try again loads the tool. (The browser remembers
  // the failed address, so this passes only if the retry really asks again.)
  failing = false;
  await page.getByTestId('tools-load-retry').click();
  await expect(page.getByTestId('vram-tool')).toBeVisible();
  await page.getByTestId('vram-search').fill('D8BGX');
  await expect(page.getByTestId('vram-detail')).toContainText('MT61K256M32JE-21:T');

  // And it stays loaded: back and in again shows it at once.
  await page.getByTestId('tools-back').click();
  await page.getByTestId('tools-entry-vram').click();
  await expect(page.getByTestId('vram-tool')).toBeVisible();
});

// An iPad at the bench is where a chip marking gets typed. Three tablet
// sizes, touch only: the whole flow by taps, nothing past the panel's edge,
// and every control at least a fingertip high. (Under `npm run test:webkit`
// this runs on WebKit, the engine every iPad browser uses.)
for (const [name, viewport] of [
  ['iPad mini, portrait', { width: 744, height: 1133 }],
  ['iPad Pro 11, landscape', { width: 1194, height: 834 }],
  ['iPad Pro 12.9, portrait', { width: 1024, height: 1366 }],
] as const) {
  test.describe(name, () => {
    test.use({ viewport, hasTouch: true, isMobile: true });

    test('a marking is decoded by touch alone and every control is big enough to hit', async ({ page }) => {
      await page.addInitScript(() => { try { localStorage.setItem('boardripper-welcome-done', '1'); } catch { /* ignore */ } });
      await page.goto('.');
      await page.locator('[data-sidebar-tab="tools"]').first().tap();
      await page.getByTestId('tools-entry-vram').tap();
      await expect(page.getByTestId('vram-tool')).toBeVisible();

      // A Try chip, a row, a faster-grade link, a filter: all by tap.
      await page.getByTestId('vram-try').first().tap();
      await expect(page.getByTestId('vram-search')).toHaveValue('D8BGX');
      await expect(page.getByTestId('vram-detail')).toContainText('MT61K256M32JE-21:T');
      await rows(page).first().locator('.vram-row-head').tap();
      await expect(page.getByTestId('vram-detail')).toHaveCount(0);
      await page.getByTestId('vram-search').fill('D9SXC');
      await page.getByTestId('vram-donor').first().tap();
      await expect(page.getByTestId('vram-search')).toHaveValue('D9SXD');
      await expect(page.getByTestId('vram-detail')).toContainText('MT51J256M32HF-70:A');
      await page.getByTestId('vram-guide-toggle').tap();
      await expect(page.getByTestId('vram-guide')).toBeVisible();

      const report = await page.evaluate(() => {
        const panel = document.querySelector('.tools-panel') as HTMLElement;
        const limit = panel.getBoundingClientRect().right + 0.5;
        const coarse = matchMedia('(pointer: coarse)').matches;
        const small: string[] = [];
        const wide: string[] = [];
        for (const el of panel.querySelectorAll<HTMLElement>('.vram-tool *')) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.right > limit) wide.push(`${el.className || el.tagName}: ${el.textContent?.slice(0, 30)}`);
        }
        // What a finger has to land on: buttons, fields, links. A checkbox is
        // hit through its label.
        for (const el of panel.querySelectorAll<HTMLElement>('.vram-tool button, .vram-tool select, .vram-tool input:not([type=checkbox]), .vram-tool a, .vram-tool label.vram-check')) {
          const r = el.getBoundingClientRect();
          if (r.height > 0 && r.height < 30) small.push(`${el.className || el.tagName} ${Math.round(r.height)}px: ${el.textContent?.slice(0, 24)}`);
        }
        const fields = [...panel.querySelectorAll<HTMLElement>('.vram-tool input:not([type=checkbox]), .vram-tool select')]
          .map(el => parseFloat(getComputedStyle(el).fontSize));
        return { coarse, scrolls: panel.scrollWidth > panel.clientWidth + 1, wide: wide.slice(0, 5), small: small.slice(0, 8), smallestFieldText: Math.min(...fields) };
      });
      expect(report.scrolls).toBe(false);
      expect(report.wide).toEqual([]);
      // The touch sizes apply where the browser reports a touch screen
      // (Chromium does under this emulation; WebKit's Mac port reports a mouse).
      if (report.coarse) {
        expect(report.small).toEqual([]);
        // iOS zooms the page into a field whose text is under 16px.
        expect(report.smallestFieldText).toBeGreaterThanOrEqual(16);
      }
    });
  });
}
