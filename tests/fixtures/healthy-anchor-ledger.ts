/**
 * A copy of the committed anchor-health ledger with every anchor marked healthy.
 *
 * `constants/anchor-health.json` is rewritten every night from live probes, and
 * the corridor selectors hide anchors it flags `degraded`. Specs that use a real
 * anchor (cowrie for usdc-ngn, moneygram for usdc-usd) as a routing fixture must
 * not start failing because that anchor had a bad week. Mock the ledger with this
 * in those specs:
 *
 *   vi.mock('@/constants/anchor-health.json', async (importOriginal) => ({
 *     default: (await import('@/tests/fixtures/healthy-anchor-ledger')).healthyLedger(
 *       ((await importOriginal()) as { default: unknown }).default
 *     ),
 *   }));
 *
 * Specs that test degraded filtering itself keep the real ledger.
 */
interface LedgerEntry {
  consecutiveFailures: number;
  degraded: boolean;
  lastStatus: string;
  lastError: string | null;
  [key: string]: unknown;
}

interface Ledger {
  anchors: Record<string, LedgerEntry>;
  [key: string]: unknown;
}

export function healthyLedger(real: unknown): Ledger {
  const ledger = real as Ledger;
  const anchors: Record<string, LedgerEntry> = {};
  for (const [id, entry] of Object.entries(ledger.anchors)) {
    anchors[id] = {
      ...entry,
      consecutiveFailures: 0,
      degraded: false,
      lastStatus: 'ok',
      lastError: null,
    };
  }
  return { ...ledger, anchors };
}
