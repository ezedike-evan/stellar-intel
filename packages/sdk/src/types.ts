/**
 * Wire types for the operations this SDK exposes.
 *
 * Hand-written, and kept honest by `tests/sdk-spec-sync.spec.ts`, which diffs
 * `OPERATIONS` below against `public/openapi.json`. See the README for why this
 * is not generated.
 */

export interface AnchorRate {
  anchorId: string;
  anchorName: string;
  corridorId: string;
  fee: string;
  feeType: string;
  exchangeRate: string;
  totalReceived: string;
  updatedAt: string;
  source: string;
  expiresAt?: string;
  quoteId?: string;
  marketDeviationBps?: number;
  marketReferenceRate?: number;
  offMarket?: boolean;
  /** Why the anchor's own quote was refused; the row is then an estimate. */
  quoteRejected?: string;
}

export interface RateComparison {
  corridorId: string;
  rates: AnchorRate[];
  /** True while at least one anchor is still being polled. */
  pending: boolean;
  /** `anchorId` of the best rate, or null when none resolved. */
  bestRateId: string | null;
  errors?: { anchorId: string; anchorName: string; reason: string }[];
}

export interface OfframpIntentRequest {
  type: 'offramp';
  sourceAsset: string;
  destinationAsset: string;
  amount: string;
  /** Stellar public key of the sender. */
  sender: string;
  /** Destination address for the payout. */
  recipient: string;
}

export interface OfframpRoute {
  anchorId: string;
  anchorDomain: string;
  corridorId: string;
  estimatedFee: string;
  estimatedReceived: string;
}

export interface OfframpIntentResponse {
  route: OfframpRoute;
  /** XDR-encoded unsigned Stellar transaction. */
  unsignedTx: string;
  /** Hex-encoded SHA-256 quote identifier. */
  quoteId: string;
}

export type OnrampFundingType = 'bank_account' | 'cash' | 'mobile_money';

export interface OnrampQuoteRate {
  anchorId: string;
  anchorName: string;
  corridorId: string;
  /** SEP-38 identifier of the credited asset. */
  asset: string;
  fiatAmount: number;
  fee: number | null;
  feeType: 'flat' | 'percent' | 'combined';
  exchangeRate: number | null;
  totalReceived: number | null;
  /** Asset units the fiat buys before fees; the figure minAmount/maxAmount apply to. */
  assetAmount?: number;
  minAmount?: number;
  maxAmount?: number;
  source: 'sep38' | 'sep24-fee' | 'unavailable';
  /** ISO 8601. */
  updatedAt: string;
}

/** Indicative deposit estimates per anchor. Never a firm quote. */
export interface OnrampQuote {
  corridorId: string;
  direction: 'deposit';
  rates: OnrampQuoteRate[];
  bestRateId: string;
  errors: { anchorId: string; anchorName: string; reason: string }[];
  indicative: true;
  disclaimer: string;
}

export interface OnrampIntentRequest {
  type: 'onramp';
  /** Fiat currency paid in, e.g. NGN. */
  sourceAsset: string;
  /** Stellar asset bought, e.g. USDC. */
  destinationAsset: string;
  amount: string;
  /** Payer reference on the fiat rail (not a Stellar account). */
  sender: string;
  /** Stellar public key credited when the deposit completes. */
  destination: string;
  depositMethod: 'bank_transfer' | 'cash' | 'mobile_money' | 'card';
  memo?: string;
  memoType?: 'text' | 'id' | 'hash';
}

export interface OnrampIntentResponse {
  route: {
    anchorId: string;
    anchorDomain: string;
    corridorId: string;
    asset: string;
    estimatedFee: string;
    estimatedReceived: string;
    indicative: true;
  };
  /** Hex-encoded SHA-256 of the canonical intent. */
  intentHash: string;
  /** Relative path into /onramp, where the interactive deposit runs in a browser. */
  handoffUrl: string;
  /** Base64 changeTrust transaction to sign, or null when a trustline already exists. */
  unsignedChangeTrustXdr: string | null;
}

export interface AnchorHealth {
  anchorId: string;
  network: 'mainnet' | 'testnet';
  status: 'ok' | 'fail' | 'unknown' | 'stale';
  consecutiveFailures: number;
  degraded: boolean;
  lastCheckedAt: string | null;
  lastError: string | null;
  stale: boolean;
  /** true when the anchor is switched off and no longer probed; the fields above are its last real check. */
  switchedOff?: boolean;
}

/** One recorded SEP-38 indicative price. Amounts are decimal strings. */
export interface AnchorPricePoint {
  observedAt: string;
  price: string;
  totalPrice: string;
  source: string;
  referenceMid: string | null;
  deviationBps: number | null;
}

/**
 * How far an anchor's landed rate drifts from the rate it showed, over completed
 * withdrawals. Gaps are percentages and signed: negative means users received less
 * than quoted. Every statistic is null when `sampleCount` is 0.
 */
export interface AnchorQuoteGap {
  anchorId: string;
  /** How the two rates are defined. */
  basis: string;
  sampleCount: number;
  meanGapPct: number | null;
  p50GapPct: number | null;
  /** 95% of transactions landed within this absolute gap. */
  p95AbsGapPct: number | null;
  worseCount: number;
  betterCount: number;
  windowDays: 7 | 30 | 90;
}

/** Whether one anchor is ready to give firm (SEP-38) quotes. */
export interface Sep38Readiness {
  anchorId: string;
  /** The operator declares SEP-38 support. */
  declared: boolean;
  /** `ANCHOR_QUOTE_SERVER` from the anchor's stellar.toml, or null. */
  quoteServer: string | null;
  infoReachable: boolean;
  /** SEP-38 asset identifiers the quote server lists. */
  assets: string[];
  sellsRegisteredAsset: boolean;
  error: string | null;
  checkedAt: string;
}

export interface Sep38ReadinessResponse {
  anchors: Sep38Readiness[];
  generatedAt: string;
}

export interface AnchorPriceHistory {
  anchorId: string;
  corridor: string;
  /** Oldest first, at most 500 points. */
  points: AnchorPricePoint[];
}

/** The market reference rate our verdicts compare anchors with, for one corridor. */
export interface CorridorReference {
  corridor: string;
  /** SEP-38 identifier of the corridor's sold asset. */
  sellAsset: string;
  /** ISO 4217 code of the payout currency. */
  fiat: string;
  /** Fiat units per 1 unit of the sold asset. */
  price: number;
  /** `fx`: a fiat reference rate. `sdex+fx`: a Stellar order-book mid converted with it. */
  source: 'fx' | 'sdex+fx';
  /** How the price was derived, in words. */
  detail: string;
  /** When the reference was read (ISO 8601). */
  fetchedAt: string;
  /** Start of the UTC minute the reference was looked up in (ISO 8601). */
  asOfMinute: string;
}

export interface CorridorVolumeSavings {
  corridorId: string;
  /** Cumulative volume routed through the corridor, in microUSDC. */
  volumeUsdc: number;
  /** Cumulative saved against the baseline rate, in microUSDC. */
  savingsUsdc: number;
  /** Settlements behind both totals. */
  settlementCount: number;
  /** Ledger timestamp of the last on-chain update; 0 when never written. */
  updatedAt: number;
}

/** One anchor's row in the nightly health ledger. */
export interface AnchorHealthLedgerEntry {
  consecutiveFailures: number;
  degraded: boolean;
  lastCheckedAt: string | null;
  lastStatus: string;
  lastError: string | null;
  /** true when the anchor is switched off and no longer probed; the fields above are its last real check. */
  switchedOff?: boolean;
}

/**
 * The nightly anchor health ledger for one date, as published by
 * `GET /api/v1/anchor-health/ledger`.
 */
export interface AnchorHealthLedgerArtifact {
  network: 'mainnet' | 'testnet';
  /** The `YYYY-MM-DD` this ledger describes. Same version means same ledger. */
  version: string;
  /** The date that was asked for, or null when the latest was asked for. */
  requestedDate: string | null;
  /** `committed` is the file the deployment was built with; `git-history` is a past revision of it. */
  source: 'committed' | 'git-history';
  /** Commit the ledger was read from; null for the committed file. */
  commit: string | null;
  ledger: {
    thresholdNights: number;
    updatedAt: string | null;
    anchors: Record<string, AnchorHealthLedgerEntry>;
  };
}

/** One row of the anchor census, as published by `GET /api/v1/anchors/census`. */
export interface AnchorCensusRow {
  domain: string;
  network: 'mainnet' | 'testnet';
  tier: 'routable' | 'health-only' | 'listed';
  seps: {
    sep6: boolean;
    sep24: boolean;
    sep31: boolean;
    sep38: boolean;
    sep10: boolean;
  };
  withdrawAssets: string[];
  depositAssets: string[];
  receiveAssets: string[];
  sources: string[];
  registeredAnchorId: string | null;
  checkedAt: string;
}

/** Every surveyed anchor, optionally filtered to one tier. */
export interface AnchorCensusResponse {
  generatedAt: string | null;
  network: 'mainnet' | 'testnet';
  counts: {
    routable: number;
    healthOnly: number;
    listed: number;
    excluded: number;
  };
  rows: AnchorCensusRow[];
}

/** Response from POST /api/v1/auth/token when exchanging an API key for a short-lived token. */
export interface CallerTokenResponse {
  token: string;
  tokenType: 'Bearer';
  expiresIn: number;
  expiresAt: string;
  scopes: string[];
  tier: string;
}

export interface UsageCaller {
  kind: string;
  keyPrefix: string | null;
  tier: string;
  scopes: string[];
}

export interface UsageQuota {
  limit: number;
  used: number;
  resetAt: string;
}

export interface UsageWindow {
  bucket: string;
  used: number;
  resetAt: string;
}

/** Response from GET /api/v1/usage matching AGS025. */
export interface UsageResponse {
  caller: UsageCaller;
  quota: UsageQuota | null;
  windows: UsageWindow[];
}

/** One entry in the public dispute adjudication log. */
export interface AdjudicationEntry {
  seq: number;
  disputeRef: string;
  anchorId: string;
  category: string;
  level: string;
  action: string;
  rationale: string;
  decidedAt: string;
  prevHash: string;
  entryHash: string;
}

/** Summary statistics across all public disputes. */
export interface AdjudicationSummary {
  filed: number;
  resolved: number;
  accepted: number;
  rejected: number;
  open: number;
  appealed: number;
}

/**
 * The v3 release-gate metric served at `GET /api/v1/refunds/summary`: counts of
 * the refund cases opened in the trailing window. Counts only, no accounts.
 */
export interface RefundGateMetrics {
  windowDays: number;
  /** ISO start of the window. */
  since: string;
  /** ISO instant the metric was computed at. */
  generatedAt: string;
  opened: number;
  owed: number;
  refunded: number;
  acknowledged: number;
  /** Refunded, not yet acknowledged, still within the 72h grace period. */
  awaitingAck: number;
  /** Refunded, not acknowledged, past the grace period. The gate counts these. */
  unsignaled: number;
  /** Owed for longer than seven days. Reported, not part of the gate. */
  overdueOwed: number;
  /** True when `unsignaled` is 0. */
  gatePassing: boolean;
}

/** Response shape for `GET /api/v1/disputes/log`. */
export interface AdjudicationLogResponse {
  entries: AdjudicationEntry[];
  head: { seq: number; entryHash: string } | null;
  verification:
    { ok: true; length: number; head: string } | { ok: false; brokenAtSeq: number; reason: string };
  summary: AdjudicationSummary;
  hashFormat: string;
}

export interface AllowanceVerdict {
  anchorId: string;
  passes: boolean;
  reasons: {
    code:
      | 'ANCHOR_UNKNOWN'
      | 'ANCHOR_UNHEALTHY'
      | 'RECORD_STALE'
      | 'PRICE_REJECTED'
      | 'PRICE_OFF_MARKET'
      | 'PRICE_UNKNOWN';
    detail: string;
  }[];
  checks: { clean: boolean; fresh: boolean; fairlyPriced: boolean };
  record: {
    anchorId: string;
    status: 'ok' | 'degraded' | 'down' | 'unknown';
    checkedAt: string | null;
    priceDeviationBps: number | null;
    priceCorridor: string | null;
  } | null;
  thresholds: { maxStalenessSeconds: number; maxDeviationBps: number };
  evaluatedAt: string;
  source: 'offchain';
}

export interface CorridorAllowance {
  corridor: string;
  evaluatedAt: string;
  thresholds: { maxStalenessSeconds: number; maxDeviationBps: number };
  passing: AllowanceVerdict[];
  failing: AllowanceVerdict[];
}

/**
 * Every endpoint this SDK calls, as `METHOD path`.
 *
 * The drift test asserts each of these exists in the committed OpenAPI spec, so
 * a route rename fails CI here rather than at a consumer's runtime.
 */
export const OPERATIONS = {
  getPassingAnchors: 'GET /api/v1/anchors/passing',
  getRates: 'GET /api/rates/{corridor}',
  submitOfframpIntent: 'POST /api/v1/intent/offramp',
  submitOnrampIntent: 'POST /api/v1/intent/onramp',
  getOnrampQuote: 'GET /api/v1/onramp/quote',
  getAnchorHealth: 'GET /api/v1/anchors/{id}/health',
  getAnchorBadge: 'GET /api/v1/anchors/{id}/badge.svg',
  getAnchorHealthLedger: 'GET /api/v1/anchor-health/ledger',
  getAnchorPriceHistory: 'GET /api/v1/anchors/{id}/price-history',
  getAnchorQuoteGap: 'GET /api/v1/anchors/{id}/quote-gap',
  getSep38Readiness: 'GET /api/v1/sep38/readiness',
  getAnchorCensus: 'GET /api/v1/anchors/census',
  getCorridorReference: 'GET /api/v1/corridors/{corridor}/reference',
  getCorridorVolumeSavings: 'GET /api/v1/corridors/{corridor}/volume-savings',
  getHealth: 'GET /api/v1/health',
  getVolumeSavings: 'GET /api/v1/corridors/{corridor}/volume-savings',
  exchangeToken: 'POST /api/v1/auth/token',
  getUsage: 'GET /api/v1/usage',
  getSlippageBreaches: 'GET /api/v1/slippage-breaches',
  getSlippageBreach: 'GET /api/v1/slippage-breaches/{intentHash}',
  getSlippageCompliance: 'GET /api/v1/slippage-compliance',
  getDisputeLog: 'GET /api/v1/disputes/log',
  getRefundsSummary: 'GET /api/v1/refunds/summary',
} as const;

export type OperationName = keyof typeof OPERATIONS;
