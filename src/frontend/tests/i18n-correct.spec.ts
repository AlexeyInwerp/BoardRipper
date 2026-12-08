/**
 * "Correct this translation" and the start-page language chooser.
 * The live endpoint is never called: page.route answers for it and records the payload.
 */
import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';

const SAMPLE = path.resolve(process.cwd(), 'public/samples/tomu-fpga.kicad_pcb');
const ENDPOINT = '**/boardripper/vet/contribute.php*';

async function capture(page: Page) {
  const sent: Record<string, unknown>[] = [];
  await page.route(ENDPOINT, async route => {
    if (route.request().method() === 'POST') sent.push(JSON.parse(route.request().postData() ?? '{}'));
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, id: 'abc123' }) });
  });
  return sent;
}

test('the start page offers every language, and choosing one switches live', async ({ page }) => {
  await page.goto('/');
  const card = page.getByTestId('home-language-card');
  await expect(card).toBeVisible();
  for (const id of ['en', 'de', 'zh-CN', 'ru', 'es']) await expect(page.getByTestId(`home-lang-${id}`)).toBeVisible();
  await page.getByTestId('home-lang-es').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await expect(page.getByTestId('home-lang-es')).toHaveAttribute('aria-checked', 'true');
  await expect(card).toContainText('Corregir esta traducción');
});

test('no correction offer in English, nor before a file was opened', async ({ page }) => {
  await capture(page);
  await page.goto('/?lang=de');
  await page.getByTestId('activity-rail').locator('[data-sidebar-tab="library"]').click({ button: 'right' });
  await expect(page.getByTestId('correct-menu')).toHaveCount(0);
  await page.goto('/?lang=en');
  await page.getByTestId('file-input').setInputFiles(SAMPLE);
  await expect(page.getByTestId('statusbar')).toContainText('Components:');
  await page.getByTestId('statusbar').locator('span', { hasText: 'Components:' }).click({ button: 'right' });
  await expect(page.getByTestId('correct-menu')).toHaveCount(0);
});

test('right-click a translated text, correct it, send it', async ({ page }) => {
  const sent = await capture(page);
  await page.goto('/?lang=de');
  await page.getByTestId('file-input').setInputFiles(SAMPLE);
  const status = page.getByTestId('statusbar').locator('span', { hasText: 'Bauteile:' });
  await expect(status).toBeVisible();
  await status.click({ button: 'right' });
  await page.getByTestId('correct-menu-item').click();
  const dialog = page.getByTestId('correct-dialog');
  await expect(dialog).toContainText('Components: {n}');
  const area = page.getByTestId('correct-text');
  // dropping the placeholder is refused before anything is sent
  await area.fill('Bauteile');
  await expect(page.getByTestId('correct-send')).toBeDisabled();
  await area.fill('Anzahl Bauteile: {n}');
  await page.getByTestId('correct-send').click();
  await expect(dialog).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ lang: 'de', key: 'status.components', text: 'Anzahl Bauteile: {n}' });
});

test('Settings offers a search for any text on screen', async ({ page }) => {
  await capture(page);
  await page.goto('/?lang=ru');
  await page.getByTestId('file-input').setInputFiles(SAMPLE);
  await page.getByTestId('activity-rail').locator('[data-sidebar-tab="settings"]').click();
  await page.locator('[data-settings-tab="theme"]').click();
  await page.getByTestId('language-correct-btn').click();
  await page.getByTestId('correct-search').fill('Библиотека');
  await page.getByTestId('correct-dialog').locator('.tc-hits button').first().click();
  await expect(page.getByTestId('correct-dialog')).toContainText('Library');
});
