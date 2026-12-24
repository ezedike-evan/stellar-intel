import { APP_ANCHORS } from '@/constants/app-anchors';
import { anchorNetwork } from '@/constants/testnet-anchors';
import { getAnchorStatus } from '@/lib/oracle/read';
import { getAnchorHealth, isValidCorridorId } from '@/lib/stellar/anchors';
import { resolveCorridorRates } from '@/lib/api/rates-resolver';
import { tryGetReputationStore, type ReputationStore } from '@/lib/reputation/store';
import type { RateComparison } from '@/types';

export interface AllowanceThresholds {
  maxStalenessSeconds: number;
  maxDeviationBps: number;
}

export const DEFAULT_ALLOWANCE_THRESHOLDS: AllowanceThresholds = {
  maxStalenessSeconds: 3600,
  maxDeviationBps: 500,
};

export type AllowanceStatus = 'ok' | 'degraded' | 'down' | 'unknown';

export type AllowanceReasonCode =
  | 'ANCHOR_UNKNOWN'
  | 'ANCHOR_UNHEALTHY'
  | 'RECORD_STALE'
  | 'PRICE_REJECTED'
  | 'PRICE_OFF_MARKET'
  | 'PRICE_UNKNOWN';

export interface AllowanceRecord {
  anchorId: string;
  status: AllowanceStatus;
  checkedAt: string | null;
  priceDeviationBps: number | null;
  priceCorridor: string | null;
  /** Why the anchor's own quote was refused, on any corridor checked. */
  quoteRejected?: string;
}

export interface AllowanceVerdict {
  anchorId: string;
  passes: boolean;
  reasons: { code: AllowanceReasonCode; detail: string }[];
  checks: { clean: boolean; fresh: boolean; fairlyPriced: boolean };
  record: AllowanceRecord | null;
  thresholds: AllowanceThresholds;
  evaluatedAt: string;
  source: 'offchain';
}

export const ALLOWANCE_QUOTE_AMOUNT = '100';

export interface AllowanceDeps {
  now?: () => number;
  getLedgerEntry?: typeof getAnchorHealth;
  store?: Pick<ReputationStore, 'queryProbeSamples'> | null;
  readOnChainStatus?: typeof getAnchorStatus;
  resolveRates?: (corridorId: string, amount: string) => Promise<RateComparison>;
}

/**
 * Evaluates whether an anchor passes the off-chain cash-out allowance check
 * (clean health, fresh observation, and within market deviation limit).
 * Fails closed: any missing or unknown signal fails the check.
 */
export function evaluateAllowance(
  anchorId: string,
  record: AllowanceRecord | null,
  thresholds: AllowanceThresholds = DEFAULT_ALLOWANCE_THRESHOLDS,
  now: number = Date.now()
): AllowanceVerdict {
  const evaluatedAt = new Date(now).toISOString();

  if (record === null) {
    return {
      anchorId,
      passes: false,
      reasons: [{ code: 'ANCHOR_UNKNOWN', detail: 'not in the Stellar Intel registry' }],
      checks: { clean: false, fresh: false, fairlyPriced: false },
      record: null,
      thresholds,
      evaluatedAt,
      source: 'offchain',
    };
  }

  const reasons: { code: AllowanceReasonCode; detail: string }[] = [];

  const clean = record.status === 'ok';
  if (!clean) {
    reasons.push({ code: 'ANCHOR_UNHEALTHY', detail: `status is ${record.status}` });
  }

  let fresh = false;
  if (record.checkedAt === null) {
    reasons.push({ code: 'RECORD_STALE', detail: 'never checked' });
  } else {
    const checkedMs = Date.parse(record.checkedAt);
    const ageMs = now - checkedMs;
    if (Number.isFinite(checkedMs) && ageMs <= thresholds.maxStalenessSeconds * 1000) {
      fresh = true;
    } else {
      const ageSeconds = Math.max(0, Math.floor(ageMs / 1000));
      reasons.push({
        code: 'RECORD_STALE',
        detail: `last checked ${ageSeconds}s ago, limit ${thresholds.maxStalenessSeconds}s`,
      });
    }
  }

  let fairlyPriced = false;
  if (record.quoteRejected) {
    reasons.push({ code: 'PRICE_REJECTED', detail: record.quoteRejected });
  } else if (record.priceDeviationBps === null) {
    reasons.push({ code: 'PRICE_UNKNOWN', detail: 'no live quote to compare with the market' });
  } else if (Math.abs(record.priceDeviationBps) <= thresholds.maxDeviationBps) {
    fairlyPriced = true;
  } else {
    reasons.push({
      code: 'PRICE_OFF_MARKET',
      detail: `quote is ${record.priceDeviationBps} bps from market on ${record.priceCorridor ?? 'unknown corridor'}, limit ${thresholds.maxDeviationBps}`,
    });
  }

  return {
    anchorId,
    passes: clean && fresh && fairlyPriced,
    reasons,
    checks: { clean, fresh, fairlyPriced },
    record,
    thresholds,
    evaluatedAt,
    source: 'offchain',
  };
}

function latestTimestamp(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

/**
 * Loads health, freshness, and worst-absolute market deviation for a registered anchor.
 */
export async function loadAllowanceRecord(
  anchorId: string,
  options: { corridorId?: string } = {},
  deps: AllowanceDeps = {}
): Promise<AllowanceRecord | null> {
  const anchor = APP_ANCHORS.find((a) => a.id === anchorId);
  if (!anchor) return null;

  const getLedgerEntry = deps.getLedgerEntry ?? getAnchorHealth;
  const ledger = getLedgerEntry(anchor.id);

  let status: AllowanceStatus;
  if (!ledger) {
    status = 'unknown';
  } else if (ledger.degraded) {
    status = 'down';
  } else if (ledger.lastStatus === 'ok') {
    status = 'ok';
  } else {
    status = 'degraded';
  }

  let checkedAt: string | null = ledger?.lastCheckedAt ?? null;

  // The nightly ledger covers mainnet only. A testnet anchor's health is read from the
  // on-chain record. Unreadable leaves it unknown and unchecked, which stops a payment.
  if (!ledger && anchorNetwork(anchor) === 'testnet') {
    try {
      const onChain = await (deps.readOnChainStatus ?? getAnchorStatus)(anchor.id);
      if (onChain) {
        status = onChain.status;
        checkedAt = onChain.checkedAt;
      }
    } catch {
      // Left unknown.
    }
  }

  const store = deps.store !== undefined ? deps.store : tryGetReputationStore();
  if (store) {
    try {
      const domain = anchor.serviceDomain ?? anchor.homeDomain;
      const samples = await store.queryProbeSamples(domain, { kind: 'uptime' });
      const latest = samples.at(-1);
      if (latest) {
        if (!latest.reachable && status === 'ok') {
          status = 'degraded';
        }
        checkedAt = latestTimestamp(checkedAt, latest.probedAt);
      }
    } catch {
      // A store error is treated as no probe samples.
    }
  }

  const corridors = options.corridorId
    ? anchor.corridors.includes(options.corridorId)
      ? [options.corridorId]
      : []
    : anchor.corridors;

  const resolveRates =
    deps.resolveRates ??
    ((c: string, a: string) => resolveCorridorRates(c, a).then((r) => r.comparison));

  let worstDeviationBps: number | null = null;
  let worstCorridor: string | null = null;
  let quoteRejected: string | undefined;

  for (const corridorId of corridors) {
    try {
      const comparison = await resolveRates(corridorId, ALLOWANCE_QUOTE_AMOUNT);
      const rate = comparison.rates.find((r) => r.anchorId === anchor.id);
      quoteRejected ??=
        rate?.quoteRejected ??
        comparison.errors?.find((e) => e.anchorId === anchor.id)?.quoteRejected;
      // Only the anchor's own quote is evidence of its price. The other sources
      // are our estimates, built from the same market rate they would be compared
      // with, so they would always look fair.
      const bps = rate?.source === 'sep38' ? rate.marketDeviationBps : undefined;
      if (typeof bps === 'number' && Number.isFinite(bps)) {
        if (worstDeviationBps === null || Math.abs(bps) > Math.abs(worstDeviationBps)) {
          worstDeviationBps = bps;
          worstCorridor = corridorId;
        }
      }
    } catch {
      // A failing corridor is skipped.
    }
  }

  return {
    anchorId: anchor.id,
    status,
    checkedAt,
    priceDeviationBps: worstDeviationBps,
    priceCorridor: worstCorridor,
    ...(quoteRejected ? { quoteRejected } : {}),
  };
}

export interface CorridorAllowance {
  corridor: string;
  evaluatedAt: string;
  thresholds: AllowanceThresholds;
  passing: AllowanceVerdict[];
  failing: AllowanceVerdict[];
}

export class UnknownCorridorError extends Error {}

const absDeviation = (verdict: AllowanceVerdict) =>
  Math.abs(verdict.record?.priceDeviationBps ?? Infinity);

/**
 * Every registered anchor on a corridor, split into those the allowance would
 * let an agent pay now (best priced first) and those it would not.
 */
export async function evaluateCorridorAllowance(
  corridorId: string,
  thresholds: AllowanceThresholds = DEFAULT_ALLOWANCE_THRESHOLDS,
  deps: AllowanceDeps = {}
): Promise<CorridorAllowance> {
  const corridor = corridorId.toLowerCase();
  if (!isValidCorridorId(corridor)) {
    throw new UnknownCorridorError(`${corridorId} is not a known corridor`);
  }

  // The registry rather than getAnchorsByCorridorId: a degraded anchor has to
  // appear as failing, with its reason.
  const anchors = APP_ANCHORS.filter((a) => a.corridors.includes(corridor));
  const now = (deps.now ?? Date.now)();
  const verdicts = await Promise.all(
    anchors.map(async (a) =>
      evaluateAllowance(
        a.id,
        await loadAllowanceRecord(a.id, { corridorId: corridor }, deps),
        thresholds,
        now
      )
    )
  );

  return {
    corridor,
    evaluatedAt: new Date(now).toISOString(),
    thresholds,
    passing: verdicts.filter((v) => v.passes).sort((a, b) => absDeviation(a) - absDeviation(b)),
    failing: verdicts.filter((v) => !v.passes),
  };
}
