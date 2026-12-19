import { expect, test } from '@playwright/test';
import { installMockApi } from './fixtures';

test.describe('Player deck, speed menu, and global dock', () => {
  test('supports speed menu keyboard navigation, Escape priority, and deck/dock sync', async ({
    page,
  }) => {
    await installMockApi(page);
    await page.goto('/listen');

    const deck = page.locator('otr-player');
    const deckSpeed = deck.locator('otr-speed-menu');
    const trigger = deckSpeed.locator('#btn-speed');
    const menu = deckSpeed.locator('#speed-menu');

    await expect(deck.locator('#deck-show')).toContainText('Metro Radio');
    await expect(trigger).toHaveText('1×');

    // Open Jump drawer first, then open speed menu — Escape should close speed menu first.
    await deck.locator('#btn-jump-toggle').click();
    await expect(deck.locator('#jump-drawer')).toHaveClass(/open/);

    await trigger.focus();
    await page.keyboard.press('ArrowDown');
    await expect(menu).toHaveClass(/open/);
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');

    // Press Home -> top option is 2× (speeds are ordered descending in the upward popover)
    await page.keyboard.press('Home');
    await expect(deckSpeed.locator('[data-speed="2"]')).toBeFocused();

    // Press End -> bottom option is 0.75×
    await page.keyboard.press('End');
    await expect(deckSpeed.locator('[data-speed="0.75"]')).toBeFocused();

    // Escape closes speed menu only, leaving jump drawer open
    await page.keyboard.press('Escape');
    await expect(menu).not.toHaveClass(/open/);
    await expect(trigger).toBeFocused();
    await expect(deck.locator('#jump-drawer')).toHaveClass(/open/);

    // Second Escape closes the jump drawer
    await page.keyboard.press('Escape');
    await expect(deck.locator('#jump-drawer')).not.toHaveClass(/open/);

    // Reopen and pick 1.5× via click; verify outside-click dismissal first
    await trigger.click();
    await expect(menu).toHaveClass(/open/);
    await deck.locator('#deck-show').click();
    await expect(menu).not.toHaveClass(/open/);

    await trigger.click();
    await deckSpeed.locator('[data-speed="1.5"]').click();
    await expect(trigger).toHaveText('1.5×');
    await expect(menu).not.toHaveClass(/open/);

    // Navigate to /speakers so global dock becomes visible and verify synced speed
    await page.locator('.sidebar-link[data-section="speakers"]').click();
    const dock = page.locator('otr-player-dock');
    const dockSpeedTrigger = dock.locator('otr-speed-menu #btn-speed');
    await expect(dock).not.toHaveAttribute('dock-hidden', '');
    await expect(dockSpeedTrigger).toHaveText('1.5×');

    // Change speed from the dock back to 1.25×
    await dockSpeedTrigger.click();
    await dock.locator('otr-speed-menu [data-speed="1.25"]').click();
    await expect(dockSpeedTrigger).toHaveText('1.25×');
  });

  test('live mode disables speed, trim, and skip controls and projects live metadata', async ({
    page,
  }) => {
    await installMockApi(page);
    await page.goto('/listen');

    const deck = page.locator('otr-player');
    await expect(deck.locator('#deck-show')).toContainText('Metro Radio');

    const liveBtn = deck.locator('#btn-live');
    await liveBtn.click();

    await expect(liveBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(deck.locator('#deck-live-pill')).toHaveClass(/visible/);
    await expect(deck.locator('#deck-meta')).toHaveText('Real-time stream');
    await expect(deck.locator('#deck-show')).toContainText('Metro Radio · Morning Briefing');
    await expect(deck.locator('otr-speed-menu #btn-speed')).toBeDisabled();
    await expect(deck.locator('#btn-trim-toggle')).toBeDisabled();
    await expect(deck.locator('[data-skip="-10"]')).toBeDisabled();

    // Return to DVR mode
    await liveBtn.click();
    await expect(liveBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(deck.locator('#deck-live-pill')).not.toHaveClass(/visible/);
    await expect(deck.locator('otr-speed-menu #btn-speed')).toBeEnabled();
    await expect(deck.locator('#btn-trim-toggle')).toBeEnabled();
  });

  test('expands transcript panel and filters segments', async ({ page }) => {
    const errors: Error[] = [];
    page.on('pageerror', (err) => errors.push(err));
    await installMockApi(page);
    await page.goto('/listen');

    const tx = page.locator('otr-transcript');
    const toggleBtn = tx.locator('#btn-tx-toggle');
    await expect(toggleBtn).toContainText('Show');
    await expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');

    await toggleBtn.click();
    await expect(toggleBtn).toContainText('Hide');
    await expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(tx.locator('#tx-stream')).toContainText('Welcome back to Morning Briefing');
    await expect(tx.locator('#tx-stream')).toContainText('Council votes tonight');

    await tx.locator('#tx-filter').fill('transit');
    await expect(tx.locator('#tx-stream')).not.toContainText('Welcome back to Morning Briefing');
    await expect(tx.locator('#tx-stream')).toContainText('Council votes tonight');

    expect(errors).toEqual([]);
  });
});
