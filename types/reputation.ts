// ─── Outcome log schema (Issue #127 / #218) ───────────────────────────────────
//
// The append-only outcome row written after every terminal intent. This is the
// source-of-truth log the rolling scorecard and the delivered-rate reconciler
// (#130) read from — distinct from the derived aggregate row in `aggregate.ts`.

export const OUTCOME_STATUSES = ['completed', 'partial', 'refunded', 'expired', 'error'] as const;
export type OutcomeStatus = (typeof OUTCOME_STATUSES)[number];

/**
 * Which way the money moved (ONR031). Rows predate this field, so every read
 * that scores off-ramps must filter on `'withdraw'` explicitly — an unfiltered
 * query would count deposits as withdrawals on the same corridor id.
 */
export const OUTCOME_DIRECTIONS = ['withdraw', 'deposit'] as const;
export type OutcomeDirection = (typeof OUTCOME_DIRECTIONS)[number];

export interface OutcomeLogRow {
  /** SHA-256 of the canonical intent — the row's primary key. */
  intentHash: string;
  anchorId: string;
  corridor: string;
  /** Off-ramp withdrawal or on-ramp deposit; legacy rows default to 'withdraw'. */
  direction: OutcomeDirection;
  /** Quoted exchange rate (decimal string) at intent time. */
  quotedRate: string;
  /** Actual delivered rate, backfilled by the reconciler; null until settled. */
  deliveredRate: string | null;
  quotedAmount: string;
  /** Actual delivered amount, backfilled by the reconciler; null until settled. */
  deliveredAmount: string | null;
  /** Wall-clock seconds from submission to terminal state; null when unknown. */
  settleSeconds: number | null;
  outcome: OutcomeStatus;
  /** RFC 3339 timestamp when the row was created. */
  createdAt: string;
  /** Stellar tx hash used by the reconciler to look up the on-chain payment. */
  stellarTransactionId: string | null;
  /** RFC 3339 timestamp when the reconciler backfilled delivery; null until then. */
  reconciledAt: string | null;
  /** Set to true when an admin marks this outcome as disputed (#164). */
  disputed: boolean;
  /** Human-readable reason supplied by the admin when disputing; null when not disputed. */
  disputedReason: string | null;
  /** RFC 3339 timestamp when the publisher mirrored this outcome to the Soroban oracle; null until published. */
  publishedAt: string | null;
  /** Tx hash of the `submit_outcome` call that published this row on-chain; null until published. */
  oracleTxHash: string | null;
  /**
   * True when the append route verified an Ed25519 signature over `intentHash`
   * by `signerAccount`. Scoring, aggregation and the oracle publisher read only
   * attested rows; unattested ones (legacy rows, dev seeds) are kept but ignored.
   */
  attested: boolean;
  /** Stellar account (G...) whose signature attested this row; null when unattested. */
  signerAccount: string | null;
  /** Floor amount signed by user in intent; null when no floor was specified. */
  minReceive?: string | null;
}

// ─── Uptime / quote-latency / issuer-mismatch / toml-integrity probe ledger ────
// (Issue #D002 / #D005 / #D004 / #D003)
//
// Probe samples recorded into the health ledger. An `uptime` row captures one
// SEP-1 stellar.toml reachability check for an anchor; a `quote` row captures
// one SEP-38 quote round-trip for an anchor+corridor, timed independently of
// uptime so a slow-but-reachable anchor is distinguishable from a down one.
// An `issuer-mismatch` row captures one comparison of an anchor's stellar.toml
// advertised issuer against the issuer its live SEP-38 /info response actually
// returns for the same asset. A `toml-integrity` row captures one schema
// validation of an anchor's stellar.toml (missing SIGNING_KEY, malformed
// TRANSFER_SERVER*/URLs, or drift vs. the last known-good snapshot) — an
// anchor can silently break its toml without ever going offline, which
// `uptime` alone would never catch. Each of these is a distinct,
// higher-severity failure mode from ordinary unreachability, so each gets its
// own kind rather than being folded into `uptime`.
// All kinds carry a classified failure type so the dashboard can distinguish
// DNS/TLS issues, plain HTTP errors/timeouts, and semantic mismatches/integrity
// failures from each other.

export const PROBE_FAILURE_TYPES = [
  'dns',
  'tls',
  'http',
  'timeout',
  'mismatch',
  'integrity',
  'unknown',
] as const;
export type ProbeFailureType = (typeof PROBE_FAILURE_TYPES)[number];

export const PROBE_KINDS = [
  'uptime',
  'quote',
  'issuer-mismatch',
  'toml-integrity',
  'sep31-info',
  'deposit',
  'withdraw',
  'withdraw-fee',
  'sep10',
  'sep45',
  'tls-expiry',
  'toml-content-type',
  'price',
] as const;
export type ProbeKind = (typeof PROBE_KINDS)[number];

/** Version stamped on probe ledger rows written now. */
export const PROBE_SCHEMA_VERSION = 2;

export interface ProbeLedgerRow {
  /** Anchor home domain that was probed. */
  domain: string;
  /** Which check this row represents: stellar.toml reachability, a SEP-38 quote round-trip, an issuer-mismatch comparison, a toml-integrity validation, a SEP-31 receive-capability check, SEP-24 deposit availability, or one of `withdraw`, `withdraw-fee`, `sep10`, `sep45`, `tls-expiry`, `toml-content-type` and `price`. */
  kind: ProbeKind;
  /** Corridor ID (e.g. 'usdc-ngn') for `quote` rows; `deposit:<CODE>` (one row per deposit asset) for `deposit` rows; `withdraw:<CODE>` for `withdraw`; `withdraw-fee:<CODE>` for `withdraw-fee`; the corridor id (e.g. `usdc-brl`) for `price`; null for `uptime`/`issuer-mismatch`/`toml-integrity`/`sep10`/`sep45`/`tls-expiry`/`toml-content-type` rows. */
  corridor: string | null;
  /** True when the probe succeeded (toml resolved, a quote was returned, the issuer matched, or the toml validated clean). */
  reachable: boolean;
  /** Round-trip time in milliseconds (0 when unreachable, or for `issuer-mismatch`/`toml-integrity` rows). */
  latencyMs: number;
  /** Classified failure reason; null when reachable. */
  failureType: ProbeFailureType | null;
  /** Raw error message, or a mismatch/integrity description for `issuer-mismatch`/`toml-integrity` rows; null when reachable. */
  error: string | null;
  /** ISO 8601 timestamp of the probe. */
  probedAt: string;
  /** Numeric measurement whose unit depends on `kind`: whole days of certificate validity left for `tls-expiry`, signed basis points from the market mid for `price`, fee per 100 units for `withdraw-fee`; null for every other kind. */
  value?: number | null;
  /** 1 for rows written before FO045; `PROBE_SCHEMA_VERSION` for rows written since. */
  schemaVersion?: number;
}

/** p50/p95 latency over a rolling window of an anchor+corridor's reachable quote samples. */
export interface LatencyPercentiles {
  p50Ms: number;
  p95Ms: number;
  /** Number of reachable samples the percentiles were computed over. */
  sampleCount: number;
}

// ─── SEP-38 quote history (Q38012) ───────────────────────────────────────────
//
// One indicative price seen on an anchor's SEP-38 quote server, kept so a price
// history exists even when no user transacts and can later be compared with the
// rate that actually landed. All amounts are decimal strings.

export const QUOTE_SOURCES = ['sep38-prices', 'sep38-price'] as const;
export type QuoteSource = (typeof QUOTE_SOURCES)[number];

export interface QuoteHistoryRow {
  anchorId: string;
  /** Corridor whose payout currency the buy asset matched. */
  corridor: string;
  /** SEP-38 sell asset identifier, e.g. `stellar:USDC:G...`. */
  sellAsset: string;
  /** SEP-38 buy asset identifier, e.g. `iso4217:NGN`. */
  buyAsset: string;
  /** Reference sell amount the prices were quoted for (decimal string). */
  sellAmount: string;
  /** Indicative unit price (decimal string, straight from the anchor). */
  price: string;
  /** Indicative total for `sellAmount`, fees included (decimal string). */
  totalPrice: string;
  source: QuoteSource;
  /** ISO 8601 timestamp of the observation. */
  observedAt: string;
  /**
   * Market reference rate at `observedAt`: fiat per 1 unit of the sell asset
   * (decimal string). Stored with the sample so its distance from market can be
   * stated later without recomputing with today's FX. Null when no reference was
   * available. Stores return null when unset.
   */
  referenceMid?: string | null | undefined;
  /** Where `referenceMid` came from: plain FX, or SDEX price times FX. Null with `referenceMid`. */
  referenceSource?: 'fx' | 'sdex+fx' | null | undefined;
}

// ─── Slippage breaches (Issue #2097 / #2103) ──────────────────────────────────

export const SLIPPAGE_BREACH_STATUSES = ['detected', 'verified', 'rejected'] as const;
export type SlippageBreachStatus = (typeof SLIPPAGE_BREACH_STATUSES)[number];

export interface SlippageOnChainEvidence {
  txHash: string;
  ledger: number;
  closedAt: string;
  successful: boolean;
  from: string;
  to: string;
  assetCode: string;
  assetIssuer: string | null;
  amount: string;
  memoType: string;
  memo: string | null;
}

export interface SlippageEvidence {
  v: 1;
  networkPassphrase: string;
  intentHash: string;
  anchorId: string;
  corridor: string;
  signerAccount: string;
  minReceive: string;
  anchorReported: {
    anchorTransactionId: string | null;
    amountOut: string;
    reportedBy: 'sender';
  };
  shortfall: string;
  shortfallBps: number;
  onChain: SlippageOnChainEvidence | null;
  detectedAt: string;
}

export interface SlippageBreach {
  intentHash: string;
  anchorId: string;
  corridor: string;
  signerAccount: string;
  minReceive: string;
  amountOut: string;
  shortfall: string;
  shortfallBps: number;
  stellarTransactionId: string | null;
  anchorTransactionId: string | null;
  status: SlippageBreachStatus;
  rejectionReason: string | null;
  evidence: SlippageEvidence;
  evidenceHash: string;
  detectedAt: string;
  verifiedAt: string | null;
}
