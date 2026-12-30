import type { Anchor } from '@/types';
import type { ProbeLedgerRow } from '@/types/reputation';
import { getAnchorHealth, type AnchorHealth } from '@/lib/stellar/anchors';
import { LEDGER_STALE_AFTER_MS } from '@/lib/stellar/health-ledger';
import { tryGetReputationStore, type ReputationStore } from '@/lib/reputation/store';
import { FAULTS, faultCode, type DiagnosisArea, type FaultCode } from '@/lib/reputation/faults';

export { faultCode };
export type { DiagnosisArea, FaultCode };

/**
 * What is failing at an anchor, since when, whose side it is on and how to fix it.
 *
 * Every anchor is checked from two places: nightly from GitHub
 * (scripts/validate-anchors.mjs) and through the day by our production server
 * (lib/reputation/probe.ts). Comparing them is what separates an anchor's fault
 * from our own: a server that answers one place and refuses the other is not down.
 *
 * Wording is fixed per fault and filled with recorded evidence. Nothing is guessed.
 */

export type DiagnosisSide = 'anchor' | 'ours' | 'unclear';
/** `confirmed`: both places, three failures or more. `repeated`: three or more. */
export type DiagnosisConfidence = 'confirmed' | 'repeated' | 'early';
export type DiagnosisVantage = 'nightly' | 'production';

/** The latest thing one vantage point saw, with the run of failures behind it. */
export interface DiagnosisObservation {
  vantage: DiagnosisVantage;
  ok: boolean;
  detail: string | null;
  checkedAt: string;
  /** Failures in a row, up to and including this one; 0 when it passed. */
  failures: number;
  /** When the current run of failures began; null when passing or not recorded. */
  since: string | null;
}

export interface DiagnosisFinding {
  area: DiagnosisArea;
  code: FaultCode;
  /** The corridor, for a price fault. */
  corridor: string | null;
  title: string;
  meaning: string;
  side: DiagnosisSide;
  confidence: DiagnosisConfidence;
  /** What the anchor can do about it; null when it is not theirs to fix. */
  fix: string | null;
  since: string | null;
  evidence: DiagnosisObservation[];
}

export interface AnchorDiagnosis {
  anchorId: string;
  /** `unknown` when nothing recent has been recorded. */
  status: 'ok' | 'problem' | 'unknown';
  findings: DiagnosisFinding[];
  /** What the recent checks covered, so a pass never claims more than was looked at. */
  covered: DiagnosisArea[];
  checkedAt: string | null;
}

const REPEATED_AT = 3;

/** How much a code explains, lowest best: the two vantage points word one fault differently. */
function vagueness(code: FaultCode): number {
  if (code === 'UNCLASSIFIED') return 4;
  if (code === 'NO_CONNECTION') return 3;
  // Also what an unreadable file, or an address we refuse, looks like from the other side.
  if (code === 'CASHOUT_SERVER_MISSING') return 2;
  return FAULTS[code].published || code === 'CASHOUT_SERVER_NOT_ACCEPTED' ? 0 : 1;
}

/** One area's finding, or null when no vantage point sees it failing. */
export function diagnoseArea(
  area: DiagnosisArea,
  observations: readonly DiagnosisObservation[],
  corridor: string | null = null
): DiagnosisFinding | null {
  const failing = observations.filter((o) => !o.ok);
  if (failing.length === 0) return null;

  const code = failing
    .map((o) => faultCode(area, o.detail))
    .reduce((best, next) => (vagueness(next) < vagueness(best) ? next : best));
  const fault = FAULTS[code];
  const total = failing.reduce((sum, o) => sum + o.failures, 0);
  const seenFromBoth = new Set(failing.map((o) => o.vantage)).size > 1;

  let side: DiagnosisSide = 'unclear';
  if (code === 'CASHOUT_SERVER_NOT_ACCEPTED') {
    side = 'ours';
  } else if (failing.length < observations.length) {
    // It works from the other place. A connection problem is then ours.
    side = fault.published ? 'unclear' : 'ours';
  } else if ((seenFromBoth || fault.published) && total >= REPEATED_AT) {
    side = 'anchor';
  }

  let confidence: DiagnosisConfidence = 'early';
  if (total >= REPEATED_AT) confidence = seenFromBoth ? 'confirmed' : 'repeated';

  const starts = failing.flatMap((o) => (o.since ? [o.since] : [])).sort();
  return {
    area,
    code,
    corridor,
    title: fault.title,
    meaning: fault.meaning,
    side,
    confidence,
    fix: side === 'ours' || !fault.fix ? null : fault.fix,
    since: starts[0] ?? null,
    evidence: [...observations],
  };
}

/** The current state of a series of probe rows, oldest first. */
export function observeRows(rows: readonly ProbeLedgerRow[]): DiagnosisObservation | null {
  const latest = rows.at(-1);
  if (!latest) return null;
  let start = rows.length;
  while (start > 0 && !rows[start - 1]!.reachable) start -= 1;
  const run = rows.slice(start);
  return {
    vantage: 'production',
    ok: latest.reachable,
    detail: latest.error,
    checkedAt: latest.probedAt,
    failures: run.length,
    since: run[0]?.probedAt ?? null,
  };
}

function observeLedger(
  entry: NonNullable<AnchorHealth['cashout']> | null
): DiagnosisObservation | null {
  if (!entry?.lastCheckedAt || entry.lastStatus === 'unknown') return null;
  return {
    vantage: 'nightly',
    ok: entry.lastStatus === 'ok',
    detail: entry.lastError,
    checkedAt: entry.lastCheckedAt,
    failures: entry.consecutiveFailures,
    since: null,
  };
}

export interface DiagnosisInput {
  anchorId: string;
  /** False for an anchor with no live corridor: we do not cash out through it. */
  servesCashout: boolean;
  health: AnchorHealth | null;
  uptime: readonly ProbeLedgerRow[];
  withdraw: readonly ProbeLedgerRow[];
  price: readonly ProbeLedgerRow[];
  now: number;
}

export function diagnoseAnchor(input: DiagnosisInput): AnchorDiagnosis {
  const recent = (observations: (DiagnosisObservation | null)[]) =>
    observations.filter(
      (o): o is DiagnosisObservation =>
        o !== null && input.now - Date.parse(o.checkedAt) <= LEDGER_STALE_AFTER_MS
    );

  const site = recent([observeLedger(input.health), observeRows(input.uptime)]);
  const cashout = input.servesCashout
    ? recent([observeLedger(input.health?.cashout ?? null), observeRows(input.withdraw)])
    : [];

  // A missing reference rate is our gap, not evidence about the anchor.
  const priced = input.servesCashout
    ? input.price.filter((r) => !r.error?.includes('reference mid unavailable'))
    : [];
  const corridors = [...new Set(priced.flatMap((r) => (r.corridor ? [r.corridor] : [])))];
  const prices = corridors.map((corridor) => ({
    corridor,
    seen: recent([observeRows(priced.filter((r) => r.corridor === corridor))]),
  }));

  const siteFinding = diagnoseArea('site', site);
  // Everything else is found through stellar.toml. When that is unreadable from
  // everywhere, later failures are the same fault again, so only the cause is shown.
  const findings =
    siteFinding && siteFinding.side !== 'ours'
      ? [siteFinding]
      : [
          siteFinding,
          diagnoseArea('cashout', cashout),
          ...prices.map(({ corridor, seen }) => diagnoseArea('price', seen, corridor)),
        ].filter((f): f is DiagnosisFinding => f !== null);

  const all = [...site, ...cashout, ...prices.flatMap((p) => p.seen)];
  let status: AnchorDiagnosis['status'] = 'unknown';
  if (findings.length > 0) status = 'problem';
  else if (all.length > 0) status = 'ok';

  const covered: DiagnosisArea[] = [
    ...(site.length > 0 ? (['site'] as const) : []),
    ...(cashout.length > 0 ? (['cashout'] as const) : []),
    ...(prices.some((p) => p.seen.length > 0) ? (['price'] as const) : []),
  ];
  const times = all.map((o) => o.checkedAt).sort((a, b) => Date.parse(a) - Date.parse(b));
  return {
    anchorId: input.anchorId,
    status,
    findings,
    covered,
    checkedAt: times.at(-1) ?? null,
  };
}

export interface DiagnosisDeps {
  now?: () => number;
  getLedgerEntry?: typeof getAnchorHealth;
  store?: Pick<ReputationStore, 'queryProbeSamples'> | null;
}

/** Never throws: with no store, the diagnosis rests on the nightly ledger alone. */
export async function loadAnchorDiagnosis(
  anchor: Anchor,
  deps: DiagnosisDeps = {}
): Promise<AnchorDiagnosis> {
  const store = deps.store !== undefined ? deps.store : tryGetReputationStore();
  const domain = anchor.serviceDomain ?? anchor.homeDomain;
  const rows = async (kind: ProbeLedgerRow['kind']): Promise<ProbeLedgerRow[]> => {
    try {
      return (await store?.queryProbeSamples(domain, { kind })) ?? [];
    } catch {
      return [];
    }
  };
  const [uptime, withdraw, price] = await Promise.all([
    rows('uptime'),
    rows('withdraw'),
    rows('price'),
  ]);

  return diagnoseAnchor({
    anchorId: anchor.id,
    servesCashout: anchor.corridors.length > 0,
    health: (deps.getLedgerEntry ?? getAnchorHealth)(anchor.id) ?? null,
    uptime,
    withdraw,
    price,
    now: (deps.now ?? Date.now)(),
  });
}
