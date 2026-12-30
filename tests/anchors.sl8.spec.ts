import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { ANCHORS, CORRIDORS } from '@/constants/anchors';
import { getAnchorsByCorridorId, isWatchOnly } from '@/lib/stellar/anchors';
import { getListedAnchorByDomain, tomlCurrencies } from '@/lib/stellar/listed-anchors';

const toml = readFileSync(join(__dirname, 'fixtures/watch/sl8.toml'), 'utf-8');
const TOML_KEYS: Record<string, string> = {
  sep6: 'TRANSFER_SERVER',
  sep10: 'WEB_AUTH_ENDPOINT',
  sep24: 'TRANSFER_SERVER_SEP0024',
};
/** The value the captured toml gives a top-level key. */
const tomlValue = (key: string) => new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, 'm').exec(toml)?.[1];

describe('sl8.online (FO023): watch-only', () => {
  const entries = ANCHORS.filter((a) => a.id === 'sl8');
  const entry = entries[0]!;

  it('is registered once, as watch-only with no lanes', () => {
    expect(entries).toHaveLength(1);
    expect(entry).toMatchObject({ homeDomain: 'sl8.online', corridors: [] });
    expect(isWatchOnly(entry)).toBe(true);
    expect(entry.sep31Corridors).toBeUndefined();
    expect(entry.unverifiedCorridors).toBeUndefined();
    expect(entry.seps).toEqual(['sep6', 'sep10', 'sep24']);
  });

  it('is never routed', () => {
    for (const corridor of CORRIDORS) {
      expect(getAnchorsByCorridorId(corridor.id).map((a) => a.id)).not.toContain('sl8');
    }
  });

  it('matches its captured toml', () => {
    expect(tomlCurrencies(toml)).toContainEqual(
      expect.objectContaining({ code: 'SLX', issuer: entry.assetIssuer })
    );
    for (const sep of entry.seps ?? []) {
      expect(toml).toMatch(new RegExp(`^\\s*${TOML_KEYS[sep]}\\s*=`, 'm'));
    }
    expect(tomlValue('TRANSFER_SERVER')).toBe('https://stellar.sl8.online/sep6');
  });

  it('is no longer a listed-only operator', () => {
    expect(getListedAnchorByDomain('sl8.online')).toBeUndefined();
  });
});
