import { test, expect } from '@playwright/test';

test.describe('Anchor directory mobile layout (360px)', () => {
  test.use({ viewport: { width: 360, height: 780 } });

  test('renders Listed operators without horizontal scroll and keeps first operator link in viewport', async ({
    page,
  }) => {
    await page.goto('/anchors/directory');

    const table = page.getByRole('table', { name: 'Listed operators' });
    await expect(table).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(0);

    const firstBodyRow = table.locator('tbody tr').first();
    const firstOperatorLink = firstBodyRow.locator('th, td').first().getByRole('link');
    await expect(firstOperatorLink).toBeVisible();
    const box = await firstOperatorLink.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(360);
  });
});

test.describe('Anchor directory desktop layout (1280px)', () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test('renders the Listed operators header row visibly', async ({ page }) => {
    await page.goto('/anchors/directory');

    const table = page.getByRole('table', { name: 'Listed operators' });
    const headerRow = table.locator('thead tr');
    await expect(headerRow).toBeVisible();

    const box = await headerRow.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThan(200);
    expect(box!.height).toBeGreaterThan(10);
  });
});
