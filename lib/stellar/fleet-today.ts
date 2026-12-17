import type { Anchor } from '@/types';
import type { AnchorHealthLedger } from '@/lib/stellar/anchors';

/** A nightly check older than this no longer says anything about today. */
export const FLEET_TODAY_MAX_AGE_MS = 48 * 60 * 60 * 1000;

export interface FleetToday {
  /** Anchors the record watches: the whole mainnet registry. */
  watched: number;
  /** Anchors whose latest nightly check passed within 48 h. Null when the ledger is missing or stale. */
  workingToday: number | null;
  /** The ledger's `updatedAt`, or null when it has none or it cannot be read. */
  ledgerUpdatedAt: string | null;
  /** True when `workingToday` could not be worked out because the ledger is missing or too old. */
  stale: boolean;
}

/** Milliseconds since `iso`, or null when `iso` is not a readable timestamp. */
function ageMs(iso: string | null | undefined, now: Date): number | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  return Number.isNaN(at) ? null : now.getTime() - at;
}

/**
 * How many anchors the record watches and how many are working today, both
 * worked out from the committed nightly ledger, so neither can go stale in the
 * copy. An anchor is working today when its ledger entry exists, its last check
 * was `ok`, it is not degraded, and that check ran within
 * {@link FLEET_TODAY_MAX_AGE_MS} of `now`. When the ledger itself is missing or
 * older than that, no count is claimed.
 */
export function fleetToday(
  ledger: AnchorHealthLedger,
  anchors: readonly Pick<Anchor, 'id'>[],
  now: Date
): FleetToday {
  const watched = anchors.length;
  const ledgerAge = ageMs(ledger.updatedAt, now);

  if (ledgerAge === null || ledgerAge > FLEET_TODAY_MAX_AGE_MS) {
    return {
      watched,
      workingToday: null,
      ledgerUpdatedAt: ledgerAge === null ? null : ledger.updatedAt,
      stale: true,
    };
  }

  const workingToday = anchors.filter((anchor) => {
    const entry = ledger.anchors[anchor.id];
    if (!entry || entry.lastStatus !== 'ok' || entry.degraded !== false) return false;
    const checkedAge = ageMs(entry.lastCheckedAt, now);
    return checkedAge !== null && checkedAge <= FLEET_TODAY_MAX_AGE_MS;
  }).length;

  return { watched, workingToday, ledgerUpdatedAt: ledger.updatedAt, stale: false };
}
