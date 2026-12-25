// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _clearFxCache, getUsdFxRate } from '@/lib/fx/rates';
import { _clearReferenceMidCache, cachedReferenceMidPrice } from '@/lib/fx/reference-mid';
import { USDC_ASSET } from '@/constants/anchors';

const { getOrderBook } = vi.hoisted(() => ({ getOrderBook: vi.fn() }));
vi.mock('@/lib/stellar/horizon', () => ({ getOrderBook }));

const asset = { code: 'ABC', issuer: 'GISSUER' };
const primaryCalls = (fetchMock: ReturnType<typeof vi.fn>) =>
  fetchMock.mock.calls.filter(([url]) => String(url).includes('open.er-api')).length;
const table = () =>
  new Response(JSON.stringify({ result: 'success', rates: { NGN: 1500 }, usd: { ngn: 1500 } }), {
    status: 200,
  });

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  _clearFxCache();
  _clearReferenceMidCache();
  fetchMock = vi.fn(async () => table());
  vi.stubGlobal('fetch', fetchMock);
  getOrderBook.mockReset();
  getOrderBook.mockResolvedValue({
    bids: [{ price: 0.99, amount: 1 }],
    asks: [{ price: 1.01, amount: 1 }],
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('FX table', () => {
  it('is requested once by concurrent callers on a cold cache', async () => {
    await Promise.all(Array.from({ length: 5 }, () => getUsdFxRate('NGN')));

    expect(primaryCalls(fetchMock)).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2); // one per provider
  });

  it('is requested again after a failure', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    await expect(getUsdFxRate('NGN')).rejects.toThrow();

    fetchMock.mockImplementation(async () => table());
    await expect(getUsdFxRate('NGN')).resolves.toBe(1500);
    expect(primaryCalls(fetchMock)).toBe(2);
  });
});

describe('cachedReferenceMidPrice', () => {
  const at = Date.parse('2026-12-15T10:42:10.000Z');

  it('looks up once per minute and says which minute', async () => {
    const now = () => at;
    const [a, b] = await Promise.all([
      cachedReferenceMidPrice(asset, 'NGN', { now }),
      cachedReferenceMidPrice(asset, 'ngn', { now }),
    ]);
    const c = await cachedReferenceMidPrice(asset, 'NGN', { now: () => at + 30_000 });

    expect(getOrderBook).toHaveBeenCalledTimes(1);
    expect(a.asOfMinute).toBe('2026-12-15T10:42:00.000Z');
    expect(b).toBe(a);
    expect(c).toBe(a);

    const next = await cachedReferenceMidPrice(asset, 'NGN', { now: () => at + 60_000 });
    expect(next.asOfMinute).toBe('2026-12-15T10:43:00.000Z');
    expect(getOrderBook).toHaveBeenCalledTimes(2);
  });

  it('keeps only the current minute', async () => {
    await cachedReferenceMidPrice(asset, 'NGN', { now: () => at });
    await cachedReferenceMidPrice(asset, 'NGN', { now: () => at + 60_000 });
    await cachedReferenceMidPrice(asset, 'NGN', { now: () => at });

    expect(getOrderBook).toHaveBeenCalledTimes(3);
  });

  it('does not keep a failure', async () => {
    getOrderBook.mockRejectedValueOnce(new Error('horizon down'));
    const now = () => at;

    await expect(cachedReferenceMidPrice(asset, 'NGN', { now })).rejects.toThrow('horizon down');
    await expect(cachedReferenceMidPrice(asset, 'NGN', { now })).resolves.toMatchObject({
      price: 1500,
    });
  });

  it('keys USDC separately from another asset', async () => {
    const now = () => at;
    const usdc = await cachedReferenceMidPrice(
      { code: USDC_ASSET.code, issuer: USDC_ASSET.issuer ?? null },
      'NGN',
      { now }
    );

    expect(usdc.source).toBe('fx');
    expect(getOrderBook).not.toHaveBeenCalled();
  });
});
