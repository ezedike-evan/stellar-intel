import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/graphql/route';
import { GET as restSla } from '@/app/api/reputation/[anchor]/sla/route';
import { clearRateLimitStore } from '@/lib/api/rate-limit';
import {
  createReputationStore,
  _setReputationStore,
  type ReputationStore,
} from '@/lib/reputation/store';
import type { ExecutionSlaReport } from '@/lib/reputation/execution-sla';
import type { OutcomeLogRow } from '@/types/reputation';
import { makeOutcomeRow } from './fixtures/outcome-rows';

const HOUR_MS = 3_600_000;

let store: ReputationStore;
let seq = 0;

beforeEach(() => {
  clearRateLimitStore();
  store = createReputationStore({ backend: 'memory' });
  _setReputationStore(store);
});

afterEach(() => {
  _setReputationStore(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function seed(count: number, overrides: Partial<OutcomeLogRow> = {}): Promise<void> {
  for (let i = 0; i < count; i++) {
    await store.append(
      makeOutcomeRow({
        intentHash: String(++seq).padStart(64, '0'),
        settleSeconds: 60 + i,
        createdAt: new Date(Date.now() - HOUR_MS).toISOString(),
        ...overrides,
      })
    );
  }
}

interface GraphQLResponse {
  data: { anchorSla: ExecutionSlaReport | null } | null;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
}

async function run(query: string): Promise<GraphQLResponse> {
  const res = await POST(
    new NextRequest('http://localhost/api/graphql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    })
  );
  return (await res.json()) as GraphQLResponse;
}

const SUMMARY = `
  overall { sla { state p50Ms p95Ms p99Ms sampleSize } breach { status } }
  corridors { corridor }
  thresholds { p95Ms }
  history { day }
`;

const ENTRY = `
  sla {
    state windowDays windowStart windowEnd sampleSize terminalCount minSamples computedAt
    p50Ms p95Ms p99Ms
  }
  breach { status breaches { metric observedMs thresholdMs } }
`;

const EVERY_FIELD = `
  anchorId windowDays computedAt
  thresholds { p95Ms p99Ms }
  overall { ${ENTRY} }
  corridors { corridor ${ENTRY} }
  history { day p95Ms sampleSize }
`;

/**
 * REST omits the percentiles of an insufficient_data SLA; GraphQL answers every
 * selected field, so they arrive as null. Nothing else may differ.
 */
function asGraphQL(report: ExecutionSlaReport) {
  const entry = <T extends ExecutionSlaReport['overall']>(e: T) => ({
    ...e,
    sla: { p50Ms: null, p95Ms: null, p99Ms: null, ...e.sla },
  });
  return { ...report, overall: entry(report.overall), corridors: report.corridors.map(entry) };
}

async function restReport(anchorId: string, corridor?: string): Promise<ExecutionSlaReport> {
  const url = new URL(`http://localhost/api/reputation/${anchorId}/sla`);
  if (corridor) url.searchParams.set('corridor', corridor);
  const res = await restSla(new NextRequest(url), { params: { anchor: anchorId } });
  expect(res.status).toBe(200);
  return (await res.json()) as ExecutionSlaReport;
}

describe('Query.anchorSla (#2148)', () => {
  it('reports an anchor with enough completed settlements', async () => {
    await seed(30);

    const { data, errors } = await run(`{ anchorSla(anchorId: "moneygram") { ${SUMMARY} } }`);

    expect(errors).toBeUndefined();
    const report = data!.anchorSla!;
    expect(report.overall.sla).toEqual({
      state: 'ok',
      p50Ms: 74_000,
      p95Ms: 88_000,
      p99Ms: null,
      sampleSize: 30,
    });
    expect(report.overall.breach.status).toBe('within');
    expect(report.corridors).toHaveLength(5);
    expect(report.history).toHaveLength(30);
  });

  it('reports insufficient_data with null percentiles when there are no rows', async () => {
    const { data, errors } = await run(`{ anchorSla(anchorId: "moneygram") { ${SUMMARY} } }`);

    expect(errors).toBeUndefined();
    expect(data!.anchorSla!.overall.sla).toEqual({
      state: 'insufficient_data',
      p50Ms: null,
      p95Ms: null,
      p99Ms: null,
      sampleSize: 0,
    });
    expect(data!.anchorSla!.overall.breach.status).toBe('unknown');
  });

  it('returns null for an unknown anchor, without errors', async () => {
    const { data, errors } = await run(`{ anchorSla(anchorId: "no-such-anchor") { ${SUMMARY} } }`);

    expect(errors).toBeUndefined();
    expect(data).toEqual({ anchorSla: null });
  });

  it('rejects a corridor the anchor does not serve', async () => {
    const { data, errors } = await run(
      `{ anchorSla(anchorId: "moneygram", corridorId: "ngnt-ngn") { ${SUMMARY} } }`
    );

    expect(data).toEqual({ anchorSla: null });
    expect(errors?.[0]?.message).toBe('Anchor "moneygram" does not serve corridor "ngnt-ngn"');
    expect(errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
  });

  it('returns the same report as the REST route for the same store', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-15T12:00:00.000Z'));
    // 100 slow rows: p99 is reported and both thresholds are breached.
    await seed(100, { settleSeconds: 7200 });
    // A second corridor below the sample minimum.
    await seed(3, { corridor: 'usdc-kes' });
    // None of these may count on either surface.
    await seed(2, { attested: false, settleSeconds: 1 });
    await seed(2, { disputed: true, settleSeconds: 1 });
    await seed(2, { direction: 'deposit', settleSeconds: 1 });
    await seed(2, { anchorId: 'cowrie', corridor: 'ngnt-ngn', settleSeconds: 1 });

    for (const corridor of [undefined, 'usdc-ngn', 'usdc-kes', 'usdc-brl']) {
      const arg = corridor ? `, corridorId: "${corridor}"` : '';
      const { data, errors } = await run(
        `{ anchorSla(anchorId: "moneygram"${arg}) { ${EVERY_FIELD} } }`
      );

      expect(errors).toBeUndefined();
      expect(data!.anchorSla).toEqual(asGraphQL(await restReport('moneygram', corridor)));
    }

    const { data } = await run(`{ anchorSla(anchorId: "moneygram") { ${EVERY_FIELD} } }`);
    expect(data!.anchorSla!.overall.sla.sampleSize).toBe(103);
    expect(data!.anchorSla!.overall.breach.breaches.map((b) => b.metric)).toEqual(['p95', 'p99']);
  });

  it('restricts corridors to the one requested', async () => {
    await seed(30);

    const { data } = await run(
      `{ anchorSla(anchorId: "moneygram", corridorId: "usdc-kes") { ${SUMMARY} } }`
    );

    expect(data!.anchorSla!.corridors).toEqual([{ corridor: 'usdc-kes' }]);
  });

  it('reports insufficient_data when no durable store is configured', async () => {
    _setReputationStore(null);
    vi.stubEnv('REPUTATION_BACKEND', 'postgres');
    vi.stubEnv('DATABASE_URL', '');

    const { data, errors } = await run(`{ anchorSla(anchorId: "moneygram") { ${SUMMARY} } }`);

    expect(errors).toBeUndefined();
    expect(data!.anchorSla!.overall.sla.state).toBe('insufficient_data');
  });

  it('does not leak the driver message when the store query fails', async () => {
    vi.spyOn(store, 'query').mockRejectedValueOnce(new Error('secret driver detail'));

    const body = await run(`{ anchorSla(anchorId: "moneygram") { ${SUMMARY} } }`);

    expect(JSON.stringify(body)).not.toContain('secret driver detail');
    expect(body.data).toEqual({ anchorSla: null });
    expect(body.errors?.[0]?.extensions?.code).toBe('INTERNAL_ERROR');
  });
});
