import { expect, test } from '@playwright/test';
import { installMockApi } from './fixtures';

test.describe('Settings watchlist and aliases sections', () => {
  test('tracks watchlist and aliases dirty state independently and saves separately', async ({
    page,
  }) => {
    const state = await installMockApi(page);
    await page.goto('/settings?tab=intel');

    const intelTab = page.getByRole('tab', { name: /Watchlist & Aliases/ });
    const watchlistEl = page.locator('otr-settings-watchlist');
    const aliasesEl = page.locator('otr-settings-aliases');

    await expect(intelTab).toHaveAttribute('aria-selected', 'true');
    await expect(intelTab).not.toHaveClass(/dirty/);
    await expect(watchlistEl).toContainText('Watchlist Alerts (1 rule)');
    await expect(aliasesEl).toContainText('Search Aliases (1 rule)');

    // Dirty both forms independently
    await watchlistEl.locator('.watch-name-input').fill('Transit & Rail Watch');
    await aliasesEl.getByRole('button', { name: 'Add Alias' }).click();
    const newCanonical = aliasesEl.locator('tbody tr').last().getByLabel('Canonical name');
    const newAliases = aliasesEl.locator('tbody tr').last().getByLabel('Aliases');
    await newCanonical.fill('City Council');
    await newAliases.fill('Council, City Hall');

    await expect(intelTab).toHaveClass(/dirty/);
    await expect(watchlistEl.getByRole('button', { name: 'Save Watchlist *' })).toBeVisible();
    await expect(aliasesEl.getByRole('button', { name: 'Save Aliases *' })).toBeVisible();

    // Saving watchlist clears watchlist dirty state but keeps the tab dirty (aliases still unsaved)
    await watchlistEl.getByRole('button', { name: 'Save Watchlist *' }).click();
    await expect(
      watchlistEl.getByRole('button', { name: 'Save Watchlist', exact: true }),
    ).toBeVisible();
    await expect(watchlistEl.getByRole('status')).toContainText('Saved 1 watchlist alert rule(s).');
    await expect(intelTab).toHaveClass(/dirty/);
    expect(state.savedWatchlistPayloads).toHaveLength(1);
    expect(state.savedWatchlistPayloads[0][0].name).toBe('Transit & Rail Watch');

    // Saving aliases now clears the tab's dirty indicator completely
    await aliasesEl.getByRole('button', { name: 'Save Aliases *' }).click();
    await expect(
      aliasesEl.getByRole('button', { name: 'Save Aliases', exact: true }),
    ).toBeVisible();
    await expect(aliasesEl.getByRole('status')).toContainText('Saved 2 search alias rule(s).');
    await expect(intelTab).not.toHaveClass(/dirty/);
    expect(state.savedAliasesPayloads).toHaveLength(1);
    expect(state.savedAliasesPayloads[0]).toHaveLength(2);
    expect(state.savedAliasesPayloads[0][1]).toEqual({
      canonical: 'City Council',
      entity_type: '',
      aliases: ['Council', 'City Hall'],
    });
  });

  test('validates empty watchlist rules before saving', async ({ page }) => {
    const state = await installMockApi(page);
    await page.goto('/settings?tab=intel');

    const watchlistEl = page.locator('otr-settings-watchlist');
    await watchlistEl.getByRole('button', { name: 'Add Rule' }).click();
    await watchlistEl.getByRole('button', { name: 'Save Watchlist *' }).click();

    await expect(watchlistEl.getByRole('status')).toContainText(
      'Rule #2 needs at least one keyword, speaker, or semantic concept before saving',
    );
    expect(state.savedWatchlistPayloads).toHaveLength(0);
  });

  test('adds an example watchlist draft when opened with ?example=watchlist and empty list', async ({
    page,
  }) => {
    await installMockApi(page, (state) => {
      state.settings.watchlist = [];
    });

    await page.goto('/settings?tab=intel&example=watchlist');

    const watchlistEl = page.locator('otr-settings-watchlist');
    await expect(watchlistEl).toContainText('Watchlist Alerts (1 rule)');
    await expect(watchlistEl.locator('.watch-name-input')).toHaveValue('Example Authority');
    await expect(watchlistEl.getByRole('status')).toContainText('Example rule added as a draft');
    await expect(page).toHaveURL(/\/settings\?tab=intel$/);
  });
});
