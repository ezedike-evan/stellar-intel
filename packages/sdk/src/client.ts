import {
  StellarIntelApiError,
  StellarIntelNetworkError,
  StellarIntelResponseError,
  isApiErrorBody,
} from './errors.js';
import type {
  AdjudicationLogResponse,
  RefundGateMetrics,
  AnchorCensusResponse,
  CorridorAllowance,
  AnchorHealth,
  AnchorHealthLedgerArtifact,
  AnchorPriceHistory,
  AnchorQuoteGap,
  CallerTokenResponse,
  CorridorReference,
  CorridorVolumeSavings,
  OfframpIntentRequest,
  OfframpIntentResponse,
  OnrampFundingType,
  OnrampIntentRequest,
  OnrampIntentResponse,
  OnrampQuote,
  RateComparison,
  Sep38ReadinessResponse,
  UsageResponse,
} from './types.js';

export const DEFAULT_BASE_URL = 'https://stellar-intel.vercel.app';

/**
 * The API version this SDK release is built against.
 *
 * Sent on every request. Pinning is the point: `SUPPORTED_API_VERSIONS` on the
 * server currently holds one entry, so an unpinned client silently follows
 * whatever ships. A pinned one gets a 400 it can act on instead of a response
 * shape it did not expect.
 */
export const API_VERSION = '1.3.0';

/**
 * Statuses worth retrying.
 *
 * By status code alone, deliberately — not by whether the body parsed as an
 * error envelope. A 502/503/504 from an intermediary carries no envelope and is
 * just as transient as a 429 that does.
 */
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

const MAX_BACKOFF_MS = 8_000;

export interface ClientOptions {
  baseUrl?: string;
  /** Retries after the first attempt. Default 3. */
  maxRetries?: number;
  /** Per-attempt timeout in ms. Default 10_000. */
  timeoutMs?: number;
  /** Injectable for tests and for runtimes with a non-global fetch. */
  fetch?: typeof globalThis.fetch;
  /** Injectable so tests do not actually wait out the backoff. */
  sleep?: (ms: number) => Promise<void>;
  /** Long-lived caller API key. Send as `Authorization: Bearer <apiKey>`. */
  apiKey?: string | undefined;
  /** Dynamic token provider called once per logical public method call. */
  getToken?: (() => string | Promise<string>) | undefined;
}

interface RequestOptions {
  method: 'GET' | 'POST';
  path: string;
  body?: unknown;
  /** Reused across this call's own retries so a retry cannot double-execute. */
  idempotencyKey?: string | undefined;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Backoff for the next attempt.
 *
 * `Retry-After` wins when present: the server knows when its window resets and
 * guessing shorter just burns another request against the same limit.
 */
function backoffMs(response: Response | null, attempt: number): number {
  const header = response?.headers.get('retry-after');
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  }
  return Math.min(2 ** attempt * 500, MAX_BACKOFF_MS);
}

function newIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  // Node 18 without webcrypto exposed globally, and any exotic runtime.
  return `sdk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Stellar Intel API client.
 *
 * Retries and idempotency keys are **on by default**, not opt-in (#806): a
 * caller who forgets to configure them gets the safe behaviour, and a caller
 * who wants the raw behaviour has to ask.
 */
export class StellarIntelClient {
  readonly baseUrl: string;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof globalThis.fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly apiKey: string | undefined;
  private readonly getToken: (() => string | Promise<string>) | undefined;

  constructor(options: ClientOptions = {}) {
    if (options.apiKey !== undefined && options.getToken !== undefined) {
      throw new TypeError('Pass apiKey or getToken, not both');
    }

    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '');
    this.maxRetries = options.maxRetries ?? 3;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.sleep = options.sleep ?? defaultSleep;
    this.apiKey = options.apiKey;
    this.getToken = options.getToken;

    if (typeof this.fetchImpl !== 'function') {
      throw new Error(
        'No fetch implementation available. Pass one via `new StellarIntelClient({ fetch })`.'
      );
    }
  }

  /**
   * Rates for a corridor, across every registered anchor.
   *
   * Note this is the **unversioned** `/api/rates/:corridor`. It is the only
   * comparison endpoint that exists, and the v1 namespace does not yet mirror
   * it — stated here rather than implied, because everything else this client
   * calls is under `/api/v1`.
   */
  async getRates(corridorId: string): Promise<RateComparison> {
    return this.request<RateComparison>({
      method: 'GET',
      path: `/api/rates/${encodeURIComponent(corridorId)}`,
    });
  }

  /**
   * Submits an off-ramp intent and returns an unsigned transaction.
   *
   * Nothing moves until the caller signs and submits `unsignedTx`. An
   * `Idempotency-Key` is generated per call and reused across that call's own
   * retries, so a retried request replays the original response rather than
   * creating a second intent.
   */
  async submitOfframpIntent(
    intent: Omit<OfframpIntentRequest, 'type'>,
    options: { idempotencyKey?: string } = {}
  ): Promise<OfframpIntentResponse> {
    return this.request<OfframpIntentResponse>({
      method: 'POST',
      path: '/api/v1/intent/offramp',
      body: { type: 'offramp', ...intent } satisfies OfframpIntentRequest,
      idempotencyKey: options.idempotencyKey ?? newIdempotencyKey(),
    });
  }

  /**
   * Routes an on-ramp (deposit) intent and returns the browser handoff.
   *
   * Nothing is paid or opened: the interactive deposit and KYC run in a browser at
   * `handoffUrl`. If the destination lacks a trustline, `unsignedChangeTrustXdr`
   * is a transaction for the wallet to sign first. An `Idempotency-Key` is
   * generated per call and reused across its own retries.
   */
  async submitOnrampIntent(
    intent: Omit<OnrampIntentRequest, 'type'>,
    options: { idempotencyKey?: string } = {}
  ): Promise<OnrampIntentResponse> {
    return this.request<OnrampIntentResponse>({
      method: 'POST',
      path: '/api/v1/intent/onramp',
      body: { type: 'onramp', ...intent } satisfies OnrampIntentRequest,
      idempotencyKey: options.idempotencyKey ?? newIdempotencyKey(),
    });
  }

  /**
   * Indicative deposit estimates for a fiat amount into a Stellar asset, one row
   * per anchor. The anchor sets the final rate inside its own deposit window, so
   * every figure here is an estimate.
   */
  async getOnrampQuote(
    corridor: string,
    amount: string,
    options: { asset?: string; type?: OnrampFundingType } = {}
  ): Promise<OnrampQuote> {
    const query = new URLSearchParams({ corridor, amount });
    if (options.asset) query.set('asset', options.asset);
    if (options.type) query.set('type', options.type);
    return this.request<OnrampQuote>({
      method: 'GET',
      path: `/api/v1/onramp/quote?${query.toString()}`,
    });
  }

  /** Health of a single anchor, from the nightly validation ledger. */
  async getAnchorHealth(anchorId: string): Promise<AnchorHealth> {
    return this.request<AnchorHealth>({
      method: 'GET',
      path: `/api/v1/anchors/${encodeURIComponent(anchorId)}/health`,
    });
  }

  /**
   * The URL of an anchor's status badge (an SVG), for an `<img src>` or a README.
   * It builds the URL only and makes no request: the badge is an image, not JSON,
   * so there is nothing for this client to parse.
   */
  anchorBadgeUrl(anchorId: string): string {
    return `${this.baseUrl}/api/v1/anchors/${encodeURIComponent(anchorId)}/badge.svg`;
  }

  /**
   * The nightly anchor health ledger for one date.
   *
   * Omit `date` for the latest. Pass a `YYYY-MM-DD` to get the ledger as it
   * stood on that date, resolved from the git history of the committed file —
   * so the series is readable without cloning the repository.
   */
  async getAnchorHealthLedger(date?: string): Promise<AnchorHealthLedgerArtifact> {
    const query = date ? `?date=${encodeURIComponent(date)}` : '';
    return this.request<AnchorHealthLedgerArtifact>({
      method: 'GET',
      path: `/api/v1/anchor-health/ledger${query}`,
    });
  }

  /**
   * Recorded SEP-38 indicative prices for one anchor corridor, oldest first.
   *
   * `corridor` defaults to the anchor's first corridor; `days` is 1–90
   * (server default 7).
   */
  async getAnchorPriceHistory(
    anchorId: string,
    options: { corridor?: string; days?: number } = {}
  ): Promise<AnchorPriceHistory> {
    const query = new URLSearchParams();
    if (options.corridor) query.set('corridor', options.corridor);
    if (options.days !== undefined) query.set('days', String(options.days));
    const qs = query.size > 0 ? `?${query.toString()}` : '';
    return this.request<AnchorPriceHistory>({
      method: 'GET',
      path: `/api/v1/anchors/${encodeURIComponent(anchorId)}/price-history${qs}`,
    });
  }

  /**
   * Which anchors are ready to give firm (SEP-38) quotes: quote server advertised,
   * /info reachable, registered asset listed. Checked live; the server caches the
   * answer for ten minutes.
   */
  async getSep38Readiness(): Promise<Sep38ReadinessResponse> {
    return this.request<Sep38ReadinessResponse>({
      method: 'GET',
      path: '/api/v1/sep38/readiness',
    });
  }

  /**
   * Quoted-vs-landed rate gap for one anchor, over completed withdrawals.
   *
   * `window` is 7, 30 or 90 days (server default 30). Gaps are signed percentages:
   * negative means users received less than the anchor showed.
   */
  async getAnchorQuoteGap(anchorId: string, window?: 7 | 30 | 90): Promise<AnchorQuoteGap> {
    const qs = window === undefined ? '' : `?window=${window}`;
    return this.request<AnchorQuoteGap>({
      method: 'GET',
      path: `/api/v1/anchors/${encodeURIComponent(anchorId)}/quote-gap${qs}`,
    });
  }

  /**
   * Every surveyed anchor — routable, health-only, or merely listed — not only
   * the anchors registered for routing. Pass `tier` to filter to one bucket.
   */
  async getPassingAnchors(
    corridorId: string,
    options: { maxStalenessSeconds?: number; maxDeviationBps?: number } = {}
  ): Promise<CorridorAllowance> {
    const query = new URLSearchParams({ corridor: corridorId });
    for (const [key, value] of Object.entries(options)) {
      if (value !== undefined) query.set(key, String(value));
    }
    return this.request<CorridorAllowance>({
      method: 'GET',
      path: `/api/v1/anchors/passing?${query.toString()}`,
    });
  }

  async getAnchorCensus(
    tier?: 'routable' | 'health-only' | 'listed'
  ): Promise<AnchorCensusResponse> {
    const query = tier ? `?tier=${encodeURIComponent(tier)}` : '';
    return this.request<AnchorCensusResponse>({
      method: 'GET',
      path: `/api/v1/anchors/census${query}`,
    });
  }

  /**
   * The market reference rate behind a corridor's "off market" and "fairly
   * priced" verdicts: fiat per unit of the sold asset, its source and when it
   * was read. Throws a 502 `upstream_unavailable` error when none is available.
   */
  async getCorridorReference(corridorId: string): Promise<CorridorReference> {
    return this.request<CorridorReference>({
      method: 'GET',
      path: `/api/v1/corridors/${encodeURIComponent(corridorId)}/reference`,
    });
  }

  /**
   * Cumulative volume routed and fees saved for a corridor, read from the
   * on-chain oracle rather than this app's database. Amounts are microUSDC.
   */
  async getCorridorVolumeSavings(corridorId: string): Promise<CorridorVolumeSavings> {
    return this.request<CorridorVolumeSavings>({
      method: 'GET',
      path: `/api/v1/corridors/${encodeURIComponent(corridorId)}/volume-savings`,
    });
  }

  /** Liveness of the API itself. */
  async getHealth(): Promise<{ ok: boolean }> {
    return this.request<{ ok: boolean }>({ method: 'GET', path: '/api/v1/health' });
  }

  /**
   * Exchange an API key for a short-lived scoped caller token.
   *
   * Calls `POST /api/v1/auth/token` with no idempotency key.
   */
  async exchangeToken(input?: {
    scopes?: string[];
    ttlSeconds?: number;
  }): Promise<CallerTokenResponse> {
    return this.request<CallerTokenResponse>({
      method: 'POST',
      path: '/api/v1/auth/token',
      body: input,
    });
  }

  /**
   * Reads the caller's identity, tier, scopes, daily quota and rate-limit windows.
   *
   * Calls `GET /api/v1/usage`.
   */
  async getUsage(): Promise<UsageResponse> {
    return this.request<UsageResponse>({
      method: 'GET',
      path: '/api/v1/usage',
    });
  }

  /**
   * The unsignaled-refund release gate: counts of refund cases opened in the
   * trailing 30 days, and whether the gate passes.
   */
  async getRefundsSummary(): Promise<RefundGateMetrics> {
    return this.request<RefundGateMetrics>({ method: 'GET', path: '/api/v1/refunds/summary' });
  }

  /**
   * Serves the public, append-only dispute adjudication log.
   */
  async getDisputeLog(options?: {
    afterSeq?: number;
    limit?: number;
  }): Promise<AdjudicationLogResponse> {
    const params = new URLSearchParams();
    if (options?.afterSeq !== undefined) params.set('afterSeq', String(options.afterSeq));
    if (options?.limit !== undefined) params.set('limit', String(options.limit));
    const qs = params.toString() ? `?${params.toString()}` : '';
    return this.request<AdjudicationLogResponse>({
      method: 'GET',
      path: `/api/v1/disputes/log${qs}`,
    });
  }

  private async request<T>(options: RequestOptions): Promise<T> {
    const url = `${this.baseUrl}${options.path}`;
    const headers: Record<string, string> = { accept: 'application/json' };
    headers['API-Version'] = API_VERSION;
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;

    let token = this.apiKey;
    if (!token && this.getToken) {
      token = await this.getToken();
    }
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const redact = (val: string): string => {
      if (!token) return val;
      return val.replaceAll(`Bearer ${token}`, '[REDACTED]').replaceAll(token, '[REDACTED]');
    };

    let lastNetworkError: unknown = null;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      let response: Response | null = null;

      try {
        response = await this.fetchImpl(url, {
          method: options.method,
          headers,
          ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (err) {
        // A transport failure is retryable for the same reason a 503 is: the
        // request may not have reached the server at all.
        lastNetworkError = err;
        if (attempt < this.maxRetries) {
          await this.sleep(backoffMs(null, attempt));
          continue;
        }
        throw new StellarIntelNetworkError(err);
      }

      const text = await response.text();

      if (response.ok) {
        return (text ? JSON.parse(text) : {}) as T;
      }

      if (RETRYABLE_STATUS.has(response.status) && attempt < this.maxRetries) {
        await this.sleep(backoffMs(response, attempt));
        continue;
      }

      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        // Not JSON — falls through to StellarIntelResponseError with the body.
      }

      if (isApiErrorBody(parsed)) {
        const sanitizedBody = token
          ? {
              ...parsed.error,
              message: redact(parsed.error.message),
              requestId: redact(parsed.error.requestId),
              code: redact(parsed.error.code),
            }
          : parsed.error;
        throw new StellarIntelApiError(sanitizedBody, response.status);
      }
      throw new StellarIntelResponseError(response.status, redact(text));
    }

    // Only reachable if maxRetries is negative; kept so the type is honest.
    throw new StellarIntelNetworkError(lastNetworkError ?? new Error('retries exhausted'));
  }
}
