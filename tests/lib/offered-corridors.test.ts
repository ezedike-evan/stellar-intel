import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ANCHORS, VISIBLE_CORRIDORS } from '@/constants/anchors';
import {
  getAnchorsByCorridorId,
  getDepositCapableAnchors,
  getFailingAnchorsByCorridorId,
  getOfferedCorridors,
  isCorridorFailing,
} from '@/lib/stellar/anchors';
import { fetchCorridorRates } from '@/lib/stellar/server-rates';
import { fetchDepositRates } from '@/lib/stellar/deposit-rates';

// The ledger object is read by reference on every call, so tests rewrite its
// anchors in place to simulate a night's outages.
const ledger = vi.hoisted(() => ({
  thresholdNights: 3,
  updatedAt: '2026-01-01T00:00:00.000Z',
  anchors: {} as Record<string, object>,
}));
vi.mock('@/constants/anchor-health.json', () => ({ default: ledger }));

const DOWN = {
  consecutiveFailures: 16,
  degraded: true,
  lastCheckedAt: '2026-12-30T11:54:00.374Z',
  lastStatus: 'fail',
  lastError: 'TypeError:ECONNRESET',
};

function degrade(...ids: string[]) {
  ledger.anchors = Object.fromEntries(ids.map((id) => [id, DOWN]));
}

beforeEach(() => {
  ledger.anchors = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('no network in this test');
    })
  );
});

describe('a corridor whose anchors are all failing', () => {
  it('stays listed, in registry order, and is marked as failing', () => {
    const before = getOfferedCorridors().map((c) => c.id);
    expect(before).toEqual(VISIBLE_CORRIDORS.map((c) => c.id));
    expect(isCorridorFailing('ngnt-ngn')).toBe(false);

    degrade('cowrie');
    expect(getOfferedCorridors().map((c) => c.id)).toEqual(before);
    expect(isCorridorFailing('ngnt-ngn')).toBe(true);

    degrade(...ANCHORS.map((a) => a.id));
    expect(getOfferedCorridors().map((c) => c.id)).toEqual(before);
  });

  it('is not marked as failing while one anchor still works', () => {
    degrade('aps');
    expect(isCorridorFailing('usdc-brl')).toBe(false);
  });

  it('is never quoted or routed: showing an anchor does not offer it', () => {
    degrade('cowrie');
    expect(getFailingAnchorsByCorridorId('ngnt-ngn').map((a) => a.id)).toEqual(['cowrie']);
    expect(getAnchorsByCorridorId('ngnt-ngn')).toEqual([]);
    expect(getDepositCapableAnchors('ngnt-ngn')).toEqual([]);
  });

  it.each([
    ['cash-out', () => fetchCorridorRates('ngnt-ngn', '100')],
    ['deposit', () => fetchDepositRates('ngnt-ngn', '100')],
  ])('the %s answer names the anchor and why, without calling it', async (_kind, ask) => {
    degrade('cowrie');
    const { rates, bestRateId, errors } = await ask();
    expect(rates).toEqual([]);
    expect(bestRateId).toBeFalsy();
    expect(errors).toEqual([
      {
        anchorId: 'cowrie',
        anchorName: 'Cowrie Exchange',
        reason: 'Failing: 16 nightly checks in a row, last on 2026-12-30: TypeError:ECONNRESET',
      },
    ]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('leaves out watch-only anchors, which were never offered there', () => {
    degrade(...ANCHORS.map((a) => a.id));
    for (const c of VISIBLE_CORRIDORS) {
      expect(getFailingAnchorsByCorridorId(c.id).some((a) => a.watchOnly)).toBe(false);
    }
  });
});
