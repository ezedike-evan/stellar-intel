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
import { referenceMidPrice } from '@/lib/fx/reference-mid';
import { USDC_ASSET } from '@/constants/anchors';
import openErApi from './fixtures/fx/open-er-api-usd.json';
import currencyApi from './fixtures/fx/currency-api-usd.json';

const PRIMARY_URL = 'https://open.er-api.com/v6/latest/USD';

/** A body to answer with, an HTTP status, or the way the request fails. */
type Route = object | number | 'timeout' | 'network';

function answer(route: Route): Response {
  if (route === 'timeout') throw new DOMException('aborted', 'AbortError');
  if (route === 'network') throw new TypeError('fetch failed');
  const status = typeof route === 'number' ? route : 200;
  return { ok: status < 300, status, json: async () => route } as Response;
}

function routeFetch(routes: { primary: Route; secondary: Route; mirror?: Route }) {
  const byUrl: Record<string, Route> = {
    [PRIMARY_URL]: routes.primary,
    [SECONDARY_FX_ENDPOINTS[0]]: routes.secondary,
    [SECONDARY_FX_ENDPOINTS[1]]: routes.mirror ?? routes.secondary,
  };
  const fn = vi.fn(async (url: string | URL | Request) => answer(byUrl[String(url)] ?? 404));
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

const ngn = currencyApi.usd.ngn;
const primaryNgn = openErApi.rates.NGN;

/** A primary table whose NGN sits `apart` (relative to the mean) above the secondary's. */
const primaryApart = (apart: number) => ({
  ...openErApi,
  rates: { ...openErApi.rates, NGN: (ngn * (2 + apart)) / (2 - apart) },
});

describe('reference FX fallbacks', () => {
  const originalFetch = global.fetch;

  beforeEach(() => _clearFxCache());
  afterEach(() => {
    global.fetch = originalFetch;
    _clearFxCache();
  });

  it.each(['timeout', 'network', { result: 'error' }, 500] as const)(
    'uses the secondary when the primary answers %j',
    async (primary) => {
      routeFetch({ primary, secondary: currencyApi });
      await expect(getUsdFxRateDetail('NGN')).resolves.toMatchObject({
        rate: ngn,
        sources: ['currency-api'],
      });
    }
  );

  it('uses the primary when both secondary mirrors fail', async () => {
    routeFetch({ primary: openErApi, secondary: 'network', mirror: 503 });
    await expect(getUsdFxRateDetail('NGN')).resolves.toMatchObject({
      rate: primaryNgn,
      sources: ['open.er-api'],
    });
  });

  it('falls through to the mirror when the first secondary URL is missing', async () => {
    const fetchMock = routeFetch({ primary: 500, secondary: 404, mirror: currencyApi });
    await expect(getUsdFxRate('NGN')).resolves.toBe(ngn);
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain(SECONDARY_FX_ENDPOINTS[1]);
  });

  it('refuses when both sources are down', async () => {
    routeFetch({ primary: 'timeout', secondary: 'network' });
    await expect(getUsdFxRate('NGN')).rejects.toThrow('No reference FX rate available for USD→NGN');
  });

  it('takes a currency only the secondary lists', async () => {
    const rates: Record<string, number> = { ...openErApi.rates };
    delete rates.NGN;
    routeFetch({ primary: { ...openErApi, rates }, secondary: currencyApi });
    await expect(getUsdFxRate('NGN')).resolves.toBe(ngn);
  });

  it('accepts sources just inside the limit and refuses just outside it', async () => {
    routeFetch({
      primary: primaryApart(FX_MAX_SOURCE_DISAGREEMENT - 1e-9),
      secondary: currencyApi,
    });
    await expect(getUsdFxRate('NGN')).resolves.toBeGreaterThan(ngn);

    _clearFxCache();
    routeFetch({
      primary: primaryApart(FX_MAX_SOURCE_DISAGREEMENT + 1e-6),
      secondary: currencyApi,
    });
    await expect(getUsdFxRate('NGN')).rejects.toThrow(FxDisagreementError);
  });

  it('does not cache a failure', async () => {
    routeFetch({ primary: 500, secondary: 500 });
    await expect(getUsdFxRate('NGN')).rejects.toThrow();

    routeFetch({ primary: openErApi, secondary: currencyApi });
    await expect(getUsdFxRate('NGN')).resolves.toBe(primaryNgn);
  });

  it('serves a success from the cache until it is cleared', async () => {
    const fetchMock = routeFetch({ primary: openErApi, secondary: currencyApi });
    await getUsdFxRate('NGN');
    const first = fetchMock.mock.calls.length;
    await getUsdFxRate('NGN');
    expect(fetchMock).toHaveBeenCalledTimes(first);

    _clearFxCache();
    await getUsdFxRate('NGN');
    expect(fetchMock).toHaveBeenCalledTimes(first * 2);
  });

  it('refuses a cross rate when either leg disagrees', async () => {
    routeFetch({ primary: primaryApart(0.2), secondary: currencyApi });
    await expect(getFxRate('EUR', 'NGN')).rejects.toThrow(FxDisagreementError);
  });

  it('needs no request for an identity rate', async () => {
    const fetchMock = routeFetch({ primary: 500, secondary: 500 });
    await expect(getFxRate('BRL', 'BRL')).resolves.toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('carries a disagreement through to the reference mid', async () => {
    routeFetch({ primary: primaryApart(0.2), secondary: currencyApi });
    await expect(
      referenceMidPrice({ code: USDC_ASSET.code, issuer: USDC_ASSET.issuer ?? null }, 'NGN')
    ).rejects.toThrow(FxDisagreementError);
  });
});
