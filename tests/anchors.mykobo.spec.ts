import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { ANCHORS, CORRIDORS, VISIBLE_CORRIDORS, ANCHOR_HOME_DOMAINS } from '@/constants/anchors';
import { getAnchorsByCorridorId, isWatchOnly } from '@/lib/stellar/anchors';
import { tomlCurrencies } from '@/lib/stellar/listed-anchors';

const toml = readFileSync(join(__dirname, 'fixtures/watch/mykobo.toml'), 'utf-8');
const TOML_KEYS: Record<string, string> = {
  sep6: 'TRANSFER_SERVER',
  sep10: 'WEB_AUTH_ENDPOINT',
  sep24: 'TRANSFER_SERVER_SEP0024',
  sep31: 'DIRECT_PAYMENT_SERVER',
};

describe('mykobo.co (FO015): watch-only', () => {
  const entries = ANCHORS.filter((a) => a.id === 'mykobo');
  const entry = entries[0]!;

  it('is registered once, as watch-only with no lanes', () => {
    expect(entries).toHaveLength(1);
    expect(entry).toMatchObject({ homeDomain: 'mykobo.co', corridors: [] });
    expect(isWatchOnly(entry)).toBe(true);
    expect(entry.sep31Corridors).toBeUndefined();
    expect(entry.unverifiedCorridors).toBeUndefined();
    expect(entry.seps).toEqual(['sep6', 'sep10', 'sep24', 'sep31']);
    expect(ANCHOR_HOME_DOMAINS['mykobo']).toBe('mykobo.co');
  });

  it('is never routed', () => {
    for (const corridor of CORRIDORS) {
      expect(getAnchorsByCorridorId(corridor.id).map((a) => a.id)).not.toContain('mykobo');
    }
  });

  it('matches its captured toml', () => {
    expect(tomlCurrencies(toml)).toContainEqual(
      expect.objectContaining({ code: 'EURC', issuer: entry.assetIssuer })
    );
    for (const sep of entry.seps ?? []) {
      expect(toml).toMatch(new RegExp(`^\\s*${TOML_KEYS[sep]}\\s*=`, 'm'));
    }
    expect(toml).toMatch(/^\s*TRANSFER_SERVER_SEP0024\s*=.*stellar\.mykobo\.co/m);
  });

  it('leaves usdc-eur to APS Ramp', () => {
    expect(ANCHORS.filter((a) => a.corridors.includes('usdc-eur')).map((a) => a.id)).toEqual([
      'aps',
    ]);
    expect(VISIBLE_CORRIDORS.map((c) => c.id)).toContain('usdc-eur');
  });
});
