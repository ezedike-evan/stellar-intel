import { describe, it, expect } from 'vitest';
import { LISTED_ANCHORS } from '@/constants/listed-anchors';
import { ListedAnchorSchema } from '@/lib/stellar/listed-anchor-schema';
import { homeDomainViolations } from '@/lib/stellar/listed-anchors';
import type { ListedAnchor } from '@/types';
// A dated snapshot of Horizon mainnet, so this needs no network.
// Refresh: node scripts/record-listed-home-domains.mjs
import snapshot from './fixtures/listed/issuer-home-domains.json';

const ISSUER_A = 'GCBNWTCCMC32UHZ5OCC2PNMFDGXRVPA7MFFBFFTCVW77SX5PMRB7Q4BY';
const ISSUER_B = 'GAIUGZZZSL47BKH27SUDZESZELFJDPE2UM52RACOSFJ7BIVBGKUEJSUZ';

const asset = (over: Partial<ListedAnchor['assets'][number]> = {}) => ({
  code: 'ONE',
  issuer: ISSUER_A,
  anchorAssetType: null,
  anchorAsset: null,
  ...over,
});
const entry = (over: Partial<ListedAnchor> = {}): ListedAnchor => ({
  id: 'one',
  name: 'One',
  kind: 'issuer',
  domains: ['one.example'],
  orgUrl: null,
  verifiedAt: '2026-09-23',
  assets: [asset()],
  ...over,
});

describe('listed issuers point back to the listing', () => {
  it('holds for the committed registry and the recorded snapshot', () => {
    expect(homeDomainViolations(LISTED_ANCHORS, snapshot.homeDomains)).toEqual([]);
  });

  it('records when and where the values were read', () => {
    expect(snapshot.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(snapshot.source).toBe('https://horizon.stellar.org');
  });

  it('has exactly one exception, digitra', () => {
    const excepted = LISTED_ANCHORS.filter((e) =>
      e.assets.some((a) => a.homeDomainException !== undefined)
    ).map((e) => e.id);
    expect(excepted).toEqual(['digitra']);
  });
});

describe('homeDomainViolations', () => {
  it('accepts a home_domain equal to any of the listing domains', () => {
    const e = entry({ domains: ['other.example', 'one.example'] });
    expect(homeDomainViolations([e], { [ISSUER_A]: 'one.example' })).toEqual([]);
  });

  it('fails an issuer with no recorded value, even with a reason', () => {
    const e = entry({ assets: [asset({ homeDomainException: 'why' })] });
    expect(homeDomainViolations([e], { [ISSUER_B]: 'one.example' })).toEqual([
      expect.stringContaining('no recorded home_domain'),
    ]);
  });

  it.each([
    ['another domain', 'two.example'],
    ['a www form of the domain', 'www.one.example'],
    ['a subdomain', 'assets.one.example'],
    ['a parent domain', 'example'],
    ['a different case', 'One.example'],
    ['no home_domain at all', null],
  ])('fails %s without a reason', (_name, recorded) => {
    expect(homeDomainViolations([entry()], { [ISSUER_A]: recorded })).toEqual([
      expect.stringContaining('no homeDomainException'),
    ]);
  });

  it('accepts a mismatch that states why', () => {
    const e = entry({ assets: [asset({ homeDomainException: 'why' })] });
    expect(homeDomainViolations([e], { [ISSUER_A]: 'two.example' })).toEqual([]);
  });

  it('fails a reason that is no longer needed', () => {
    const e = entry({ assets: [asset({ homeDomainException: 'why' })] });
    expect(homeDomainViolations([e], { [ISSUER_A]: 'one.example' })).toEqual([
      expect.stringContaining('stale homeDomainException'),
    ]);
  });

  it('checks every asset, not only the first', () => {
    const e = entry({ assets: [asset(), asset({ code: 'TWO', issuer: ISSUER_B })] });
    expect(
      homeDomainViolations([e], { [ISSUER_A]: 'one.example', [ISSUER_B]: 'two.example' })
    ).toEqual([expect.stringContaining('TWO')]);
  });

  it('does not apply to crypto-rails listings', () => {
    expect(homeDomainViolations([entry({ kind: 'crypto-rails' })], {})).toEqual([]);
  });
});

describe('homeDomainException in the schema', () => {
  const rail = {
    sep: 'sep24',
    transferServer: 'https://api.one.example/sep24',
    depositAssets: ['ONE'],
    withdrawAssets: [],
    withdrawTypes: [],
  };

  it('is allowed on an issuer asset and kept', () => {
    const parsed = ListedAnchorSchema.parse(
      entry({ assets: [asset({ homeDomainException: 'why' })] })
    );
    expect(parsed.assets[0]).toHaveProperty('homeDomainException', 'why');
  });

  it('must not be empty', () => {
    const bad = entry({ assets: [asset({ homeDomainException: '' })] });
    expect(ListedAnchorSchema.safeParse(bad).success).toBe(false);
  });

  it('still rejects unknown asset keys', () => {
    const bad = entry({ assets: [{ ...asset(), extra: 1 } as ReturnType<typeof asset>] });
    expect(ListedAnchorSchema.safeParse(bad).success).toBe(false);
  });

  it('is rejected on crypto-rails, where nothing checks it', () => {
    const bad = {
      ...entry({ assets: [asset({ homeDomainException: 'why' })] }),
      kind: 'crypto-rails',
      cryptoRails: [rail],
    };
    expect(ListedAnchorSchema.safeParse(bad).success).toBe(false);
  });
});
