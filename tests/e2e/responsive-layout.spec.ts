/**
 * Layout at the three widths the product is checked at: 390 (phone), 1024 (the
 * `lg` breakpoint, where the drawer turns into a centred modal) and 1440.
 *
 * Only a real browser can catch these: both bugs this guards against were
 * correct markup with the wrong computed geometry.
 *   - a closed drawer must be completely outside the viewport, an open one
 *     centred (`lg`) or docked to the bottom (below `lg`);
 *   - on a phone, the columns and buttons past the right edge of a table must be
 *     reachable by scrolling the table, without the page scrolling sideways.
 */
import { test, expect, type Locator, type Page } from '@playwright/test';
import { fakeFreighterInitScript } from './helpers/fake-freighter';
import { onrampQuoteResponse } from '../fixtures/onramp/deposit-e2e';

const PHONE = { width: 390, height: 844 };
const VIEWPORTS = [PHONE, { width: 1024, height: 768 }, { width: 1440, height: 900 }];
const LG = 1024;

// Under `next dev` the first request to a route compiles it.
const FIRST_PAINT = { timeout: 30_000 };

function rate(anchorId: string, anchorName: string, exchangeRate: number) {
  return {
    anchorId,
    anchorName,
    corridorId: 'usdc-ngn',
    fee: 2,
    feeType: 'flat',
    exchangeRate,
    totalReceived: 98 * exchangeRate,
    source: 'sep24-fee',
    updatedAt: new Date().toISOString(),
  };
}

const offrampRates = {
  corridorId: 'usdc-ngn',
  rates: [rate('cowrie', 'Cowrie', 1580), rate('moneygram', 'MoneyGram', 1370)],
  pending: [],
  bestRateId: 'cowrie',
  errors: [],
};

test.beforeEach(async ({ page }) => {
  test.slow();
  await page.addInitScript(
    `Object.defineProperty(navigator, 'onLine', { get: () => true });
     localStorage.setItem('theme', 'dark');`
  );
  await page.addInitScript(fakeFreighterInitScript());
  await page.route('**/api/rates/**', (route) => route.fulfill({ json: offrampRates }));
  await page.route('**/api/v1/onramp/quote**', (route) =>
    route.fulfill({ json: onrampQuoteResponse })
  );
});

/** Where the element sits against the layout viewport (scrollbar excluded). */
async function geometry(element: Locator) {
  return element.evaluate((el) => {
    const { top, bottom, left, right } = el.getBoundingClientRect();
    const { clientWidth: width, clientHeight: height } = document.documentElement;
    return { top, bottom, left, right, width, height };
  });
}

async function expectOffScreen(drawer: Locator) {
  await expect
    .poll(async () => {
      const box = await geometry(drawer);
      return box.top - box.height;
    }, FIRST_PAINT)
    .toBeGreaterThanOrEqual(0);
}

async function expectOpenInPlace(drawer: Locator) {
  await expect
    .poll(async () => {
      const box = await geometry(drawer);
      const centredX = Math.abs((box.left + box.right) / 2 - box.width / 2);
      if (box.width < LG) {
        // Bottom sheet: docked to the bottom edge, full width.
        return Math.max(centredX, Math.abs(box.bottom - box.height));
      }
      return Math.max(centredX, Math.abs((box.top + box.bottom) / 2 - box.height / 2));
    }, FIRST_PAINT)
    .toBeLessThanOrEqual(1);
}

const DRAWERS = [
  {
    path: '/offramp',
    dialog: 'Execute off-ramp',
    action: (page: Page) =>
      page.getByRole('table').getByRole('button', { name: 'Off-ramp' }).first(),
  },
  {
    path: '/onramp?corridor=usdc-ngn&amount=10000',
    dialog: 'Deposit',
    action: (page: Page) => page.getByRole('button', { name: 'Deposit with Cowrie' }),
  },
];

for (const viewport of VIEWPORTS) {
  for (const { path, dialog, action } of DRAWERS) {
    test(`${path} at ${viewport.width}px: closed drawer is off screen, open one in place`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto(path);

      // By attribute: a closed drawer is aria-hidden, so it has no role to query.
      const drawer = page.locator(`[role="dialog"][aria-label="${dialog}"]`);
      await expect(drawer).toBeAttached(FIRST_PAINT);
      await expectOffScreen(drawer);

      await expect(action(page)).toBeEnabled(FIRST_PAINT);
      await action(page).click();
      await expectOpenInPlace(drawer);

      await drawer.getByRole('button', { name: 'Close' }).click();
      await expectOffScreen(drawer);
    });
  }
}

for (const viewport of VIEWPORTS.filter(({ width }) => width >= LG)) {
  test(`cash-out table fits at ${viewport.width}px: the Off-ramp button needs no scrolling`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto('/offramp');
    const table = page.getByRole('table');
    // Two quotes give the best row every badge it can carry, its widest state.
    await expect(table.getByText(/^Save /)).toBeVisible(FIRST_PAINT);

    await expect
      .poll(
        () =>
          table
            .locator('..')
            .evaluate((box) => box.scrollWidth - box.getBoundingClientRect().width),
        FIRST_PAINT
      )
      .toBeLessThanOrEqual(0);
  });
}

/**
 * Scrolls the table the way a person can (wheel or swipe), then checks the
 * target is inside the box the table is clipped to. Playwright's own
 * scroll-into-view is deliberately not used: it also scrolls `overflow: hidden`
 * boxes, which nobody with a finger can.
 */
async function expectReachableByScrolling(page: Page, table: Locator, target: Locator) {
  // Centre the table so the pointer is clear of the sticky header and bottom nav.
  await table.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'start' }));
  const head = await table.locator('thead').boundingBox();
  if (!head) throw new Error('table has no visible header');
  await page.mouse.move(head.x + 20, head.y + head.height / 2);
  await page.mouse.wheel(5000, 0);

  await expect
    .poll(async () => {
      const box = await target.boundingBox();
      const clip = await table.locator('..').boundingBox();
      if (!box || !clip) return false;
      const right = Math.min(clip.x + clip.width, PHONE.width);
      return box.x >= Math.max(clip.x, 0) && box.x + box.width <= right + 1;
    }, FIRST_PAINT)
    .toBe(true);

  const pageOverflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(pageOverflow, 'the table scrolls, not the page').toBeLessThanOrEqual(0);
}

test.describe('390px: every column is reachable', () => {
  test.use({ viewport: PHONE });

  test('cash-out table: the amount received and the Off-ramp button', async ({ page }) => {
    await page.goto('/offramp');
    const table = page.getByRole('table');
    const button = table.getByRole('button', { name: 'Off-ramp' }).first();
    await expect(button).toBeVisible(FIRST_PAINT);

    await expectReachableByScrolling(page, table, button);
    await expectReachableByScrolling(
      page,
      table,
      table.getByRole('columnheader', { name: 'You Receive' })
    );
  });

  test('anchors leaderboard: the amount received', async ({ page }) => {
    await page.goto('/anchors');
    const table = page
      .getByRole('table')
      .filter({ has: page.getByRole('columnheader', { name: 'Rate Rank' }) });
    await expect(table.getByText('Cowrie')).toBeVisible(FIRST_PAINT);

    await expectReachableByScrolling(
      page,
      table,
      table.getByRole('columnheader', { name: 'You Receive' })
    );
  });

  test('cash-in table: the Deposit button', async ({ page }) => {
    await page.goto('/onramp?corridor=usdc-ngn&amount=10000');
    const button = page.getByRole('button', { name: 'Deposit with Cowrie' });
    await expect(button).toBeVisible(FIRST_PAINT);

    await expectReachableByScrolling(page, page.getByRole('table'), button);
  });
});
