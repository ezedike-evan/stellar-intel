import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MULTI_PART_SUFFIXES,
  isImpersonation,
  lookalikeOf,
  registrableDomain,
} from '../scripts/lib/impersonation.mjs';

const fixture = JSON.parse(
  readFileSync(join(process.cwd(), 'tests/fixtures/survey/impersonation.json'), 'utf8')
);

describe('impersonation: census positives (ANC050)', () => {
  it('flags all 22 look-alike tomls pointing at other institutions', () => {
    expect(fixture.positives).toHaveLength(22);
    for (const { toml, url } of fixture.positives) {
      expect(isImpersonation(toml, [url]), `${toml} -> ${url}`).toBe(true);
    }
  });
});

describe('impersonation: legitimate rails', () => {
  it('does not flag foreign or same-domain rails', () => {
    for (const { toml, url } of fixture.negatives) {
      expect(isImpersonation(toml, [url]), `${toml} -> ${url}`).toBe(false);
    }
  });

  it('ignores missing or relative endpoint values', () => {
    expect(isImpersonation('anclap.com', [null, undefined, ''])).toBe(false);
    expect(isImpersonation('anclap.com', ['/relative/path'])).toBe(false);
    expect(isImpersonation('anclap.com', [])).toBe(false);
  });
});

describe('impersonation: registrableDomain', () => {
  it('covers every multi-part suffix rule', () => {
    for (const suffix of MULTI_PART_SUFFIXES) {
      expect(registrableDomain(`brand.${suffix}`)).toBe(`brand.${suffix}`);
    }
  });

  it('matches the fixture suffix cases', () => {
    for (const { host, expected } of fixture.suffixes) {
      expect(registrableDomain(host), host).toBe(expected);
    }
  });
});

describe('impersonation: lookalikeOf', () => {
  it('flags every look-alike domain from the fixture', () => {
    for (const domain of fixture.lookalikes) {
      expect(lookalikeOf(domain), domain).not.toBeNull();
    }
  });

  it('does not flag legitimate brand domains or non-brand domains on look-alike suffixes', () => {
    for (const domain of fixture.lookalikeNegatives) {
      expect(lookalikeOf(domain), domain).toBeNull();
    }
  });

  it('returns brand, suffix, and registrable for look-alike domains and subdomains', () => {
    expect(lookalikeOf('ishares.com.de')).toEqual({
      brand: 'ishares',
      suffix: 'com.de',
      registrable: 'ishares.com.de',
    });
    expect(lookalikeOf('metatrader5.com.co')).toEqual({
      brand: 'metatrader5',
      suffix: 'com.co',
      registrable: 'metatrader5.com.co',
    });
    expect(lookalikeOf('etfs.grayscale.co.com')).toEqual({
      brand: 'grayscale',
      suffix: 'co.com',
      registrable: 'grayscale.co.com',
    });
  });

  it('returns null for empty or non-string input', () => {
    expect(lookalikeOf('')).toBeNull();
    expect(lookalikeOf(undefined)).toBeNull();
    expect(lookalikeOf(42)).toBeNull();
  });
});
