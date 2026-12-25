import '@/tests/fixtures/moneygram-served';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/stellar/server-rates', () => ({
  fetchCorridorRates: vi.fn().mockImplementation(async (corridorId: string) => ({
    corridorId,
    rates: [
      {
        anchorId: 'moneygram',
        anchorName: 'MoneyGram',
        corridorId,
        fee: 0,
        feeType: 'flat',
        exchangeRate: 1550,
        totalReceived: 155000,
        source: 'sep38',
        updatedAt: new Date('2026-08-25T12:00:00.000Z'),
      },
    ],
    pending: [],
    bestRateId: 'moneygram',
    errors: [],
  })),
}));

import { GET, POST } from '@/app/api/graphql/route';
import { checkRateLimit, clearRateLimitStore } from '@/lib/api/rate-limit';
import { clearRateCache } from '@/lib/api/rate-cache';

// Route through real anchors without depending on last night's health ledger.
vi.mock('@/constants/anchor-health.json', async (importOriginal) => ({
  default: (await import('@/tests/fixtures/healthy-anchor-ledger')).healthyLedger(
    ((await importOriginal()) as { default: unknown }).default
  ),
}));

// A valid Stellar public key (USDC issuer on mainnet) — mirrors tests/api-intent.spec.ts.
const VALID_SENDER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

interface GraphQLResponse<T> {
  data: T | null;
  errors?: Array<{ message: string; extensions?: { code?: string } }>;
}

function makeRequest(
  query: string,
  variables?: Record<string, unknown>,
  headers?: HeadersInit
): NextRequest {
  return new NextRequest('http://localhost/api/graphql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ query, variables }),
  });
}

async function run<T>(
  query: string,
  variables?: Record<string, unknown>,
  headers?: HeadersInit
): Promise<GraphQLResponse<T>> {
  const res = await POST(makeRequest(query, variables, headers));
  return (await res.json()) as GraphQLResponse<T>;
}

beforeEach(() => {
  clearRateLimitStore();
  clearRateCache();
  // Routing requires configured payment accounts (#941); GraphQL shares the
  // same intent core, so it needs the same configuration to route.
  vi.stubEnv(
    'ANCHOR_PAYMENT_ACCOUNTS',
    JSON.stringify({ moneygram: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' })
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('POST /api/graphql — anchors', () => {
  it('returns every known anchor when corridorId is omitted', async () => {
    const result = await run<{ anchors: Array<{ id: string; degraded: boolean }> }>(
      '{ anchors { id degraded } }'
    );
    expect(result.errors).toBeUndefined();
    expect(result.data?.anchors.length).toBeGreaterThan(0);
    expect(result.data?.anchors.every((a) => typeof a.degraded === 'boolean')).toBe(true);
  });

  it('filters anchors by corridorId using the same registry REST uses', async () => {
    const result = await run<{ anchors: Array<{ id: string }> }>(
      'query($c: ID) { anchors(corridorId: $c) { id } }',
      { c: 'ngnt-ngn' }
    );
    expect(result.errors).toBeUndefined();
    expect(result.data?.anchors.some((a) => a.id === 'cowrie')).toBe(true);
  });

  it('returns null for an unknown anchor id instead of erroring', async () => {
    const result = await run<{ anchor: unknown }>('{ anchor(id: "does-not-exist") { id } }');
    expect(result.errors).toBeUndefined();
    expect(result.data?.anchor).toBeNull();
  });
});

describe('POST /api/graphql — health', () => {
  it('returns publisher, ratesCache and degradedAnchors sections', async () => {
    const result = await run<{
      health: {
        publisher: { lastRun: string | null };
        ratesCache: { hits: number; misses: number };
        degradedAnchors: unknown[];
      };
    }>(
      '{ health { publisher { lastRun } ratesCache { hits misses } degradedAnchors { anchorId } } }'
    );
    expect(result.errors).toBeUndefined();
    expect(result.data?.health.ratesCache).toEqual(
      expect.objectContaining({ hits: expect.any(Number), misses: expect.any(Number) })
    );
    expect(Array.isArray(result.data?.health.degradedAnchors)).toBe(true);
  });
});

describe('POST /api/graphql — rates', () => {
  it('resolves a corridor rate comparison, mirroring GET /api/rates/[corridor]', async () => {
    const { GET: restGet } = await import('@/app/api/rates/[corridor]/route');
    const restRes = await restGet(
      new NextRequest('http://localhost/api/rates/usdc-ngn?amount=100'),
      { params: { corridor: 'usdc-ngn' } }
    );
    const restData = (await restRes.json()) as {
      corridorId: string;
      rates: Array<{ anchorId: string; source: string }>;
    };

    const result = await run<{
      rates: { corridorId: string; rates: Array<{ anchorId: string; source: string }> };
    }>(
      'query($c: ID!) { rates(corridor: $c, amount: "100") { corridorId rates { anchorId source } } }',
      { c: 'usdc-ngn' }
    );
    expect(result.errors).toBeUndefined();
    expect(result.data?.rates.corridorId).toBe('usdc-ngn');
    expect(result.data?.rates.corridorId).toBe(restData.corridorId);
    expect(result.data?.rates.rates).toEqual(
      restData.rates.map((r) => ({ anchorId: r.anchorId, source: r.source }))
    );
  });

  it('returns a BAD_USER_INPUT GraphQL error for an unknown corridor', async () => {
    const result = await run<{ rates: unknown }>(
      'query($c: ID!) { rates(corridor: $c) { corridorId } }',
      { c: 'not-a-corridor' }
    );
    expect(result.data).toBeNull();
    expect(result.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
  });
});

describe('POST /api/graphql — submitOfframpIntent', () => {
  const MUTATION = `
    mutation($input: OfframpIntentInput!) {
      submitOfframpIntent(input: $input) {
        quoteId
        unsignedTx
        route { anchorId anchorDomain corridorId }
      }
    }
  `;

  const VALID_INPUT = {
    sourceAsset: 'USDC',
    destinationAsset: 'NGN',
    amount: '100',
    sender: VALID_SENDER,
    recipient: 'NGN-BANK-ACCOUNT-123',
  };

  it('resolves the same route and quoteId shape as POST /api/intent/offramp', async () => {
    const result = await run<{
      submitOfframpIntent: { quoteId: string; unsignedTx: string; route: { anchorId: string } };
    }>(MUTATION, { input: VALID_INPUT });

    expect(result.errors).toBeUndefined();
    // Registry order among anchors with a configured payment account, rather
    // than the old hardcoded 'cowrie' (#941).
    expect(result.data?.submitOfframpIntent.route.anchorId).toBe('moneygram');
    expect(result.data?.submitOfframpIntent.quoteId).toMatch(/^[0-9a-f]{64}$/);
    expect(result.data?.submitOfframpIntent.unsignedTx.length).toBeGreaterThan(10);
  });

  it('produces a matching quoteId to the REST endpoint for the same intent (shared hashIntent)', async () => {
    const { POST: restPost } = await import('@/app/api/intent/offramp/route');
    const restRes = await restPost(
      new NextRequest('http://localhost/api/intent/offramp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'offramp', ...VALID_INPUT }),
      })
    );
    const restData = (await restRes.json()) as { quoteId: string };

    const result = await run<{ submitOfframpIntent: { quoteId: string } }>(MUTATION, {
      input: VALID_INPUT,
    });

    expect(result.data?.submitOfframpIntent.quoteId).toBe(restData.quoteId);
  });

  it('returns a NO_ROUTE error for an unsupported corridor', async () => {
    const result = await run<{ submitOfframpIntent: unknown }>(MUTATION, {
      input: { ...VALID_INPUT, destinationAsset: 'EUR' },
    });
    expect(result.data).toBeNull();
    expect(result.errors?.[0]?.extensions?.code).toBe('NO_ROUTE');
  });

  it('returns a BAD_USER_INPUT error when amount fails validation', async () => {
    const result = await run<{ submitOfframpIntent: unknown }>(MUTATION, {
      input: { ...VALID_INPUT, amount: 'not-a-number' },
    });
    expect(result.data).toBeNull();
    expect(result.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
  });
});

describe('POST /api/graphql — rate limiting', () => {
  it('returns 429 once the api.graphql bucket is exhausted', async () => {
    const ip = '203.0.113.40';
    for (let i = 0; i < 60; i++) {
      await checkRateLimit(ip, { bucket: 'api.graphql', maxRequests: 60 });
    }

    const res = await POST(
      makeRequest('{ health { publisher { lastRun } } }', undefined, {
        'x-forwarded-for': ip,
      })
    );

    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBeTruthy();
    expect(res.headers.get('X-RateLimit-Limit')).toBe('60');
    expect(res.headers.get('X-RateLimit-Reset')).toBeTruthy();
    expect(res.headers.get('RateLimit')).toMatch(/^"api\.graphql";r=0;t=\d+$/);
    expect(res.headers.get('RateLimit-Policy')).toBe('"api.graphql";q=60;w=60');
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe('RATE_LIMITED');
  });
});

describe('GET /api/graphql — mutations are POST-only', () => {
  const MUTATION = `
    mutation($input: OfframpIntentInput!) {
      submitOfframpIntent(input: $input) { quoteId }
    }
  `;
  const INPUT = {
    sourceAsset: 'USDC',
    destinationAsset: 'NGN',
    amount: '100',
    sender: VALID_SENDER,
    recipient: 'NGN-BANK-ACCOUNT-123',
  };

  it('rejects a GET mutation with 405, Allow: POST and no data', async () => {
    const params = new URLSearchParams({
      query: MUTATION,
      variables: JSON.stringify({ input: INPUT }),
    });
    const res = await GET(new NextRequest(`http://localhost/api/graphql?${params.toString()}`));

    expect(res.status).toBe(405);
    expect(res.headers.get('Allow')).toBe('POST');

    const body = (await res.json()) as GraphQLResponse<{
      submitOfframpIntent?: unknown;
    }>;
    expect(body.data?.submitOfframpIntent).toBeUndefined();
    expect(body.errors?.[0]?.message).toBe('Mutations must be sent with POST');
  });

  it('still serves a GET query', async () => {
    const params = new URLSearchParams({ query: '{ anchors { id } }' });
    const res = await GET(new NextRequest(`http://localhost/api/graphql?${params.toString()}`));

    expect(res.status).toBe(200);
    const body = (await res.json()) as GraphQLResponse<{ anchors: Array<{ id: string }> }>;
    expect(body.errors).toBeUndefined();
    expect(body.data?.anchors.length).toBeGreaterThan(0);
  });
});

describe('POST /api/graphql — standard validation', () => {
  it('rejects an unknown field with a 400 instead of returning data', async () => {
    const res = await POST(makeRequest('{ bogusField }'));
    expect(res.status).toBe(400);
    const body = (await res.json()) as GraphQLResponse<unknown>;
    expect(body.data).toBeNull();
    expect(body.errors?.[0]?.message).toMatch(/bogusField/);
  });
});

describe('POST /api/graphql — root-field cap', () => {
  it('rejects an operation with 11 aliased root fields', async () => {
    const aliases = Array.from({ length: 11 }, (_, i) => `a${i}: anchors { id }`).join(' ');
    const res = await POST(makeRequest(`{ ${aliases} }`));
    expect(res.status).toBe(400);
    const body = (await res.json()) as GraphQLResponse<unknown>;
    expect(body.errors?.[0]?.message).toMatch(/more than 10 root fields/);
  });
});

describe('POST /api/graphql — mutation limits', () => {
  const MUTATION = `
    mutation($input: OfframpIntentInput!) {
      submitOfframpIntent(input: $input) { quoteId }
    }
  `;
  const INPUT = {
    sourceAsset: 'USDC',
    destinationAsset: 'NGN',
    amount: '100',
    sender: VALID_SENDER,
    recipient: 'NGN-BANK-ACCOUNT-123',
  };

  it('rejects two aliased mutation fields in one request', async () => {
    const query = `mutation($input: OfframpIntentInput!) {
      a: submitOfframpIntent(input: $input) { quoteId }
      b: submitOfframpIntent(input: $input) { quoteId }
    }`;
    const res = await POST(makeRequest(query, { input: INPUT }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as GraphQLResponse<unknown>;
    expect(body.errors?.[0]?.message).toBe('Only one mutation field per request');
  });

  it('charges a mutation to the api.intent.offramp bucket', async () => {
    const ip = '203.0.113.7';
    for (let i = 0; i < 20; i += 1) {
      await checkRateLimit(ip, { bucket: 'api.intent.offramp', maxRequests: 20 });
    }

    const res = await POST(makeRequest(MUTATION, { input: INPUT }, { 'x-forwarded-for': ip }));
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).not.toBeNull();
  });

  it('does not charge queries to the intent bucket', async () => {
    const ip = '203.0.113.8';
    for (let i = 0; i < 20; i += 1) {
      await checkRateLimit(ip, { bucket: 'api.intent.offramp', maxRequests: 20 });
    }

    const res = await POST(makeRequest('{ anchors { id } }', undefined, { 'x-forwarded-for': ip }));
    expect(res.status).toBe(200);
  });
});
