import { describe, expect, it } from 'vitest';
import { describeRateFailure, rateFailures } from '@/lib/stellar/rate-failure';
import { missingSep24Reason } from '@/lib/stellar/server-rates';
import type { AnchorRate } from '@/types';

const NO_QUOTE_SERVER =
  'SEP-38: Anchor "a.example" does not advertise ANCHOR_QUOTE_SERVER and cannot be used for SEP-38.';

// Reasons as production returned them on 2026-12-30, except where noted.
describe('describeRateFailure', () => {
  it.each([
    [
      'APS',
      'Failed to resolve stellar.toml for "ramp.aps.money": Request failed with status code 502',
      'The server answers with an error',
    ],
    [
      'SofizPay',
      `${NO_QUOTE_SERVER} | Indicative: Failed to fetch /info from https://sofizpay.com/sep24/: HTTP 403 | SEP-6: SEP error: HTTP 403`,
      'The server refuses our requests',
    ],
    [
      'Cowrie, failing the nightly check',
      'Failing: 16 nightly checks in a row, last on 2026-12-30: TypeError:ECONNRESET',
      'We cannot connect to the server. Failed 16 nightly checks in a row',
    ],
    [
      'an anchor that lists no server at all',
      `${NO_QUOTE_SERVER} | Indicative: anchor advertises no SEP-24 withdraw server`,
      'It does not list a server for this',
    ],
    [
      'a disabled token',
      `${NO_QUOTE_SERVER} | Indicative: anchor does not enable ARST withdrawals`,
      'Cash-outs are switched off',
    ],
    [
      'a disabled deposit',
      'Zeam Money does not enable USDC deposits',
      'It is not taking deposits for this token',
    ],
    ['anything unknown', 'something odd', 'It did not give us a price'],
  ])('%s', (_name, reason, title) => {
    expect(describeRateFailure(reason)).toEqual({ title, ours: false });
  });

  it('does not blame an anchor whose server address we are the ones refusing', () => {
    // Latamex lists transfer-server.zetl.network, which is not a registered domain.
    const reason = missingSep24Reason({ rejectedServers: ['TRANSFER_SERVER_SEP0024'] });
    expect(describeRateFailure(`${NO_QUOTE_SERVER} | Indicative: ${reason}`)).toEqual({
      title: 'It uses a server address we have not approved yet',
      ours: true,
    });
    expect(missingSep24Reason({})).toMatch(/advertises no SEP-24/);
  });

  it('points to the reason for a switch-off instead of guessing whose fault it was', () => {
    expect(describeRateFailure('Switched off: its certificate expired')).toEqual({
      title: 'We switched it off. Its page says why',
      ours: false,
    });
  });
});

describe('rateFailures', () => {
  const rate = (over: Partial<AnchorRate>) =>
    ({ anchorId: 'zeam', anchorName: 'Zeam Money', ...over }) as AnchorRate;

  it('lists a refused quote and an off-market one, but not a good one', () => {
    const rates = [
      rate({ quoteRejected: "The anchor's SEP-38 quote contradicts itself: 3.06, not 100" }),
      rate({ anchorId: 'b', anchorName: 'B', offMarket: true }),
      rate({ anchorId: 'c', anchorName: 'C' }),
    ];
    expect(rateFailures({ rates }, []).map((f) => [f.anchorId, f.title])).toEqual([
      ['zeam', 'The price quote does not add up'],
      ['b', 'The price is far from the market rate'],
    ]);
  });
});
