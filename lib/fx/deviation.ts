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
