import { expect, test } from '@playwright/test';
import { installMockApi } from './fixtures';

test.describe('App shell navigation and dialogs', () => {
  test('navigates between lazy-loaded sections without page errors', async ({ page }) => {
    const errors: Error[] = [];
    page.on('pageerror', (err) => errors.push(err));
    await installMockApi(page);

    await page.goto('/');
    await expect(page.locator('otr-player')).toBeVisible();
    await expect(page.locator('otr-player #deck-show')).toContainText('Metro Radio');

    await page.locator('.sidebar-link[data-section="speakers"]').click();
    await expect(page).toHaveURL(/\/speakers$/);
    await expect(page.locator('otr-speakers')).toBeVisible();
    await expect(page.locator('otr-speakers')).toContainText('Alice Martin');

    await page.locator('.sidebar-link[data-section="settings"]').click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.locator('otr-settings')).toBeVisible();
    await expect(page.locator('otr-settings-stations')).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('opens theme and help dialogs and dismisses them with Escape', async ({ page }) => {
    await installMockApi(page);
    await page.goto('/listen');
    await expect(page.locator('otr-player')).toBeVisible();

    // Open Theme dialog from sidebar footer (Desktop Chrome is 1280px wide)
    await page.locator('#btn-theme-side').click();
    const themeDialog = page.locator('otr-theme-dialog dialog');
    await expect(themeDialog).toHaveJSProperty('open', true);

    await themeDialog.locator('[data-theme-choice="dark"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await page.keyboard.press('Escape');
    await expect(themeDialog).toHaveJSProperty('open', false);

    // Open Help dialog via keyboard shortcut '?'
    await page.keyboard.press('?');
    const helpDialog = page.locator('otr-help-dialog dialog');
    await expect(helpDialog).toHaveJSProperty('open', true);

    await page.keyboard.press('Escape');
    await expect(helpDialog).toHaveJSProperty('open', false);
  });
});
