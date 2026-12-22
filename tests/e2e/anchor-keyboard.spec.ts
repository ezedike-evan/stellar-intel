import { test, expect } from '@playwright/test';

test.describe('[e2e] anchor pages keyboard navigation', () => {
  test('focus ring visible on the dispute log link in /anchors/cowrie', async ({ page }) => {
    await page.goto('/anchors/cowrie');

    // Wait for the page to settle
    await expect(page.getByRole('heading', { level: 1, name: /Cowrie/ })).toBeVisible();

    const disputeLink = page.getByRole('link', { name: /full dispute log/i });
    await expect(disputeLink).toBeVisible();

    // Focus it and check for focus ring
    await disputeLink.focus();
    const hasFocusIndicator = await disputeLink.evaluate((el) => {
      const style = window.getComputedStyle(el);
      return style.boxShadow !== 'none' && style.boxShadow !== '';
    });
    expect(hasFocusIndicator).toBe(true);
  });

  test('focus ring visible on directory filter links in /anchors/directory', async ({ page }) => {
    await page.goto('/anchors/directory');

    await expect(page.getByRole('heading', { name: 'Anchor directory' })).toBeVisible();

    // Focus first tier filter link and check focus ring
    const tierLink = page.getByRole('link', { name: 'Routable', exact: true });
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
    const firstAnchorLink = page.locator('tbody tr').first().getByRole('link');
    await firstAnchorLink.focus();
    const hasFocus = await firstAnchorLink.evaluate((el) => {
      const style = window.getComputedStyle(el);
      return style.boxShadow !== 'none' && style.boxShadow !== '';
    });
    expect(hasFocus).toBe(true);
  });
});
