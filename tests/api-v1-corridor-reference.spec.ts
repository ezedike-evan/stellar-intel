// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/v1/corridors/[corridor]/reference/route';
import { CORRIDORS } from '@/constants/anchors';

const { cachedReferenceMidPrice } = vi.hoisted(() => ({ cachedReferenceMidPrice: vi.fn() }));
vi.mock('@/lib/fx/reference-mid', () => ({ cachedReferenceMidPrice }));

vi.mock('@/lib/api/rate-limit', () => ({
  getClientIp: () => '127.0.0.1',
  checkRateLimit: async () => ({
    allowed: true,
    remaining: 59,
    resetAt: Date.now() + 60_000,
    retryAfter: 0,
  }),
}));

function call(corridor: string) {
  return GET(new Request(`http://localhost/api/v1/corridors/${corridor}/reference`) as never, {
    params: Promise.resolve({ corridor }),
  });
}

describe('GET /api/v1/corridors/[corridor]/reference', () => {
  beforeEach(() => {
    cachedReferenceMidPrice.mockReset();
  });

  it('returns the reference for a USD-pegged corridor and asks for no peg', async () => {
    cachedReferenceMidPrice.mockResolvedValue({
      price: 5.4,
      source: 'fx',
      detail: 'USDC treated as 1 USD × open.er-api USD→BRL',
      asOfMinute: '2026-12-15T10:42:00.000Z',
    });

    const res = await call('usdc-brl');
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({
      corridor: 'usdc-brl',
      fiat: 'BRL',
      price: 5.4,
      source: 'fx',
      detail: 'USDC treated as 1 USD × open.er-api USD→BRL',
    });
    expect(body.asOfMinute).toBe('2026-12-15T10:42:00.000Z');
    expect(body.sellAsset).toMatch(/^stellar:USDC:G/);
    expect(new Date(body.fetchedAt).toISOString()).toBe(body.fetchedAt);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=60, stale-while-revalidate=300');
    expect(cachedReferenceMidPrice).toHaveBeenCalledTimes(1);
    expect(cachedReferenceMidPrice.mock.calls[0]![0]).toMatchObject({ code: 'USDC', peg: null });
    expect(cachedReferenceMidPrice.mock.calls[0]![1]).toBe('BRL');
  });

  it('passes the peg for a corridor whose asset is pegged to a fiat currency', async () => {
    const corridor = CORRIDORS.find((c) => c.id === 'arst-ars')!;
    expect(corridor.fromPeg).toBe('ARS');
    cachedReferenceMidPrice.mockResolvedValue({
      price: 1,
      source: 'fx',
      detail: 'ARST pegged to ARS',
    });

    const res = await call('arst-ars');

    expect(res.status).toBe(200);
    expect((await res.json()).fiat).toBe('ARS');
    expect(cachedReferenceMidPrice.mock.calls[0]![0]).toMatchObject({ code: 'ARST', peg: 'ARS' });
    expect(cachedReferenceMidPrice.mock.calls[0]![1]).toBe('ARS');
  });

  it('answers 400 for an unknown corridor without reading any rate', async () => {
    const res = await call('usdc-nowhere');

    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe('validation_error');
    expect(cachedReferenceMidPrice).not.toHaveBeenCalled();
  });

  it('answers 502 upstream_unavailable with the reason when no reference is available', async () => {
    cachedReferenceMidPrice.mockRejectedValue(
      new Error('Reference FX sources disagree on USD→BRL: open.er-api 5.4, currency-api 5.9')
    );

    const res = await call('usdc-brl');
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body.error.code).toBe('upstream_unavailable');
    expect(body.error.message).toContain('disagree on USD→BRL');
    // a failure must not be cached
    expect(res.headers.get('Cache-Control')).toBeNull();
  });
});
