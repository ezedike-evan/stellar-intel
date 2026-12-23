/**
 * How far a quote is from the market mid, in basis points. Negative means the
 * user receives less than market.
 */
export function priceDeviationBps(effectiveRate: number, referenceMid: number): number {
  for (const n of [effectiveRate, referenceMid]) {
    if (!Number.isFinite(n) || n <= 0) throw new RangeError(`rate must be above 0, got ${n}`);
  }
  return Math.round(((effectiveRate - referenceMid) / referenceMid) * 10_000);
}

export interface InversionInput {
  sellAmount: number;
  buyAmount: number;
  price: number;
}

/**
 * Spots a quote that multiplied where it should have divided: SEP-38 `price` is
 * sell units per buy unit, so the buy amount should be near sell / price.
 */
export function detectQuoteInversion(q: InversionInput): {
  inverted: boolean;
  expectedBuyAmount: number | null;
} {
  const expectedBuyAmount = q.price > 0 ? q.sellAmount / q.price : null;
  const usable = [q.sellAmount, q.buyAmount, q.price].every((n) => Number.isFinite(n) && n > 0);
  const inverted =
    usable &&
    expectedBuyAmount !== null &&
    Math.abs(q.buyAmount - q.sellAmount * q.price) <= 0.02 * q.buyAmount &&
    // Keeps prices near 1 (USDC to USD) from being flagged.
    Math.abs(q.buyAmount - expectedBuyAmount) / expectedBuyAmount > 0.5;
  return { inverted, expectedBuyAmount };
}
