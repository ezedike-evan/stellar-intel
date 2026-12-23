import type { QuoteHistoryRow } from '@/types/reputation';

/**
 * How far a quote may sit from the reference mid before it is treated as off
 * market. Deliberately wide: fees and parallel-market FX legitimately move a
 * quote by several percent. This catches pricing errors, not expensive anchors.
 */
export const OFF_MARKET_DEVIATION_BPS = 2000;

/** Signed bps of a quote against the reference; negative means the user gets less than market. */
export function priceDeviationBps(quotedRate: number, referenceRate: number): number | null {
  const usable = (n: number) => Number.isFinite(n) && n > 0;
  if (!usable(quotedRate) || !usable(referenceRate)) return null;
  return Math.round(((quotedRate - referenceRate) / referenceRate) * 10_000);
}

export function isOffMarket(
  deviationBps: number | null,
  limitBps: number = OFF_MARKET_DEVIATION_BPS
): boolean {
  return deviationBps !== null && Math.abs(deviationBps) > limitBps;
}

/**
 * Deviation of a recorded SEP-38 price from the reference mid stored with it.
 * SEP-38 `total_price` is units of the sold asset per unit bought, so the fiat
 * received per unit sold, fees included, is its inverse. Null without both.
 */
export function quoteDeviationBps(
  totalPrice: string,
  referenceMid: string | null | undefined
): number | null {
  const price = Number(totalPrice);
  if (referenceMid === null || referenceMid === undefined || !(price > 0)) return null;
  return priceDeviationBps(1 / price, Number(referenceMid));
}

export interface MarketDeviationSummary {
  sampleCount: number;
  medianBps: number | null;
  latestBps: number | null;
  latestObservedAt: string | null;
}

/** Median and latest deviation over `rows`, oldest first; rows without a reference are skipped. */
export function summarizeMarketDeviation(
  rows: Pick<QuoteHistoryRow, 'totalPrice' | 'referenceMid' | 'observedAt'>[]
): MarketDeviationSummary {
  const points = rows.flatMap((row) => {
    const bps = quoteDeviationBps(row.totalPrice, row.referenceMid);
    return bps === null ? [] : [{ bps, observedAt: row.observedAt }];
  });
  const sorted = points.map((p) => p.bps).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length === 0
      ? null
      : sorted.length % 2
        ? sorted[mid]!
        : Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
  const latest = points.at(-1);

  return {
    sampleCount: points.length,
    medianBps: median,
    latestBps: latest?.bps ?? null,
    latestObservedAt: latest?.observedAt ?? null,
  };
}
