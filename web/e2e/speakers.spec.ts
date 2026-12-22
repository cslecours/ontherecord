import { expect, test } from '@playwright/test';
import { installMockApi } from './fixtures';

test.describe('Speakers management and modal workflows', () => {
  test('renames a speaker inline and persists the updated name', async ({ page }) => {
    const state = await installMockApi(page);
    await page.goto('/speakers');

    const card = page.locator('[data-speaker-id="spk-2"]');
    await expect(card).toContainText('Speaker #2');

    await card.getByRole('button', { name: 'Rename Speaker #2' }).click();
    const input = page.locator('#spk-inline-name-input');
    await expect(input).toBeVisible();
    await input.fill('Clara Ruiz');
    await card.getByRole('button', { name: 'Save' }).click();

    await expect(card).toContainText('Clara Ruiz');
    expect(state.renamedCalls).toEqual([{ id: 'spk-2', display_name: 'Clara Ruiz' }]);
  });

  test('searches catalog in SpeakerMergeModal and merges selected speaker', async ({ page }) => {
    const state = await installMockApi(page);
    await page.goto('/speakers');

    const aliceCard = page.locator('[data-speaker-id="spk-1"]');
    await aliceCard.getByRole('button', { name: 'Merge' }).click();

    const modal = page.locator('#spk-modal');
    await expect(modal).toHaveJSProperty('open', true);
    await expect(modal).toContainText('Closest voice matches');
    await expect(modal).toContainText('Speaker #2');

    // Search catalog manually for Bob Chen
    await modal.locator('#merge-search').fill('Bob');
    const bobOption = modal.getByRole('option', { name: /Bob Chen/ });
    await expect(bobOption).toBeVisible();
    await bobOption.click();

    // Switch keep direction to Bob Chen and submit
    await modal
      .getByRole('group', { name: 'Choose speaker to keep' })
      .getByRole('button', { name: 'Keep Bob Chen' })
      .click();
    await modal.getByRole('button', { name: 'Merge & keep Bob Chen' }).click();

    await expect(modal).toHaveJSProperty('open', false);
    expect(state.mergedCalls).toEqual([{ sourceId: 'spk-1', targetId: 'spk-3' }]);
    await expect(page.locator('[data-speaker-id="spk-1"]')).toHaveCount(0);
    await expect(page.locator('[data-speaker-id="spk-3"]')).toBeVisible();
  });

  test('filters thresholds, skips, and merges pairs in SpeakerDuplicatesModal', async ({
    page,
  }) => {
    const state = await installMockApi(page);
    await page.goto('/speakers');

    await page.getByRole('button', { name: /Review duplicates/ }).click();
    const modal = page.locator('#spk-modal');
    await expect(modal).toHaveJSProperty('open', true);
    await expect(modal).toContainText('2 pairs');

    // Filter up to 85%+ -> only 88% match remains
    await modal.getByRole('button', { name: '85%+' }).click();
    await expect(modal).toContainText('1 pair');
    await expect(modal).toContainText('88% match');

    // Back to 65%+ -> skip the second pair (71% match), then merge the first
    await modal.getByRole('button', { name: '65%+' }).click();
    await expect(modal).toContainText('2 pairs');

    await modal.getByRole('button', { name: 'Skip' }).nth(1).click();
    await expect(modal).toContainText('1 pair');

    await modal.getByRole('button', { name: 'Keep Alice Martin' }).click();
    await expect(modal).toContainText('No duplicate pairs above 65% similarity.');
    expect(state.mergedCalls).toEqual([{ sourceId: 'spk-2', targetId: 'spk-1' }]);

    await modal.getByRole('button', { name: 'Done' }).click();
    await expect(modal).toHaveJSProperty('open', false);
    await expect(page.locator('[data-speaker-id="spk-2"]')).toHaveCount(0);
  });

  test('supports bulk selection and delete confirmation modal', async ({ page }) => {
    const state = await installMockApi(page);
    await page.goto('/speakers');

    await page.locator('[data-speaker-id="spk-2"] input[type="checkbox"]').check();
    await page.locator('[data-speaker-id="spk-4"] input[type="checkbox"]').check();

    const bulkBar = page.getByRole('region', { name: 'Bulk speaker actions' });
    await expect(bulkBar).toContainText('2 speakers selected');

    await bulkBar.getByRole('button', { name: 'Delete selected' }).click();
    const modal = page.locator('#spk-modal');
    await expect(modal).toHaveJSProperty('open', true);
    await expect(modal).toContainText('Delete 2 speakers?');

    await modal.getByRole('button', { name: 'Delete 2' }).click();
    await expect(modal).toHaveJSProperty('open', false);
    expect(state.deletedIds.sort()).toEqual(['spk-2', 'spk-4']);
    await expect(page.locator('[data-speaker-id="spk-2"]')).toHaveCount(0);
    await expect(page.locator('[data-speaker-id="spk-4"]')).toHaveCount(0);
  });

  test('previews and applies batch cleanup in SpeakerConsolidateModal', async ({ page }) => {
    const state = await installMockApi(page);
    await page.goto('/speakers');

    await page.getByRole('button', { name: /Auto-consolidate/ }).click();
    const modal = page.locator('#spk-modal');
    await expect(modal).toHaveJSProperty('open', true);

    // Default 78% threshold matches Alice Martin + Speaker #2 (88%)
    await expect(modal).toContainText('Alice Martin');
    await expect(modal).toContainText('+1 merged');
    await expect(modal).toContainText('Merge 1 duplicate');

    // Lower threshold to 68% -> also picks up Bob Chen + Speaker #4 (71%)
    await modal.getByRole('button', { name: '68% Aggressive' }).click();
    await expect(modal).toContainText('Bob Chen');
    await expect(modal).toContainText('Merge 2 duplicates');

    await modal.getByRole('button', { name: 'Merge 2 duplicates' }).click();
    await expect(modal).toHaveJSProperty('open', false);
    expect(state.consolidateCalls).toHaveLength(1);
    expect(state.consolidateCalls[0].dry_run).toBe(false);
    await expect(page.locator('[data-speaker-id="spk-2"]')).toHaveCount(0);
    await expect(page.locator('[data-speaker-id="spk-4"]')).toHaveCount(0);
    await expect(page.locator('[data-speaker-id="spk-1"]')).toBeVisible();
    await expect(page.locator('[data-speaker-id="spk-3"]')).toBeVisible();
  });
});
