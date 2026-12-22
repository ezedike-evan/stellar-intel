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
const KINDS = ['issuer', 'crypto-rails'] as const;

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

  it('records exactly the issuers of the listed assets', () => {
    const listed = new Set(LISTED_ANCHORS.flatMap((e) => e.assets.map((a) => a.issuer)));
    expect(Object.keys(snapshot.homeDomains).sort()).toEqual([...listed].sort());
  });
});

describe.each(KINDS)('homeDomainViolations for a %s listing', (kind) => {
  it('accepts a home_domain equal to any of the listing domains', () => {
    const e = entry({ kind, domains: ['other.example', 'one.example'] });
    expect(homeDomainViolations([e], { [ISSUER_A]: 'one.example' })).toEqual([]);
  });

  it('fails an issuer with no recorded value', () => {
    expect(homeDomainViolations([entry({ kind })], { [ISSUER_B]: 'one.example' })).toEqual([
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
  ])('fails %s', (_name, recorded) => {
    expect(homeDomainViolations([entry({ kind })], { [ISSUER_A]: recorded })).toEqual([
      expect.stringContaining('not one of one.example'),
    ]);
  });

  it('checks every asset, not only the first', () => {
    const e = entry({ kind, assets: [asset(), asset({ code: 'TWO', issuer: ISSUER_B })] });
    expect(
      homeDomainViolations([e], { [ISSUER_A]: 'one.example', [ISSUER_B]: 'two.example' })
    ).toEqual([expect.stringContaining('TWO')]);
  });
});

describe('exceptions', () => {
  it('are not part of the schema', () => {
    const bad = entry({
      assets: [{ ...asset(), homeDomainException: 'why' } as ReturnType<typeof asset>],
    });
    expect(ListedAnchorSchema.safeParse(bad).success).toBe(false);
  });
});
