/**
 * The rate table's own path, with the real SEP-38 client: a quote server that
 * answers for another amount is never shown as a price and never ranked.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Anchor, Sep1TomlData } from '@/types';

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
          price: '0.18',
          sell_amount: stuck ? '100' : url.searchParams.get('sell_amount'),
          buy_amount: stuck ? '999999' : '1390.00',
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

    const result = await fetchCorridorRates('usdc-brl', '100');

    expect(result.rates).toEqual([]);
    expect(result.bestRateId).toBe('');
    expect(result.errors[0]?.reason).toMatch(/contradicts itself/);
  });
});
