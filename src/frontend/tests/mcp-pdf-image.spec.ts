import { test, expect, type Page } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

// MCP pdf_page_image: a page, a region, or a zoom to text, rendered for a
// reader that cannot zoom. Calls the bridge op directly (dev-only hook), on
// the public fixtures, so it runs on any checkout.
const here = path.dirname(fileURLToPath(import.meta.url));
const MANY = path.join(here, 'fixtures', 'many-page-text.pdf');
const TWO = path.join(here, 'fixtures', 'two-page-text.pdf');

type Img = { base64: string; mime: string; file: string; page: number; w: number; h: number; scale: number; region: number[]; found?: string };

async function call(page: Page, p: Record<string, unknown>): Promise<Img> {
  return page.evaluate(p => (window as unknown as { __mcpDispatch: (op: string, p: unknown) => Promise<Img> }).__mcpDispatch('pdf_page_image', p), p);
}

/** Corner pixel and the share of dark pixels, decoded in the page. */
async function pixels(page: Page, img: Img): Promise<{ corner: number[]; dark: number }> {
  return page.evaluate(async ({ b64, mime }) => {
    const bmp = await createImageBitmap(await (await fetch(`data:${mime};base64,${b64}`)).blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height); const ctx = c.getContext('2d')!; ctx.drawImage(bmp, 0, 0);
    const d = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
    let dark = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 100 && d[i + 3] > 200) dark++;
    return { corner: [d[0], d[1], d[2], d[3]], dark: dark / (d.length / 4) };
  }, { b64: img.base64, mime: img.mime });
}

test('pdf_page_image: sharp, white, zoomable, by text, any open PDF', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.getByTestId('file-input').setInputFiles([MANY, TWO]);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __pdfStore: { loadedFileNames: string[] } }).__pdfStore.loadedFileNames.length), { timeout: 20000 }).toBe(2);

  // Whole page: scaled UP to 2000 px on the long side (the page is 595×842 pt), white, opaque.
  const whole = await call(page, { file: 'many-page', page: 1 });
  expect(Math.max(whole.w, whole.h)).toBe(2000);
  expect(whole.scale).toBeGreaterThan(2);
  expect((await pixels(page, whole)).corner).toEqual([255, 255, 255, 255]);

  // Zoom to text with no page: page 9 is found, and the crop is a quarter of the page each way, at full resolution.
  const zoom = await call(page, { file: 'many-page', find: 'PAGE_9_MARKER' });
  expect(zoom.page).toBe(9);
  expect(zoom.found).toBe('PAGE_9_MARKER');
  expect(zoom.region[2]).toBeCloseTo(0.25, 2);
  expect(Math.max(zoom.w, zoom.h)).toBe(2000);
  expect(zoom.scale).toBeGreaterThan(whole.scale * 3);
  expect((await pixels(page, zoom)).dark).toBeGreaterThan(0.002); // the text is in the crop

  // An explicit region of empty paper is white; max_px and jpeg are honoured.
  const blank = await call(page, { file: 'many-page', page: 2, region: [0.5, 0.75, 0.5, 0.25], max_px: 800, format: 'jpeg' });
  expect(blank.mime).toBe('image/jpeg');
  expect(Math.max(blank.w, blank.h)).toBe(800);
  expect((await pixels(page, blank)).dark).toBeLessThan(0.001);

  // Another open PDF by name, and a clear error for text that is not there.
  const other = await call(page, { file: 'two-page', find: 'PPBUS_G3H' });
  expect(other.file).toBe('two-page-text.pdf');
  expect(other.page).toBe(2);
  await expect(call(page, { file: 'two-page', find: 'NOT_ON_ANY_PAGE' })).rejects.toThrow(/not found/);
});
