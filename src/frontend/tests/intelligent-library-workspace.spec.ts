import { test, expect } from '@playwright/test';

test.describe('Intelligent Library Workspace', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('.library-tabs-row');
    await page.locator('[data-library-tab="workspace"]').click();
  });

  test('opens the three independent Explorer panes', async ({ page }) => {
    const workspace = page.locator('[data-testid="intelligent-library-workspace"]');
    await expect(workspace).toBeVisible();
    await expect(workspace.getByRole('complementary', { name: 'Folder Tree' })).toBeVisible();
    await expect(workspace.getByRole('region', { name: 'File List' })).toBeVisible();
    await expect(workspace.getByRole('complementary', { name: 'Preview and Details' })).toBeVisible();
  });

  test('offers Part Number and file category filters', async ({ page }) => {
    await expect(page.getByRole('textbox', { name: 'Match Part Number' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'File type filter' })).toBeVisible();
  });

  test('can return to the existing Library views', async ({ page }) => {
    await page.locator('[data-library-tab="workspace"]').click();
    await expect(page.locator('[data-testid="intelligent-library-workspace"]')).toHaveCount(0);
    await expect(page.locator('[data-library-tab="metadata"]')).toBeVisible();
  });
});
