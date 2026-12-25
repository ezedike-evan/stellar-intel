import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Anchor, Corridor, Sep1TomlData } from '@/types';
import { USDC_ASSET } from '@/constants/anchors';

vi.mock('@/lib/stellar/anchors', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/stellar/anchors')>();
  return {
    ...actual,
    getAnchorsByCorridorId: vi.fn(),
    getCorridorById: vi.fn(),
    getCorridorAsset: vi.fn(),
  };
});
vi.mock('@/lib/stellar/sep1', () => ({ resolveAnchor: vi.fn() }));
vi.mock('@/lib/stellar/sep38', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/stellar/sep38')>()),
  assertSep38Capable: vi.fn(),
  getSep38Price: vi.fn(),
}));
vi.mock('@/lib/stellar/sep24', () => ({ getSep24Info: vi.fn() }));
vi.mock('@/lib/stellar/sep6', async (importActual) => {
  const actual = await importActual<typeof import('@/lib/stellar/sep6')>();
  return {
    ...actual,
    getSep6Info: vi.fn(),
  };
});
vi.mock('@/lib/fx/rates', () => ({ getUsdFxRate: vi.fn(), getFxRate: vi.fn() }));
vi.mock('@/lib/stellar/horizon', () => ({ getOrderBook: vi.fn() }));
vi.mock('@/lib/reputation/scores', () => ({
  fetchReputationScores: vi.fn().mockResolvedValue(new Map()),
}));

import { fetchCorridorRates } from '@/lib/stellar/server-rates';
import { getAnchorsByCorridorId, getCorridorById, getCorridorAsset } from '@/lib/stellar/anchors';
import { resolveAnchor } from '@/lib/stellar/sep1';
import { assertSep38Capable, getSep38Price } from '@/lib/stellar/sep38';
import { getSep24Info } from '@/lib/stellar/sep24';
import { getFxRate, getUsdFxRate } from '@/lib/fx/rates';

const corridor: Corridor = {
  id: 'usdc-brl',
  from: 'USDC',
  fromIssuer: null,
  fromPeg: 'USD',
  to: 'BRL',
  countryCode: 'BR',
  countryName: 'Brazil',
};

const anchor = (id: string): Anchor => ({
  id,
  name: id,
  homeDomain: `${id}.example`,
  corridors: ['usdc-brl'],
  assetCode: 'USDC',
  assetIssuer: 'G'.padEnd(56, 'A'),
  seps: ['sep24'],
});

/** Each anchor's SEP-38 `buy_amount` for 100 sold; its toml names it so the mock can tell. */
function quotes(amounts: Record<string, string>) {
  vi.mocked(getAnchorsByCorridorId).mockReturnValue(Object.keys(amounts).map(anchor));
  vi.mocked(resolveAnchor).mockImplementation(
    async (domain) => ({ domain }) as unknown as Sep1TomlData
  );
  vi.mocked(assertSep38Capable).mockImplementation(
    (toml) => (toml as unknown as { domain: string }).domain
  );
  vi.mocked(getSep38Price).mockImplementation(async ({ quoteServer }) => {
    const id = quoteServer.replace('.example', '');
    return { buy_amount: amounts[id] } as Awaited<ReturnType<typeof getSep38Price>>;
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getCorridorById).mockReturnValue(corridor);
  vi.mocked(getCorridorAsset).mockReturnValue({
    code: 'USDC',
    issuer: USDC_ASSET.issuer ?? null,
    peg: 'USD',
  });
  vi.mocked(getFxRate).mockResolvedValue(5.4);
  vi.mocked(getUsdFxRate).mockResolvedValue(5.4);
});

const run = () => fetchCorridorRates('usdc-brl', '100');

describe('market check on corridor rates (#2463)', () => {
  it('never ranks an off-market quote as best', async () => {
    quotes({ a: '1700', b: '530' });
    const { rates, bestRateId } = await run();
    const byId = Object.fromEntries(rates.map((r) => [r.anchorId, r]));

    expect(byId.a).toMatchObject({ offMarket: true, marketDeviationBps: 21481 });
    expect(byId.b).toMatchObject({ offMarket: false, marketDeviationBps: -185 });
    expect(bestRateId).toBe('b');
  });

  it('flags a buy_amount that was multiplied instead of divided', async () => {
    quotes({ zeam: '17' });
    const { rates } = await run();
    expect(rates[0]).toMatchObject({ offMarket: true, marketDeviationBps: -9685 });
  });

  it('keeps the quote when there is no reference', async () => {
    quotes({ a: '530' });
    vi.mocked(getFxRate).mockRejectedValue(new Error('down'));
    vi.mocked(getUsdFxRate).mockRejectedValue(new Error('down'));

    const { rates, bestRateId } = await run();

    expect(rates[0]).toMatchObject({ source: 'sep38', totalReceived: 530 });
    expect(rates[0]!.marketDeviationBps).toBeUndefined();
    expect(bestRateId).toBe('a');
  });

  it('has no best rate when every quote is off market', async () => {
    quotes({ a: '1700', zeam: '17' });
    expect((await run()).bestRateId).toBe('');
  });

  it('carries the fee drag on an indicative estimate', async () => {
    vi.mocked(getAnchorsByCorridorId).mockReturnValue([anchor('a')]);
    vi.mocked(resolveAnchor).mockResolvedValue({
      TRANSFER_SERVER_SEP0024: 'https://a.example/sep24',
      capabilities: { sep6: false },
    } as unknown as Sep1TomlData);
    vi.mocked(assertSep38Capable).mockImplementation(() => {
      throw new Error('no SEP-38');
    });
    vi.mocked(getSep24Info).mockResolvedValue({
      withdraw: { USDC: { enabled: true, fee_percent: 1 } },
    } as unknown as Awaited<ReturnType<typeof getSep24Info>>);

    const { rates } = await run();

    expect(rates[0]).toMatchObject({ offMarket: false, marketDeviationBps: -100 });
  });
});
