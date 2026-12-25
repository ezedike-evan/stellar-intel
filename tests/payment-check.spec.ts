import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  blockedMessage,
  checkBeforePayment,
  decidePayment,
  PAYMENT_MAX_STALENESS_SECONDS,
  PaymentCheckUnavailableError,
} from '@/lib/payment-check';
import {
  evaluateAllowance,
  type AllowanceRecord,
  type AllowanceVerdict,
} from '@/lib/reputation/allowance';

const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const THRESHOLDS = { maxStalenessSeconds: PAYMENT_MAX_STALENESS_SECONDS, maxDeviationBps: 500 };

/** Real verdicts from the published evaluator, so the two cannot drift apart. */
function verdict(over: Partial<AllowanceRecord> = {}): AllowanceVerdict {
  const record: AllowanceRecord = {
    anchorId: 'zeam',
    status: 'ok',
    checkedAt: new Date(NOW - 6 * 3_600_000).toISOString(),
    priceDeviationBps: 0,
    priceCorridor: 'usdc-brl',
    ...over,
  };
  return evaluateAllowance(record.anchorId, record, THRESHOLDS, NOW);
}

function decide(v: AllowanceVerdict, direction: 'offramp' | 'onramp' = 'offramp') {
  return decidePayment(
    { passing: v.passes ? [v] : [], failing: v.passes ? [] : [v] },
    'zeam',
    direction
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('decidePayment', () => {
  it('allows an anchor that passes, with a record from six hours ago', () => {
    expect(decide(verdict()).decision).toBe('allow');
  });

  it('blocks an anchor whose own quote contradicts itself, but only warns on a deposit', () => {
    const refused = verdict({ priceDeviationBps: null, quoteRejected: 'contradicts itself' });
    expect(refused.reasons.map((r) => r.code)).toEqual(['PRICE_REJECTED']);
    expect(decide(refused).decision).toBe('block');
    expect(decide(refused, 'onramp').decision).toBe('confirm');
  });

  it('blocks a quote far below the market', () => {
    const check = decide(verdict({ priceDeviationBps: -9707 }));
    expect(check.decision).toBe('block');
    expect(check.reasons[0]?.message).toBe('This anchor’s price is 97.1% below the market rate.');
  });

  it.each([
    ['down', 'block'],
    ['degraded', 'confirm'],
    ['unknown', 'confirm'],
  ] as const)('a %s anchor means %s', (status, decision) => {
    expect(decide(verdict({ status })).decision).toBe(decision);
  });

  it('blocks on a record older than a day, or one that was never checked', () => {
    const old = new Date(NOW - 25 * 3_600_000).toISOString();
    expect(decide(verdict({ checkedAt: old })).decision).toBe('block');
    expect(decide(verdict({ checkedAt: null })).decision).toBe('block');
  });

  it('asks the user when the price cannot be verified', () => {
    expect(decide(verdict({ priceDeviationBps: null })).decision).toBe('confirm');
  });

  it('blocks when one reason blocks and another only needs confirming', () => {
    const check = decide(verdict({ status: 'down', priceDeviationBps: null }));
    expect(check.decision).toBe('block');
    expect(check.reasons).toHaveLength(2);
  });

  it('only warns about a cash-out price when the user is depositing', () => {
    expect(decide(verdict({ priceDeviationBps: -9707 }), 'onramp').decision).toBe('confirm');
    expect(decide(verdict({ status: 'down' }), 'onramp').decision).toBe('block');
  });

  it('blocks an anchor the corridor does not list', () => {
    expect(decidePayment({ passing: [], failing: [] }, 'zeam', 'offramp').decision).toBe('block');
  });

  it('names a passing anchor in the blocked message', () => {
    const good = verdict({ anchorId: 'latamex' });
    const bad = verdict({ priceDeviationBps: -9707 });
    const check = decidePayment({ passing: [good], failing: [bad] }, 'zeam', 'offramp');
    expect(blockedMessage(check)).toContain('Latamex passes our checks');
  });
});

describe('checkBeforePayment', () => {
  const params = { anchorId: 'zeam', corridorId: 'usdc-brl', direction: 'offramp' as const };

  it('asks the published endpoint for a day-long freshness limit', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({ passing: [verdict()], failing: [] })
    );
    vi.stubGlobal('fetch', fetchMock);

    expect((await checkBeforePayment(params)).decision).toBe('allow');
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      '/api/v1/anchors/passing?corridor=usdc-brl&maxStalenessSeconds=86400'
    );
  });

  it.each([
    ['an HTTP error', async () => new Response('', { status: 500 })],
    ['an unexpected body', async () => Response.json({})],
    [
      'a network failure',
      async () => {
        throw new TypeError('fetch failed');
      },
    ],
  ])('refuses to continue on %s', async (_name, impl) => {
    vi.stubGlobal('fetch', vi.fn(impl));
    await expect(checkBeforePayment(params)).rejects.toBeInstanceOf(PaymentCheckUnavailableError);
  });
});
