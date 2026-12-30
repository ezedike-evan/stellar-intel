import { FAULTS, faultCode, type FaultCode } from '@/lib/reputation/faults';
import type { AnchorRate, AnchorRateError, RateComparison } from '@/types';

/** Why an anchor has no usable price, in the words the anchor pages use. */
export interface RateFailure {
  anchorId: string;
  anchorName: string;
  /** One plain sentence, without a full stop. */
  title: string;
  /** True when the cause is a limit of ours, not a fault at the anchor. */
  ours: boolean;
}

// Says more than "no server" or "unclassified", which are what is left when nothing else fits.
const isTelling = (code: FaultCode) => code !== 'UNCLASSIFIED' && code !== 'CASHOUT_SERVER_MISSING';

// The diagnosis words these for cash-outs only. The same reasons come up for deposits.
const TITLES: Partial<Record<FaultCode, string>> = {
  CASHOUT_SERVER_MISSING: 'It does not list a server for this',
  CASHOUT_SERVER_NOT_ACCEPTED: 'It uses a server address we have not approved yet',
};

/** Names the cause recorded in an AnchorRateError's `reason`. */
export function describeRateFailure(reason: string): { title: string; ours: boolean } {
  if (reason.startsWith('Switched off:'))
    return { title: 'We switched it off. Its page says why', ours: false };

  const failing = /^Failing: (\d+) nightly checks in a row[^:]*: (.*)$/s.exec(reason);
  if (failing) {
    const { title } = FAULTS[faultCode('site', failing[2]!)];
    return { title: `${title}. Failed ${failing[1]} nightly checks in a row`, ours: false };
  }

  if (/does not enable \S+ deposits/.test(reason)) {
    return { title: 'It is not taking deposits for this token', ours: false };
  }

  // A quote server is optional, so not having one is never the cause.
  const causes = reason
    .split(' | ')
    .filter((part) => !part.includes('does not advertise ANCHOR_QUOTE_SERVER'));
  const codes = causes.map((part): FaultCode => {
    if (/does not enable \S+ withdrawals/.test(part)) return 'CASHOUT_DISABLED';
    if (/advertises no SEP-24/.test(part)) return 'CASHOUT_SERVER_MISSING';
    if (part.startsWith('SEP-38:')) return faultCode('price', part);
    return faultCode(part.includes('stellar.toml') ? 'site' : 'cashout', part);
  });
  const code = codes.find(isTelling) ?? codes.find((c) => c !== 'UNCLASSIFIED');
  if (!code) return { title: 'It did not give us a price', ours: false };
  return {
    title: TITLES[code] ?? FAULTS[code].title,
    ours: code === 'CASHOUT_SERVER_NOT_ACCEPTED',
  };
}

function describeUnrankedRate(rate: AnchorRate): string | null {
  if (rate.quoteRejected) return FAULTS[faultCode('price', rate.quoteRejected)].title;
  if (rate.offMarket) return FAULTS.QUOTE_OFF_MARKET.title;
  return null;
}

/**
 * Every anchor on a corridor without a usable price: those that gave a quote we refuse,
 * then those that gave none.
 */
export function rateFailures(
  comparison: Pick<RateComparison, 'rates'> | undefined,
  errors: readonly AnchorRateError[]
): RateFailure[] {
  const unranked = (comparison?.rates ?? []).flatMap((rate) => {
    const title = describeUnrankedRate(rate);
    return title
      ? [{ anchorId: rate.anchorId, anchorName: rate.anchorName, title, ours: false }]
      : [];
  });
  const failed = errors.map(({ anchorId, anchorName, reason }) => ({
    anchorId,
    anchorName,
    ...describeRateFailure(reason),
  }));
  return [...unranked, ...failed];
}
