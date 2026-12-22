import { describe, it, expect, vi } from 'vitest';
import type { Anchor } from '@/types';
import {
  ANCHORS,
  CORRIDORS,
  getAnchorById,
  getAnchorsByCorridorId,
  getDepositCapableAnchors,
  getCorridorById,
  isValidCorridorId,
  transferCapable,
  isSep31Only,
  getTrackedAnchors,
  ROUTABLE_SEPS,
  isWatchOnly,
} from '@/lib/stellar/anchors';

// These specs pin registry behaviour, not tonight's outages: the nightly ledger
// can flag any anchor degraded, which hides it from its corridors.
vi.mock('@/constants/anchor-health.json', () => ({
  default: { thresholdNights: 3, updatedAt: '2026-01-01T00:00:00.000Z', anchors: {} },
}));

describe('ANCHORS', () => {
  it('contains MoneyGram, Cowrie, Anclap, and nTokens', () => {
    const ids = ANCHORS.map((a) => a.id);
    expect(ids).toContain('moneygram');
    expect(ids).toContain('cowrie');
    expect(ids).toContain('anclap');
    expect(ids).toContain('ntokens');
    expect(ids.length).toBeGreaterThanOrEqual(4);
  });

  it('MoneyGram covers all five primary corridors', () => {
    const mg = ANCHORS.find((a) => a.id === 'moneygram')!;
    expect(mg.corridors).toContain('usdc-ngn');
    expect(mg.corridors).toContain('usdc-kes');
    expect(mg.corridors).toContain('usdc-ghs');
    expect(mg.corridors).toContain('usdc-mxn');
    expect(mg.corridors).toContain('usdc-brl');
  });
});

describe('CORRIDORS', () => {
  it('contains at least 9 corridors', () => {
    expect(CORRIDORS.length).toBeGreaterThanOrEqual(9);
  });

  it('contains the expected corridor IDs', () => {
    const ids = CORRIDORS.map((c) => c.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'usdc-ngn',
        'usdc-kes',
        'usdc-ghs',
        'usdc-mxn',
        'usdc-brl',
        'usdc-ars',
        'usdc-pen',
        'usdc-eur',
        'ars-ars',
        'pen-pen',
      ])
    );
  });
});

describe('getAnchorById', () => {
  it('returns the MoneyGram anchor', () => {
    const anchor = getAnchorById('moneygram');
    expect(anchor.id).toBe('moneygram');
    expect(anchor.homeDomain).toBe('stellar.moneygram.com');
  });

  it('returns the Cowrie anchor', () => {
    const anchor = getAnchorById('cowrie');
    expect(anchor.id).toBe('cowrie');
    expect(anchor.homeDomain).toBe('cowrie.exchange');
  });

  it('throws a descriptive error for an unknown id', () => {
    expect(() => getAnchorById('unknown')).toThrow(/Unknown anchor.*"unknown"/);
  });
});

describe('getAnchorsByCorridorId', () => {
  it('returns Cowrie for ngnt-ngn', () => {
    const ids = getAnchorsByCorridorId('ngnt-ngn').map((a) => a.id);
    expect(ids).toEqual(['cowrie']);
  });

  it('returns MoneyGram but not Cowrie or NGNC for usdc-ngn', () => {
    const ids = getAnchorsByCorridorId('usdc-ngn').map((a) => a.id);
    expect(ids).toContain('moneygram');
    expect(ids).not.toContain('cowrie');
    expect(ids).not.toContain('ngnc');
  });

  it('returns NGNC for ngnc-ngn', () => {
    const anchors = getAnchorsByCorridorId('ngnc-ngn');
    const ids = anchors.map((a) => a.id);
    expect(ids).toEqual(['ngnc']);
  });

  it('returns MoneyGram for usdc-kes', () => {
    const anchors = getAnchorsByCorridorId('usdc-kes');
    const ids = anchors.map((a) => a.id);
    expect(ids).toEqual(['moneygram']);
  });

  it('returns only MoneyGram for usdc-mxn', () => {
    const anchors = getAnchorsByCorridorId('usdc-mxn');
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.id).toBe('moneygram');
  });

  it('returns no anchor for ars-ars or pen-pen: Anclap is switched off (2026-12-01)', () => {
    expect(getAnchorsByCorridorId('ars-ars')).toEqual([]);
    expect(getAnchorsByCorridorId('pen-pen')).toEqual([]);
  });

  it('returns an empty array for an unknown corridor', () => {
    expect(getAnchorsByCorridorId('usdc-xyz')).toEqual([]);
  });
});

describe('getDepositCapableAnchors', () => {
  it('excludes an anchor with depositEnabled: false while getAnchorsByCorridorId includes it', () => {
    const moneygram = getAnchorById('moneygram');
    const original = moneygram.depositEnabled;
    moneygram.depositEnabled = false;
    try {
      expect(getAnchorsByCorridorId('usdc-mxn').map((a) => a.id)).toContain('moneygram');
      expect(getDepositCapableAnchors('usdc-mxn')).toEqual([]);
    } finally {
      if (original === undefined) delete moneygram.depositEnabled;
      else moneygram.depositEnabled = original;
    }
  });

  it('returns deposit-capable anchors for usdc-ngn', () => {
    const depositCapable = getDepositCapableAnchors('usdc-ngn');
    const ids = depositCapable.map((a) => a.id);
    expect(ids).toContain('moneygram');
    expect(ids).not.toContain('cowrie'); // cowrie now serves ngnt-ngn (#1274)
    expect(ids).not.toContain('ngnc'); // ngnc now serves ngnc-ngn, not usdc-ngn (#1275)
  });

  it('returns an empty array for an unknown corridor', () => {
    expect(getDepositCapableAnchors('usdc-xyz')).toEqual([]);
  });
});

describe('getCorridorById', () => {
  it('returns the Nigeria corridor', () => {
    const corridor = getCorridorById('usdc-ngn');
    expect(corridor.to).toBe('NGN');
    expect(corridor.countryCode).toBe('NG');
  });

  it('returns the Argentina corridor', () => {
    const corridor = getCorridorById('usdc-ars');
    expect(corridor.to).toBe('ARS');
    expect(corridor.countryCode).toBe('AR');
  });

  it('throws a descriptive error for an unknown id', () => {
    expect(() => getCorridorById('unknown')).toThrow(/Unknown corridor.*"unknown"/);
  });
});

describe('isValidCorridorId', () => {
  it('returns true for usdc-ngn', () => {
    expect(isValidCorridorId('usdc-ngn')).toBe(true);
  });

  it('returns true for usdc-ars', () => {
    expect(isValidCorridorId('usdc-ars')).toBe(true);
  });

  it('returns false for an invalid id', () => {
    expect(isValidCorridorId('invalid')).toBe(false);
  });

  it('returns false for an empty string', () => {
    expect(isValidCorridorId('')).toBe(false);
  });
});

describe('transferCapable', () => {
  const issuerOnly: Anchor = {
    id: 'x',
    name: 'x',
    homeDomain: 'x',
    corridors: [],
    assetCode: 'x',
    assetIssuer: 'x',
    seps: ['sep10'],
  };

  it('returns false for an issuer-only anchor (SEP-10 auth only)', () => {
    expect(transferCapable(issuerOnly)).toBe(false);
  });

  it('returns true for an anchor with SEP-6', () => {
    expect(transferCapable({ ...issuerOnly, seps: ['sep10', 'sep6'] })).toBe(true);
  });

  it('returns true for an anchor with SEP-24', () => {
    expect(transferCapable({ ...issuerOnly, seps: ['sep10', 'sep24'] })).toBe(true);
  });

  it('returns false for a SEP-31-only anchor (tracked for health, not routed)', () => {
    expect(transferCapable({ ...issuerOnly, seps: ['sep10', 'sep31'] })).toBe(false);
  });

  it('returns false when seps is undefined', () => {
    const { seps: _, ...noSeps } = issuerOnly;
    expect(transferCapable(noSeps as Anchor)).toBe(false);
  });
});

describe('isSep31Only', () => {
  const baseAnchor: Anchor = {
    id: 'perahub',
    name: 'PeraHub',
    homeDomain: 'perahub.com.ph',
    corridors: [],
    assetCode: 'PHP',
    assetIssuer: 'G...',
  };

  it('returns true for an anchor with SEP-31 and no SEP-6/SEP-24', () => {
    expect(isSep31Only({ ...baseAnchor, seps: ['sep10', 'sep31'] })).toBe(true);
    expect(isSep31Only({ ...baseAnchor, seps: ['sep31'] })).toBe(true);
  });

  it('returns false for an anchor with SEP-6 or SEP-24 in addition to SEP-31', () => {
    expect(isSep31Only({ ...baseAnchor, seps: ['sep6', 'sep31'] })).toBe(false);
    expect(isSep31Only({ ...baseAnchor, seps: ['sep24', 'sep31'] })).toBe(false);
  });

  it('returns false for an anchor with no SEP-31', () => {
    expect(isSep31Only({ ...baseAnchor, seps: ['sep10', 'sep24'] })).toBe(false);
    expect(isSep31Only({ ...baseAnchor, seps: ['sep10'] })).toBe(false);
    expect(isSep31Only(baseAnchor)).toBe(false);
  });
});

describe('getTrackedAnchors', () => {
  it('returns all anchors in ANCHORS', () => {
    const tracked = getTrackedAnchors();
    expect(tracked).toEqual(ANCHORS);
    expect(tracked.length).toBe(ANCHORS.length);
  });
});

describe('getAnchorsByCorridorId excludes non-routable anchors', () => {
  it('returns only transfer-capable anchors for usdc-ngn', () => {
    const results = getAnchorsByCorridorId('usdc-ngn');
    for (const anchor of results) {
      expect(transferCapable(anchor)).toBe(true);
    }
  });

  it('does not include anchors lacking transfer SEPs', () => {
    const results = getAnchorsByCorridorId('usdc-ngn');
    const ids = results.map((a) => a.id);
    expect(ids).toContain('moneygram');
    expect(ids).not.toContain('cowrie');
  });

  it('excludes a SEP-31-only anchor even if its corridors field names the corridor', () => {
    const fakeSep31Anchor: Anchor = {
      id: 'fake-sep31',
      name: 'Fake SEP-31',
      homeDomain: 'fake-sep31.example.com',
      corridors: ['usdc-ngn'],
      assetCode: 'USDC',
      assetIssuer: 'G...',
      seps: ['sep10', 'sep31'],
    };

    expect(transferCapable(fakeSep31Anchor)).toBe(false);
    expect(isSep31Only(fakeSep31Anchor)).toBe(true);

    // Simulated filtering as in getAnchorsByCorridorId
    const candidates = [fakeSep31Anchor, ...ANCHORS];
    const filtered = candidates
      .filter((a) => a.corridors.includes('usdc-ngn'))
      .filter(transferCapable);

    expect(filtered.map((a) => a.id)).not.toContain('fake-sep31');
  });
});

describe('isWatchOnly (#2416)', () => {
  it('is true for the SEP-31-only entries and false for a routed one', () => {
    const flag = (id: string) => isWatchOnly(ANCHORS.find((a) => a.id === id)!);
    expect(flag('perahub')).toBe(true);
    expect(flag('clpx')).toBe(true);
    expect(flag('moneygram')).toBe(false);
  });

  it('never routes a watched anchor on any corridor', () => {
    for (const corridor of CORRIDORS) {
      expect(getAnchorsByCorridorId(corridor.id).filter(isWatchOnly)).toEqual([]);
    }
  });
});
