/**
 * The rate table's own path, with the real SEP-38 client: a quote server that
 * answers for another amount is never shown as a price and never ranked.
 */
import '@/tests/fixtures/moneygram-served';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Anchor, Sep1TomlData } from '@/types';

// A real anchor failing tonight must not change what these fixtures return.
vi.mock('@/constants/anchor-health.json', async (importOriginal) => ({
  default: (await import('@/tests/fixtures/healthy-anchor-ledger')).healthyLedger(
    ((await importOriginal()) as { default: unknown }).default
  ),
}));
vi.mock('@/lib/stellar/anchors', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/stellar/anchors')>();
  return { ...actual, getAnchorsByCorridorId: vi.fn() };
});
vi.mock('@/lib/stellar/sep1', () => ({ resolveAnchor: vi.fn() }));
vi.mock('@/lib/stellar/sep24', () => ({ getSep24Info: vi.fn() }));
vi.mock('@/lib/fx/rates', () => ({ getUsdFxRate: vi.fn(), getFxRate: vi.fn() }));
vi.mock('@/lib/reputation/scores', () => ({ fetchReputationScores: vi.fn(async () => new Map()) }));

import { fetchCorridorRates } from '@/lib/stellar/server-rates';
import { getAnchorsByCorridorId } from '@/lib/stellar/anchors';
import { resolveAnchor } from '@/lib/stellar/sep1';
import { getSep24Info } from '@/lib/stellar/sep24';
import { getFxRate } from '@/lib/fx/rates';

const ISSUER = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

const anchor = (id: string): Anchor => ({
  id,
  name: id,
  homeDomain: `${id}.test`,
  corridors: ['usdc-brl'],
  assetCode: 'USDC',
  assetIssuer: ISSUER,
  seps: ['sep10', 'sep24', 'sep38'],
});

const toml = (domain: string) =>
  ({
    domain,
    ANCHOR_QUOTE_SERVER: `https://${domain}/sep38`,
    capabilities: { sep10: true, sep24: true, sep38: true },
  }) as unknown as Sep1TomlData;

beforeEach(() => {
  vi.mocked(getAnchorsByCorridorId).mockReturnValue([anchor('stuck'), anchor('honest')]);
  vi.mocked(resolveAnchor).mockImplementation(async (domain) => toml(domain));
  vi.mocked(getSep24Info).mockRejectedValue(new Error('no /info'));
  // "stuck" always answers for 100, whatever was asked, and would otherwise win.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const stuck = url.host === 'stuck.test';
      return new Response(
        JSON.stringify({
          price: '0.1798561151',
          total_price: '0.1798561151',
          sell_amount: stuck ? '100' : url.searchParams.get('sell_amount'),
          buy_amount: stuck ? '999999' : '1390.00',
          fee: { total: '0', asset: url.searchParams.get('sell_asset') },
        }),
        { status: 200 }
      );
    })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchCorridorRates with a mismatched sell_amount', () => {
  it('neither shows nor ranks the quote, and records why', async () => {
    const result = await fetchCorridorRates('usdc-brl', '250');

    expect(result.rates.map((r) => r.anchorId)).toEqual(['honest']);
    expect(result.bestRateId).toBe('honest');
    expect(result.errors.find((e) => e.anchorId === 'stuck')?.reason).toMatch(
      /for 100 when 250 was requested/
    );
  });

  it('does not show or rank a quote that matches the amount but contradicts itself', async () => {
    vi.mocked(getAnchorsByCorridorId).mockReturnValue([anchor('stuck')]);
    answerContradictorily();

    const result = await fetchCorridorRates('usdc-brl', '100');

    expect(result.rates).toEqual([]);
    expect(result.bestRateId).toBe('');
    expect(result.errors[0]?.reason).toMatch(/contradicts itself/);
  });

  it('falls back to the estimate from published fees when /price is rejected', async () => {
    vi.mocked(getAnchorsByCorridorId).mockReturnValue([anchor('stuck')]);
    vi.mocked(resolveAnchor).mockImplementation(async (domain) => ({
      ...toml(domain),
      TRANSFER_SERVER_SEP0024: `https://${domain}/sep24`,
    }));
    vi.mocked(getSep24Info).mockResolvedValue({
      deposit: {},
      withdraw: { USDC: { enabled: true, fee_fixed: 1 } },
    } as unknown as Awaited<ReturnType<typeof getSep24Info>>);
    vi.mocked(getFxRate).mockResolvedValue(5.5);
    answerContradictorily();

    const result = await fetchCorridorRates('usdc-brl', '100');

    // (100 - 1) x 5.5, not the quote server's 17.
    expect(result.rates).toHaveLength(1);
    expect(result.rates[0]).toMatchObject({ source: 'sep24-fee', totalReceived: 544.5 });
    expect(result.rates[0]?.quoteRejected).toMatch(/contradicts itself/);
    expect(result.bestRateId).toBe('');
    expect(result.errors).toEqual([]);
  });
});

/** The answer a live quote server gave for 100 USDC on 2026-12-01. */
function answerContradictorily() {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            total_price: '0.18',
            price: '0.17',
            sell_amount: '100',
            buy_amount: '17',
            fee: { total: '1.00', asset: 'iso4217:BRL' },
          }),
          { status: 200 }
        )
    )
  );
}
