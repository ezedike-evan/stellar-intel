import '@/tests/fixtures/moneygram-served';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '@/app/api/v1/intent/offramp/route';
import { GET } from '@/app/api/v1/health/route';
import { rateLimitHeaders, clearIdempotencyStore, withV1 } from '@/lib/api/v1';
import { API_VERSION } from '@/lib/api/response';
import { clearRateLimitStore } from '@/lib/api/rate-limit';
import { _setWebhookEmitter } from '@/lib/webhooks/emit';

const VALID_INTENT = {
  type: 'offramp',
  sourceAsset: 'USDC',
  destinationAsset: 'NGN',
  amount: '100',
  sender: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
  recipient: 'NGN-BANK-ACCOUNT-123',
};

function postV1(body: unknown, headers?: HeadersInit): NextRequest {
  return new NextRequest('http://localhost/api/v1/intent/offramp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  clearRateLimitStore();
  clearIdempotencyStore();
  // Routing requires configured payment accounts (#941); without one, every
  // corridor correctly returns NO_ROUTE.
  vi.stubEnv(
    'ANCHOR_PAYMENT_ACCOUNTS',
    JSON.stringify({ moneygram: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN' })
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('rateLimitHeaders (#805)', () => {
  it('emits X-RateLimit-* headers, plus Retry-After only when throttled', () => {
    expect(
      rateLimitHeaders(20, {
        allowed: true,
        remaining: 19,
        retryAfter: 0,
        limit: 20,
        resetAt: 1_800_000_000_000,
        shared: false,
        windowMs: 60_000,
      })
    ).toMatchObject({
      'API-Version': API_VERSION,
      'X-RateLimit-Limit': '20',
      'X-RateLimit-Remaining': '19',
    });
    const throttled = rateLimitHeaders(20, {
      allowed: false,
      remaining: 0,
      retryAfter: 42,
      limit: 20,
      resetAt: 1_800_000_000_000,
      shared: false,
      windowMs: 60_000,
    });
    // Retry-After carries the delta.
    expect(throttled['Retry-After']).toBe('42');
  });
});

describe('POST /api/v1/intent/offramp (#805)', () => {
  it('returns 200 with the intent and rate-limit headers', async () => {
    const res = await POST(postV1(VALID_INTENT));
    expect(res.status).toBe(200);
    expect(res.headers.get('X-RateLimit-Limit')).toBe('20');
    expect(res.headers.get('X-RateLimit-Remaining')).not.toBeNull();
    expect(res.headers.get('X-Request-Id')).not.toBeNull();

    const data = (await res.json()) as { route: unknown; unsignedTx: string; quoteId: string };
    expect(data).toHaveProperty('route');
    expect(data.quoteId).toMatch(/^[0-9a-f]{64}$/);
  });

  it('uses the standard error envelope for a validation error', async () => {
    const res = await POST(postV1({ ...VALID_INTENT, amount: 'not-a-number' }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      error?: { code: string; message: string; requestId: string };
    };
    expect(body.error?.code).toBe('validation_error');
    expect(typeof body.error?.message).toBe('string');
    expect(body.error?.requestId).toBe(res.headers.get('X-Request-Id'));
  });

  it('replays the original response for a repeated Idempotency-Key', async () => {
    const first = await POST(postV1(VALID_INTENT, { 'Idempotency-Key': 'key-1' }));
    const firstBody = await first.json();

    const second = await POST(postV1(VALID_INTENT, { 'Idempotency-Key': 'key-1' }));
    expect(second.headers.get('Idempotency-Replayed')).toBe('true');
    expect(await second.json()).toEqual(firstBody);
  });

  it('does not replay for a different Idempotency-Key', async () => {
    await POST(postV1(VALID_INTENT, { 'Idempotency-Key': 'key-1' }));
    const other = await POST(postV1(VALID_INTENT, { 'Idempotency-Key': 'key-2' }));
    expect(other.headers.get('Idempotency-Replayed')).toBeNull();
  });
});

describe('GET /api/v1/health (#805)', () => {
  it('reports ok on the versioned surface with rate-limit headers', async () => {
    const res = await GET(new NextRequest('http://localhost/api/v1/health'));
    expect(res.status).toBe(200);
    expect(res.headers.get('X-RateLimit-Limit')).toBe('60');
    const body = (await res.json()) as { status: string; version: string };
    expect(body.status).toBe('ok');
    expect(body.version).toBe('v1');
  });
});

describe('POST /api/v1/intent/offramp — intent.created webhook (#1340)', () => {
  let emitted: Array<{ kind: string; payload: Record<string, unknown> }>;

  beforeEach(() => {
    emitted = [];
    _setWebhookEmitter((kind, payload) => emitted.push({ kind, payload }));
  });

  afterEach(() => {
    _setWebhookEmitter(null);
  });

  it('emits exactly one intent.created on success, without sender, recipient or unsignedTx', async () => {
    const res = await POST(postV1(VALID_INTENT));
    expect(res.status).toBe(200);
    const data = await res.json();

    expect(emitted).toEqual([
      {
        kind: 'intent.created',
        payload: {
          intentHash: expect.stringMatching(/^[0-9a-f]{64}$/),
          direction: 'offramp',
          corridorId: data.route.corridorId,
          anchorId: data.route.anchorId,
          quoteId: data.quoteId,
          amount: '100',
          sourceAsset: 'USDC',
          destinationAsset: 'NGN',
        },
      },
    ]);
    expect(emitted[0]?.payload).not.toHaveProperty('recipient');
    expect(emitted[0]?.payload).not.toHaveProperty('sender');
    expect(emitted[0]?.payload).not.toHaveProperty('unsignedTx');
  });

  it('keys intent.created on the quote id (WHK005)', async () => {
    const keys: Array<{ kind: string; opts: unknown }> = [];
    _setWebhookEmitter((kind, _payload, opts) => keys.push({ kind, opts }));

    const res = await POST(postV1(VALID_INTENT));
    expect(res.status).toBe(200);
    const data = await res.json();

    expect(data.quoteId).toEqual(expect.any(String));
    expect(keys).toEqual([
      { kind: 'intent.created', opts: { idempotencyKey: `intent.created:${data.quoteId}` } },
    ]);
  });

  it('emits nothing on a 400', async () => {
    const res = await POST(postV1({ ...VALID_INTENT, amount: '-1' }));
    expect(res.status).toBe(400);
    expect(emitted).toEqual([]);
  });

  it('emits intent.rejected on NO_ROUTE', async () => {
    vi.stubEnv('ANCHOR_PAYMENT_ACCOUNTS', JSON.stringify({}));

    const res = await POST(postV1(VALID_INTENT));
    expect((await res.json()).error.code).toBe('no_route');
    expect(emitted).toEqual([
      {
        kind: 'intent.rejected',
        payload: {
          intentHash: expect.stringMatching(/^[0-9a-f]{64}$/),
          direction: 'offramp',
          reason: 'no_route',
          sourceAsset: 'USDC',
          destinationAsset: 'NGN',
          amount: '100',
        },
      },
    ]);
  });

  it('emits nothing on an idempotent replay', async () => {
    const headers = { 'Idempotency-Key': 'v1-webhook-key-1' };

    expect((await POST(postV1(VALID_INTENT, headers))).status).toBe(200);
    expect(emitted).toHaveLength(1);

    const replay = await POST(postV1(VALID_INTENT, headers));
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(emitted).toHaveLength(1);
  });
});

describe('withV1 unhandled errors (#1349)', () => {
  it('returns a generic 500 that keeps the requestId but not the thrown message', async () => {
    const res = await withV1(
      new Request('http://localhost/api/v1/x', { headers: { 'x-request-id': 'req-123' } }),
      { bucket: 'api.v1.test-throw', maxRequests: 10, scope: null /* handler authorizes itself */ },
      async () => {
        throw new Error('secret detail');
      }
    );

    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('secret detail');
    const body = JSON.parse(text) as {
      error: { code: string; message: string; requestId: string };
    };
    expect(body.error).toEqual({
      code: 'internal_error',
      message: 'Internal error',
      requestId: 'req-123',
    });
  });
});
