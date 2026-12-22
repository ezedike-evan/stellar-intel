// ─── Reference FX rates (USD → fiat & Cross-currency) ───────────────────────
//
// Free, key-less reference rates from two independent sources: open.er-api.com
// (primary) and the fawazahmed0 currency-api mirrors (secondary). Used only for
// *indicative* off-ramp estimates: the firm rate a user receives is always
// confirmed by the anchor at execution time. USDC is treated as 1:1 with USD
// for this estimate.
//
// Either source on its own is enough: if one is down the other answers. When both
// answer for a currency but are more than FX_MAX_SOURCE_DISAGREEMENT apart we
// throw FxDisagreementError instead of picking one, because one of them is wrong
// and we cannot tell which. Callers already treat a missing reference as
// "unknown", so that fails closed. When they agree, the primary value is used so
// published numbers stay the same as before the second source existed.

import { fetchWithTimeout } from '@/lib/stellar/http';

interface FxCacheEntry {
  rates: Record<string, number>;
  expiresAt: number;
}

const FX_ENDPOINT = 'https://open.er-api.com/v6/latest/USD';
/** The secondary source's mirror pair, tried in order. Lower-case currency codes under `usd`. */
export const SECONDARY_FX_ENDPOINTS = [
  'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json',
  'https://latest.currency-api.pages.dev/v1/currencies/usd.min.json',
] as const;
/** Two sources further apart than this (relative to their mean) are not trusted. */
export const FX_MAX_SOURCE_DISAGREEMENT = 0.03;
const TTL_MS = 10 * 60 * 1000; // reference rates move slowly; 10 min is plenty
const REQUEST_TIMEOUT_MS = 6_000;

let cache: FxCacheEntry | null = null;
let secondaryCache: FxCacheEntry | null = null;
// A request already on its way, shared by every caller that arrives while the
// cache is cold. Cleared when it settles, so a failure is never kept.
let inflight: Promise<Record<string, number>> | null = null;
let secondaryInflight: Promise<Record<string, number>> | null = null;

/** Clears both in-memory FX caches. Exposed for tests only. */
export function _clearFxCache(): void {
  cache = null;
  secondaryCache = null;
  inflight = null;
  secondaryInflight = null;
}

export type FxSourceName = 'open.er-api' | 'currency-api';

/** Both sources answered for a currency but disagree by more than {@link FX_MAX_SOURCE_DISAGREEMENT}. */
export class FxDisagreementError extends Error {
  readonly code = 'FX_SOURCES_DISAGREE';

  constructor(
    readonly currency: string,
    readonly primary: number,
    readonly secondary: number
  ) {
    const apart = (relativeDifference(primary, secondary) * 100).toFixed(1);
    super(
      `Reference FX sources disagree on USD→${currency}: open.er-api ${primary}, currency-api ${secondary} (${apart}% apart)`
    );
    this.name = 'FxDisagreementError';
  }
}

export interface UsdFxRateDetail {
  /** 1 USD in the currency. The primary source's value whenever it answered. */
  rate: number;
  /** Which sources gave a valid rate for this currency. */
  sources: FxSourceName[];
  /** |a - b| / mean(a, b) when both answered, otherwise null. */
  disagreement: number | null;
}

function relativeDifference(a: number, b: number): number {
  return Math.abs(a - b) / ((a + b) / 2);
}

const isUsableRate = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

async function loadRates(): Promise<Record<string, number>> {
  if (cache && cache.expiresAt > Date.now()) {
    return cache.rates;
  }
  inflight ??= fetchRates().finally(() => {
    inflight = null;
  });
  return inflight;
}

async function fetchRates(): Promise<Record<string, number>> {
  let res: Response;
  try {
    res = await fetchWithTimeout(FX_ENDPOINT, REQUEST_TIMEOUT_MS);
  } catch (err) {
    if ((err as Error).name === 'AbortError') {
      throw new Error(`FX rate request timed out after ${REQUEST_TIMEOUT_MS}ms`);
    }
    throw err;
  }

  if (!res.ok) {
    throw new Error(`FX rate provider returned HTTP ${res.status}`);
  }

  const body = (await res.json()) as { result?: string; rates?: Record<string, number> };
  if (body.result !== 'success' || !body.rates) {
    throw new Error('FX rate provider returned an unexpected payload');
  }

  cache = { rates: body.rates, expiresAt: Date.now() + TTL_MS };
  return body.rates;
}

/** The secondary source: first mirror that answers with a usable table. Failures are never cached. */
async function loadSecondaryRates(): Promise<Record<string, number>> {
  if (secondaryCache && secondaryCache.expiresAt > Date.now()) {
    return secondaryCache.rates;
  }
  secondaryInflight ??= fetchSecondaryRates().finally(() => {
    secondaryInflight = null;
  });
  return secondaryInflight;
}

async function fetchSecondaryRates(): Promise<Record<string, number>> {
  let lastError: unknown = new Error('No secondary FX endpoint configured');
  for (const endpoint of SECONDARY_FX_ENDPOINTS) {
    try {
      const res = await fetchWithTimeout(endpoint, REQUEST_TIMEOUT_MS);
      if (!res.ok) {
        throw new Error(`Secondary FX provider returned HTTP ${res.status}`);
      }
      const body = (await res.json()) as { usd?: Record<string, unknown> } | null;
      if (!body || typeof body.usd !== 'object' || body.usd === null) {
        throw new Error('Secondary FX provider returned an unexpected payload');
      }
      const rates: Record<string, number> = {};
      for (const [code, value] of Object.entries(body.usd)) {
        if (isUsableRate(value)) rates[code.toUpperCase()] = value;
      }
      secondaryCache = { rates, expiresAt: Date.now() + TTL_MS };
      return rates;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

interface LoadedTables {
  primary: Record<string, number> | null;
  secondary: Record<string, number> | null;
}

/** Loads both sources once; a source that fails is null, never fatal on its own. */
async function loadTables(): Promise<LoadedTables> {
  const [primary, secondary] = await Promise.allSettled([loadRates(), loadSecondaryRates()]);
  return {
    primary: primary.status === 'fulfilled' ? primary.value : null,
    secondary: secondary.status === 'fulfilled' ? secondary.value : null,
  };
}

/**
 * Resolves 1 USD in `code` from whichever sources have it. Returns null when no
 * source has a usable rate; throws {@link FxDisagreementError} when both do and
 * are too far apart.
 */
function resolveUsdRate(tables: LoadedTables, code: string): UsdFxRateDetail | null {
  const key = code.toUpperCase();
  const primary = tables.primary?.[key];
  const secondary = tables.secondary?.[key];

  if (isUsableRate(primary) && isUsableRate(secondary)) {
    const disagreement = relativeDifference(primary, secondary);
    if (disagreement > FX_MAX_SOURCE_DISAGREEMENT) {
      throw new FxDisagreementError(key, primary, secondary);
    }
    return { rate: primary, sources: ['open.er-api', 'currency-api'], disagreement };
  }
  if (isUsableRate(primary)) return { rate: primary, sources: ['open.er-api'], disagreement: null };
  if (isUsableRate(secondary))
    return { rate: secondary, sources: ['currency-api'], disagreement: null };
  return null;
}

/**
 * Like {@link getUsdFxRate} but also says which sources agreed. Throws
 * {@link FxDisagreementError} when they are further apart than
 * {@link FX_MAX_SOURCE_DISAGREEMENT}, and an Error when neither quotes the currency.
 */
export async function getUsdFxRateDetail(currencyCode: string): Promise<UsdFxRateDetail> {
  const detail = resolveUsdRate(await loadTables(), currencyCode);
  if (!detail) {
    throw new Error(`No reference FX rate available for USD→${currencyCode}`);
  }
  return detail;
}

/**
 * Returns the live reference rate for 1 USD in `currencyCode` (ISO 4217, e.g.
 * "NGN"). Throws when neither source quotes the currency, and with
 * {@link FxDisagreementError} when the two sources disagree.
 */
export async function getUsdFxRate(currencyCode: string): Promise<number> {
  return (await getUsdFxRateDetail(currencyCode)).rate;
}

/**
 * Returns the reference FX rate from `from` currency to `to` currency.
 *
 * - **Identity case**: When `from === to` (case-insensitive), returns `1` immediately
 *   without performing any network call or reading the cache.
 * - **USD base**: When `from === 'USD'`, returns the USD reference rate for `to`.
 * - **Cross rate**: For non-USD pairs (e.g. EUR → NGN), calculates the cross rate via USD
 *   as `(USD→to) / (USD→from)`, each leg resolved from the two sources as in {@link getUsdFxRate}.
 *
 * @throws {Error} When either leg is not quoted by any source ("No reference FX rate available for FROM→TO").
 * @throws {FxDisagreementError} When the sources disagree on either leg.
 */
export async function getFxRate(from: string, to: string): Promise<number> {
  const fromUpper = from.toUpperCase();
  const toUpper = to.toUpperCase();

  if (fromUpper === toUpper) {
    return 1;
  }

  const tables = await loadTables();
  const fromRate = fromUpper === 'USD' ? 1 : resolveUsdRate(tables, fromUpper)?.rate;
  const toRate = toUpper === 'USD' ? 1 : resolveUsdRate(tables, toUpper)?.rate;

  if (!isUsableRate(fromRate) || !isUsableRate(toRate)) {
    throw new Error(`No reference FX rate available for ${fromUpper}→${toUpper}`);
  }

  return toRate / fromRate;
}
