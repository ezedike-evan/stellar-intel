import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { ANCHORS, CORRIDORS } from '@/constants/anchors';
import { getAnchorsByCorridorId, isWatchOnly } from '@/lib/stellar/anchors';
import { tomlCurrencies } from '@/lib/stellar/listed-anchors';

const toml = readFileSync(join(__dirname, 'fixtures/watch/anclap.toml'), 'utf-8');
const TOML_KEYS: Record<string, string> = {
  sep6: 'TRANSFER_SERVER',
  sep10: 'WEB_AUTH_ENDPOINT',
  sep24: 'TRANSFER_SERVER_SEP0024',
};

describe('Anclap anchor: watch-only', () => {
  const entries = ANCHORS.filter((a) => a.id === 'anclap');
  const anclap = entries[0]!;

  it('is registered once, at the home domain its issuer accounts name', () => {
    expect(entries).toHaveLength(1);
    expect(anclap.homeDomain).toBe('api.anclap.com');
  });

  // Lanes off since 2026-12-01, probed again since 2026-12-30. See
  // tests/anclap-perahub-switched-off.spec.tsx for what that refuses and still reads.
  it('is watched and probed, and serves no corridor: ars-ars and pen-pen are retired', () => {
    expect(isWatchOnly(anclap)).toBe(true);
    expect(anclap.healthChecksOff).toBeUndefined();
    expect(anclap.corridors).toEqual([]);
    expect(anclap.retiredCorridors).toEqual(['ars-ars', 'pen-pen']);
  });

  it('is never routed', () => {
    for (const corridor of CORRIDORS) {
      expect(getAnchorsByCorridorId(corridor.id).map((a) => a.id)).not.toContain('anclap');
    }
  });

  it('matches its captured toml', () => {
    expect(anclap.assetCode).toBe('ARS');
    expect(anclap.assetIssuer).toBe('GCYE7C77EB5AWAA25R5XMWNI2EDOKTTFTTPZKM2SR5DI4B4WFD52DARS');
    expect(tomlCurrencies(toml)).toContainEqual(
      expect.objectContaining({ code: 'ARS', issuer: anclap.assetIssuer })
    );
    expect(anclap.seps).toEqual(['sep6', 'sep10', 'sep24']);
    for (const sep of anclap.seps ?? []) {
      expect(toml).toMatch(new RegExp(`^\\s*${TOML_KEYS[sep]}\\s*=`, 'm'));
    }
  });

  it.each(['ars-ars', 'pen-pen'])('%s still exists in the CORRIDORS list', (id) => {
    expect(CORRIDORS.some((c) => c.id === id)).toBe(true);
  });
});
