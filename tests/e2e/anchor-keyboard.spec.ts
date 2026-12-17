import { test, expect } from '@playwright/test';

test.describe('[e2e] anchor pages keyboard navigation', () => {
  test('focus ring visible on corridor leaderboard link in /anchors/cowrie', async ({ page }) => {
    await page.goto('/anchors/cowrie');

    // Wait for the page to settle
    await expect(page.getByRole('heading', { name: 'Anchor profile' })).toBeVisible();

    // Find the View corridor leaderboard link (there may be one in the Corridors section)
    const corridorLink = page.getByRole('link', { name: /View corridor leaderboard/i });
    await expect(corridorLink).toBeVisible();

    // Focus it and check for focus ring
    await corridorLink.focus();
    const hasFocusIndicator = await corridorLink.evaluate((el) => {
      const style = window.getComputedStyle(el);
      return style.boxShadow !== 'none' && style.boxShadow !== '';
    });
    expect(hasFocusIndicator).toBe(true);
  });

  test('focus ring visible on directory filter links in /anchors/directory', async ({ page }) => {
    await page.goto('/anchors/directory');

    await expect(page.getByRole('heading', { name: 'Anchor directory' })).toBeVisible();

    // Focus first tier filter link and check focus ring
    const tierLink = page.locator('text:first-child a').first();
    await tierLink.focus();
    const hasFocus = await tierLink.evaluate((el) => {
      const style = window.getComputedStyle(el);
      return style.boxShadow !== 'none' && style.boxShadow !== '';
    });
    expect(hasFocus).toBe(true);
  });

  test('focus ring visible on standings page links', async ({ page }) => {
    await page.goto('/anchors/standings');

    await expect(page.getByRole('heading', { name: 'Anchor standings' })).toBeVisible();

    // Focus first anchor row and check focus ring
    const firstAnchorLink = page.locator('tr').first().getByRole('link');
    await firstAnchorLink.focus();
    const hasFocus = await firstAnchorLink.evaluate((el) => {
      const style = window.getComputedStyle(el);
      return style.boxShadow !== 'none' && style.boxShadow !== '';
    });
    expect(hasFocus).toBe(true);
  });
});
