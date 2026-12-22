/**
 * Whether a rate can still be acted on. The "Unavailable" badge and the button
 * beside it both read this, so one cannot say no while the other says yes.
 */
import type { AnchorRate } from '@/types';

/** Whole seconds left before `expiresAt`; 0 when it has passed or cannot be read. */
export function quoteSecondsLeft(expiresAt: Date | string): number {
  const seconds = Math.floor((new Date(expiresAt).getTime() - Date.now()) / 1000);
  return Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
}

/**
 * A rate with no expiry has not expired: SEP-38 GET /price is indicative and
 * carries none. Only a quote that states an expiry can lapse.
 */
export function isQuoteUnavailable(
  source: AnchorRate['source'],
  expiresAt?: Date | string
): boolean {
  if (source === 'unavailable') return true;
  return expiresAt !== undefined && quoteSecondsLeft(expiresAt) === 0;
}
