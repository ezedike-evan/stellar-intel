/*
 * Verifies the public /anchors page renders anchor scorecards and the
 * corridor rate leaderboard, and that the corridor filter works.
 *
 * The leaderboard fetches `/api/rates/<corridor>` from the browser, and that
 * route quotes live anchors. Left unstubbed, this spec passed or failed with
 * whichever anchor answered from the CI runner: once MoneyGram stopped
 * answering for usdc-ngn (and the nightly ledger then marked it degraded) the
 * default corridor had no quote, the page correctly showed its empty state,
 * and the table this spec looks for never rendered (#2401). The rates are
 * stubbed here so the spec checks the page, not the anchors' uptime.
 */
import { test, expect, type Page, type Route } from '@playwright/test';

function ratesFor(corridorId: string, rates: 'one-quote' | 'none') {
  return {
    corridorId,
    rates:
      rates === 'none'
        ? []
        : [
            {
              anchorId: 'fixture-anchor',
              anchorName: 'Fixture Anchor',
              corridorId,
              fee: 1,
              feeType: 'flat',
              exchangeRate: 1500,
              totalReceived: 148500,
              source: 'sep38',
              updatedAt: new Date().toISOString(),
            },
          ],
    pending: [],
    bestRateId: rates === 'none' ? '' : 'fixture-anchor',
    errors: [],
  };
}

/** Stubs the rates route and records which corridors the page asked for. */
async function stubRates(page: Page, rates: 'one-quote' | 'none'): Promise<string[]> {
  const requested: string[] = [];
  await page.route('**/api/rates/**', (route: Route) => {
    const corridorId = decodeURIComponent(
      new URL(route.request().url()).pathname.split('/').pop() ?? ''
    );
    requested.push(corridorId);
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(ratesFor(corridorId, rates)),
    });
  });
  return requested;
}

test.describe('Anchors page', () => {
  test('renders scorecards and the corridor leaderboard with a working corridor filter', async ({
    page,
  }) => {
    const requested = await stubRates(page, 'one-quote');

    await page.goto('/anchors');
    await expect(page.getByRole('heading', { name: 'Anchors', level: 1 })).toBeVisible();

    await expect(page.getByRole('heading', { name: 'Corridor leaderboard' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Anchor' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'You Receive' })).toBeVisible();
    await expect(page.getByRole('row', { name: /Fixture Anchor/ })).toBeVisible();

    const filter = page.getByRole('group', { name: 'Filter leaderboard by corridor' });
    const corridorButtons = filter.getByRole('button');
    await expect(corridorButtons.first()).toBeVisible();
    // Every offered corridor is listed, working or not, so the one the page opens on is
    // not always the first button.
    const isPressed = (i: number) => corridorButtons.nth(i).getAttribute('aria-pressed');
    const opened = (await isPressed(0)) === 'true' ? 0 : 1;
    const other = 1 - opened;
    await expect(corridorButtons.nth(opened)).toHaveAttribute('aria-pressed', 'true');

    await corridorButtons.nth(other).click();
    // Assert the selected state, not the class that paints it: the filter is
    // styled from theme tokens now, and asserting `bg-blue-600` kept this test
    // red for every restyle without ever checking that selection worked.
    await expect(corridorButtons.nth(other)).toHaveAttribute('aria-pressed', 'true');
    await expect(corridorButtons.nth(opened)).toHaveAttribute('aria-pressed', 'false');
    // Read the selected id from the URL rather than hard-coding one.
    await expect(page).toHaveURL(/[?&]corridor=[a-z]+-[a-z]+(&|$)/);
    const selected = new URL(page.url()).searchParams.get('corridor') ?? '';
    expect(selected).not.toBe(requested[0]);

    // The filter must re-rank the newly selected corridor, not only restyle a button.
    await expect.poll(() => requested).toContain(selected);
    await expect(page.getByRole('row', { name: /Fixture Anchor/ })).toBeVisible();
  });

  test('says so when no anchor quotes the selected corridor', async ({ page }) => {
    await stubRates(page, 'none');

    await page.goto('/anchors');
    await expect(page.getByRole('heading', { name: 'Corridor leaderboard' })).toBeVisible();
    await expect(
      page.getByText('No anchor is giving a price on this corridor right now.')
    ).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Anchor' })).toHaveCount(0);
  });
});
