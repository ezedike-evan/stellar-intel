import { describe, it, expect, vi } from 'vitest';
import { probeSep38Prices, type QuoteHistorySink } from '@/lib/reputation/probe';
import { createReputationStore } from '@/lib/reputation/store';
import type { Anchor, Sep1TomlData, Sep38IndicativePrice } from '@/types';
import type { QuoteHistoryRow } from '@/types/reputation';

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('@/lib/logger', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/logger')>()),
  getLogger: () => ({ warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

// A minimal anchor serving the real registry corridors usdc-ngn (NGN) and
// usdc-kes (KES), so corridor→payout-currency resolution uses the real table.
const anchor = (over: Partial<Anchor> = {}): Anchor =>
  ({
    id: 'zeam',
    name: 'Zeam',
    homeDomain: 'zeam.example',
    corridors: ['usdc-ngn', 'usdc-kes'],
    assetCode: 'USDC',
    assetIssuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVV',
    ...over,
  }) as Anchor;

const tomlWithQuoteServer = (domain: string, quoteServer: string | undefined): Sep1TomlData =>
  ({
    domain,
    ANCHOR_QUOTE_SERVER: quoteServer,
    capabilities: { sep38: Boolean(quoteServer) },
  }) as unknown as Sep1TomlData;

const price = (buyAsset: string, p: string, total: string): Sep38IndicativePrice =>
  ({ asset: buyAsset, buy_asset: buyAsset, price: p, total_price: total }) as Sep38IndicativePrice;

function collectingSink(): { sink: QuoteHistorySink; rows: QuoteHistoryRow[] } {
  const rows: QuoteHistoryRow[] = [];
  return {
    rows,
    sink: {
      recordQuote: async (row) => {
        rows.push(row);
      },
    },
  };
}

const NOW = Date.parse('2026-10-20T12:00:00.000Z');

/** Keeps the probe off the live FX provider in tests that are not about the reference. */
const stubReference = vi.fn().mockResolvedValue({ price: 1600, source: 'fx' });

describe('probeSep38Prices (Q38013 / #1509)', () => {
  it('writes rows only for buy assets matching the anchor corridors', async () => {
    const { sink, rows } = collectingSink();
    const getPrices = vi.fn().mockResolvedValue([
      price('iso4217:NGN', '1601.5', '160150'),
      price('iso4217:KES', '129.4', '12940'),
      price('iso4217:EUR', '0.9', '90'), // no corridor pays out EUR: dropped
    ]);

    const returned = await probeSep38Prices(
      [anchor()],
      sink,
      {
        resolveToml: vi.fn().mockResolvedValue({
          ok: true,
          data: tomlWithQuoteServer('zeam.example', 'https://quotes.zeam.example'),
        }),
        getPrices,
        now: () => NOW,
        referenceMid: stubReference,
      },
      '100'
    );

    expect(rows.map((r) => r.buyAsset).sort()).toEqual(['iso4217:KES', 'iso4217:NGN']);
    expect(returned).toEqual(rows);
    const ngn = rows.find((r) => r.buyAsset === 'iso4217:NGN');
    expect(ngn).toMatchObject({
      anchorId: 'zeam',
      corridor: 'usdc-ngn',
      sellAsset: `stellar:USDC:${anchor().assetIssuer}`,
      sellAmount: '100',
      price: '1601.5',
      totalPrice: '160150',
      source: 'sep38-prices',
      observedAt: new Date(NOW).toISOString(),
    });
    expect(getPrices).toHaveBeenCalledWith('https://quotes.zeam.example', {
      sell_asset: `stellar:USDC:${anchor().assetIssuer}`,
      sell_amount: '100',
    });
  });

  it('skips anchors without SEP-38 silently', async () => {
    const { sink, rows } = collectingSink();
    const getPrices = vi.fn();

    const returned = await probeSep38Prices([anchor({ id: 'no-quotes' })], sink, {
      resolveToml: vi
        .fn()
        .mockResolvedValue({ ok: true, data: tomlWithQuoteServer('zeam.example', undefined) }),
      getPrices,
      now: () => NOW,
      referenceMid: stubReference,
    });

    expect(returned).toEqual([]);
    expect(rows).toEqual([]);
    expect(getPrices).not.toHaveBeenCalled();
  });

  it('a /prices failure on one anchor does not abort the sweep', async () => {
    const { sink, rows } = collectingSink();
    const toml = (domain: string) => ({
      ok: true as const,
      data: tomlWithQuoteServer(domain, `https://quotes.${domain}`),
    });
    const getPrices = vi
      .fn()
      .mockRejectedValueOnce(new Error('quote server down (simulated)'))
      .mockResolvedValueOnce([price('iso4217:NGN', '1600', '160000')]);

    const returned = await probeSep38Prices(
      [anchor({ id: 'broken' }), anchor({ id: 'healthy' })],
      sink,
      {
        resolveToml: vi.fn((domain: string) => Promise.resolve(toml(domain))),
        getPrices,
        now: () => NOW,
        referenceMid: stubReference,
      }
    );

    expect(returned).toHaveLength(1);
    expect(rows[0]?.anchorId).toBe('healthy');
  });

  it('an unavailable toml is logged as a skip, not thrown', async () => {
    const { sink, rows } = collectingSink();
    const returned = await probeSep38Prices([anchor({ id: 'unreachable' })], sink, {
      resolveToml: vi.fn().mockResolvedValue({ ok: false, error: 'timeout (simulated)' }),
      getPrices: vi.fn(),
      now: () => NOW,
      referenceMid: stubReference,
    });
    expect(returned).toEqual([]);
    expect(rows).toEqual([]);
  });

  it('counts reflect the recorded rows', async () => {
    const { sink, rows } = collectingSink();
    const returned = await probeSep38Prices([anchor()], sink, {
      resolveToml: vi.fn().mockResolvedValue({
        ok: true,
        data: tomlWithQuoteServer('zeam.example', 'https://quotes.zeam.example'),
      }),
      getPrices: vi
        .fn()
        .mockResolvedValue([
          price('iso4217:NGN', '1600', '160000'),
          price('iso4217:KES', '129', '12900'),
        ]),
      now: () => NOW,
      referenceMid: stubReference,
    });
    expect(returned).toHaveLength(2);
    expect(rows).toHaveLength(2);
  });
  it('writes durable rows into the real store', async () => {
    const store = createReputationStore({ backend: 'memory' });
    await probeSep38Prices([anchor()], store, {
      resolveToml: vi.fn().mockResolvedValue({
        ok: true,
        data: tomlWithQuoteServer('zeam.example', 'https://quotes.zeam.example'),
      }),
      getPrices: vi.fn().mockResolvedValue([price('iso4217:NGN', '1600', '160000')]),
      now: () => NOW,
      referenceMid: stubReference,
    });

    expect(await store.queryQuotes({ anchorId: 'zeam', corridor: 'usdc-ngn' })).toHaveLength(1);
    await store.close();
  });

  it('a rejected write is skipped, not thrown, and is not counted', async () => {
    const sink: QuoteHistorySink = {
      recordQuote: vi.fn().mockRejectedValue(new Error('store down')),
    };
    const returned = await probeSep38Prices([anchor()], sink, {
      resolveToml: vi.fn().mockResolvedValue({
        ok: true,
        data: tomlWithQuoteServer('zeam.example', 'https://quotes.zeam.example'),
      }),
      getPrices: vi.fn().mockResolvedValue([price('iso4217:NGN', '1600', '160000')]),
      now: () => NOW,
      referenceMid: stubReference,
    });

    expect(returned).toEqual([]);
  });

  describe('reference mid stored with each sample', () => {
    const deps = (referenceMid: unknown) => ({
      resolveToml: vi.fn().mockResolvedValue({
        ok: true,
        data: tomlWithQuoteServer('zeam.example', 'https://quotes.zeam.example'),
      }),
      getPrices: vi
        .fn()
        .mockResolvedValue([
          price('iso4217:NGN', '1601.5', '160150'),
          price('iso4217:NGN', '1590', '159000'),
          price('iso4217:KES', '129.4', '12940'),
        ]),
      now: () => NOW,
      referenceMid: referenceMid as never,
    });

    it('carries the reference mid and its source on every row', async () => {
      const { sink, rows } = collectingSink();
      const referenceMid = vi.fn().mockResolvedValue({ price: 5.4, source: 'fx' });

      await probeSep38Prices([anchor()], sink, deps(referenceMid));

      expect(rows).toHaveLength(3);
      for (const r of rows) {
        expect(r).toMatchObject({ referenceMid: '5.4', referenceSource: 'fx' });
      }
    });

    it('asks once per anchor and corridor, not once per price', async () => {
      const { sink } = collectingSink();
      const referenceMid = vi.fn().mockResolvedValue({ price: 1500, source: 'sdex+fx' });

      await probeSep38Prices([anchor()], sink, deps(referenceMid));

      // two NGN prices and one KES price: still one call per corridor
      expect(referenceMid).toHaveBeenCalledTimes(2);
      const fiat = referenceMid.mock.calls.map((c) => c[1]).sort();
      expect(fiat).toEqual(['KES', 'NGN']);
      expect(referenceMid).toHaveBeenCalledWith(
        { code: 'USDC', issuer: anchor().assetIssuer, peg: null },
        'NGN'
      );
    });

    it('passes the corridor peg for a non-USD sell asset', async () => {
      const { sink } = collectingSink();
      const referenceMid = vi.fn().mockResolvedValue({ price: 1, source: 'fx' });

      await probeSep38Prices([anchor({ assetCode: 'NGNT', corridors: ['ngnt-ngn'] })], sink, {
        ...deps(referenceMid),
        getPrices: vi.fn().mockResolvedValue([price('iso4217:NGN', '1', '100')]),
      });

      expect(referenceMid).toHaveBeenCalledTimes(1);
      expect(referenceMid.mock.calls[0]?.[0]).toMatchObject({ code: 'NGNT', peg: 'NGN' });
      expect(referenceMid.mock.calls[0]?.[1]).toBe('NGN');
    });

    it('does not ask for a reference when no price matches the corridor', async () => {
      const { sink, rows } = collectingSink();
      const referenceMid = vi.fn().mockResolvedValue({ price: 1, source: 'fx' });

      await probeSep38Prices([anchor()], sink, {
        ...deps(referenceMid),
        getPrices: vi.fn().mockResolvedValue([price('iso4217:EUR', '0.9', '90')]),
      });

      expect(rows).toEqual([]);
      expect(referenceMid).not.toHaveBeenCalled();
    });

    it('still records the rows with null when the reference fails, and logs the warning', async () => {
      const { sink, rows } = collectingSink();
      const referenceMid = vi.fn().mockRejectedValue(new Error('FX sources disagree'));
      warn.mockClear();

      await probeSep38Prices([anchor()], sink, deps(referenceMid));

      expect(rows).toHaveLength(3);
      for (const r of rows) {
        expect(r.referenceMid).toBeNull();
        expect(r.referenceSource).toBeNull();
      }
      const reasons = warn.mock.calls
        .map(
          ([fields]) =>
            fields as { event?: string; anchorId?: string; corridor?: string; error?: string }
        )
        .filter((f) => f.event === 'probe.sep38prices.reference_unavailable');
      expect(reasons.map((f) => f.corridor).sort()).toEqual(['usdc-kes', 'usdc-ngn']);
      expect(reasons[0]).toMatchObject({ anchorId: 'zeam', error: 'FX sources disagree' });
    });

    it('treats a reference that is not a positive number as unavailable', async () => {
      for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
        const { sink, rows } = collectingSink();
        await probeSep38Prices(
          [anchor()],
          sink,
          deps(vi.fn().mockResolvedValue({ price: bad, source: 'fx' }))
        );
        expect(rows).toHaveLength(3);
        expect(rows.every((r) => r.referenceMid === null && r.referenceSource === null)).toBe(true);
      }
    });

    it('writes a tiny reference as a plain decimal the store accepts', async () => {
      const store = createReputationStore({ backend: 'memory' });
      await probeSep38Prices(
        [anchor()],
        store,
        deps(vi.fn().mockResolvedValue({ price: 1e-7, source: 'fx' }))
      );

      const [first] = await store.queryQuotes({ corridor: 'usdc-ngn' });
      expect(first?.referenceMid).toBe('0.0000001');
      await store.close();
    });
  });
});
