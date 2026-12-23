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
