/**
 * Per-anchor health probe (uptime / latency) — reputation bootstrap (#B046).
 *
 * A lightweight probe that records `stellar.toml` reachability and latency per
 * anchor, producing the raw samples that bootstrap reputation signals before we
 * have enough real off-ramp outcomes to score on.
 *
 * It reuses the same anchor-fetch helper the survey and the runtime use
 * (`resolveToml` from `lib/stellar/sep1`), so reachability matches what callers
 * actually experience. Both the fetcher and the clock are injectable so the
 * probe is deterministic under test and never hits the network there.
 */

import { readCertificate, type CertificateInfo } from '@/lib/reputation/tls';
import { TLS_EXPIRY_WARN_DAYS } from '@/lib/reputation/thresholds';
import { PROBE_SCHEMA_VERSION } from '@/types/reputation';
import { getLogger } from '@/lib/logger';
import { resolveToml, validateTomlIntegrity, type TomlResult } from '@/lib/stellar/sep1';
import { assertSep38Capable, getSep38Price, getSep38Prices } from '@/lib/stellar/sep38';
import { getSep24Info, type Sep24InfoResponse } from '@/lib/stellar/sep24';
import { getSep6Info, Sep6AssetDisabledError } from '@/lib/stellar/sep6';
import { getSep31Info, sep31ReceiveAssets } from '@/lib/stellar/sep31';
import { getCorridorById } from '@/lib/stellar/anchors';
import { cachedReferenceMidPrice, referenceMidPrice } from '@/lib/fx/reference-mid';
import { fetchPriceAcrossContexts } from '@/lib/stellar/server-rates';
import { detectQuoteInversion, priceDeviationBps } from '@/lib/reputation/price-sanity';
import { verifyAssetOnChain } from '@/lib/stellar/horizon';
import {
  DEGRADE_AFTER_FAILURES,
  DOWN_AFTER_FAILURES,
  DRIFT_THRESHOLD_PERCENT,
  LATENCY_BUDGET_MS,
  PRICE_DEVIATION_LIMIT_BPS,
  healthStatusFor,
  isDegradingTransition,
  isDrifted,
  type AnchorHealthStatus,
} from './thresholds';
import { ANCHORS } from '@/constants/anchors';
import type {
  ProbeFailureType,
  ProbeKind,
  ProbeLedgerRow,
  QuoteHistoryRow,
} from '@/types/reputation';
import type { Anchor, Sep1TomlData, Sep31Info } from '@/types';
import type { ReputationStore } from './store';

const logger = getLogger('reputation/probe');

/** A single reachability/latency observation for one anchor. */
export interface ProbeSample {
  /** Anchor home domain that was probed. */
  domain: string;
  /** True if the anchor's stellar.toml resolved successfully. */
  reachable: boolean;
  /** Round-trip time of the probe in milliseconds. */
  latencyMs: number;
  /** Epoch milliseconds when the sample was taken. */
  at: number;
  /** Classified failure reason; null when reachable. */
  failureType?: ProbeFailureType | null;
  /** Failure reason when `reachable` is false. */
  error?: string;
  /** Corridor ID this sample measured; present on quote-latency samples, absent on uptime samples. */
  corridor?: string;
  /** Numeric measurement; see `ProbeLedgerRow.value`. */
  value?: number | null;
}

/** Persistence sink for probe samples. */
export interface ProbeSampleStore {
  /** Append one sample. */
  record(sample: ProbeSample): void;
  /** All samples, optionally filtered to a single domain, oldest first. */
  samples(domain?: string): ProbeSample[];
}

/**
 * In-memory sample store — the default sink, and the one used in tests. A
 * durable backend (SQLite/Postgres, mirroring `ReputationStore`) can implement
 * the same interface later without touching the probe runner.
 */
export class InMemoryProbeStore implements ProbeSampleStore {
  private readonly rows: ProbeSample[] = [];

  record(sample: ProbeSample): void {
    this.rows.push({ ...sample });
  }

  samples(domain?: string): ProbeSample[] {
    const rows = domain ? this.rows.filter((r) => r.domain === domain) : this.rows;
    return rows.map((r) => ({ ...r })).sort((a, b) => a.at - b.at);
  }
}

/** The minimal slice of a TOML fetch result the probe depends on. */
export interface TomlProbeResult {
  ok: boolean;
  error?: string;
}

/** Injectable dependencies (defaulted to the real fetch helper + wall clock). */
export interface ProbeDeps {
  /** Anchor TOML fetcher. Defaults to `resolveToml` from lib/stellar/sep1. */
  fetchToml?: (domain: string) => Promise<TomlProbeResult>;
  /** Monotonic-ish millisecond clock. Defaults to `Date.now`. */
  now?: () => number;
}

function resolveDeps(deps?: ProbeDeps): Required<ProbeDeps> {
  return {
    fetchToml: deps?.fetchToml ?? ((domain) => resolveToml(domain)),
    now: deps?.now ?? Date.now,
  };
}

/**
 * Classify a probe failure into a bucket: dns, tls, http, timeout, or unknown.
 * DNS failures surface as ENOTFOUND / ENOTINFO / EAI_AGAIN; TLS as
 * UNABLE_TO_VERIFY / CERT / SSL; timeout as AbortError or ETIMEDOUT; everything
 * else is treated as an HTTP-level failure when the message contains an HTTP
 * status code, or falls back to "unknown".
 */
export function classifyFailure(error: string): ProbeFailureType {
  const lower = error.toLowerCase();

  // URLs are removed before any matching. An anchor's own stellar.toml can
  // embed a hostname like `uploads-ssl.webflow.com`, and when the toml fails to
  // parse that hostname travels inside the error message — where a bare
  // substring test for "ssl" read it as a TLS handshake failure. NGNC's TOML
  // parse error was filed as a certificate fault for 26 days of probes because
  // of exactly this, against a host whose certificate verifies cleanly.
  const text = lower.replace(/https?:\/\/\S+/g, ' ');

  // Checked before the transport classes: a document that arrived and failed to
  // parse is a statement about the document, not about the connection that
  // delivered it.
  if (
    text.includes('toml is invalid') ||
    text.includes('invalid toml') ||
    text.includes('parsing error') ||
    text.includes('parse error') ||
    text.includes('integrity')
  ) {
    return 'integrity';
  }
  if (text.includes('enotfound') || text.includes('enotinfo') || text.includes('eai_again')) {
    return 'dns';
  }
  if (
    text.includes('unable_to_verify') ||
    text.includes('cert') ||
    text.includes('ssl') ||
    text.includes('tls') ||
    text.includes('err_cert')
  ) {
    return 'tls';
  }
  if (text.includes('abort') || text.includes('etimedout') || text.includes('timeout')) {
    return 'timeout';
  }
  if (/http\s*\d{3}/.test(text) || text.includes('status')) {
    return 'http';
  }
  return 'unknown';
}

/**
 * Probe a single anchor: time its TOML fetch, record one sample, return it.
 * Network/transport failures are caught and recorded as unreachable rather than
 * thrown, so one dead anchor never aborts a fleet run.
 */
export async function probeAnchor(
  domain: string,
  store: ProbeSampleStore,
  deps?: ProbeDeps
): Promise<ProbeSample> {
  const { fetchToml, now } = resolveDeps(deps);
  const start = now();

  let reachable = false;
  let error: string | undefined;
  let failureType: ProbeFailureType | null = null;
  try {
    const result = await fetchToml(domain);
    reachable = result.ok;
    if (!result.ok) {
      error = result.error ?? 'unreachable';
      failureType = classifyFailure(error);
    }
  } catch (err) {
    reachable = false;
    error = err instanceof Error ? err.message : String(err);
    failureType = classifyFailure(error);
    logger.warn({ event: 'probe.error', domain, error, failureType }, 'probe caught an exception');
  }

  const end = now();
  const sample: ProbeSample = {
    domain,
    reachable,
    latencyMs: Math.max(0, end - start),
    at: end,
    failureType,
    ...(error !== undefined ? { error } : {}),
  };
  logger.info(
    {
      event: 'probe.sample',
      domain,
      reachable,
      latencyMs: sample.latencyMs,
      failureType,
      error,
    },
    'probe sample recorded'
  );
  store.record(sample);
  return sample;
}

/**
 * Probe every domain once, recording a sample for each. Returns the samples in
 * the same order as `domains`. Anchors are probed concurrently.
 */
export async function runProbe(
  domains: readonly string[],
  store: ProbeSampleStore,
  deps?: ProbeDeps
): Promise<ProbeSample[]> {
  logger.info({ event: 'probe.run.start', domainCount: domains.length }, 'starting probe run');
  const samples = await Promise.all(domains.map((domain) => probeAnchor(domain, store, deps)));
  const reachable = samples.filter((s) => s.reachable).length;
  logger.info(
    {
      event: 'probe.run.complete',
      total: samples.length,
      reachable,
      unreachable: samples.length - reachable,
    },
    'probe run complete'
  );
  return samples;
}

/**
 * Reachability score for an anchor in `[0, 1]`: the fraction of its samples
 * that were reachable. A down anchor (failed probes) drives this below a
 * healthy anchor's, which is the signal reputation bootstraps on. Returns
 * `null` when there are no samples yet (unknown, distinct from "down").
 */
export function reachabilityScore(domain: string, store: ProbeSampleStore): number | null {
  const rows = store.samples(domain);
  if (rows.length === 0) return null;
  const up = rows.filter((r) => r.reachable).length;
  return up / rows.length;
}

/**
 * Mean latency (ms) across an anchor's *reachable* samples, or `null` if it has
 * never been reachable. Unreachable samples are excluded so a timeout doesn't
 * masquerade as fast.
 */
export function averageLatencyMs(domain: string, store: ProbeSampleStore): number | null {
  const reachable = store.samples(domain).filter((r) => r.reachable);
  if (reachable.length === 0) return null;
  const total = reachable.reduce((sum, r) => sum + r.latencyMs, 0);
  return total / reachable.length;
}

/**
 * Probe every registered anchor from `constants/anchors.ts` once. Uses each
 * anchor's `serviceDomain` when available, falling back to `homeDomain`.
 * Returns the samples keyed by anchor id.
 */
export async function probeAllAnchors(
  store: ProbeSampleStore,
  deps?: ProbeDeps,
  anchors: readonly Anchor[] = ANCHORS
): Promise<Map<string, ProbeSample>> {
  const domains = anchors.map((a) => a.serviceDomain ?? a.homeDomain);
  logger.info({ event: 'probe.all.start', anchorCount: anchors.length }, 'probing anchors');
  const samples = await runProbe(domains, store, deps);
  const byAnchor = new Map<string, ProbeSample>();
  for (let i = 0; i < anchors.length; i++) {
    const anchor = anchors[i];
    const sample = samples[i];
    if (anchor && sample) {
      byAnchor.set(anchor.id, sample);
    }
  }
  return byAnchor;
}

// ─── Quote-drift probe (Issue #D006) ───────────────────────────────────────────
//
// Compares each anchor's quoted rate, for a fixed reference corridor/amount,
// against the cross-anchor median. An anchor whose rate deviates beyond a
// configurable threshold (default 3%, see `lib/reputation/thresholds.ts`) is
// flagged — a stale cache or a manipulated quote both show up as drift — but
// never auto-excluded; that decision is left to a human or a later policy.

/** One anchor's indicative rate for the reference corridor/amount. */
export interface AnchorQuote {
  anchorId: string;
  /** Indicative rate (buy amount per unit sold), from SEP-38 GET /price. */
  rate: number;
}

/** One anchor's quote compared against the cross-anchor median. */
export interface DriftSample {
  anchorId: string;
  corridor: string;
  rate: number;
  medianRate: number;
  /** Signed percentage deviation from the median; positive means above median. */
  deviationPercent: number;
  /** True when `|deviationPercent|` exceeds the configured drift threshold. */
  flagged: boolean;
  /** Epoch milliseconds when the comparison was made. */
  at: number;
}

/** Persistence sink for drift samples — mirrors `ProbeSampleStore`. */
export interface DriftSampleStore {
  /** Append one sample. */
  record(sample: DriftSample): void;
  /** All samples, optionally filtered to a single anchor, oldest first. */
  samples(anchorId?: string): DriftSample[];
}

/** In-memory drift sample store — the default sink, and the one used in tests. */
export class InMemoryDriftStore implements DriftSampleStore {
  private readonly rows: DriftSample[] = [];

  record(sample: DriftSample): void {
    this.rows.push({ ...sample });
  }

  samples(anchorId?: string): DriftSample[] {
    const rows = anchorId ? this.rows.filter((r) => r.anchorId === anchorId) : this.rows;
    return rows.map((r) => ({ ...r })).sort((a, b) => a.at - b.at);
  }
}

/** Median of a numeric array (average of the two middle values for even-length input). */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

/**
 * Compares each anchor's quoted rate against the cross-anchor median for the
 * same corridor and flags anchors that deviate beyond `thresholdPercent`.
 * Pure and network-free, so the acceptance-criteria fixture ("a quote 10%
 * off-median is flagged") can be verified without a probe cycle.
 */
export function detectQuoteDrift(
  quotes: readonly AnchorQuote[],
  corridorId: string,
  thresholdPercent: number = DRIFT_THRESHOLD_PERCENT,
  now: () => number = Date.now
): DriftSample[] {
  const medianRate = median(quotes.map((q) => q.rate));
  const at = now();
  return quotes.map((q) => {
    const deviationPercent = medianRate !== 0 ? ((q.rate - medianRate) / medianRate) * 100 : 0;
    return {
      anchorId: q.anchorId,
      corridor: corridorId,
      rate: q.rate,
      medianRate,
      deviationPercent,
      flagged: isDrifted(deviationPercent, thresholdPercent),
      at,
    };
  });
}

/** The minimal outcome of a reference-rate fetch the drift probe depends on. */
export interface RateProbeResult {
  ok: boolean;
  rate?: number;
  error?: string;
}

/** Injectable dependencies for the quote-drift probe. */
export interface QuoteDriftDeps {
  /** Fetches an anchor's indicative rate for the reference corridor/amount. Defaults to a real GET /price call. */
  fetchRate?: (anchor: Anchor, corridorId: string, amount: string) => Promise<RateProbeResult>;
  /** Monotonic-ish millisecond clock. Defaults to `Date.now`. */
  now?: () => number;
}

async function defaultFetchRate(
  anchor: Anchor,
  corridorId: string,
  amount: string
): Promise<RateProbeResult> {
  const domain = anchor.serviceDomain ?? anchor.homeDomain;
  const tomlResult = await resolveToml(domain);
  if (!tomlResult.ok) {
    return { ok: false, error: tomlResult.error };
  }

  let quoteServer: string;
  try {
    quoteServer = assertSep38Capable(tomlResult.data);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const corridor = getCorridorById(corridorId);
  try {
    const price = await getSep38Price({
      quoteServer,
      sell_asset: `stellar:${anchor.assetCode}:${anchor.assetIssuer}`,
      buy_asset: `iso4217:${corridor.to}`,
      sell_amount: amount,
      context: 'sep31',
    });
    const rateValue = price.total_price ?? price.price;
    const rate = Number(rateValue);
    if (!Number.isFinite(rate) || rate <= 0) {
      return { ok: false, error: `invalid rate in SEP-38 /price response: "${rateValue}"` };
    }
    return { ok: true, rate };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function resolveDriftDeps(deps?: QuoteDriftDeps): Required<QuoteDriftDeps> {
  return {
    fetchRate: deps?.fetchRate ?? defaultFetchRate,
    now: deps?.now ?? Date.now,
  };
}

/**
 * Runs one quote-drift probe cycle: fetches every anchor's indicative rate for
 * a fixed reference corridor/amount, computes the cross-anchor median, and
 * flags anchors whose rate deviates beyond the configured threshold. Anchors
 * that fail to quote are skipped from the comparison (that's a reachability
 * concern for the uptime probe, not a drift signal) and are never recorded.
 */
export async function probeQuoteDrift(
  anchors: readonly Anchor[],
  corridorId: string,
  amount: string,
  store: DriftSampleStore,
  deps?: QuoteDriftDeps,
  thresholdPercent: number = DRIFT_THRESHOLD_PERCENT
): Promise<DriftSample[]> {
  const { fetchRate, now } = resolveDriftDeps(deps);
  logger.info(
    { event: 'probe.drift.start', anchorCount: anchors.length, corridor: corridorId, amount },
    'starting quote-drift probe run'
  );

  const results = await Promise.all(
    anchors.map(async (anchor) => ({ anchor, result: await fetchRate(anchor, corridorId, amount) }))
  );

  const quotes: AnchorQuote[] = [];
  let skipped = 0;
  for (const { anchor, result } of results) {
    if (result.ok && result.rate !== undefined) {
      quotes.push({ anchorId: anchor.id, rate: result.rate });
    } else {
      skipped++;
      logger.warn(
        {
          event: 'probe.drift.skip',
          anchorId: anchor.id,
          corridor: corridorId,
          error: result.error,
        },
        'anchor skipped from drift comparison (unreachable)'
      );
    }
  }

  const samples = detectQuoteDrift(quotes, corridorId, thresholdPercent, now);
  for (const sample of samples) {
    store.record(sample);
  }

  logger.info(
    {
      event: 'probe.drift.complete',
      corridor: corridorId,
      compared: samples.length,
      skipped,
      flagged: samples.filter((s) => s.flagged).length,
    },
    'quote-drift probe run complete'
  );

  return samples;
}

// ─── Quote-latency probe (Issue #D005) ─────────────────────────────────────────
//
// Times the SEP-38 quote round-trip per anchor per corridor, independent of the
// uptime probe above, so a "reachable but slow" anchor is distinguishable from
// one that's simply down. Uses the indicative GET /price endpoint (no SEP-10
// JWT required) since a probe cycle has no authenticated session to reuse.

/** The minimal outcome of a SEP-38 quote round-trip the probe depends on. */
export interface QuoteProbeResult {
  ok: boolean;
  error?: string;
}

/** Injectable dependencies for the quote-latency probe. */
export interface QuoteProbeDeps {
  /** Times a SEP-38 quote round-trip for an anchor+corridor. Defaults to a real GET /price call. */
  fetchQuote?: (anchor: Anchor, corridorId: string) => Promise<QuoteProbeResult>;
  /** Monotonic-ish millisecond clock. Defaults to `Date.now`. */
  now?: () => number;
}

async function defaultFetchQuote(anchor: Anchor, corridorId: string): Promise<QuoteProbeResult> {
  const domain = anchor.serviceDomain ?? anchor.homeDomain;
  const tomlResult = await resolveToml(domain);
  if (!tomlResult.ok) {
    return { ok: false, error: tomlResult.error };
  }

  let quoteServer: string;
  try {
    quoteServer = assertSep38Capable(tomlResult.data);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const corridor = getCorridorById(corridorId);
  try {
    await getSep38Price({
      quoteServer,
      sell_asset: `stellar:${anchor.assetCode}:${anchor.assetIssuer}`,
      buy_asset: `iso4217:${corridor.to}`,
      sell_amount: '100',
      context: 'sep31',
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function resolveQuoteDeps(deps?: QuoteProbeDeps): Required<QuoteProbeDeps> {
  return {
    fetchQuote: deps?.fetchQuote ?? defaultFetchQuote,
    now: deps?.now ?? Date.now,
  };
}

/**
 * Probe one anchor+corridor's SEP-38 quote round-trip, timing the full request
 * and recording one sample. Network/transport/capability failures are caught
 * and recorded as unreachable rather than thrown, matching `probeAnchor`.
 */
export async function probeQuoteLatency(
  anchor: Anchor,
  corridorId: string,
  store: ProbeSampleStore,
  deps?: QuoteProbeDeps
): Promise<ProbeSample> {
  const { fetchQuote, now } = resolveQuoteDeps(deps);
  const domain = anchor.serviceDomain ?? anchor.homeDomain;
  const start = now();

  let reachable = false;
  let error: string | undefined;
  let failureType: ProbeFailureType | null = null;
  try {
    const result = await fetchQuote(anchor, corridorId);
    reachable = result.ok;
    if (!result.ok) {
      error = result.error ?? 'quote unavailable';
      failureType = classifyFailure(error);
    }
  } catch (err) {
    reachable = false;
    error = err instanceof Error ? err.message : String(err);
    failureType = classifyFailure(error);
    logger.warn(
      { event: 'probe.quote.error', domain, corridor: corridorId, error, failureType },
      'quote probe caught an exception'
    );
  }

  const end = now();
  const sample: ProbeSample = {
    domain,
    corridor: corridorId,
    reachable,
    latencyMs: Math.max(0, end - start),
    at: end,
    failureType,
    ...(error !== undefined ? { error } : {}),
  };
  logger.info(
    {
      event: 'probe.quote.sample',
      domain,
      corridor: corridorId,
      reachable,
      latencyMs: sample.latencyMs,
      failureType,
      error,
    },
    'quote-latency sample recorded'
  );
  store.record(sample);
  return sample;
}

/**
 * Runs the quote-latency probe for every anchor across all of its configured
 * corridors, concurrently. Defaults to the registered fleet in
 * `constants/anchors.ts`; a different anchor list may be injected for tests.
 */
export async function probeAllAnchorQuotes(
  store: ProbeSampleStore,
  deps?: QuoteProbeDeps,
  anchors: readonly Anchor[] = ANCHORS
): Promise<ProbeSample[]> {
  const jobs = anchors.flatMap((anchor) =>
    anchor.corridors.map((corridorId) => ({ anchor, corridorId }))
  );
  logger.info(
    { event: 'probe.quote.all.start', jobCount: jobs.length },
    'starting quote-latency probe run'
  );
  const samples = await Promise.all(
    jobs.map(({ anchor, corridorId }) => probeQuoteLatency(anchor, corridorId, store, deps))
  );
  const reachable = samples.filter((s) => s.reachable).length;
  logger.info(
    {
      event: 'probe.quote.all.complete',
      total: samples.length,
      reachable,
      unreachable: samples.length - reachable,
    },
    'quote-latency probe run complete'
  );
  return samples;
}

/**
 * p50/p95 latency for an anchor+corridor over a rolling window of its most
 * recent *reachable* quote samples (default window: last 20). Distinct from
 * `averageLatencyMs`, which mixes all corridors together — this isolates one
 * corridor so a single degraded pair doesn't get averaged away. Returns `null`
 * when there are no reachable samples for the pair.
 */
export function quoteLatencyPercentiles(
  domain: string,
  corridorId: string,
  store: ProbeSampleStore,
  windowSize = 20
): { p50Ms: number; p95Ms: number; sampleCount: number } | null {
  const reachable = store.samples(domain).filter((r) => r.corridor === corridorId && r.reachable);
  const windowed = reachable.slice(Math.max(0, reachable.length - windowSize));
  if (windowed.length === 0) return null;

  const sorted = windowed.map((r) => r.latencyMs).sort((a, b) => a - b);
  const rank = (p: number): number => {
    const idx = Math.ceil((p / 100) * sorted.length) - 1;
    return sorted[Math.min(Math.max(idx, 0), sorted.length - 1)]!;
  };
  return { p50Ms: rank(50), p95Ms: rank(95), sampleCount: windowed.length };
}

// ─── Issuer-mismatch probe (Issue #D004, #1243) ────────────────────────────────
//
// Compares an anchor's stellar.toml advertised issuer for its registered asset
// against the issuer verified on-chain via Horizon. The advertised issuer in
// stellar.toml [[CURRENCIES]] is checked to confirm that the issuer actually
// issues that asset on Horizon. If the asset does not exist on-chain or is issued
// under a different issuer than publicly advertised, a 'mismatch' failure type
// is produced — a trust-critical signal distinct from routine unreachability.

/** Outcome of one issuer-mismatch check. */
export interface IssuerCheckResult {
  /** True when the toml was resolved and on-chain verification was completed (whether or not they match). */
  ok: boolean;
  /** Issuer address from the anchor's stellar.toml CURRENCIES entry for its asset code; null if absent. */
  advertisedIssuer: string | null;
  /** Issuer address verified on-chain via Horizon for the same asset code; null if absent/unverified. */
  actualIssuer: string | null;
  /** Set when `ok` is false — the reason the check could not complete (e.g. TOML unreachability or Horizon network failure). */
  error?: string;
}

/** Injectable dependencies for the issuer-mismatch probe. */
export interface IssuerMismatchDeps {
  /** Resolves an anchor's advertised vs. actual issuer. Defaults to defaultCheckIssuer. */
  checkIssuer?: (anchor: Anchor) => Promise<IssuerCheckResult>;
  /** Resolves an anchor's stellar.toml. Defaults to resolveToml from lib/stellar/sep1. */
  fetchToml?: (domain: string) => Promise<TomlResult>;
  /** Verifies whether an asset exists on-chain for a given code and issuer. Defaults to verifyAssetOnChain from lib/stellar/horizon. */
  verifyOnChainAsset?: (assetCode: string, issuer: string) => Promise<boolean>;
  /** Monotonic-ish millisecond clock. Defaults to `Date.now`. */
  now?: () => number;
}

export async function defaultCheckIssuer(
  anchor: Anchor,
  fetchToml: (domain: string) => Promise<TomlResult> = resolveToml,
  verifyOnChain: (assetCode: string, issuer: string) => Promise<boolean> = verifyAssetOnChain
): Promise<IssuerCheckResult> {
  const domain = anchor.serviceDomain ?? anchor.homeDomain;
  const tomlResult = await fetchToml(domain);
  if (!tomlResult.ok) {
    return { ok: false, advertisedIssuer: null, actualIssuer: null, error: tomlResult.error };
  }

  const advertisedIssuer =
    tomlResult.data.CURRENCIES.find((c) => c.code === anchor.assetCode)?.issuer ?? null;

  if (!advertisedIssuer) {
    return {
      ok: true,
      advertisedIssuer: null,
      actualIssuer: null,
    };
  }

  try {
    const exists = await verifyOnChain(anchor.assetCode, advertisedIssuer);
    if (!exists) {
      return {
        ok: true,
        advertisedIssuer,
        actualIssuer: null,
      };
    }
    return {
      ok: true,
      advertisedIssuer,
      actualIssuer: advertisedIssuer,
    };
  } catch (err) {
    return {
      ok: false,
      advertisedIssuer,
      actualIssuer: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function resolveIssuerMismatchDeps(deps?: IssuerMismatchDeps): {
  checkIssuer: (anchor: Anchor) => Promise<IssuerCheckResult>;
  now: () => number;
} {
  const fetchToml = deps?.fetchToml ?? resolveToml;
  const verifyOnChain = deps?.verifyOnChainAsset ?? verifyAssetOnChain;
  return {
    checkIssuer:
      deps?.checkIssuer ?? ((anchor) => defaultCheckIssuer(anchor, fetchToml, verifyOnChain)),
    now: deps?.now ?? Date.now,
  };
}

/**
 * Probe one anchor's issuer-mismatch check, recording exactly one sample.
 * `reachable: true` means the check completed and the advertised and actual
 * issuers matched; `reachable: false` covers both a genuine mismatch (a
 * `mismatch` failure type, distinguishable from network failures) and a
 * probe that could not complete (classified like the other probes).
 */
export async function probeIssuerMismatch(
  anchor: Anchor,
  store: ProbeSampleStore,
  deps?: IssuerMismatchDeps
): Promise<ProbeSample> {
  const { checkIssuer, now } = resolveIssuerMismatchDeps(deps);
  const domain = anchor.serviceDomain ?? anchor.homeDomain;
  const start = now();

  let result: IssuerCheckResult;
  try {
    result = await checkIssuer(anchor);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    logger.warn({ event: 'probe.issuer.error', domain, error }, 'issuer probe caught an exception');
    result = { ok: false, advertisedIssuer: null, actualIssuer: null, error };
  }

  let reachable: boolean;
  let error: string | undefined;
  let failureType: ProbeFailureType | null = null;
  if (!result.ok) {
    reachable = false;
    error = result.error ?? 'issuer check unavailable';
    failureType = classifyFailure(error);
  } else if (result.advertisedIssuer !== null && result.advertisedIssuer === result.actualIssuer) {
    reachable = true;
  } else {
    reachable = false;
    failureType = 'mismatch';
    error = `issuer mismatch for ${anchor.assetCode}: advertised=${result.advertisedIssuer ?? 'none'} actual=${result.actualIssuer ?? 'none'}`;
  }

  const end = now();
  const sample: ProbeSample = {
    domain,
    reachable,
    latencyMs: Math.max(0, end - start),
    at: end,
    failureType,
    ...(error !== undefined ? { error } : {}),
  };
  logger.info(
    { event: 'probe.issuer.sample', domain, reachable, failureType, error },
    'issuer-mismatch sample recorded'
  );
  store.record(sample);
  return sample;
}

/**
 * Runs the issuer-mismatch probe for every registered anchor, concurrently.
 * Defaults to the registered fleet in `constants/anchors.ts`; a different
 * anchor list may be injected for tests.
 */
export async function probeAllAnchorIssuers(
  store: ProbeSampleStore,
  deps?: IssuerMismatchDeps,
  anchors: readonly Anchor[] = ANCHORS
): Promise<ProbeSample[]> {
  logger.info(
    { event: 'probe.issuer.all.start', anchorCount: anchors.length },
    'starting issuer-mismatch probe run'
  );
  const samples = await Promise.all(
    anchors.map((anchor) => probeIssuerMismatch(anchor, store, deps))
  );
  const mismatched = samples.filter((s) => s.failureType === 'mismatch').length;
  logger.info(
    { event: 'probe.issuer.all.complete', total: samples.length, mismatched },
    'issuer-mismatch probe run complete'
  );
  return samples;
}

// ─── Toml-integrity probe (Issue #D003) ────────────────────────────────────────
//
// Validates each anchor's stellar.toml against the SEP-1 required-field
// expectations (see `validateTomlIntegrity` in `lib/stellar/sep1`), flagging
// a missing SIGNING_KEY, a malformed TRANSFER_SERVER*/URL, or drift vs. the
// last known-good snapshot — none of which uptime alone would catch, since a
// broken toml doesn't take the domain offline.

/** Injectable dependencies for the toml-integrity probe. */
export interface TomlIntegrityDeps {
  /** Resolves an anchor's stellar.toml. Defaults to `resolveToml` from lib/stellar/sep1. */
  fetchToml?: (domain: string) => Promise<TomlResult>;
  /** Looks up the last known-good snapshot for a domain. Defaults to an in-memory, per-process map. */
  getLastKnownGood?: (domain: string) => Sep1TomlData | null;
  /** Records a validated-clean snapshot as the new last known-good. Defaults to the same in-memory map. */
  recordLastKnownGood?: (domain: string, toml: Sep1TomlData) => void;
  /** Monotonic-ish millisecond clock. Defaults to `Date.now`. */
  now?: () => number;
}

const lastKnownGoodToml = new Map<string, Sep1TomlData>();

function defaultGetLastKnownGood(domain: string): Sep1TomlData | null {
  return lastKnownGoodToml.get(domain) ?? null;
}

function defaultRecordLastKnownGood(domain: string, toml: Sep1TomlData): void {
  lastKnownGoodToml.set(domain, toml);
}

function resolveTomlIntegrityDeps(deps?: TomlIntegrityDeps): Required<TomlIntegrityDeps> {
  return {
    fetchToml: deps?.fetchToml ?? resolveToml,
    getLastKnownGood: deps?.getLastKnownGood ?? defaultGetLastKnownGood,
    recordLastKnownGood: deps?.recordLastKnownGood ?? defaultRecordLastKnownGood,
    now: deps?.now ?? Date.now,
  };
}

/**
 * Probe one anchor's toml-integrity check, recording exactly one sample.
 * `reachable: true` means the toml resolved and validated clean — the
 * snapshot is then recorded as the new last known-good. `reachable: false`
 * covers both a validation failure (an `integrity` failure type, distinguishable
 * from network failures) and a probe that could not complete (classified like
 * the other probes).
 */
export async function probeTomlIntegrity(
  domain: string,
  store: ProbeSampleStore,
  deps?: TomlIntegrityDeps
): Promise<ProbeSample> {
  const { fetchToml, getLastKnownGood, recordLastKnownGood, now } = resolveTomlIntegrityDeps(deps);
  const start = now();

  let reachable: boolean;
  let error: string | undefined;
  let failureType: ProbeFailureType | null = null;

  const result = await fetchToml(domain);
  if (!result.ok) {
    reachable = false;
    error = result.error;
    failureType = classifyFailure(error);
  } else {
    const previous = getLastKnownGood(domain);
    const validation = validateTomlIntegrity(result.data, previous);
    if (validation.valid) {
      reachable = true;
      recordLastKnownGood(domain, result.data);
    } else {
      reachable = false;
      failureType = 'integrity';
      error = validation.issues.map((issue) => `${issue.field}: ${issue.reason}`).join('; ');
    }
  }

  const end = now();
  const sample: ProbeSample = {
    domain,
    reachable,
    latencyMs: Math.max(0, end - start),
    at: end,
    failureType,
    ...(error !== undefined ? { error } : {}),
  };
  logger.info(
    { event: 'probe.integrity.sample', domain, reachable, failureType, error },
    'toml-integrity sample recorded'
  );
  store.record(sample);
  return sample;
}

/**
 * Runs the toml-integrity probe for every registered anchor, concurrently.
 * Defaults to the registered fleet in `constants/anchors.ts`; a different
 * anchor list may be injected for tests.
 */
export async function probeAllAnchorIntegrity(
  store: ProbeSampleStore,
  deps?: TomlIntegrityDeps,
  anchors: readonly Anchor[] = ANCHORS
): Promise<ProbeSample[]> {
  logger.info(
    { event: 'probe.integrity.all.start', anchorCount: anchors.length },
    'starting toml-integrity probe run'
  );
  const samples = await Promise.all(
    anchors.map((anchor) =>
      probeTomlIntegrity(anchor.serviceDomain ?? anchor.homeDomain, store, deps)
    )
  );
  const failed = samples.filter((s) => s.failureType === 'integrity').length;
  logger.info(
    { event: 'probe.integrity.all.complete', total: samples.length, failed },
    'toml-integrity probe run complete'
  );
  return samples;
}

// ─── SEP-31 probe (Issue ANC041) ────────────────────────────────────────────────
//
// Records SEP-31 receive-capability reachability in the health ledger like the
// other probe dimensions, but this signal never moves the health score — we do
// not route SEP-31 today, so an anchor's receive availability says nothing
// about whether it's healthy to use for the flows we do run. See
// `SIGNAL_BY_PROBE_KIND` in `lib/reputation/health.ts`, which maps this kind to
// `null`.

/** Injectable dependencies for the SEP-31 info probe. */
export interface Sep31ProbeDeps {
  /** Resolves an anchor's stellar.toml. Defaults to `resolveToml` from lib/stellar/sep1. */
  fetchToml?: (domain: string) => Promise<TomlResult>;
  /** Fetches an anchor's SEP-31 GET /info. Defaults to `getSep31Info` from lib/stellar/sep31. */
  fetchInfo?: (directPaymentServer: string) => Promise<Sep31Info>;
  /** Monotonic-ish millisecond clock. Defaults to `Date.now`. */
  now?: () => number;
}

function resolveSep31Deps(deps?: Sep31ProbeDeps): Required<Sep31ProbeDeps> {
  return {
    fetchToml: deps?.fetchToml ?? resolveToml,
    fetchInfo: deps?.fetchInfo ?? getSep31Info,
    now: deps?.now ?? Date.now,
  };
}

/**
 * Probe one anchor's SEP-31 receive capability, recording exactly one sample.
 * `reachable: true` means the toml advertised `DIRECT_PAYMENT_SERVER` and the
 * SEP-31 `/info` response parsed; `reachable: false` covers both a missing
 * `DIRECT_PAYMENT_SERVER` and a probe that could not complete, classified like
 * the other probes.
 */
export async function probeSep31Info(
  domain: string,
  store: ProbeSampleStore,
  deps?: Sep31ProbeDeps
): Promise<ProbeSample> {
  const { fetchToml, fetchInfo, now } = resolveSep31Deps(deps);
  const start = now();

  let reachable = false;
  let error: string | undefined;
  let failureType: ProbeFailureType | null = null;
  let receiveAssets: string[] = [];

  try {
    const tomlResult = await fetchToml(domain);
    if (!tomlResult.ok) {
      error = tomlResult.error;
    } else if (!tomlResult.data.DIRECT_PAYMENT_SERVER) {
      error = `${domain} does not advertise DIRECT_PAYMENT_SERVER`;
    } else {
      const info = await fetchInfo(tomlResult.data.DIRECT_PAYMENT_SERVER);
      reachable = true;
      receiveAssets = sep31ReceiveAssets(info);
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    logger.warn({ event: 'probe.sep31.error', domain, error }, 'SEP-31 probe caught an exception');
  }

  if (!reachable && error !== undefined) {
    failureType = classifyFailure(error);
  }

  const end = now();
  const sample: ProbeSample = {
    domain,
    reachable,
    latencyMs: Math.max(0, end - start),
    at: end,
    failureType,
    ...(error !== undefined ? { error } : {}),
  };
  logger.info(
    { event: 'probe.sep31.sample', domain, reachable, failureType, error, receiveAssets },
    'SEP-31 sample recorded'
  );
  store.record(sample);
  return sample;
}

/**
 * Runs the SEP-31 info probe for every registered anchor that advertises
 * `sep31` in its `seps`, concurrently. Anchors without `sep31` are skipped
 * entirely — no sample is produced for them, matching this probe's
 * record-only-what's-claimed scope. Defaults to the registered fleet in
 * `constants/anchors.ts`; a different anchor list may be injected for tests.
 */
export async function probeAllAnchorSep31(
  store: ProbeSampleStore,
  deps?: Sep31ProbeDeps,
  anchors: readonly Anchor[] = ANCHORS
): Promise<ProbeSample[]> {
  const sep31Anchors = anchors.filter((anchor) => anchor.seps?.includes('sep31'));
  logger.info(
    { event: 'probe.sep31.all.start', anchorCount: sep31Anchors.length },
    'starting SEP-31 probe run'
  );
  const samples = await Promise.all(
    sep31Anchors.map((anchor) =>
      probeSep31Info(anchor.serviceDomain ?? anchor.homeDomain, store, deps)
    )
  );
  const reachable = samples.filter((s) => s.reachable).length;
  logger.info(
    {
      event: 'probe.sep31.all.complete',
      total: samples.length,
      reachable,
      unreachable: samples.length - reachable,
    },
    'SEP-31 probe run complete'
  );
  return samples;
}

// ─── Deposit-availability probe (ONR029) ───────────────────────────────────────
//
// Every probe above measures the withdraw side. An anchor can switch deposits
// off while withdrawals keep working, so deposit availability is its own
// signal: one sample per SEP-24 `/info` deposit asset, tagged `deposit:<CODE>`
// in `corridor` so it is queryable without a schema change and can never be
// read as an uptime sample (those carry no corridor). It is not blended into
// the withdraw score.

/** Injectable dependencies for the deposit-availability probe. */
export interface DepositProbeDeps {
  /** Resolves an anchor's stellar.toml. Defaults to `resolveToml` from lib/stellar/sep1. */
  fetchToml?: (domain: string) => Promise<TomlResult>;
  /** Fetches an anchor's SEP-24 GET /info. Defaults to `getSep24Info` from lib/stellar/sep24. */
  fetchInfo?: (transferServer: string) => Promise<Sep24InfoResponse>;
  /** Monotonic-ish millisecond clock. Defaults to `Date.now`. */
  now?: () => number;
}

function resolveDepositDeps(deps?: DepositProbeDeps): Required<DepositProbeDeps> {
  return {
    fetchToml: deps?.fetchToml ?? resolveToml,
    fetchInfo: deps?.fetchInfo ?? getSep24Info,
    now: deps?.now ?? Date.now,
  };
}

/** Asset code of a SEP-24 `/info` key: a bare code, or `stellar:CODE:ISSUER`. */
function depositAssetCode(key: string): string {
  if (!key.startsWith('stellar:')) return key;
  const code = key.split(':')[1] ?? key;
  return code === 'native' ? 'XLM' : code;
}

/**
 * Probe one anchor's SEP-24 deposit availability, recording one sample per
 * deposit asset in `/info`. `reachable` is `info.enabled === true`; a disabled
 * asset is recorded unreachable with `failureType: 'unknown'` and
 * `error: 'deposit disabled for <CODE>'`.
 *
 * An anchor with no deposit entries is recorded as disabled for its registered
 * `assetCode`, until the multi-asset registry supplies a better list. A TOML
 * without `TRANSFER_SERVER_SEP0024`, or a probe that could not complete, records
 * one unreachable sample for the registered asset, classified like the other
 * probes. Network failures are caught, never thrown.
 */
export async function probeDepositAvailability(
  anchor: Anchor,
  store: ProbeSampleStore,
  deps?: DepositProbeDeps
): Promise<ProbeSample[]> {
  const { fetchToml, fetchInfo, now } = resolveDepositDeps(deps);
  const domain = anchor.serviceDomain ?? anchor.homeDomain;
  const start = now();

  let assets: Array<{ code: string; enabled: boolean }> | null = null;
  let error: string | undefined;

  try {
    const tomlResult = await fetchToml(domain);
    if (!tomlResult.ok) {
      error = tomlResult.error;
    } else if (!tomlResult.data.TRANSFER_SERVER_SEP0024) {
      error = `${domain} does not advertise TRANSFER_SERVER_SEP0024`;
    } else {
      const info = await fetchInfo(tomlResult.data.TRANSFER_SERVER_SEP0024);
      assets = Object.entries(info.deposit ?? {}).map(([key, asset]) => ({
        code: depositAssetCode(key),
        enabled: asset?.enabled === true,
      }));
      if (assets.length === 0) assets = [{ code: anchor.assetCode, enabled: false }];
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    logger.warn(
      { event: 'probe.deposit.error', domain, error },
      'deposit-availability probe caught an exception'
    );
  }

  const end = now();
  const base = { domain, latencyMs: Math.max(0, end - start), at: end };
  const samples: ProbeSample[] =
    assets === null
      ? [
          {
            ...base,
            reachable: false,
            failureType: classifyFailure(error ?? ''),
            error: error ?? 'deposit probe failed',
            corridor: `deposit:${anchor.assetCode}`,
          },
        ]
      : assets.map(({ code, enabled }) =>
          enabled
            ? { ...base, reachable: true, failureType: null, corridor: `deposit:${code}` }
            : {
                ...base,
                reachable: false,
                failureType: 'unknown',
                error: `deposit disabled for ${code}`,
                corridor: `deposit:${code}`,
              }
        );

  for (const sample of samples) store.record(sample);
  logger.info(
    {
      event: 'probe.deposit.sample',
      domain,
      assets: samples.length,
      reachable: samples.filter((s) => s.reachable).length,
    },
    'deposit-availability samples recorded'
  );
  return samples;
}

/**
 * Runs the deposit-availability probe for every registered anchor,
 * concurrently. A failure in one anchor is logged and swallowed so it never
 * aborts the fleet run. Defaults to the registered fleet in
 * `constants/anchors.ts`; a different anchor list may be injected for tests.
 */
export async function probeAllAnchorDeposits(
  store: ProbeSampleStore,
  deps?: DepositProbeDeps,
  anchors: readonly Anchor[] = ANCHORS
): Promise<ProbeSample[]> {
  logger.info(
    { event: 'probe.deposit.all.start', anchorCount: anchors.length },
    'starting deposit-availability probe run'
  );
  const perAnchor = await Promise.all(
    anchors.map((anchor) =>
      probeDepositAvailability(anchor, store, deps).catch((err: unknown) => {
        logger.warn(
          {
            event: 'probe.deposit.anchor.error',
            anchorId: anchor.id,
            error: err instanceof Error ? err.message : String(err),
          },
          'deposit-availability probe failed for one anchor'
        );
        return [] as ProbeSample[];
      })
    )
  );
  const samples = perAnchor.flat();
  logger.info(
    {
      event: 'probe.deposit.all.complete',
      total: samples.length,
      reachable: samples.filter((s) => s.reachable).length,
    },
    'deposit-availability probe run complete'
  );
  return samples;
}

// ─── Cash-out availability ─────────────────────────────────────────────────────
//
// A resolving stellar.toml does not mean an anchor takes cash-outs. This records
// what the anchor's own /info says about its registered asset. It feeds the
// diagnosis on the anchor page and no score.

/** Injectable dependencies for the cash-out probe. */
export interface WithdrawProbeDeps {
  fetchToml?: (domain: string) => Promise<TomlResult>;
  fetchSep24Info?: (transferServer: string) => Promise<Sep24InfoResponse>;
  /** Resolves when SEP-6 cash-out is open for the asset; throws otherwise. */
  fetchSep6Info?: (transferServer: string, assetCode: string) => Promise<unknown>;
  now?: () => number;
}

async function openSep6Withdraw(transferServer: string, assetCode: string): Promise<unknown> {
  try {
    return await getSep6Info(transferServer, assetCode);
  } catch (err) {
    if (!(err instanceof Sep6AssetDisabledError)) throw err;
    return getSep6Info(transferServer, assetCode, { exchange: true });
  }
}

/**
 * Records one `withdraw:<CODE>` sample saying whether the anchor takes cash-outs,
 * over SEP-24 or SEP-6. Records nothing when stellar.toml cannot be read: that is
 * the uptime probe's finding, not a second fault. Never throws.
 */
export async function probeWithdrawAvailability(
  anchor: Anchor,
  store: ProbeSampleStore,
  deps: WithdrawProbeDeps = {}
): Promise<ProbeSample[]> {
  const fetchToml = deps.fetchToml ?? resolveToml;
  const fetchSep24Info = deps.fetchSep24Info ?? getSep24Info;
  const fetchSep6Info = deps.fetchSep6Info ?? openSep6Withdraw;
  const now = deps.now ?? Date.now;
  const domain = anchor.serviceDomain ?? anchor.homeDomain;
  const code = anchor.assetCode;
  const start = now();

  const toml = await fetchToml(domain).catch(() => null);
  if (!toml?.ok) return [];
  const { TRANSFER_SERVER_SEP0024: sep24, TRANSFER_SERVER: sep6, rejectedServers } = toml.data;

  // One entry per listed server, null where cash-out is open. SEP-24 comes first,
  // so its answer is the one recorded when neither is.
  const problems: (string | null)[] = [];
  if (sep24) {
    try {
      const entry = (await fetchSep24Info(sep24)).withdraw[code];
      problems.push(
        entry?.enabled === true
          ? null
          : `${code} withdraw is ${entry ? 'disabled' : 'absent'} on SEP-24 /info`
      );
    } catch (err) {
      problems.push(errorMessage(err));
    }
  }
  if (sep6 && !problems.includes(null)) {
    try {
      await fetchSep6Info(sep6, code);
      problems.push(null);
    } catch (err) {
      problems.push(
        err instanceof Sep6AssetDisabledError
          ? `${code} withdraw is disabled on SEP-6 /info`
          : errorMessage(err)
      );
    }
  }
  if (problems.length === 0) {
    problems.push(
      rejectedServers?.length
        ? `${rejectedServers.join(' and ')} not accepted: the address is not on a registered domain`
        : 'missing TRANSFER_SERVER_SEP0024 and TRANSFER_SERVER'
    );
  }

  const error = problems.includes(null) ? null : problems[0]!;
  const sample: ProbeSample = {
    domain,
    corridor: `withdraw:${code}`,
    reachable: error === null,
    latencyMs: Math.max(0, now() - start),
    at: start,
    failureType: error === null ? null : classifyFailure(error),
    ...(error === null ? {} : { error }),
  };
  store.record(sample);
  return [sample];
}

/** Runs the cash-out probe for every anchor that serves a live corridor. */
export async function probeAllAnchorWithdrawals(
  store: ProbeSampleStore,
  deps?: WithdrawProbeDeps,
  anchors: readonly Anchor[] = ANCHORS
): Promise<ProbeSample[]> {
  const live = anchors.filter((a) => a.corridors.length > 0);
  const perAnchor = await Promise.all(live.map((a) => probeWithdrawAvailability(a, store, deps)));
  return perAnchor.flat();
}

// ─── Durable persistence adapter (Issue #D007) ─────────────────────────────────
//
// `ProbeSampleStore` (used by every probe function above) is the in-memory
// shape probes write to during a single run; it has no `kind`, since a probe
// runner only ever produces one kind of sample. This adapter fans each
// `record()` call out to a durable `ReputationStore`'s `recordProbeSample`,
// tagging every row with the `kind` it was constructed for, so a scheduled
// runner can point a probe function straight at the durable health ledger
// instead of accumulating in memory and being discarded when the process exits.

/** The minimal slice of `ReputationStore` this adapter depends on. */
export interface ProbeLedgerSink {
  recordProbeSample(row: ProbeLedgerRow): Promise<void>;
}

/**
 * Adapts a durable `ReputationStore` to the `ProbeSampleStore` interface any
 * probe function accepts, tagging every recorded sample with a fixed `kind`.
 * `record()` fires the write without awaiting it — probe functions call it
 * synchronously — so callers that need durability guarantees should `await`
 * on the returned promises via `recordAll`/`flush` semantics elsewhere, or
 * simply await the probe run and then `await drain()`.
 */
export class DurableProbeStore implements ProbeSampleStore {
  private readonly pending: Promise<void>[] = [];
  private persistedCount = 0;
  private failedCount = 0;

  constructor(
    private readonly sink: ProbeLedgerSink,
    private readonly kind: ProbeKind
  ) {}

  /** Samples this adapter has successfully written, as of the last `drain()`. */
  get persisted(): number {
    return this.persistedCount;
  }

  /**
   * Samples whose write rejected. Non-zero means the run produced samples that
   * never reached the ledger — a caller reporting success without checking this
   * is reporting a probe run that accumulated nothing (Issue #906).
   */
  get failed(): number {
    return this.failedCount;
  }

  record(sample: ProbeSample): void {
    const row: ProbeLedgerRow = {
      domain: sample.domain,
      kind: this.kind,
      corridor: sample.corridor ?? null,
      reachable: sample.reachable,
      latencyMs: sample.latencyMs,
      failureType: sample.failureType ?? null,
      error: sample.error ?? null,
      probedAt: new Date(sample.at).toISOString(),
      value: sample.value ?? null,
      schemaVersion: PROBE_SCHEMA_VERSION,
    };
    this.pending.push(
      this.sink.recordProbeSample(row).then(
        () => {
          this.persistedCount += 1;
        },
        (err: unknown) => {
          this.failedCount += 1;
          logger.error(
            { event: 'probe.persist.error', domain: row.domain, kind: row.kind, err },
            'failed to persist probe sample to the durable store'
          );
        }
      )
    );
  }

  /** In-memory samples are not tracked by this adapter — it exists purely to persist. */
  samples(): ProbeSample[] {
    return [];
  }

  /** Awaits every write triggered by `record()` so far. */
  async drain(): Promise<void> {
    await Promise.all(this.pending.splice(0, this.pending.length));
  }
}

// ─── Probe-failure alerting (Issue #D016) ──────────────────────────────────────
//
// The probes above each answer one question about an anchor; this turns their
// per-cycle verdicts into a single composite health status and alerts when that
// status degrades. The debounce is the same consecutive-failure rule the
// nightly auto-degrade ledger uses (see `lib/reputation/thresholds.ts`), so one
// flaky cycle never pages anyone and a latched status never re-alerts.

/** The probe dimensions that feed an anchor's composite health status. */
export const PROBE_DIMENSIONS = ['uptime', 'latency', 'drift'] as const;
export type ProbeDimension = (typeof PROBE_DIMENSIONS)[number];

/** One anchor's results from a single probe cycle. Every dimension is optional — a cycle that didn't run a probe can't fail it. */
export interface ProbeCycle {
  /** Uptime probe sample (`probeAnchor`). */
  uptime?: ProbeSample | undefined;
  /** Quote-latency samples for this anchor (`probeQuoteLatency`), one per corridor. */
  latency?: readonly ProbeSample[] | undefined;
  /** This anchor's row from the cycle's `detectQuoteDrift` comparison. */
  drift?: DriftSample | undefined;
}

/**
 * Which dimensions failed in one cycle: `uptime` when the stellar.toml probe
 * was unreachable, `latency` when any quote sample was unreachable or busted
 * the round-trip budget, `drift` when the anchor's quote was flagged
 * off-median. Returned in `PROBE_DIMENSIONS` order so alert payloads are
 * stable regardless of which probe reported first.
 */
export function failingDimensions(
  cycle: ProbeCycle,
  latencyBudgetMs: number = LATENCY_BUDGET_MS
): ProbeDimension[] {
  const failing = new Set<ProbeDimension>();
  if (cycle.uptime && !cycle.uptime.reachable) failing.add('uptime');
  for (const sample of cycle.latency ?? []) {
    if (!sample.reachable || sample.latencyMs > latencyBudgetMs) failing.add('latency');
  }
  if (cycle.drift?.flagged) failing.add('drift');
  return PROBE_DIMENSIONS.filter((d) => failing.has(d));
}

/** A composite health status crossing into a worse state. */
export interface HealthAlert {
  anchorId: string;
  /** Status before this cycle. */
  from: AnchorHealthStatus;
  /** Status after this cycle; always strictly worse than `from`. */
  to: AnchorHealthStatus;
  /** Every dimension that failed at some point during the streak that tripped the transition, in `PROBE_DIMENSIONS` order. */
  dimensions: ProbeDimension[];
  /** Length of the consecutive-failure streak when the transition fired. */
  consecutiveFailures: number;
  /** Epoch milliseconds when the alert was raised. */
  at: number;
}

/**
 * Injected sink for health-degradation alerts. Left as a seam so this module
 * stays free of a concrete alerting dependency, mirroring the publisher's
 * `AlertHook` (#D014) — wire it to Sentry, a pager, or the ledger writer.
 */
export type HealthAlertHook = (alert: HealthAlert) => void | Promise<void>;

/** Tuning for `AnchorHealthTracker`; every field defaults to `lib/reputation/thresholds.ts`. */
export interface HealthTrackerOptions {
  /** Consecutive failing cycles before `healthy` → `degraded`. */
  degradeAfter?: number;
  /** Consecutive failing cycles before escalating to `down`. */
  downAfter?: number;
  /** Quote round-trip budget (ms) for the latency dimension. */
  latencyBudgetMs?: number;
  /** Called once per degrading transition. */
  onAlert?: HealthAlertHook;
  /** Monotonic-ish millisecond clock. Defaults to `Date.now`. */
  now?: () => number;
}

/** An anchor's tracked health, shaped to match the nightly ledger's `AnchorHealth`. */
export interface AnchorHealthState {
  status: AnchorHealthStatus;
  /** Consecutive failing cycles; reset to 0 by any clean cycle. */
  consecutiveFailures: number;
  /** Dimensions that failed during the current streak; empty when healthy. */
  dimensions: ProbeDimension[];
}

/**
 * Debounced per-anchor health state machine over probe cycles.
 *
 * Feed it one cycle per anchor per run: a failing cycle extends the anchor's
 * streak, a clean one resets it. The streak length maps to a composite status
 * via `healthStatusFor`, and an alert fires only when that status crosses into
 * a strictly worse state — so N-1 consecutive failures stay silent, the Nth
 * raises exactly one alert naming the failing dimension(s), and further
 * failures at the same level raise none. Recovery clears the streak silently;
 * this path alerts on degradation only.
 */
export class AnchorHealthTracker {
  private readonly states = new Map<string, AnchorHealthState>();
  private readonly degradeAfter: number;
  private readonly downAfter: number;
  private readonly latencyBudgetMs: number;
  private readonly onAlert: HealthAlertHook | undefined;
  private readonly now: () => number;

  constructor(options: HealthTrackerOptions = {}) {
    this.degradeAfter = options.degradeAfter ?? DEGRADE_AFTER_FAILURES;
    this.downAfter = options.downAfter ?? DOWN_AFTER_FAILURES;
    this.latencyBudgetMs = options.latencyBudgetMs ?? LATENCY_BUDGET_MS;
    this.onAlert = options.onAlert;
    this.now = options.now ?? Date.now;
  }

  /** Feed one probe cycle for one anchor. Returns the alert raised, or `null`. */
  async observe(anchorId: string, cycle: ProbeCycle): Promise<HealthAlert | null> {
    return this.observeFailures(anchorId, failingDimensions(cycle, this.latencyBudgetMs));
  }

  /**
   * Lower-level entry point for callers that already know which dimensions
   * failed (e.g. a dimension this module doesn't model yet).
   */
  async observeFailures(
    anchorId: string,
    failing: readonly ProbeDimension[]
  ): Promise<HealthAlert | null> {
    const prev = this.statusOf(anchorId);

    if (failing.length === 0) {
      this.states.set(anchorId, { status: 'healthy', consecutiveFailures: 0, dimensions: [] });
      if (prev.status !== 'healthy') {
        logger.info(
          { event: 'probe.health.recovered', anchorId, from: prev.status },
          'anchor recovered to healthy'
        );
      }
      return null;
    }

    const streakDimensions = PROBE_DIMENSIONS.filter(
      (d) => prev.dimensions.includes(d) || failing.includes(d)
    );
    const consecutiveFailures = prev.consecutiveFailures + 1;
    const status = healthStatusFor(consecutiveFailures, this.degradeAfter, this.downAfter);
    this.states.set(anchorId, { status, consecutiveFailures, dimensions: streakDimensions });

    if (!isDegradingTransition(prev.status, status)) {
      logger.debug(
        {
          event: 'probe.health.failure',
          anchorId,
          status,
          consecutiveFailures,
          dimensions: failing,
        },
        'probe cycle failed but health status is unchanged'
      );
      return null;
    }

    const alert: HealthAlert = {
      anchorId,
      from: prev.status,
      to: status,
      dimensions: streakDimensions,
      consecutiveFailures,
      at: this.now(),
    };
    logger.warn(
      {
        event: 'probe.health.transition',
        anchorId,
        from: alert.from,
        to: alert.to,
        dimensions: alert.dimensions,
        consecutiveFailures,
      },
      `anchor health degraded to ${status} (${alert.dimensions.join(', ')})`
    );
    await this.onAlert?.(alert);
    return alert;
  }

  /** Current tracked health for an anchor; unseen anchors read as healthy with no streak. */
  statusOf(anchorId: string): AnchorHealthState {
    const state = this.states.get(anchorId);
    if (!state) return { status: 'healthy', consecutiveFailures: 0, dimensions: [] };
    return { ...state, dimensions: [...state.dimensions] };
  }

  /** Every tracked anchor's health, keyed by anchor id — the shape the auto-degrade ledger consumes. */
  snapshot(): Record<string, AnchorHealthState> {
    const out: Record<string, AnchorHealthState> = {};
    for (const anchorId of this.states.keys()) {
      out[anchorId] = this.statusOf(anchorId);
    }
    return out;
  }
}

// ─── SEP-38 indicative price history probe (Issue Q38013 / #1509) ─────────────
//
// Where an anchor runs a SEP-38 quote server, record its indicative /prices
// for the reference amount on every refresh cycle, so a price history exists
// even when no user transacts. Rows go through the narrow sink below, which
// the durable `ReputationStore` (Q38012) satisfies directly.

/** Where quote-history rows land. */
export type QuoteHistorySink = Pick<ReputationStore, 'recordQuote'>;

/** Injectable dependencies for the /prices probe. */
export interface Sep38PricesProbeDeps {
  /** Anchor TOML fetcher. Defaults to `resolveToml` from lib/stellar/sep1. */
  resolveToml?: typeof resolveToml;
  /** SEP-38 GET /prices. Defaults to the real `getSep38Prices`. */
  getPrices?: typeof getSep38Prices;
  /** Clock for `observedAt`. Defaults to `Date.now`. */
  now?: () => number;
  /**
   * Market reference for the sell asset in a corridor's payout currency, stored
   * with each sample. Defaults to `cachedReferenceMidPrice`. Called once per anchor and
   * corridor; a failure stores null and never skips the row.
   */
  referenceMid?: (
    asset: { code: string; issuer: string | null; peg?: string | null },
    fiatCode: string
  ) => Promise<{ price: number; source: 'fx' | 'sdex+fx' }>;
}

/** A positive finite number as the plain decimal string the quote_history schema accepts (no exponent). */
function toDecimalString(n: number): string {
  const text = String(n);
  if (!/e/i.test(text)) return text;
  return n.toFixed(12).replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * Probe every SEP-38-capable anchor's indicative /prices for `amount` of its
 * primary asset, and record one `QuoteHistoryRow` per returned buy asset that
 * matches the payout currency of one of the anchor's corridors. Anchors
 * without SEP-38 are skipped silently (not every anchor runs a quote server);
 * any other failure is logged as `probe.sep38prices.skip` and never aborts
 * the sweep. Every write is awaited before the function returns.
 */
export async function probeSep38Prices(
  anchors: readonly Anchor[],
  sink: QuoteHistorySink,
  deps?: Sep38PricesProbeDeps,
  amount = '100'
): Promise<QuoteHistoryRow[]> {
  const fetchToml = deps?.resolveToml ?? resolveToml;
  const getPrices = deps?.getPrices ?? getSep38Prices;
  const now = deps?.now ?? Date.now;
  const getReferenceMid = deps?.referenceMid ?? cachedReferenceMidPrice;

  const rows: QuoteHistoryRow[] = [];
  for (const anchor of anchors) {
    const domain = anchor.serviceDomain ?? anchor.homeDomain;
    const tomlResult = await fetchToml(domain);
    if (!tomlResult.ok) {
      logger.warn(
        { event: 'probe.sep38prices.skip', anchorId: anchor.id, error: tomlResult.error },
        'sep38 prices probe skipped an anchor: toml unavailable'
      );
      continue;
    }

    let quoteServer: string;
    try {
      quoteServer = assertSep38Capable(tomlResult.data);
    } catch {
      // Not every anchor runs a quote server; nothing to record, nothing to say.
      continue;
    }

    const sellAsset = `stellar:${anchor.assetCode}:${anchor.assetIssuer}`;
    let prices;
    try {
      prices = await getPrices(quoteServer, { sell_asset: sellAsset, sell_amount: amount });
    } catch (err) {
      logger.warn(
        {
          event: 'probe.sep38prices.skip',
          anchorId: anchor.id,
          error: err instanceof Error ? err.message : String(err),
        },
        'sep38 prices probe skipped an anchor: /prices failed'
      );
      continue;
    }

    const observedAt = new Date(now()).toISOString();
    for (const corridorId of anchor.corridors) {
      const corridor = getCorridorById(corridorId);
      const buyAsset = `iso4217:${corridor.to}`;
      const matching = prices.filter((p) => p.buy_asset === buyAsset);
      if (matching.length === 0) continue;

      // What the market rate was when this sample was taken, once per anchor and
      // corridor. Without it the sample cannot later be compared with market.
      let referenceMid: string | null = null;
      let referenceSource: 'fx' | 'sdex+fx' | null = null;
      try {
        const ref = await getReferenceMid(
          {
            code: anchor.assetCode,
            issuer: anchor.assetIssuer,
            peg:
              corridor.from === anchor.assetCode && corridor.fromPeg !== 'USD'
                ? corridor.fromPeg
                : null,
          },
          corridor.to
        );
        if (!Number.isFinite(ref.price) || ref.price <= 0) {
          throw new Error(`reference mid is not a positive number: ${ref.price}`);
        }
        referenceMid = toDecimalString(ref.price);
        referenceSource = ref.source;
      } catch (err) {
        logger.warn(
          {
            event: 'probe.sep38prices.reference_unavailable',
            anchorId: anchor.id,
            corridor: corridorId,
            error: err instanceof Error ? err.message : String(err),
          },
          'sep38 prices probe: no reference mid for this sample, storing null'
        );
      }

      for (const price of matching) {
        const row: QuoteHistoryRow = {
          anchorId: anchor.id,
          corridor: corridorId,
          sellAsset,
          buyAsset,
          sellAmount: amount,
          price: price.price,
          totalPrice: price.total_price,
          source: 'sep38-prices',
          observedAt,
          referenceMid,
          referenceSource,
        };
        try {
          await sink.recordQuote(row);
        } catch (err) {
          // A row the store rejects (or a write that fails) must not abort the sweep.
          logger.warn(
            {
              event: 'probe.sep38prices.skip',
              anchorId: anchor.id,
              error: err instanceof Error ? err.message : String(err),
            },
            'sep38 prices probe skipped a row: quote_history write failed'
          );
          continue;
        }
        rows.push(row);
      }
    }
  }
  return rows;
}

// ─── TLS-expiry probe (FO038) ────────────────────────────────────────────────

export interface TlsExpiryProbeDeps {
  readCertificate?: (host: string) => Promise<CertificateInfo>;
  now?: () => number;
}

/** One sample per domain: whole days of certificate validity left, in `value`. */
export async function probeTlsExpiry(
  domain: string,
  store: ProbeSampleStore,
  deps: TlsExpiryProbeDeps = {}
): Promise<ProbeSample> {
  const read = deps.readCertificate ?? ((host: string) => readCertificate(host));
  const now = deps.now ?? Date.now;
  const start = now();

  let problem: { error: string; failureType: ProbeFailureType } | null = null;
  let value: number | null = null;
  try {
    const cert = await read(domain);
    const days = cert.daysRemaining;
    value = days;
    let message: string | null = null;
    if (days < 0) {
      message = `certificate expired ${-days} days ago (valid to ${cert.validTo})`;
    } else if (days < TLS_EXPIRY_WARN_DAYS) {
      message = `certificate expires in ${days} days (valid to ${cert.validTo})`;
    } else if (!cert.authorized) {
      message = `certificate not trusted: ${cert.authorizationError}`;
    }
    if (message) problem = { error: message, failureType: 'tls' };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    problem = { error: message, failureType: classifyFailure(message) };
  }

  const sample: ProbeSample = {
    domain,
    reachable: problem === null,
    latencyMs: now() - start,
    at: start,
    value,
    failureType: problem?.failureType ?? null,
    ...(problem ? { error: problem.error } : {}),
  };
  store.record(sample);
  return sample;
}

export async function probeAllAnchorTls(
  store: ProbeSampleStore,
  deps?: TlsExpiryProbeDeps,
  anchors: readonly Anchor[] = ANCHORS
): Promise<ProbeSample[]> {
  const domains = [...new Set(anchors.map((a) => a.serviceDomain ?? a.homeDomain))];
  return Promise.all(domains.map((domain) => probeTlsExpiry(domain, store, deps)));
}

// ─── Price-vs-market probe (FO040) ───────────────────────────────────────────

export interface PriceDeviationProbeDeps {
  fetchToml?: (domain: string) => Promise<TomlResult>;
  fetchPrice?: typeof fetchPriceAcrossContexts;
  referenceMid?: typeof referenceMidPrice;
  now?: () => number;
}

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * One sample per corridor: the anchor's SEP-38 quote against the market mid, as
 * signed basis points in `value`. Records nothing for an anchor without a quote
 * server. Never throws.
 */
export async function probePriceDeviation(
  anchor: Anchor,
  store: ProbeSampleStore,
  deps: PriceDeviationProbeDeps = {}
): Promise<ProbeSample[]> {
  const fetchToml = deps.fetchToml ?? resolveToml;
  const fetchPrice = deps.fetchPrice ?? fetchPriceAcrossContexts;
  const referenceMid = deps.referenceMid ?? referenceMidPrice;
  const now = deps.now ?? Date.now;
  const domain = anchor.serviceDomain ?? anchor.homeDomain;

  let quoteServer: string;
  try {
    const toml = await fetchToml(domain);
    if (!toml.ok) return [];
    quoteServer = assertSep38Capable(toml.data);
  } catch {
    return [];
  }

  const samples: ProbeSample[] = [];
  for (const corridorId of anchor.corridors) {
    const corridor = getCorridorById(corridorId);
    if (!corridor) continue;

    const start = now();
    let latencyMs = 0;
    let value: number | null = null;
    let problem: { error: string; failureType: ProbeFailureType } | null = null;
    try {
      const price = await fetchPrice(
        quoteServer,
        `stellar:${anchor.assetCode}:${anchor.assetIssuer}`,
        `iso4217:${corridor.to}`,
        '100',
        anchor.name
      );
      latencyMs = now() - start;
      const effective = Number(price.buy_amount) / Number(price.sell_amount);

      if (!Number.isFinite(effective) || effective <= 0) {
        problem = {
          error: `unusable quote: buy_amount ${price.buy_amount} sell_amount ${price.sell_amount}`,
          failureType: 'integrity',
        };
      } else {
        const inversion = detectQuoteInversion({
          sellAmount: Number(price.sell_amount),
          buyAmount: Number(price.buy_amount),
          price: Number(price.price),
        });
        try {
          const mid = await referenceMid(
            { code: corridor.from, issuer: corridor.fromIssuer, peg: corridor.fromPeg },
            corridor.to
          );
          value = priceDeviationBps(effective, mid.price);
          if (Math.abs(value) > PRICE_DEVIATION_LIMIT_BPS) {
            problem = {
              error: `quote is ${value} bps from market: ${effective} ${corridor.to} per ${corridor.from} vs reference ${mid.price} (${mid.source})`,
              failureType: 'mismatch',
            };
          }
        } catch (err) {
          // Not a verdict about the anchor.
          problem = {
            error: `reference mid unavailable: ${errorMessage(err)}`,
            failureType: 'unknown',
          };
        }
        // Flagged even when the reference is down, replacing either error above.
        if (inversion.inverted) {
          problem = {
            error: `quote inverted: buy_amount ${price.buy_amount} equals sell_amount x price (${price.sell_amount} x ${price.price}); SEP-38 price is sell units per buy unit, so about ${inversion.expectedBuyAmount!.toFixed(2)} was expected`,
            failureType: 'mismatch',
          };
        }
      }
    } catch (err) {
      latencyMs = now() - start;
      const message = errorMessage(err);
      problem = { error: message, failureType: classifyFailure(message) };
    }

    const sample: ProbeSample = {
      domain,
      corridor: corridorId,
      reachable: problem === null,
      latencyMs,
      at: start,
      value,
      failureType: problem?.failureType ?? null,
      ...(problem ? { error: problem.error } : {}),
    };
    store.record(sample);
    samples.push(sample);
  }
  return samples;
}

export async function probeAllAnchorPrices(
  store: ProbeSampleStore,
  deps?: PriceDeviationProbeDeps,
  anchors: readonly Anchor[] = ANCHORS
): Promise<ProbeSample[]> {
  const results = await Promise.all(
    anchors.map((anchor) =>
      probePriceDeviation(anchor, store, deps).catch((err: unknown) => {
        logger.warn(
          { event: 'probe.price.skip', anchorId: anchor.id, error: errorMessage(err) },
          'price probe skipped an anchor'
        );
        return [] as ProbeSample[];
      })
    )
  );
  return results.flat();
}
