import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HORIZON_ASSETS_URL,
  HORIZON_RANGE_STARTS,
  fetchHorizonAssetDomains,
} from '../scripts/lib/discover-horizon.mjs';

const asset = (code, domain, authorized, maintain = 0) => ({
  asset_code: code,
  accounts: { authorized, authorized_to_maintain_liabilities: maintain },
  _links: { toml: { href: domain ? `https://${domain}/.well-known/stellar.toml` : '' } },
});

const page = (records, next) =>
  new Response(
    JSON.stringify({
      _embedded: { records },
      _links: next ? { next: { href: next } } : {},
    }),
    { status: 200 }
  );

const status = (code, headers = {}) => new Response('', { status: code, headers });
const sleep = vi.fn(async () => {});
const cursorOf = (url) => new URL(url).searchParams.get('cursor');
const scan = (fetchImpl, opts = {}) =>
  fetchHorizonAssetDomains({ fetchImpl, sleep, rangeStarts: ['0'], ...opts });

beforeEach(() => {
  sleep.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('fetchHorizonAssetDomains', () => {
  it('keeps an asset at exactly minTrustlines and drops one below, counting both kinds', async () => {
    const rows = await scan(async () =>
      page([asset('A', 'at.example', 60, 40), asset('B', 'below.example', 99)])
    );

    expect(rows).toEqual([{ domain: 'at.example', sources: ['horizon-assets'] }]);
  });

  it('returns one lower-cased row per domain, sorted', async () => {
    const rows = await scan(async () =>
      page([
        asset('A', 'z.example', 500),
        asset('B', 'Shared.Example', 500),
        asset('C', 'shared.example', 500),
      ])
    );

    expect(rows.map((r) => r.domain)).toEqual(['shared.example', 'z.example']);
  });

  it('skips an asset with no usable toml link', async () => {
    const rows = await scan(async () =>
      page([asset('A', '', 500), { asset_code: 'B', accounts: { authorized: 500 } }])
    );

    expect(rows).toEqual([]);
  });

  it('follows next links until an empty page', async () => {
    const next = `${HORIZON_ASSETS_URL}&cursor=second`;
    const fetchImpl = vi.fn(async (url) => {
      if (cursorOf(url) === null) return page([asset('A', 'one.example', 500)], next);
      if (cursorOf(url) === 'second') {
        return page([asset('B', 'two.example', 500)], `${HORIZON_ASSETS_URL}&cursor=third`);
      }
      return page([]);
    });

    const rows = await scan(fetchImpl);

    expect(rows.map((r) => r.domain)).toEqual(['one.example', 'two.example']);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('ends a range by code with case ignored, as Horizon sorts', async () => {
    // Horizon returns "a", "A", "Ab", "b": a case-sensitive end would stop at "a" >= "B".
    const fetchImpl = vi.fn(async (url) => {
      const cursor = cursorOf(url);
      if (cursor === null) {
        return page(
          [
            asset('a', 'lower.example', 500),
            asset('A', 'upper.example', 500),
            asset('Ab', 'mixed.example', 500),
            asset('b', 'next-range.example', 500),
          ],
          `${HORIZON_ASSETS_URL}&cursor=never`
        );
      }
      if (cursor.startsWith('b_')) return page([asset('B', 'from-b.example', 500)]);
      throw new Error(`unexpected cursor ${cursor}`);
    });

    const rows = await scan(fetchImpl, { rangeStarts: ['a', 'b'] });

    expect(rows.map((r) => r.domain)).toEqual([
      'from-b.example',
      'lower.example',
      'mixed.example',
      'upper.example',
    ]);
  });

  it('waits as long as Horizon asks after a 429, then carries on', async () => {
    const answers = [
      status(429, { 'retry-after': '7' }),
      page([asset('A', 'after-wait.example', 500)]),
    ];

    const rows = await scan(async () => answers.shift());

    expect(sleep).toHaveBeenCalledExactlyOnceWith(7000);
    expect(rows).toHaveLength(1);
  });

  it('warns about a range that keeps failing and returns the others', async () => {
    const rows = await scan(
      async (url) =>
        cursorOf(url) === null ? page([asset('A', 'kept.example', 500)]) : status(500),
      { rangeStarts: ['0', 'm'] }
    );

    expect(rows.map((r) => r.domain)).toEqual(['kept.example']);
    expect(console.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('HTTP 500'));
  });

  it('throws when every range fails, and does not retry a 400', async () => {
    const fetchImpl = vi.fn(async () => status(400));

    await expect(scan(fetchImpl)).rejects.toThrow('horizon assets fetch failed: HTTP 400');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('starts ranges in the order Horizon sorts, from the top of the list', () => {
    expect(HORIZON_RANGE_STARTS[0]).toBe('0');
    expect([...HORIZON_RANGE_STARTS].sort()).toEqual(HORIZON_RANGE_STARTS);
    expect(new Set(HORIZON_RANGE_STARTS).size).toBe(HORIZON_RANGE_STARTS.length);
    for (const start of HORIZON_RANGE_STARTS) expect(start).toMatch(/^[0-9a-z]{1,2}$/);
  });
});
