import { describe, it, expect, vi } from 'vitest';
import { StellarIntelClient, API_VERSION } from '../src/client';
import { StellarIntelApiError, StellarIntelResponseError } from '../src/errors';

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

/** A client whose backoff is instant, so retry tests do not wait 500ms+. */
function makeClient(fetchImpl: typeof globalThis.fetch, maxRetries = 3) {
  return new StellarIntelClient({
    baseUrl: 'https://api.test',
    fetch: fetchImpl,
    maxRetries,
    sleep: async () => {},
  });
}

const INTENT = {
  sourceAsset: 'USDC',
  destinationAsset: 'NGN',
  amount: '100',
  sender: 'GSENDER',
  recipient: 'GRECIPIENT',
};

const INTENT_OK = { route: {}, unsignedTx: 'AAAA', quoteId: 'abc' };

describe('StellarIntelClient — retries', () => {
  it('retries a 429 and succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(429, { error: { code: 'RATE_LIMITED' } }))
      .mockResolvedValueOnce(jsonResponse(200, INTENT_OK));

    const result = await makeClient(fetchMock as never).submitOfframpIntent(INTENT);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result).toEqual(INTENT_OK);
  });

  it('reuses one idempotency key across a call and its retries', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(503, {}))
      .mockResolvedValueOnce(jsonResponse(500, {}))
      .mockResolvedValueOnce(jsonResponse(200, INTENT_OK));

    await makeClient(fetchMock as never).submitOfframpIntent(INTENT);

    const keys = fetchMock.mock.calls.map(
      ([, init]) => (init as RequestInit).headers as Record<string, string>
    );
    expect(keys).toHaveLength(3);
    // This is the whole point: a retried request must not create a second
    // intent server-side, which only holds if the key does not change.
    expect(new Set(keys.map((h) => h['Idempotency-Key'])).size).toBe(1);
    expect(keys[0]!['Idempotency-Key']).toBeTruthy();
  });

  it('uses a fresh key for a second logical call', async () => {
    // mockImplementation, not mockResolvedValue: a Response body can only be
    // consumed once, so a shared instance fails on the second call.
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, INTENT_OK)
    );
    const client = makeClient(fetchMock as never);

    await client.submitOfframpIntent(INTENT);
    await client.submitOfframpIntent(INTENT);

    const keys = fetchMock.mock.calls.map(
      ([, init]) => ((init as RequestInit).headers as Record<string, string>)['Idempotency-Key']
    );
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('honours a caller-supplied idempotency key', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, INTENT_OK)
    );

    await makeClient(fetchMock as never).submitOfframpIntent(INTENT, {
      idempotencyKey: 'caller-key',
    });

    const headers = (fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toBe('caller-key');
  });

  it('honours Retry-After over the exponential backoff', async () => {
    const slept: number[] = [];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(429, {}, { 'retry-after': '2' }))
      .mockResolvedValueOnce(jsonResponse(200, INTENT_OK));

    const client = new StellarIntelClient({
      baseUrl: 'https://api.test',
      fetch: fetchMock as never,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    await client.submitOfframpIntent(INTENT);

    // 2s from the header, not the 500ms first backoff step.
    expect(slept).toEqual([2000]);
  });

  it('never retries a 400', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(400, { error: { code: 'NO_ROUTE', message: 'no anchor', requestId: 'r1' } })
    );

    await expect(makeClient(fetchMock as never).submitOfframpIntent(INTENT)).rejects.toBeInstanceOf(
      StellarIntelApiError
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws the envelope after retries are exhausted', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(503, { error: { code: 'UNAVAILABLE', message: 'down', requestId: 'r2' } })
    );

    const error = await makeClient(fetchMock as never, 2)
      .submitOfframpIntent(INTENT)
      .catch((e: unknown) => e);

    expect(fetchMock).toHaveBeenCalledTimes(3); // initial + 2 retries
    expect(error).toBeInstanceOf(StellarIntelApiError);
    expect((error as StellarIntelApiError).code).toBe('UNAVAILABLE');
    expect((error as StellarIntelApiError).requestId).toBe('r2');
  });

  it('surfaces a non-envelope body rather than swallowing it', async () => {
    const fetchMock = vi.fn(
      async (_url: RequestInfo | URL, _init?: RequestInit) =>
        new Response('<html>502 Bad Gateway</html>', { status: 502 })
    );

    const error = await makeClient(fetchMock as never, 0)
      .getRates('usdc-ngn')
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(StellarIntelResponseError);
    expect((error as StellarIntelResponseError).body).toContain('502 Bad Gateway');
  });
});

describe('StellarIntelClient — requests', () => {
  it('pins API-Version on every request', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, { ok: true })
    );

    await makeClient(fetchMock as never).getHealth();

    const headers = (fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(headers['API-Version']).toBe(API_VERSION);
  });

  it('reads the refund gate metric from /api/v1/refunds/summary', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, { windowDays: 30, unsignaled: 0, gatePassing: true })
    );

    const summary = await makeClient(fetchMock as never).getRefundsSummary();

    expect(String(fetchMock.mock.calls[0]![0])).toMatch(/\/api\/v1\/refunds\/summary$/);
    expect((fetchMock.mock.calls[0]![1] as RequestInit).method).toBe('GET');
    expect(summary.gatePassing).toBe(true);
  });

  it('does not send an idempotency key on reads', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, { rates: [] })
    );

    await makeClient(fetchMock as never).getRates('usdc-ngn');

    const headers = (fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toBeUndefined();
  });

  it('url-encodes path parameters', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, {})
    );

    await makeClient(fetchMock as never).getAnchorHealth('a/b');

    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.test/api/v1/anchors/a%2Fb/health');
  });

  it('builds the badge URL without making a request', () => {
    const fetchMock = vi.fn();
    const client = new StellarIntelClient({
      baseUrl: 'https://example.test',
      fetch: fetchMock as never,
    });

    expect(client.anchorBadgeUrl('cowrie')).toBe(
      'https://example.test/api/v1/anchors/cowrie/badge.svg'
    );
    expect(client.anchorBadgeUrl('a/b')).toBe(
      'https://example.test/api/v1/anchors/a%2Fb/badge.svg'
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('builds the price-history path with its optional corridor and days', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, { anchorId: 'a/b', corridor: 'usdc-ngn', points: [] })
    );

    const history = await makeClient(fetchMock as never).getAnchorPriceHistory('a/b', {
      corridor: 'usdc-ngn',
      days: 30,
    });

    expect(history.points).toEqual([]);
    expect(fetchMock.mock.calls[0]![0]).toBe(
      'https://api.test/api/v1/anchors/a%2Fb/price-history?corridor=usdc-ngn&days=30'
    );
  });

  it('reads a corridor reference rate from its own path', async () => {
    const reference = {
      corridor: 'usdc-brl',
      sellAsset: 'stellar:USDC:G',
      fiat: 'BRL',
      price: 5.4,
      source: 'fx',
      detail: 'USDC treated as 1 USD × open.er-api USD→BRL',
      fetchedAt: '2026-12-17T10:00:00.000Z',
    };
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, reference)
    );

    const out = await makeClient(fetchMock as never).getCorridorReference('usdc-brl');

    expect(out).toEqual(reference);
    expect(fetchMock.mock.calls[0]![0]).toBe(
      'https://api.test/api/v1/corridors/usdc-brl/reference'
    );
    expect((fetchMock.mock.calls[0]![1] as RequestInit).method).toBe('GET');
  });

  it('strips a trailing slash from baseUrl', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, { ok: true })
    );

    const client = new StellarIntelClient({
      baseUrl: 'https://api.test/',
      fetch: fetchMock as never,
      sleep: async () => {},
    });
    await client.getHealth();

    // Not https://api.test//api/v1/health, which redirects — the exact defect
    // that made the reputation cron a silent no-op (#948).
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.test/api/v1/health');
  });

  it('sends type: offramp so the caller does not have to', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, INTENT_OK)
    );

    await makeClient(fetchMock as never).submitOfframpIntent(INTENT);

    const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(body).toEqual({ type: 'offramp', ...INTENT });
  });
});

describe('StellarIntelClient — on-ramp', () => {
  const ONRAMP_INTENT = {
    sourceAsset: 'NGN',
    destinationAsset: 'USDC',
    amount: '10000',
    sender: 'acct-001',
    destination: 'GDESTINATION',
    depositMethod: 'bank_transfer' as const,
  };

  it('posts an onramp intent with an idempotency key', async () => {
    const ok = {
      route: {},
      intentHash: 'ab',
      handoffUrl: '/onramp?corridor=usdc-ngn',
      unsignedChangeTrustXdr: null,
    };
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, ok)
    );

    const result = await makeClient(fetchMock as never).submitOnrampIntent(ONRAMP_INTENT);

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://api.test/api/v1/intent/onramp');
    expect((init as RequestInit).method).toBe('POST');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      type: 'onramp',
      ...ONRAMP_INTENT,
    });
    expect(
      ((init as RequestInit).headers as Record<string, string>)['Idempotency-Key']
    ).toBeTruthy();
    expect(result).toEqual(ok);
  });

  it('reads an indicative quote from the query string', async () => {
    const quote = { corridorId: 'usdc-ngn', indicative: true, rates: [], errors: [] };
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, quote)
    );

    const result = await makeClient(fetchMock as never).getOnrampQuote('usdc-ngn', '10000', {
      asset: 'stellar:USDC:GISSUER',
      type: 'mobile_money',
    });

    const url = new URL(String(fetchMock.mock.calls[0]![0]));
    expect(url.pathname).toBe('/api/v1/onramp/quote');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      corridor: 'usdc-ngn',
      amount: '10000',
      asset: 'stellar:USDC:GISSUER',
      type: 'mobile_money',
    });
    expect((fetchMock.mock.calls[0]![1] as RequestInit).method).toBe('GET');
    expect(result).toEqual(quote);
  });

  it('omits optional quote parameters that were not given', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, {})
    );

    await makeClient(fetchMock as never).getOnrampQuote('usdc-ngn', '1');

    expect(new URL(String(fetchMock.mock.calls[0]![0])).search).toBe('?corridor=usdc-ngn&amount=1');
  });
});

describe('StellarIntelClient — quote gap', () => {
  it('reads the gap for an anchor, with and without a window', async () => {
    const gap = { anchorId: 'cowrie', sampleCount: 0, meanGapPct: null };
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, gap)
    );
    const client = makeClient(fetchMock as never);

    expect(await client.getAnchorQuoteGap('cowrie')).toEqual(gap);
    await client.getAnchorQuoteGap('cow rie', 90);

    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      'https://api.test/api/v1/anchors/cowrie/quote-gap'
    );
    expect(String(fetchMock.mock.calls[1]![0])).toBe(
      'https://api.test/api/v1/anchors/cow%20rie/quote-gap?window=90'
    );
  });
});

describe('StellarIntelClient — SEP-38 readiness', () => {
  it('reads the readiness table', async () => {
    const body = { anchors: [], generatedAt: '2026-10-25T08:00:00.000Z' };
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, body)
    );

    expect(await makeClient(fetchMock as never).getSep38Readiness()).toEqual(body);
    expect(String(fetchMock.mock.calls[0]![0])).toBe('https://api.test/api/v1/sep38/readiness');
  });
});

describe('StellarIntelClient — authentication', () => {
  it('sends Authorization: Bearer <apiKey> when apiKey is provided', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { ok: true }));
    const client = new StellarIntelClient({
      baseUrl: 'https://api.test',
      fetch: fetchMock as never,
      apiKey: 'sik_my_api_key_12345',
      sleep: async () => {},
    });

    await client.getHealth();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const headers = (fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<string, string>;
    expect(headers['Authorization']).toBe('Bearer sik_my_api_key_12345');
  });

  it('calls getToken once for a call that retries twice', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(500, {}))
      .mockResolvedValueOnce(jsonResponse(500, {}))
      .mockResolvedValueOnce(jsonResponse(200, { ok: true }));

    const getToken = vi.fn().mockResolvedValue('dynamic-bearer-token-abc');
    const client = new StellarIntelClient({
      baseUrl: 'https://api.test',
      fetch: fetchMock as never,
      getToken,
      maxRetries: 3,
      sleep: async () => {},
    });

    await client.getHealth();

    expect(getToken).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const call of fetchMock.mock.calls) {
      const headers = (call[1] as RequestInit).headers as Record<string, string>;
      expect(headers['Authorization']).toBe('Bearer dynamic-bearer-token-abc');
    }
  });

  it('throws TypeError if both apiKey and getToken are passed', () => {
    expect(
      () =>
        new StellarIntelClient({
          baseUrl: 'https://api.test',
          apiKey: 'sik_123',
          getToken: () => 'token_123',
        })
    ).toThrow(new TypeError('Pass apiKey or getToken, not both'));
  });

  it('does not retry 401 responses', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(401, {
        error: { code: 'UNAUTHORIZED', message: 'Invalid credentials', requestId: 'req_1' },
      })
    );
    const client = new StellarIntelClient({
      baseUrl: 'https://api.test',
      fetch: fetchMock as never,
      maxRetries: 3,
      sleep: async () => {},
    });

    await expect(client.getHealth()).rejects.toThrow(StellarIntelApiError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never leaks the key in StellarIntelApiError message or JSON.stringify(error) on 401', async () => {
    const secretKey = 'sik_super_secret_caller_api_key_12345';
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(401, {
        error: {
          code: 'UNAUTHORIZED',
          message: `Invalid key: ${secretKey}`,
          requestId: 'req_test',
        },
      })
    );
    const client = new StellarIntelClient({
      baseUrl: 'https://api.test',
      fetch: fetchMock as never,
      apiKey: secretKey,
      sleep: async () => {},
    });

    let capturedError: unknown;
    try {
      await client.getHealth();
    } catch (err) {
      capturedError = err;
    }

    expect(capturedError).toBeInstanceOf(StellarIntelApiError);
    const err = capturedError as StellarIntelApiError;
    expect(err.message).not.toContain(secretKey);
    expect(JSON.stringify(err)).not.toContain(secretKey);
  });

  it('never leaks the key in StellarIntelResponseError on non-JSON 401', async () => {
    const secretKey = 'sik_super_secret_caller_api_key_12345';
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(`Access denied for Bearer ${secretKey}`, {
        status: 401,
        headers: { 'content-type': 'text/plain' },
      })
    );
    const client = new StellarIntelClient({
      baseUrl: 'https://api.test',
      fetch: fetchMock as never,
      apiKey: secretKey,
      sleep: async () => {},
    });

    let capturedError: unknown;
    try {
      await client.getHealth();
    } catch (err) {
      capturedError = err;
    }

    expect(capturedError).toBeInstanceOf(StellarIntelResponseError);
    const err = capturedError as StellarIntelResponseError;
    expect(err.message).not.toContain(secretKey);
    expect(err.body).not.toContain(secretKey);
    expect(JSON.stringify(err)).not.toContain(secretKey);
  });
});

describe('StellarIntelClient — exchangeToken and getUsage', () => {
  it('exchangeToken hits POST /api/v1/auth/token with no idempotency key', async () => {
    const tokenResp = {
      token: 'tok_123',
      tokenType: 'Bearer',
      expiresIn: 900,
      expiresAt: '2026-11-21T12:00:00.000Z',
      scopes: ['quotes:read'],
      tier: 'standard',
    };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, tokenResp));
    const client = new StellarIntelClient({
      baseUrl: 'https://api.test',
      fetch: fetchMock as never,
      sleep: async () => {},
    });

    const result = await client.exchangeToken({ scopes: ['quotes:read'], ttlSeconds: 300 });

    expect(result).toEqual(tokenResp);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.test/api/v1/auth/token');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ scopes: ['quotes:read'], ttlSeconds: 300 });
    const headers = init.headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toBeUndefined();
  });

  it('exchangeToken works without input', async () => {
    const tokenResp = {
      token: 'tok_default',
      tokenType: 'Bearer',
      expiresIn: 900,
      expiresAt: '2026-11-21T12:00:00.000Z',
      scopes: ['quotes:read', 'intents:write'],
      tier: 'standard',
    };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, tokenResp));
    const client = new StellarIntelClient({
      baseUrl: 'https://api.test',
      fetch: fetchMock as never,
      sleep: async () => {},
    });

    const result = await client.exchangeToken();
    expect(result).toEqual(tokenResp);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.body).toBeUndefined();
  });

  it('getUsage hits GET /api/v1/usage', async () => {
    const usageResp = {
      caller: { kind: 'key', keyPrefix: 'sik_0123', tier: 'standard', scopes: ['quotes:read'] },
      quota: { limit: 50000, used: 10, resetAt: '2026-11-22T00:00:00.000Z' },
      windows: [{ bucket: 'v1.health', used: 2, resetAt: '2026-11-21T12:01:00.000Z' }],
    };
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, usageResp));
    const client = new StellarIntelClient({
      baseUrl: 'https://api.test',
      fetch: fetchMock as never,
      sleep: async () => {},
    });

    const result = await client.getUsage();

    expect(result).toEqual(usageResp);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.test/api/v1/usage');
    expect(init.method).toBe('GET');
  });
});
