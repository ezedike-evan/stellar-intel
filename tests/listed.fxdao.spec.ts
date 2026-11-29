import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { ANCHORS } from '@/constants/anchors';
import { fixtureMismatches, getListedAnchorByDomain } from '@/lib/stellar/listed-anchors';

describe('listed operator: FxDAO', () => {
  const entry = getListedAnchorByDomain('assets.fxdao.io');

  it('is an issuer-only entry, found by every domain', () => {
    expect(entry).toBeDefined();
    expect(entry?.id).toBe('fxdao');
    expect(entry?.kind).toBe('issuer');
    for (const domain of entry?.domains ?? []) {
      expect(getListedAnchorByDomain(domain)).toBe(entry);
    }
  });

  it('lists exactly the four mainnet assets', () => {
    expect(entry?.assets.map((a) => `${a.code}:${a.issuer}`)).toEqual(
      ['USDx', 'EURx', 'GBPx', 'FXG'].map(
        (code) => `${code}:GAVH5ZWACAY2PHPUG4FL3LHHJIYIHOFPSIUGM2KHK25CJWXHAV6QKDMN`
      )
    );
  });

  // The live toml also publishes the four codes under FxDAO's testnet issuer.
  it('does not list the testnet issuer', () => {
    expect(entry?.assets.map((a) => a.issuer)).not.toContain(
      'GBBTSBSV55VUI6KQ32JARRR65HV7AJNOEZR7P5HLNT2EZIXHVDPDA5JW'
    );
  });

  it('matches its stellar.toml fixture', () => {
    const toml = readFileSync('tests/fixtures/listed/fxdao.toml', 'utf8');
    expect(entry && fixtureMismatches(entry, toml)).toEqual([]);
  });

  it('is not a routable anchor', () => {
    const domains = entry?.domains ?? [];
    for (const a of ANCHORS) {
      expect(domains).not.toContain(a.homeDomain);
      if (a.serviceDomain) expect(domains).not.toContain(a.serviceDomain);
    }
  });
});
