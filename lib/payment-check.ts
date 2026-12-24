import { APP_ANCHORS } from '@/constants/app-anchors';
import { IS_TESTNET_APP } from '@/lib/stellar/app-network';
import type { AllowanceVerdict, CorridorAllowance } from '@/lib/reputation/allowance';

/**
 * The check the app runs before a user pays an anchor: the published allowance
 * verdict (`GET /api/v1/anchors/passing`), turned into what the drawer should do.
 *
 * A confirmed fault blocks. Something we could not verify asks the user first,
 * because most anchors publish no price that can be compared with the market.
 */

/** Oldest health check a payment may rely on. The scheduled probes run hours apart, not minutes. */
export const PAYMENT_MAX_STALENESS_SECONDS = 86_400;

export type PaymentDirection = 'offramp' | 'onramp';
export type PaymentDecision = 'allow' | 'confirm' | 'block';

export interface PaymentCheckReason {
  code: string;
  severity: 'confirm' | 'block';
  message: string;
}

export interface PaymentCheck {
  decision: PaymentDecision;
  reasons: PaymentCheckReason[];
  /** Names of other anchors on the corridor that pass every check, best priced first. */
  alternatives: string[];
}

/** The check itself could not run, so nothing is known about the anchor. */
export class PaymentCheckUnavailableError extends Error {
  constructor() {
    super('We could not check this anchor just now. Nothing has been sent. Please try again.');
    this.name = 'PaymentCheckUnavailableError';
  }
}

function describe(
  code: AllowanceVerdict['reasons'][number]['code'],
  verdict: AllowanceVerdict,
  direction: PaymentDirection
): PaymentCheckReason {
  const { record } = verdict;
  switch (code) {
    case 'ANCHOR_UNKNOWN':
      return { code, severity: 'block', message: 'This anchor is not in our registry.' };
    case 'ANCHOR_UNHEALTHY':
      if (record?.status === 'down') {
        return {
          code,
          severity: 'block',
          message: 'This anchor has failed our health checks several times in a row.',
        };
      }
      return {
        code,
        severity: 'confirm',
        message:
          record?.status === 'degraded'
            ? 'This anchor failed our most recent health check.'
            : 'We have no health record for this anchor yet.',
      };
    case 'RECORD_STALE':
      return {
        code,
        severity: 'block',
        message: 'We have not been able to check this anchor in the last 24 hours.',
      };
    case 'PRICE_REJECTED':
      return direction === 'onramp'
        ? {
            code,
            severity: 'confirm',
            message:
              'This anchor’s cash-out price does not add up. Check the deposit rate in its window before you pay.',
          }
        : {
            code,
            severity: 'block',
            message:
              'This anchor’s price does not add up: the numbers in its own quote contradict each other.',
          };
    case 'PRICE_OFF_MARKET': {
      // The verdict prices the cash-out side, so for a deposit it is a warning
      // about the anchor's pricing, not a finding about this deposit.
      if (direction === 'onramp') {
        return {
          code,
          severity: 'confirm',
          message:
            'This anchor’s cash-out price is far from the market rate. Check the deposit rate in its window before you pay.',
        };
      }
      const bps = record?.priceDeviationBps ?? 0;
      const message = `This anchor’s price is ${Math.abs(bps / 100).toFixed(1)}% ${bps < 0 ? 'below' : 'above'} the market rate.`;
      // Test tokens are worth nothing, so a test anchor's price is only ever made up.
      return IS_TESTNET_APP
        ? { code, severity: 'confirm', message: `${message} Testnet prices are not real.` }
        : { code, severity: 'block', message };
    }
    case 'PRICE_UNKNOWN':
      return {
        code,
        severity: 'confirm',
        message:
          'We could not verify this anchor’s price. Check the final amount in its window before you pay.',
      };
  }
}

/** Pure: what to do about `anchorId`, given the corridor's verdicts. */
export function decidePayment(
  corridor: Pick<CorridorAllowance, 'passing' | 'failing'>,
  anchorId: string,
  direction: PaymentDirection
): PaymentCheck {
  const alternatives = corridor.passing
    .filter((v) => v.anchorId !== anchorId)
    .map((v) => APP_ANCHORS.find((a) => a.id === v.anchorId)?.name ?? v.anchorId);

  if (corridor.passing.some((v) => v.anchorId === anchorId)) {
    return { decision: 'allow', reasons: [], alternatives };
  }

  const verdict = corridor.failing.find((v) => v.anchorId === anchorId);
  if (!verdict || verdict.reasons.length === 0) {
    return {
      decision: 'block',
      reasons: [
        {
          code: 'ANCHOR_NOT_ON_CORRIDOR',
          severity: 'block',
          message: 'This anchor does not serve this currency in our registry.',
        },
      ],
      alternatives,
    };
  }

  const reasons = verdict.reasons.map((r) => describe(r.code, verdict, direction));
  return {
    decision: reasons.some((r) => r.severity === 'block') ? 'block' : 'confirm',
    reasons,
    alternatives,
  };
}

/** Fetches a fresh verdict and decides. Throws `PaymentCheckUnavailableError` if it cannot. */
export async function checkBeforePayment(params: {
  anchorId: string;
  corridorId: string;
  direction: PaymentDirection;
  signal?: AbortSignal;
}): Promise<PaymentCheck> {
  const query = new URLSearchParams({
    corridor: params.corridorId,
    maxStalenessSeconds: String(PAYMENT_MAX_STALENESS_SECONDS),
  });

  let body: CorridorAllowance;
  try {
    const res = await fetch(`/api/v1/anchors/passing?${query}`, {
      cache: 'no-store',
      ...(params.signal ? { signal: params.signal } : {}),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = (await res.json()) as CorridorAllowance;
    if (!Array.isArray(body.passing) || !Array.isArray(body.failing)) {
      throw new Error('unexpected response shape');
    }
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new PaymentCheckUnavailableError();
  }
  return decidePayment(body, params.anchorId, params.direction);
}

/** One sentence for a stopped payment, naming a passing anchor when there is one. */
export function blockedMessage(check: PaymentCheck): string {
  const why = check.reasons
    .filter((r) => r.severity === 'block')
    .map((r) => r.message)
    .join(' ');
  const next = check.alternatives[0]
    ? `${check.alternatives[0]} passes our checks for this currency.`
    : 'No other anchor passes our checks for this currency right now.';
  return `${why} Nothing has been sent. ${next}`;
}
