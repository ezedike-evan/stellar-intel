import type { Anchor } from '@/types';
import type { ProbeLedgerRow } from '@/types/reputation';
import { getAnchorHealth, type AnchorHealth } from '@/lib/stellar/anchors';
import { LEDGER_STALE_AFTER_MS } from '@/lib/stellar/health-ledger';
import { tryGetReputationStore, type ReputationStore } from '@/lib/reputation/store';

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

export type DiagnosisArea = 'site' | 'cashout' | 'price';
export type DiagnosisSide = 'anchor' | 'ours' | 'unclear';
/** `confirmed`: both places, three failures or more. `repeated`: three or more. */
export type DiagnosisConfidence = 'confirmed' | 'repeated' | 'early';
export type DiagnosisVantage = 'nightly' | 'production';

export type FaultCode =
  | 'TOML_IS_WEB_PAGE'
  | 'TOML_INVALID'
  | 'CASHOUT_SERVER_MISSING'
  | 'CASHOUT_SERVER_NOT_ACCEPTED'
  | 'CASHOUT_NOT_JSON'
  | 'CASHOUT_DISABLED'
  | 'QUOTE_CONTRADICTS_ITSELF'
  | 'QUOTE_WRONG_AMOUNT'
  | 'QUOTE_OFF_MARKET'
  | 'QUOTE_NOT_OFFERED'
  | 'CERTIFICATE_INVALID'
  | 'DOMAIN_NOT_FOUND'
  | 'ACCESS_REFUSED'
  | 'HTTP_ERROR'
  | 'TIMEOUT'
  | 'NO_CONNECTION'
  | 'UNCLASSIFIED';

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

interface Fault {
  title: string;
  meaning: string;
  fix: string;
  /** True when the anchor published it, so where we look from cannot be the cause. */
  published: boolean;
}

const FAULTS: Record<FaultCode, Fault> = {
  TOML_IS_WEB_PAGE: {
    title: 'The anchor’s settings file has been replaced by a web page',
    meaning:
      'Wallets read stellar.toml to find an anchor’s services. This address returns a normal web page instead, so no wallet can find them, even if they are still running.',
    fix: 'Serve the stellar.toml file at /.well-known/stellar.toml. A website’s catch-all or “not found” page is probably answering that address.',
    published: true,
  },
  TOML_INVALID: {
    title: 'The anchor’s settings file cannot be read',
    meaning: 'stellar.toml has a mistake in it, so wallets cannot find the anchor’s services.',
    fix: 'Check stellar.toml with a TOML validator and correct the line shown in the evidence.',
    published: true,
  },
  CASHOUT_SERVER_MISSING: {
    title: 'No cash-out server is listed',
    meaning: 'The anchor’s stellar.toml does not say where to start a cash-out.',
    fix: 'Add TRANSFER_SERVER_SEP0024 (or TRANSFER_SERVER for SEP-6) to stellar.toml, as an https address.',
    published: true,
  },
  CASHOUT_SERVER_NOT_ACCEPTED: {
    title: 'We do not accept this anchor’s cash-out address yet',
    meaning:
      'The anchor lists a cash-out server on a different domain from its own. For safety we only call domains we have registered, so we cannot test it or cash out through it.',
    fix: '',
    published: false,
  },
  CASHOUT_NOT_JSON: {
    title: 'The cash-out server returns a web page',
    meaning: 'The address listed for cash-outs answers, but not as a cash-out service.',
    fix: 'Make <transfer server>/info return the SEP-24 or SEP-6 JSON. The address in stellar.toml probably points at the website.',
    published: true,
  },
  CASHOUT_DISABLED: {
    title: 'Cash-outs are switched off',
    meaning: 'The anchor’s own service says it is not taking cash-outs for this token.',
    fix: 'If this is not intended, set enabled: true for the asset under withdraw in /info.',
    published: true,
  },
  QUOTE_CONTRADICTS_ITSELF: {
    title: 'The price quote does not add up',
    meaning:
      'The numbers in the anchor’s own quote disagree with each other, so the amount it promises cannot be trusted.',
    fix: 'SEP-38 prices are units sold per unit bought, so sell_amount must equal total_price × buy_amount. The usual cause is multiplying by the price where it should be divided.',
    published: true,
  },
  QUOTE_WRONG_AMOUNT: {
    title: 'The price quote is for a different amount',
    meaning: 'We asked for a price on one amount and the anchor answered for another.',
    fix: 'Return the requested sell_amount in the /price response, and price that amount.',
    published: true,
  },
  QUOTE_OFF_MARKET: {
    title: 'The price is far from the market rate',
    meaning: 'A cash-out at this price would pay noticeably more or less than the market rate.',
    fix: 'Check the rate source behind /price, and that the price is not inverted.',
    published: true,
  },
  QUOTE_NOT_OFFERED: {
    title: 'The anchor does not quote this currency',
    meaning:
      'We list this route, but the anchor says it has no price for it. Either it has stopped serving the currency or our listing is wrong.',
    fix: 'If you do serve this currency, add the pair to your SEP-38 /info and /price.',
    published: false,
  },
  CERTIFICATE_INVALID: {
    title: 'The security certificate is not valid',
    meaning: 'Wallets cannot connect safely to this anchor until its certificate is fixed.',
    fix: 'Renew the TLS certificate for this domain and check that the full chain is served.',
    published: true,
  },
  DOMAIN_NOT_FOUND: {
    title: 'The web address does not exist',
    meaning: 'The anchor’s domain could not be found.',
    fix: 'Check the domain’s DNS records and that its registration has not lapsed.',
    published: false,
  },
  ACCESS_REFUSED: {
    title: 'The server refuses our requests',
    meaning: 'The anchor’s server answers, but turns our check away.',
    fix: 'Allow public requests to stellar.toml and /info. Firewalls and bot protection often block them.',
    published: false,
  },
  HTTP_ERROR: {
    title: 'The server answers with an error',
    meaning: 'The anchor’s server is reachable but not working properly.',
    fix: 'Check the server logs for the status shown in the evidence.',
    published: false,
  },
  TIMEOUT: {
    title: 'The server does not answer in time',
    meaning: 'The anchor’s server took too long to reply.',
    fix: 'Check that the server is up and answers within a few seconds.',
    published: false,
  },
  NO_CONNECTION: {
    title: 'We cannot connect to the server',
    meaning: 'The connection was refused or dropped before the anchor’s server replied.',
    fix: 'Check that the server is running and that a firewall is not dropping connections.',
    published: false,
  },
  UNCLASSIFIED: {
    title: 'The check failed',
    meaning: 'It failed for a reason we have not classified. The evidence shows what we saw.',
    fix: 'See the error in the evidence.',
    published: false,
  },
};

const REPEATED_AT = 3;

/** Names the fault behind a recorded error. Order matters: most specific first. */
export function faultCode(area: DiagnosisArea, detail: string | null): FaultCode {
  // Addresses are dropped first, so a hostname can never look like an error word.
  const text = (detail ?? '').toLowerCase().replace(/https?:\/\/\S+/g, ' ');

  if (area === 'price') {
    if (text.includes('contradicts itself') || text.includes('quote inverted')) {
      return 'QUOTE_CONTRADICTS_ITSELF';
    }
    if (/quote is for .* when .* requested/.test(text)) return 'QUOTE_WRONG_AMOUNT';
    if (text.includes('bps from market')) return 'QUOTE_OFF_MARKET';
    if (/unsupported asset|unsupported pair/.test(text)) return 'QUOTE_NOT_OFFERED';
  }
  if (area === 'site') {
    if (/is a web page|<!doctype html|<html/.test(text)) return 'TOML_IS_WEB_PAGE';
    if (text.includes('toml is invalid') || text.includes('parsing error')) return 'TOML_INVALID';
  }
  if (area === 'cashout') {
    if (text.includes('not accepted')) return 'CASHOUT_SERVER_NOT_ACCEPTED';
    if (text.includes('not valid json')) return 'CASHOUT_NOT_JSON';
    if (/withdraw is (disabled|absent)/.test(text)) return 'CASHOUT_DISABLED';
  }
  if (text.includes('missing transfer_server')) return 'CASHOUT_SERVER_MISSING';
  if (/enotfound|eai_again/.test(text)) return 'DOMAIN_NOT_FOUND';
  if (/\bcert|unable_to_verify|self.signed/.test(text)) return 'CERTIFICATE_INVALID';
  if (/(http|status code)\s*(401|403|429)\b/.test(text)) return 'ACCESS_REFUSED';
  if (/(http|status code)\s*\d{3}/.test(text)) return 'HTTP_ERROR';
  if (/abort|timed? ?out|timeout/.test(text)) return 'TIMEOUT';
  if (/econnreset|econnrefused|fetch failed|socket/.test(text)) return 'NO_CONNECTION';
  return 'UNCLASSIFIED';
}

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
