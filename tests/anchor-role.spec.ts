import { describe, expect, it } from 'vitest';
import type { Anchor } from '@/types';
import { anchorRole, roleCounts, ANCHORS } from '@/constants/anchors';

describe('anchorRole', () => {
  it('returns routable when anchor has corridors and sep6 or sep24', () => {
    const anchor = { corridors: ['usdc-ngn'], seps: ['sep24'] } as unknown as Anchor;
    expect(anchorRole(anchor)).toBe('routable');
  });

  it('returns watch-only when anchor has corridors but no sep6/sep24', () => {
    const anchor = { corridors: ['usdc-ngn'], seps: ['sep31'] } as unknown as Anchor;
    expect(anchorRole(anchor)).toBe('watch-only');
  });

  it('returns watch-only when anchor has empty corridors', () => {
    const anchor = { corridors: [], seps: ['sep24'] } as unknown as Anchor;
    expect(anchorRole(anchor)).toBe('watch-only');
  });

  it('returns watch-only when seps is undefined', () => {
    const anchor = { corridors: ['usdc-ngn'] } as unknown as Anchor;
    expect(anchorRole(anchor)).toBe('watch-only');
  });
});

describe('roleCounts', () => {
  it('watched equals ANCHORS.length', () => {
    expect(roleCounts(ANCHORS).watched).toBe(ANCHORS.length);
  });

  it('routable equals count of entries with corridor and sep6 or sep24', () => {
    const routable = roleCounts(ANCHORS).routable;
    const expected = ANCHORS.filter(
      (a) => a.corridors.length > 0 && (a.seps?.includes('sep6') || a.seps?.includes('sep24'))
    ).length;
    expect(routable).toBe(expected);
  });
});

describe('anchorRole with known anchors', () => {
  it('ntokens entry returns watch-only', () => {
    const ntokens = ANCHORS.find((a) => a.id === 'ntokens');
    expect(ntokens && anchorRole(ntokens as any)).toBe('watch-only');
  });

  it('moneygram entry returns watch-only while it is switched off', () => {
    const moneygram = ANCHORS.find((a) => a.id === 'moneygram');
    expect(moneygram && anchorRole(moneygram as any)).toBe('watch-only');
  });

  it('zeam entry returns routable', () => {
    const zeam = ANCHORS.find((a) => a.id === 'zeam');
    expect(zeam && anchorRole(zeam as any)).toBe('routable');
  });
});
