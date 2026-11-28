/**
 * Part and net names in an assistant answer are links onto the open board,
 * whether the model wrote [p:U2] chips or — as DeepSeek and most models do —
 * plain U2, **U2** or `U2`. Backend mocked; the public tomu sample board.
 */
import { test, expect } from '@playwright/test';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const BOARD = path.join(here, '..', 'public', 'samples', 'tomu-fpga.kicad_pcb');
const sse = (events: unknown[]) => events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('');

test('plain, bold and code names link to the board; prose does not', async ({ page }) => {
  const provider = { id: 'deepseek', label: 'DeepSeek', kind: 'openai', base_url: 'https://api.deepseek.com', needs_key: true, local: false, images: true, default: 'deepseek-v4-pro', has_key: true, key_hint: 'abcd', model: 'deepseek-v4-pro' };
  await page.route('**/api/mcp/status', r => r.fulfill({ json: { enabled: true, drive_ui: false, clients: 1, auth_mode: 'token' } }));
  await page.route('**/api/assistant/config**', r => r.fulfill({ json: { active: 'deepseek', web_search: true, providers: [provider] } }));
  await page.route('**/api/assistant/chat', r => r.fulfill({
    headers: { 'Content-Type': 'text/event-stream' },
    body: sse([
      { type: 'start', conversation: 'c1', provider: 'DeepSeek', model: 'deepseek-v4-pro' },
      { type: 'text', text: 'U2 is the flash. It sits on SPI_CLK and **+3V3**, next to `U1`.\n' },
      { type: 'text', text: '- Check U9. Then reset the board, and look for U99.' },
      { type: 'done' },
    ]),
  }));
  await page.goto('/');
  await page.getByTestId('file-input').setInputFiles(BOARD);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __boardStore: { board: { parts: unknown[] } | null } }).__boardStore.board?.parts.length ?? 0)).toBeGreaterThan(0);
  await page.locator('[data-sidebar-tab="assistant"]').first().click();
  await page.getByTestId('assistant-input').fill('What is U2?');
  await page.getByTestId('assistant-input').press('Enter');

  const answer = page.getByTestId('assistant-answer').last();
  await expect(answer).toContainText('look for U99');
  const parts = await answer.getByTestId('asst-ref-part').evaluateAll(els => els.map(e => e.getAttribute('data-ref')));
  const nets = await answer.getByTestId('asst-ref-net').evaluateAll(els => els.map(e => e.getAttribute('data-ref')));
  expect(parts).toEqual(['U2', 'U1', 'U9']);           // plain, `code`, in a list; U99 is not on the board
  expect(nets).toEqual(['SPI_CLK', '+3V3']);           // plain and **bold**; "reset" stays prose
  await expect(answer.locator('strong .asst-ref-net')).toHaveText('+3V3');

  type S = { selection: { partIndex: number | null; highlightedNet: string | null }; board: { parts: { name: string }[] } };
  const state = () => page.evaluate(() => { const b = (window as unknown as { __boardStore: S }).__boardStore; return { part: b.selection.partIndex === null ? null : b.board.parts[b.selection.partIndex].name, net: b.selection.highlightedNet }; });
  // The view moves too, as with Find part / Find net: a part link centres the
  // part (zooming per Settings ▸ Navigation), a net link frames all its pins.
  const view = () => page.evaluate(() => { const vp = (window as unknown as { __boardRenderer: { viewport: { scale: { x: number }; center: { x: number; y: number } } } }).__boardRenderer.viewport; return { s: vp.scale.x, x: vp.center.x, y: vp.center.y }; });
  const fit = await view();
  await answer.locator('[data-ref="U9"]').click();
  await expect.poll(async () => (await state()).part).toBe('U9');
  await expect.poll(async () => { const v = await view(); return Math.abs(v.s - fit.s) + Math.abs(v.x - fit.x) + Math.abs(v.y - fit.y); }, { timeout: 5000 }).toBeGreaterThan(1);
  const onPart = await view();
  await answer.locator('[data-ref="SPI_CLK"]').click();
  await expect.poll(async () => (await state()).net).toBe('SPI_CLK');
  await expect.poll(async () => { const v = await view(); return Math.abs(v.s - onPart.s) + Math.abs(v.x - onPart.x) + Math.abs(v.y - onPart.y); }, { timeout: 5000 }).toBeGreaterThan(1);
  await answer.locator('[data-ref="SPI_CLK"]').click();   // a second click clears it
  await expect.poll(async () => (await state()).net).toBeNull();
});
