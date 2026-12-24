import { describe, expect, it, vi } from 'vitest';
import { ANCHORS } from '@/constants/anchors';
import {
  DEFAULT_ALLOWANCE_THRESHOLDS,
  evaluateAllowance,
  loadAllowanceRecord,
  type AllowanceRecord,
  evaluateCorridorAllowance,
  UnknownCorridorError,
} from '@/lib/reputation/allowance';
import type { RateComparison } from '@/types';

const NOW = Date.parse('2026-12-21T12:00:00.000Z');

describe('evaluateAllowance', () => {
  it('passes a clean, fresh, fairly priced record including exact boundary values', () => {
    const exactFresh = new Date(
      NOW - DEFAULT_ALLOWANCE_THRESHOLDS.maxStalenessSeconds * 1000
    ).toISOString();
    const record: AllowanceRecord = {
      anchorId: 'zeam',
      status: 'ok',
      checkedAt: exactFresh,
      priceDeviationBps: 500,
      priceCorridor: 'usdc-usd',
    };

    const verdict = evaluateAllowance('zeam', record, DEFAULT_ALLOWANCE_THRESHOLDS, NOW);
    expect(verdict.passes).toBe(true);
    expect(verdict.reasons).toEqual([]);
    expect(verdict.checks).toEqual({ clean: true, fresh: true, fairlyPriced: true });
    expect(verdict.source).toBe('offchain');
  });

  it('fails closed for null record with ANCHOR_UNKNOWN', () => {
    const verdict = evaluateAllowance('missing', null, DEFAULT_ALLOWANCE_THRESHOLDS, NOW);
    expect(verdict.passes).toBe(false);
    expect(verdict.reasons).toEqual([
      { code: 'ANCHOR_UNKNOWN', detail: 'not in the Stellar Intel registry' },
    ]);
  });

  it('rejects 1ms past staleness limit, >500/-500 bps, null deviation, and lists multiple reasons in order', () => {
    const oneMsPast = new Date(
      NOW - DEFAULT_ALLOWANCE_THRESHOLDS.maxStalenessSeconds * 1000 - 1
    ).toISOString();
    const allBad = evaluateAllowance(
      'zeam',
      {
        anchorId: 'zeam',
        status: 'down',
        checkedAt: oneMsPast,
        priceDeviationBps: -501,
        priceCorridor: 'usdc-brl',
      },
      { maxStalenessSeconds: 3600, maxDeviationBps: 500 },
      NOW
    );

    expect(allBad.passes).toBe(false);
    expect(allBad.reasons.map((r) => r.code)).toEqual([
      'ANCHOR_UNHEALTHY',
      'RECORD_STALE',
      'PRICE_OFF_MARKET',
    ]);

    const nullPrice = evaluateAllowance(
      'zeam',
      {
        anchorId: 'zeam',
        status: 'ok',
        checkedAt: null,
        priceDeviationBps: null,
        priceCorridor: null,
      },
      DEFAULT_ALLOWANCE_THRESHOLDS,
      NOW
    );
    expect(nullPrice.reasons.map((r) => r.code)).toEqual(['RECORD_STALE', 'PRICE_UNKNOWN']);
  });
});

describe('loadAllowanceRecord', () => {
  it('returns null for an unknown anchor id', async () => {
    expect(await loadAllowanceRecord('not-a-real-anchor-id', {}, { store: null })).toBeNull();
  });

  it('combines ledger status, latest uptime probe downgrade, later timestamp, and worst-absolute deviation', async () => {
    const anchor = ANCHORS.find((a) => a.corridors.length >= 2) ?? ANCHORS[0]!;
    const [c1, c2] = anchor.corridors;

    const resolveRates = vi.fn(async (corridorId: string): Promise<RateComparison> => {
      if (corridorId === c1) {
        return {
          corridorId,
          rates: [
            {
              anchorId: anchor.id,
              source: 'sep38',
              marketDeviationBps: 120,
            } as unknown as RateComparison['rates'][number],
          ],
          pending: [],
          bestRateId: anchor.id,
        };
      }
      if (corridorId === c2) {
        return {
          corridorId,
          rates: [
            {
              anchorId: anchor.id,
              source: 'sep38',
              marketDeviationBps: -640,
            } as unknown as RateComparison['rates'][number],
          ],
          pending: [],
          bestRateId: anchor.id,
        };
      }
      throw new Error('corridor failure');
    });

    const record = await loadAllowanceRecord(
      anchor.id,
      {},
      {
        getLedgerEntry: () => ({
          consecutiveFailures: 0,
          degraded: false,
          lastCheckedAt: '2026-12-21T11:00:00.000Z',
          lastStatus: 'ok',
          lastError: null,
        }),
        store: {
          queryProbeSamples: async () => [
            {
              domain: anchor.serviceDomain ?? anchor.homeDomain,
              kind: 'uptime',
              corridor: null,
              reachable: false,
              latencyMs: 0,
              failureType: 'timeout',
              error: 'timeout',
              probedAt: '2026-12-21T11:55:00.000Z',
            },
          ],
        },
        resolveRates,
      }
    );

    expect(record?.status).toBe('degraded');
    expect(record?.checkedAt).toBe('2026-12-21T11:55:00.000Z');
    if (c2) {
      expect(record?.priceDeviationBps).toBe(-640);
      expect(record?.priceCorridor).toBe(c2);
    } else if (c1) {
      expect(record?.priceDeviationBps).toBe(120);
      expect(record?.priceCorridor).toBe(c1);
    }
  });
});

describe('evaluateCorridorAllowance', () => {
  const now = Date.parse('2026-12-01T12:00:00.000Z');
  const onCorridor = ANCHORS.filter((a) => a.corridors.includes('usdc-brl'));

  const deps = (bps: (anchorId: string) => number, degraded?: string) => ({
    now: () => now,
    store: null,
    getLedgerEntry: (anchorId: string) => ({
      degraded: anchorId === degraded,
      lastStatus: 'ok' as const,
      lastCheckedAt: new Date(now - 60_000).toISOString(),
      consecutiveFailures: 0,
      lastError: null,
    }),
    resolveRates: async () =>
      ({
        rates: onCorridor.map((a) => ({
          anchorId: a.id,
          source: 'sep38',
          marketDeviationBps: bps(a.id),
        })),
      }) as never,
  });

  it('never takes our own estimate as proof of a fair price', async () => {
    const result = await evaluateCorridorAllowance('usdc-brl', undefined, {
      ...deps(() => 0),
      resolveRates: async () =>
        ({
          rates: onCorridor.map((a) => ({
            anchorId: a.id,
            source: 'sep24-fee',
            marketDeviationBps: -150,
          })),
        }) as never,
    });

    expect(result.passing).toEqual([]);
    for (const v of result.failing) {
      expect(v.reasons.map((r) => r.code)).toEqual(['PRICE_UNKNOWN']);
    }
  });

  it.each(['rates', 'errors'])('reports a refused quote found in %s', async (key) => {
    const refused = { anchorId: 'zeam', source: 'sep24-fee', quoteRejected: 'contradicts itself' };
    const result = await evaluateCorridorAllowance('usdc-brl', undefined, {
      ...deps(() => 0),
      resolveRates: async () => ({ rates: [], [key]: [refused] }) as never,
    });

    const zeam = result.failing.find((v) => v.anchorId === 'zeam');
    expect(zeam?.reasons).toEqual([{ code: 'PRICE_REJECTED', detail: 'contradicts itself' }]);
  });

  it('refuses a corridor it does not know', async () => {
    await expect(evaluateCorridorAllowance('usdc-zzz')).rejects.toThrow(UnknownCorridorError);
  });

  it('accepts any case, echoes thresholds and stamps every verdict alike', async () => {
    const thresholds = { maxStalenessSeconds: 120, maxDeviationBps: 50 };
    const result = await evaluateCorridorAllowance(
      'USDC-BRL',
      thresholds,
      deps(() => 10)
    );

    expect(result.corridor).toBe('usdc-brl');
    expect(result.thresholds).toEqual(thresholds);
    const verdicts = [...result.passing, ...result.failing];
    expect(verdicts).toHaveLength(onCorridor.length);
    expect(new Set(verdicts.map((v) => v.evaluatedAt))).toEqual(new Set([result.evaluatedAt]));
  });

  it('lists a degraded anchor as failing and orders the rest by deviation', async () => {
    const degraded = onCorridor[0]!.id;
    const worse = onCorridor[1]?.id;
    const result = await evaluateCorridorAllowance(
      'usdc-brl',
      undefined,
      deps((id) => (id === worse ? -200 : 20), degraded)
    );

    const failed = result.failing.find((v) => v.anchorId === degraded);
    expect(failed?.reasons.map((r) => r.code)).toContain('ANCHOR_UNHEALTHY');
    const order = result.passing.map((v) => Math.abs(v.record!.priceDeviationBps!));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });
});
