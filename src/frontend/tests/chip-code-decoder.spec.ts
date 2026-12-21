/**
 * Tools ▸ CPU and chipset code decoder: type the code printed on a processor
 * or chipset and read off what the part is. The search rules and the catalog
 * are unit-tested (src/tools/chip-codes.test.ts); this drives the sidebar
 * tool itself. No board, no backend — it runs on a bare checkout.
 */
import { test, expect, type Page } from '@playwright/test';

async function openTool(page: Page, query = '') {
  await page.addInitScript(() => { try { localStorage.setItem('boardripper-welcome-done', '1'); } catch { /* ignore */ } });
  // Relative, so the same spec runs against a build served under a sub-path (the hosted lite page).
  await page.goto(query ? `./${query}` : '.');
  await page.locator('[data-sidebar-tab="tools"]').first().click();
  await page.getByTestId('tools-entry-chipcode').click();
  await expect(page.getByTestId('chip-tool')).toBeVisible();
}

const rows = (page: Page) => page.getByTestId('chip-row');
const names = (page: Page) => rows(page).evaluateAll(els => els.map(el => (el as HTMLElement).dataset.name));

test('the tool is in the Tools list and opens with the catalog, sixty rows at a time', async ({ page }) => {
  await openTool(page);
  await expect(page.getByTestId('chip-tool')).toContainText('517 AMD processors · 37 Intel chipset codes · 657 codes in all');
  await expect(page.getByTestId('chip-scope')).toHaveText('Intel processor codes (S-Spec) are not included yet. Intel chipset codes are.');
  await expect(page.getByTestId('chip-count')).toHaveText('554 of 554 entries');
  await expect(rows(page)).toHaveCount(60);
  await expect(page.getByTestId('chip-detail')).toHaveCount(0);
  await page.getByTestId('chip-more').click();
  await expect(rows(page)).toHaveCount(554);
  await expect(page.getByTestId('chip-more')).toHaveCount(0);
  await page.getByTestId('tools-back').click();
  await expect(page.getByTestId('tools-entry-chipcode')).toBeVisible();
});

test('an Intel chipset code decodes to its part and unfolds by itself', async ({ page }) => {
  await openTool(page);
  await page.getByTestId('chip-search').fill('srm8m');
  expect(await names(page)).toEqual(['HM770']);
  const detail = page.getByTestId('chip-detail');
  await expect(detail).toContainText('S-Spec');
  await expect(detail).toContainText('SRM8M');
  await expect(detail).toContainText('700 Series');
  await expect(detail).toContainText('Mobile');
  await expect(detail).toContainText('B1');
  await expect(detail).toContainText('Intel specification update 743621');
  // Read from Intel: no Check flag, no warning.
  await expect(page.getByTestId('chip-secondary')).toHaveCount(0);
  await expect(rows(page).first().locator('.vram-flag-check')).toHaveCount(0);
});

test('an AMD order code that AMD lists for two models shows both, and each names the other', async ({ page }) => {
  await openTool(page);
  await page.getByTestId('chip-search').fill('ym3500c4t4mfg');
  expect((await names(page)).sort()).toEqual(['Ryzen 5 3500U', 'Ryzen 5 3550H']);
  // Two results: neither unfolds until one is picked; a second click folds it.
  await expect(page.getByTestId('chip-detail')).toHaveCount(0);
  const row = page.locator('[data-testid="chip-row"][data-name="Ryzen 5 3500U"]');
  await row.locator('.vram-row-head').click();
  const detail = page.getByTestId('chip-detail');
  await expect(detail).toContainText('Order code');
  await expect(detail).toContainText('YM3500C4T4MFG');
  await expect(detail).toContainText('Picasso');
  await expect(detail).toContainText('4 / 8');
  await expect(detail).toContainText('2.1 – 3.7 GHz');
  await expect(detail).toContainText('15 W');
  await expect(detail).toContainText('FP5');
  await expect(page.getByTestId('chip-shared')).toContainText('AMD lists the same code for:');
  await expect(page.getByTestId('chip-shared-model')).toHaveText(['Ryzen 5 3550H']);
  await row.locator('.vram-row-head').click();
  await expect(page.getByTestId('chip-detail')).toHaveCount(0);

  // The other model's name is a search for it.
  await row.locator('.vram-row-head').click();
  await page.getByTestId('chip-shared-model').click();
  await expect(page.getByTestId('chip-search')).toHaveValue('Ryzen 5 3550H');
  expect(await names(page)).toEqual(['Ryzen 5 3550H']);
});

test('spaces and hyphens are optional, ? stands for one character, and a model name works', async ({ page }) => {
  await openTool(page);
  await page.getByTestId('chip-search').fill('100 000000295');
  expect((await names(page)).sort()).toEqual(['Ryzen 7 5800H', 'Ryzen 7 5800HS']);
  await page.getByTestId('chip-search').fill('SRKM?');
  expect((await names(page)).sort()).toEqual(['HM570', 'QM580', 'W580']);
  await page.getByTestId('chip-search').fill('ryzen 5800h');
  expect((await names(page)).sort()).toEqual(['Ryzen 7 5800H', 'Ryzen 7 5800HS']);
});

test('an entry from a secondary source is flagged in the list and says so in the detail', async ({ page }) => {
  await openTool(page);
  await page.getByTestId('chip-search').fill('SRKMA');
  expect(await names(page)).toEqual(['HM570']);
  await expect(rows(page).first().locator('.vram-flag-check')).toHaveText('Check');
  const detail = page.getByTestId('chip-detail');
  await expect(detail).toContainText('FH82HM570');
  await expect(page.getByTestId('chip-secondary')).toHaveText('From a secondary source, not from the manufacturer. Confirm it before relying on it.');

  // Links go where they say, in a new tab.
  expect(await detail.getByRole('link', { name: 'Source' }).getAttribute('href')).toContain('https://en.wikipedia.org/');
  expect(await detail.getByRole('link', { name: 'Look up at Intel' }).getAttribute('href')).toMatch(/^https:\/\/ark\.intel\.com\/.*q=SRKMA$/);
  for (const a of await detail.getByRole('link').all()) {
    expect(await a.getAttribute('target')).toBe('_blank');
    expect(await a.getAttribute('rel')).toBe('noopener noreferrer');
  }
});

test('an Intel processor code is answered with where to look it up; an unknown text with how to search', async ({ page }) => {
  await openTool(page);
  await page.getByTestId('chip-search').fill('SR2C4');
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByTestId('chip-empty-intel')).toContainText('This looks like an Intel S-Spec, and it is not in the catalog.');
  expect(await page.getByTestId('chip-empty').getByRole('link', { name: 'Look up at Intel' }).getAttribute('href')).toMatch(/q=SR2C4$/);

  await page.getByTestId('chip-search').fill('no such chip');
  await expect(page.getByTestId('chip-empty')).toHaveText('No match. Try fewer characters, use ? for an unreadable one, or type the model name.');
});

test('filters narrow the list; a filter that leaves nothing says so; Reset restores everything', async ({ page }) => {
  await openTool(page);
  await page.getByTestId('chip-kind-pch').click();
  await expect(page.getByTestId('chip-kind-pch')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('chip-count')).toHaveText('37 of 554 entries');
  await expect(rows(page)).toHaveCount(37);

  await page.getByTestId('chip-vendor').selectOption('AMD');
  await expect(rows(page)).toHaveCount(0);
  await expect(page.getByTestId('chip-empty')).toHaveText('Nothing matches these filters. Clear a filter or reset.');

  await page.getByTestId('chip-reset').click();
  await expect(page.getByTestId('chip-count')).toHaveText('554 of 554 entries');
  await expect(page.getByTestId('chip-vendor')).toHaveValue('');
  await expect(page.getByTestId('chip-kind-all')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('chip-search')).toBeFocused();

  // A Try chip is a search with the filters cleared.
  await page.getByTestId('chip-kind-cpu').click();
  await page.getByTestId('chip-try').first().click();
  await expect(page.getByTestId('chip-search')).toHaveValue('SRKMA');
  expect(await names(page)).toEqual(['HM570']);
});

for (const lang of ['en', 'de', 'ru', 'es', 'zh-CN']) {
  test(`nothing runs out of the sidebar (${lang})`, async ({ page }) => {
    await openTool(page, `?lang=${lang}`);
    const overflow = () => page.evaluate(() => {
      const panel = document.querySelector('.tools-panel') as HTMLElement;
      const wide: string[] = [];
      const limit = panel.getBoundingClientRect().right + 0.5;
      for (const el of panel.querySelectorAll<HTMLElement>('.chip-tool *')) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.right > limit) wide.push(`${el.className || el.tagName}: ${el.textContent?.slice(0, 40)}`);
      }
      return { scrolls: panel.scrollWidth > panel.clientWidth + 1, wide: wide.slice(0, 5) };
    });
    expect(await overflow()).toEqual({ scrolls: false, wide: [] });
    // A processor: the longest detail, with a shared code.
    await page.getByTestId('chip-search').fill('Ryzen 5 3500U');
    await expect(page.getByTestId('chip-detail')).toBeVisible();
    expect(await overflow()).toEqual({ scrolls: false, wide: [] });
    // A chipset from a secondary source: the warning, both links, the source note.
    await page.getByTestId('chip-search').fill('SRKMA');
    await expect(page.getByTestId('chip-secondary')).toBeVisible();
    expect(await overflow()).toEqual({ scrolls: false, wide: [] });
    // The longest empty message.
    await page.getByTestId('chip-search').fill('SR2C4');
    await expect(page.getByTestId('chip-empty')).toBeVisible();
    expect(await overflow()).toEqual({ scrolls: false, wide: [] });
  });

  test(`the tool's name fits its row in the Tools list (${lang})`, async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('boardripper-welcome-done', '1'); } catch { /* ignore */ } });
    await page.goto(`./?lang=${lang}`);
    await page.locator('[data-sidebar-tab="tools"]').first().click();
    const entry = page.getByTestId('tools-entry-chipcode');
    await expect(entry).toBeVisible();
    const clipped = await entry.evaluate(el => {
      const panel = el.closest('.tools-panel') as HTMLElement;
      const limit = panel.getBoundingClientRect().right + 0.5;
      return [el, ...el.querySelectorAll<HTMLElement>('*')]
        .filter(n => n.getBoundingClientRect().right > limit || (n as HTMLElement).scrollWidth > (n as HTMLElement).clientWidth + 1)
        .map(n => `${(n as HTMLElement).className}: ${n.textContent?.slice(0, 40)}`);
    });
    expect(clipped).toEqual([]);
  });
}

// An iPad at the bench is where a chip code gets typed: the whole flow by
// taps, nothing past the panel's edge, every control at least a fingertip
// high. (Under `npm run test:webkit` this runs on WebKit, the engine every
// iPad browser uses.)
test.describe('iPad mini, portrait', () => {
  test.use({ viewport: { width: 744, height: 1133 }, hasTouch: true, isMobile: true });

  test('a code is decoded by touch alone and every control is big enough to hit', async ({ page }) => {
    await page.addInitScript(() => { try { localStorage.setItem('boardripper-welcome-done', '1'); } catch { /* ignore */ } });
    await page.goto('.');
    await page.locator('[data-sidebar-tab="tools"]').first().tap();
    await page.getByTestId('tools-entry-chipcode').tap();
    await expect(page.getByTestId('chip-tool')).toBeVisible();

    await page.getByTestId('chip-try').nth(2).tap();
    await expect(page.getByTestId('chip-search')).toHaveValue('YM3500C4T4MFG');
    await rows(page).first().locator('.vram-row-head').tap();
    await expect(page.getByTestId('chip-detail')).toBeVisible();
    await page.getByTestId('chip-shared-model').first().tap();
    await expect(rows(page)).toHaveCount(1);
    await expect(page.getByTestId('chip-detail')).toBeVisible();

    const report = await page.evaluate(() => {
      const panel = document.querySelector('.tools-panel') as HTMLElement;
      const limit = panel.getBoundingClientRect().right + 0.5;
      const coarse = matchMedia('(pointer: coarse)').matches;
      const small: string[] = [];
      const wide: string[] = [];
      for (const el of panel.querySelectorAll<HTMLElement>('.chip-tool *')) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.right > limit) wide.push(`${el.className || el.tagName}: ${el.textContent?.slice(0, 30)}`);
      }
      for (const el of panel.querySelectorAll<HTMLElement>('.chip-tool button, .chip-tool select, .chip-tool input, .chip-tool a')) {
        const r = el.getBoundingClientRect();
        if (r.height > 0 && r.height < 30) small.push(`${el.className || el.tagName} ${Math.round(r.height)}px: ${el.textContent?.slice(0, 24)}`);
      }
      const fields = [...panel.querySelectorAll<HTMLElement>('.chip-tool input, .chip-tool select')].map(el => parseFloat(getComputedStyle(el).fontSize));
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
