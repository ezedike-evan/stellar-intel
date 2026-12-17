import { isLedgerStale, ledgerAgeMs } from '@/lib/stellar/health-ledger';

const DAY_MS = 86_400_000;

const pad = (n: number): string => String(n).padStart(2, '0');

/** `YYYY-MM-DD HH:mm` in UTC, built by hand so it does not depend on the runtime locale. */
function formatUtc(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(
    d.getUTCHours()
  )}:${pad(d.getUTCMinutes())}`;
}

/**
 * Says so when the anchor health ledger is older than 48 hours, or has never
 * been written, so a visitor does not read stale statuses as current (#2471).
 * Renders nothing while the ledger is fresh.
 */
export function StaleLedgerBanner({ updatedAt, now }: { updatedAt: string | null; now: number }) {
  if (!isLedgerStale(updatedAt, now)) return null;

  const age = ledgerAgeMs(updatedAt, now);
  const body =
    age === null || updatedAt === null
      ? 'The anchor health ledger has never been refreshed, so statuses on this page are not backed by a nightly check yet.'
      : `The anchor health ledger was last refreshed ${Math.floor(age / DAY_MS)} days ago (${formatUtc(
          Date.parse(updatedAt)
        )} UTC). Statuses on this page may not reflect today until the nightly check catches up.`;

  return (
    <aside
      role="status"
      data-testid="stale-ledger-banner"
      aria-labelledby="stale-ledger-heading"
      className="border-status-unknown/40 bg-bg-subtle rounded-2xl border p-6"
    >
      <h2 id="stale-ledger-heading" className="text-status-unknown text-lg font-semibold">
        Health data may be out of date
      </h2>
      <p className="text-secondary-text mt-2 max-w-prose text-sm text-pretty">{body}</p>
    </aside>
  );
}
