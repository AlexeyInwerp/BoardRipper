/**
 * Interface languages — the runtime end to end on the public sample:
 *   - `?lang=` wins, `<html lang>` follows, the rail and status bar are translated;
 *   - under WebDriver the default is English whatever the browser's locale,
 *     which is what keeps the text-asserting suite independent of the machine;
 *   - Settings ▸ Interface ▸ Language switches live (no navigation) and persists;
 *   - a stored choice survives a reload, `?lang=` overrides it.
 * Design: docs/specs/2026-11-25-i18n-review-and-design.md.
 */
import { test, expect, type Page } from '@playwright/test';

const rail = (page: Page, id: string) => page.locator(`[data-testid="activity-rail"] [data-sidebar-tab="${id}"]`);

test.use({ locale: 'de-DE' });

test('WebDriver defaults to English even with a German browser locale', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(rail(page, 'library')).toHaveAttribute('aria-label', 'Library');
  await expect(page.getByTestId('statusbar')).toContainText('Supports');
});

test('?lang=de translates the rail and the status bar', async ({ page }) => {
  await page.goto('/?lang=de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(rail(page, 'library')).toHaveAttribute('aria-label', 'Bibliothek');
  await expect(rail(page, 'settings')).toHaveAttribute('aria-label', 'Einstellungen');
  await expect(page.getByTestId('statusbar')).toContainText('unterstützt die Formate');
});

test('the Settings picker switches live, without a navigation, and the choice persists', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => { (window as unknown as { __i18nMarker: number }).__i18nMarker = 42; });
  await rail(page, 'settings').click();
  await page.locator('[data-settings-tab="theme"]').click();
  const select = page.getByTestId('language-select');
  await expect(select).toHaveValue('en');
  await select.selectOption('zh-CN');
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(rail(page, 'library')).toHaveAttribute('aria-label', '资料库');
  await expect(rail(page, 'settings')).toHaveAttribute('aria-label', '设置');
  // No reload happened: the marker set before the switch is still there.
  expect(await page.evaluate(() => (window as unknown as { __i18nMarker?: number }).__i18nMarker)).toBe(42);
  expect(await page.evaluate(() => localStorage.getItem('boardripper-language'))).toBe('zh-CN');

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN');
  await expect(rail(page, 'library')).toHaveAttribute('aria-label', '资料库');

  // The URL overrides the stored choice for this page only.
  await page.goto('/?lang=ru');
  await expect(rail(page, 'library')).toHaveAttribute('aria-label', 'Библиотека');
  expect(await page.evaluate(() => localStorage.getItem('boardripper-language'))).toBe('zh-CN');
});

test('the shortcuts cheat sheet reads the registry through the language', async ({ page }) => {
  await page.goto('/?lang=de');
  // The `?` listener is mounted by React; wait for the app before pressing.
  await expect(rail(page, 'library')).toHaveAttribute('aria-label', 'Bibliothek');
  await page.keyboard.press('Shift+?');
  const sheet = page.locator('.shortcuts-overlay');
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText('Tastenkürzel');
  await expect(sheet).toContainText('Datei öffnen');
  await expect(sheet).toContainText('WSAD-Navigation');
});
