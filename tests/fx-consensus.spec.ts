import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  FX_MAX_SOURCE_DISAGREEMENT,
  FxDisagreementError,
  SECONDARY_FX_ENDPOINTS,
  _clearFxCache,
  getFxRate,
  getUsdFxRate,
  getUsdFxRateDetail,
} from '@/lib/fx/rates';
import openErApi from './fixtures/fx/open-er-api-usd.json';
import currencyApi from './fixtures/fx/currency-api-usd.json';

const PRIMARY_URL = 'https://open.er-api.com/v6/latest/USD';

const json = (body: unknown, status = 200) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body }) as Response;

/** Stubs fetch by URL: anything not listed answers 503. */
function stubFetch(routes: Record<string, () => Response | Promise<Response>>) {
  const fn = vi.fn(async (url: string | URL | Request) => {
    const route = routes[String(url)];
    return route ? route() : json({}, 503);
  });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

/** The secondary fixture with one currency's rate moved by `factor`. */
function secondaryWith(code: string, factor: number) {
  const usd = {
    ...currencyApi.usd,
    [code]: (currencyApi.usd as Record<string, number>)[code]! * factor,
  };
  return { ...currencyApi, usd };
}

describe('reference FX from two sources', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    _clearFxCache();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    _clearFxCache();
  });

  it('keeps the limit at 3%', () => {
    expect(FX_MAX_SOURCE_DISAGREEMENT).toBe(0.03);
  });

  it('uses the open.er-api rate and lists both sources when they agree within 3%', async () => {
    stubFetch({
      [PRIMARY_URL]: () => json(openErApi),
      [SECONDARY_FX_ENDPOINTS[0]]: () => json(currencyApi),
    });
    const detail = await getUsdFxRateDetail('NGN');
    expect(detail.rate).toBe(openErApi.rates.NGN);
    expect(detail.sources).toEqual(['open.er-api', 'currency-api']);
    expect(detail.disagreement).not.toBeNull();
    expect(detail.disagreement!).toBeLessThan(FX_MAX_SOURCE_DISAGREEMENT);
    await expect(getUsdFxRate('ngn')).resolves.toBe(openErApi.rates.NGN);
  });

  it('refuses to pick when the secondary value is 5% away', async () => {
    stubFetch({
      [PRIMARY_URL]: () => json(openErApi),
      [SECONDARY_FX_ENDPOINTS[0]]: () => json(secondaryWith('ngn', 1.05)),
    });
    const err = await getUsdFxRate('NGN').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FxDisagreementError);
    const e = err as FxDisagreementError;
    expect(e.code).toBe('FX_SOURCES_DISAGREE');
    expect(e.currency).toBe('NGN');
    expect(e.primary).toBe(openErApi.rates.NGN);
    expect(e.message).toMatch(/^Reference FX sources disagree on USD→NGN: open\.er-api \d/);
    expect(e.message).toMatch(/\(\d+\.\d% apart\)$/);
  });

  it('accepts a gap just inside the limit and refuses one just outside it', async () => {
    stubFetch({
      [PRIMARY_URL]: () => json(openErApi),
      [SECONDARY_FX_ENDPOINTS[0]]: () => json(secondaryWith('brl', 1.025)),
    });
    await expect(getUsdFxRateDetail('BRL')).resolves.toMatchObject({
      sources: ['open.er-api', 'currency-api'],
    });

    _clearFxCache();
    stubFetch({
      [PRIMARY_URL]: () => json(openErApi),
      [SECONDARY_FX_ENDPOINTS[0]]: () => json(secondaryWith('brl', 1.04)),
    });
    await expect(getUsdFxRateDetail('BRL')).rejects.toBeInstanceOf(FxDisagreementError);
  });

  it('only fails the currency the sources disagree on', async () => {
    stubFetch({
      [PRIMARY_URL]: () => json(openErApi),
      [SECONDARY_FX_ENDPOINTS[0]]: () => json(secondaryWith('ngn', 1.2)),
    });
    await expect(getUsdFxRate('NGN')).rejects.toBeInstanceOf(FxDisagreementError);
    await expect(getUsdFxRate('KES')).resolves.toBe(openErApi.rates.KES);
  });

  it('returns the secondary value when the primary answers 500', async () => {
    stubFetch({
      [PRIMARY_URL]: () => json({}, 500),
      [SECONDARY_FX_ENDPOINTS[0]]: () => json(currencyApi),
    });
    const detail = await getUsdFxRateDetail('NGN');
    expect(detail).toEqual({
      rate: currencyApi.usd.ngn,
      sources: ['currency-api'],
      disagreement: null,
    });
  });

  it('returns the primary value when the secondary is down on both mirrors', async () => {
    const fetchMock = stubFetch({ [PRIMARY_URL]: () => json(openErApi) });
    const detail = await getUsdFxRateDetail('EUR');
    expect(detail).toEqual({
      rate: openErApi.rates.EUR,
      sources: ['open.er-api'],
      disagreement: null,
    });
    // both mirrors were tried, in order
    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(urls).toContain(SECONDARY_FX_ENDPOINTS[0]);
    expect(urls).toContain(SECONDARY_FX_ENDPOINTS[1]);
    expect(urls.indexOf(SECONDARY_FX_ENDPOINTS[0])).toBeLessThan(
      urls.indexOf(SECONDARY_FX_ENDPOINTS[1])
    );
  });

  it('falls through to the second mirror when the first fails', async () => {
    stubFetch({
      [PRIMARY_URL]: () => json({}, 500),
      [SECONDARY_FX_ENDPOINTS[0]]: () => {
        throw new Error('network down');
      },
      [SECONDARY_FX_ENDPOINTS[1]]: () => json(currencyApi),
    });
    await expect(getUsdFxRate('KES')).resolves.toBe(currencyApi.usd.kes);
  });

  it('uses the other source when one of them does not quote the currency', async () => {
    const withoutArs = { ...currencyApi, usd: { ...currencyApi.usd, ars: undefined } };
    stubFetch({
      [PRIMARY_URL]: () => json(openErApi),
      [SECONDARY_FX_ENDPOINTS[0]]: () => json(withoutArs),
    });
    await expect(getUsdFxRateDetail('ARS')).resolves.toMatchObject({
      sources: ['open.er-api'],
      disagreement: null,
    });
  });

  it('ignores secondary entries that are not finite positive numbers', async () => {
    stubFetch({
      [PRIMARY_URL]: () => json({}, 500),
      [SECONDARY_FX_ENDPOINTS[0]]: () =>
        json({ date: '2026-12-16', usd: { ngn: 'abc', brl: -5.4, ars: 0, kes: null, eur: 0.93 } }),
    });
    await expect(getUsdFxRate('NGN')).rejects.toThrow('No reference FX rate available for USD→NGN');
    await expect(getUsdFxRate('BRL')).rejects.toThrow('No reference FX rate available for USD→BRL');
    await expect(getUsdFxRate('EUR')).resolves.toBe(0.93);
  });

  it('reports no rate when neither source is reachable, and caches nothing', async () => {
    stubFetch({});
    await expect(getUsdFxRate('NGN')).rejects.toThrow('No reference FX rate available for USD→NGN');

    // the failure was not cached: the sources come back and the next call works
    stubFetch({
      [PRIMARY_URL]: () => json(openErApi),
      [SECONDARY_FX_ENDPOINTS[0]]: () => json(currencyApi),
    });
    await expect(getUsdFxRate('NGN')).resolves.toBe(openErApi.rates.NGN);
  });

  it('rejects a secondary payload that is not a rates table', async () => {
    stubFetch({
      [PRIMARY_URL]: () => json({}, 500),
      [SECONDARY_FX_ENDPOINTS[0]]: () => json({ date: '2026-12-16' }),
      [SECONDARY_FX_ENDPOINTS[1]]: () => json(null),
    });
    await expect(getUsdFxRate('NGN')).rejects.toThrow('No reference FX rate available for USD→NGN');
  });

  it('fetches each source once and serves the next call from cache', async () => {
    const fetchMock = stubFetch({
      [PRIMARY_URL]: () => json(openErApi),
      [SECONDARY_FX_ENDPOINTS[0]]: () => json(currencyApi),
    });
    await getFxRate('EUR', 'NGN');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await getUsdFxRate('BRL');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fails a cross rate when either leg disagrees', async () => {
    stubFetch({
      [PRIMARY_URL]: () => json(openErApi),
      [SECONDARY_FX_ENDPOINTS[0]]: () => json(secondaryWith('eur', 1.1)),
    });
    await expect(getFxRate('EUR', 'NGN')).rejects.toBeInstanceOf(FxDisagreementError);
    await expect(getFxRate('NGN', 'EUR')).rejects.toBeInstanceOf(FxDisagreementError);
    await expect(getFxRate('USD', 'EUR')).rejects.toBeInstanceOf(FxDisagreementError);
    // a pair that does not touch EUR is unaffected
    await expect(getFxRate('NGN', 'KES')).resolves.toBeCloseTo(
      openErApi.rates.KES / openErApi.rates.NGN,
      10
    );
  });

  it('computes the cross rate from the primary values when the sources agree', async () => {
    stubFetch({
      [PRIMARY_URL]: () => json(openErApi),
      [SECONDARY_FX_ENDPOINTS[0]]: () => json(currencyApi),
    });
    await expect(getFxRate('EUR', 'NGN')).resolves.toBeCloseTo(
      openErApi.rates.NGN / openErApi.rates.EUR,
      10
    );
  });
});
