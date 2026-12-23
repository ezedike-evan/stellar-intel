import { describe, expect, it, vi } from 'vitest';
import {
  InMemoryProbeStore,
  probePriceDeviation,
  type PriceDeviationProbeDeps,
} from '@/lib/reputation/probe';
import { getCorridorById } from '@/lib/stellar/anchors';
import { ANCHORS } from '@/constants/anchors';
import type { Anchor } from '@/types';

const corridorId = ANCHORS.find((a) => a.id === 'cowrie')!.corridors[0]!;
const corridor = getCorridorById(corridorId)!;
const anchor: Anchor = { ...ANCHORS.find((a) => a.id === 'cowrie')!, corridors: [corridorId] };

const quote = (sell: string, buy: string, price = '0.17') => ({
  price,
  sell_amount: sell,
  buy_amount: buy,
});

function deps(over: Partial<PriceDeviationProbeDeps> = {}) {
  return {
    fetchToml: async () => ({
      ok: true,
      data: {
        domain: 'a.example',
        ANCHOR_QUOTE_SERVER: 'https://q.example',
        capabilities: { sep38: true },
      },
    }),
    fetchPrice: vi.fn(async () => quote('100', '580')),
    referenceMid: vi.fn(async () => ({ price: 5.85, source: 'fx' })),
    now: () => 0,
    ...over,
  } as unknown as Required<PriceDeviationProbeDeps>;
}

const run = (d: PriceDeviationProbeDeps, a = anchor) =>
  probePriceDeviation(a, new InMemoryProbeStore(), d);

describe('probePriceDeviation', () => {
  it('records a fair quote and asks for the corridor reference', async () => {
    const d = deps();
    const [sample] = await run(d);

    expect(sample).toMatchObject({ reachable: true, value: -85, corridor: corridorId });
    expect(d.referenceMid).toHaveBeenCalledWith(
      { code: corridor.from, issuer: corridor.fromIssuer, peg: corridor.fromPeg },
      corridor.to
    );
  });

  it('flags an off-market quote', async () => {
    const [sample] = await run(deps({ fetchPrice: async () => quote('100', '500') as never }));
    expect(sample).toMatchObject({ reachable: false, failureType: 'mismatch' });
    expect(sample!.error).toContain('quote is -1453 bps from market');
  });

  it('does not blame the anchor when the reference is down', async () => {
    const [sample] = await run(
      deps({
        referenceMid: async () => {
          throw new Error('no feed');
        },
      })
    );
    expect(sample).toMatchObject({ reachable: false, value: null, failureType: 'unknown' });
  });

  it('classifies a failed price call', async () => {
    const [sample] = await run(
      deps({
        fetchPrice: async () => {
          throw new Error('HTTP 502');
        },
      })
    );
    expect(sample).toMatchObject({ reachable: false, failureType: 'http' });
  });

  it('records nothing without a quote server', async () => {
    const d = deps({
      fetchToml: async () =>
        ({ ok: true, data: { domain: 'a.example', capabilities: { sep38: false } } }) as never,
    });
    expect(await run(d)).toEqual([]);
    expect(d.fetchPrice).not.toHaveBeenCalled();
  });

  it('records one sample per corridor', async () => {
    const two = { ...anchor, corridors: [corridorId, corridorId] };
    const samples = await run(deps(), two);
    expect(samples.map((s) => s.corridor)).toEqual([corridorId, corridorId]);
  });

  const zeam = { fetchPrice: async () => quote('100', '17', '0.17') as never };

  it('names an inverted quote', async () => {
    const [sample] = await run(
      deps({ ...zeam, referenceMid: async () => ({ price: 5.8, source: 'fx' }) as never })
    );
    expect(sample).toMatchObject({ failureType: 'mismatch', value: -9707 });
    expect(sample!.error).toMatch(/^quote inverted:/);
  });

  it('names it even when the reference is down', async () => {
    const [sample] = await run(
      deps({
        ...zeam,
        referenceMid: async () => {
          throw new Error('no feed');
        },
      })
    );
    expect(sample).toMatchObject({ failureType: 'mismatch', value: null });
    expect(sample!.error).toMatch(/^quote inverted:/);
  });
});
