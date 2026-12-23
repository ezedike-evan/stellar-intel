import type {
  LatencyPercentiles,
  OutcomeDirection,
  OutcomeLogRow,
  ProbeKind,
  ProbeLedgerRow,
  QuoteHistoryRow,
} from '@/types/reputation';
import { PROBE_SCHEMA_VERSION } from '@/types/reputation';
import { QuoteHistoryRowSchema } from './schema';
import { SqliteReputationStore } from './sqlite';
import { PostgresReputationStore, type SqlExecutor } from './postgres';
import { getSqlExecutor, ReputationStoreUnavailableError } from './pool';
import { nearestRankPercentile } from './percentile';

export { ReputationStoreUnavailableError } from './pool';

export const PROBE_RETENTION_DAYS = 90;

// ─── Pluggable reputation store (Issue #128 / #219) ────────────────────────────
//
// One interface, swappable backends: SQLite for local/dev, Postgres for prod.
// The factory picks a backend from the environment so the rest of the app never
// imports a concrete driver.

export interface OutcomeQuery {
  /** Exactly one row (or none): the intent hash is the primary key. */
  intentHash?: string;
  anchorId?: string;
  corridor?: string;
  /**
   * Restrict to one transfer direction (ONR031). Off-ramp scorecards, the
   * leaderboard and oracle rates must pass `'withdraw'`, or deposit rows on
   * the same corridor id would be counted as withdrawals.
   */
  direction?: OutcomeDirection;
  /** Only rows that are settled but not yet reconciled (delivery still null). */
  pendingReconciliationOnly?: boolean;
  /**
   * Also return unattested rows. Off by default: every score, aggregate and
   * publish path reads through `query()`, and an unattested row (no verified
   * signature by the account that made the off-ramp) must never reach them.
   * Only tests and operator tooling that need the raw log should set this.
   */
  includeUnattested?: boolean;
}

export interface DeliveredUpdate {
  deliveredAmount: string;
  deliveredRate: string | null;
  reconciledAt: string;
}

export interface DisputedUpdate {
  disputed: boolean;
  disputedReason: string | null;
}

export interface ProbeSampleQuery {
  corridor?: string;
  kind?: ProbeKind;
}

export interface QuoteQuery {
  anchorId?: string;
  corridor?: string;
  /** Inclusive lower bound on `observedAt`. */
  since?: Date;
}

export interface ReputationStore {
  /**
   * Insert-only on intentHash. Returns true when the row was written, false when
   * a row with that intentHash already exists — the existing row (including its
   * reconcile, dispute and publish state) is left untouched.
   */
  append(row: OutcomeLogRow): Promise<boolean>;
  query(filter?: OutcomeQuery): Promise<OutcomeLogRow[]>;
  /** Backfills delivered amount/rate for a row (used by the reconciler). */
  markDelivered(intentHash: string, update: DeliveredUpdate): Promise<void>;
  /** Sets or clears the disputed flag on a row (used by the dispute API, #164/#165). */
  markDisputed(intentHash: string, update: DisputedUpdate): Promise<void>;
  /** Record a probe sample (uptime or quote-latency) into the health ledger (#D002 / #D005). */
  recordProbeSample(row: ProbeLedgerRow): Promise<void>;
  /** Query probe samples, optionally filtered to a domain and/or corridor/kind, oldest first. */
  queryProbeSamples(domain?: string, filter?: ProbeSampleQuery): Promise<ProbeLedgerRow[]>;
  /** Delete probe samples older than cutoff. Returns the number of rows removed. */
  compactProbes(cutoff: Date): Promise<number>;
  /** Record one SEP-38 indicative price (Q38012). Throws on a malformed row. */
  recordQuote(row: QuoteHistoryRow): Promise<void>;
  /** Query recorded SEP-38 prices, oldest first. */
  queryQuotes(filter?: QuoteQuery): Promise<QuoteHistoryRow[]>;
  /** Delete quotes observed before cutoff. Returns the number of rows removed. */
  compactQuotes(cutoff: Date): Promise<number>;
  close(): Promise<void>;
}

export function matchesQuoteFilter(row: QuoteHistoryRow, filter: QuoteQuery): boolean {
  if (filter.anchorId && row.anchorId !== filter.anchorId) return false;
  if (filter.corridor && row.corridor !== filter.corridor) return false;
  if (filter.since && row.observedAt < filter.since.toISOString()) return false;
  return true;
}

function matchesProbeFilter(row: ProbeLedgerRow, filter: ProbeSampleQuery): boolean {
  if (filter.corridor && row.corridor !== filter.corridor) return false;
  if (filter.kind && row.kind !== filter.kind) return false;
  return true;
}

/**
 * Nearest-rank percentile over a sorted ascending array of numbers.
 * Returns `null` for an empty input.
 */
export function percentile(sortedValues: number[], p: number): number | null {
  return nearestRankPercentile(sortedValues, p);
}

/**
 * Computes p50/p95 latency over the most recent `windowSize` reachable rows
 * (oldest-first input, so the window is the tail of the array). Unreachable
 * rows are excluded — a timeout shouldn't be counted as "fast" or "slow".
 * Returns `null` when there are no reachable rows in the window.
 */
export function computeLatencyPercentiles(
  rows: readonly ProbeLedgerRow[],
  windowSize = 20
): LatencyPercentiles | null {
  const reachable = rows.filter((r) => r.reachable);
  const windowed = reachable.slice(Math.max(0, reachable.length - windowSize));
  if (windowed.length === 0) return null;

  const sorted = windowed.map((r) => r.latencyMs).sort((a, b) => a - b);
  return {
    p50Ms: percentile(sorted, 50)!,
    p95Ms: percentile(sorted, 95)!,
    sampleCount: windowed.length,
  };
}

function matches(row: OutcomeLogRow, filter: OutcomeQuery): boolean {
  if (!filter.includeUnattested && !row.attested) return false;
  if (filter.intentHash && row.intentHash !== filter.intentHash) return false;
  if (filter.anchorId && row.anchorId !== filter.anchorId) return false;
  if (filter.corridor && row.corridor !== filter.corridor) return false;
  if (filter.direction && row.direction !== filter.direction) return false;
  if (filter.pendingReconciliationOnly) {
    if (row.deliveredAmount !== null || row.reconciledAt !== null) return false;
    if (!row.stellarTransactionId) return false;
  }
  return true;
}

/** In-memory backend — the default for tests and a fallback when no driver is set. */
export class InMemoryReputationStore implements ReputationStore {
  private readonly rows = new Map<string, OutcomeLogRow>();
  private readonly probeSamples: ProbeLedgerRow[] = [];
  private quotes: QuoteHistoryRow[] = [];

  async append(row: OutcomeLogRow): Promise<boolean> {
    if (this.rows.has(row.intentHash)) return false;
    this.rows.set(row.intentHash, { ...row });
    return true;
  }

  async query(filter: OutcomeQuery = {}): Promise<OutcomeLogRow[]> {
    return [...this.rows.values()]
      .filter((row) => matches(row, filter))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((row) => ({ ...row }));
  }

  async markDelivered(intentHash: string, update: DeliveredUpdate): Promise<void> {
    const row = this.rows.get(intentHash);
    if (!row) return;
    row.deliveredAmount = update.deliveredAmount;
    row.deliveredRate = update.deliveredRate;
    row.reconciledAt = update.reconciledAt;
  }

  async markDisputed(intentHash: string, update: DisputedUpdate): Promise<void> {
    const row = this.rows.get(intentHash);
    if (!row) return;
    row.disputed = update.disputed;
    row.disputedReason = update.disputedReason;
  }

  async recordProbeSample(row: ProbeLedgerRow): Promise<void> {
    this.probeSamples.push({
      ...row,
      value: row.value ?? null,
      schemaVersion: row.schemaVersion ?? PROBE_SCHEMA_VERSION,
    });
  }

  async queryProbeSamples(domain?: string, filter?: ProbeSampleQuery): Promise<ProbeLedgerRow[]> {
    const rows = this.probeSamples
      .filter((r) => !domain || r.domain === domain)
      .filter((r) => !filter || matchesProbeFilter(r, filter));
    return rows.map((r) => ({ ...r })).sort((a, b) => a.probedAt.localeCompare(b.probedAt));
  }

  async compactProbes(cutoff: Date): Promise<number> {
    const cutoffIso = cutoff.toISOString();
    const before = this.probeSamples.length;
    this.probeSamples.splice(
      0,
      this.probeSamples.length,
      ...this.probeSamples.filter((r) => r.probedAt >= cutoffIso)
    );
    return before - this.probeSamples.length;
  }

  async recordQuote(row: QuoteHistoryRow): Promise<void> {
    const q = QuoteHistoryRowSchema.parse(row);
    this.quotes.push({
      ...q,
      referenceMid: q.referenceMid ?? null,
      referenceSource: q.referenceSource ?? null,
    });
  }

  async queryQuotes(filter: QuoteQuery = {}): Promise<QuoteHistoryRow[]> {
    return this.quotes
      .filter((r) => matchesQuoteFilter(r, filter))
      .map((r) => ({ ...r }))
      .sort((a, b) => a.observedAt.localeCompare(b.observedAt));
  }

  async compactQuotes(cutoff: Date): Promise<number> {
    const cutoffIso = cutoff.toISOString();
    const before = this.quotes.length;
    this.quotes = this.quotes.filter((r) => r.observedAt >= cutoffIso);
    return before - this.quotes.length;
  }

  async close(): Promise<void> {
    this.rows.clear();
    this.probeSamples.length = 0;
    this.quotes = [];
  }
}

export type StoreBackend = 'memory' | 'sqlite' | 'postgres';

export interface StoreFactoryOptions {
  backend?: StoreBackend;
  /** SQLite file path (defaults to in-process `:memory:`). */
  sqlitePath?: string;
  /**
   * Optional override for the `postgres` backend. Defaults to the shared pool
   * from `./pool`; pass one only to inject a fake in tests.
   */
  executor?: SqlExecutor;
}

function resolveBackend(explicit?: StoreBackend): StoreBackend {
  if (explicit) return explicit;
  const env = process.env.REPUTATION_BACKEND as StoreBackend | undefined;
  if (env) return env;
  if (process.env.DATABASE_URL) return 'postgres';
  return process.env.NODE_ENV === 'production' ? 'postgres' : 'sqlite';
}

/**
 * Builds a store for the configured backend. The `postgres` branch defaults to
 * the shared pool (`./pool`) when no executor is supplied, so callers only pass
 * one to inject a fake in tests.
 */
export function createReputationStore(options: StoreFactoryOptions = {}): ReputationStore {
  const backend = resolveBackend(options.backend);

  switch (backend) {
    case 'memory':
      return new InMemoryReputationStore();
    case 'sqlite':
      return new SqliteReputationStore(options.sqlitePath);
    case 'postgres':
      // Falls back to the shared pool rather than throwing (Issue #906). Before
      // this, every caller that did not hand-build an executor — including
      // `getReputationStore()`, which is all of them — threw here in production.
      return new PostgresReputationStore(options.executor ?? getSqlExecutor());
    default:
      // Deliberately NOT ReputationStoreUnavailableError: that type means "no
      // durable store is configured", which read paths degrade on. A typo in
      // REPUTATION_BACKEND is a misconfiguration and must stay loud rather than
      // silently rendering an empty leaderboard.
      throw new Error(`Unknown reputation store backend: ${backend as string}`);
  }
}

// ─── Process-wide singleton (shared by the append + reconcile routes) ──────────

let singleton: ReputationStore | null = null;

export function getReputationStore(): ReputationStore {
  if (!singleton) singleton = createReputationStore();
  return singleton;
}

/**
 * `getReputationStore()` for read paths that can render without history.
 *
 * Returns `null` instead of throwing when no durable store is configured — the
 * `next build` prerender and local dev without `DATABASE_URL` both hit that,
 * and neither is a fault. Any other failure still propagates.
 *
 * Read paths kept trying to handle this around `store.query(...)`, which never
 * worked: construction throws first, so those catch blocks were unreachable.
 */
export function tryGetReputationStore(): ReputationStore | null {
  try {
    return getReputationStore();
  } catch (error) {
    if (error instanceof ReputationStoreUnavailableError) return null;
    throw error;
  }
}

/** Test seam: swap in (or clear) the process store. */
export function _setReputationStore(store: ReputationStore | null): void {
  singleton = store;
}
