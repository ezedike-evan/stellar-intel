import { describe, it, expect } from 'vitest';
import { ANCHORS, CORRIDORS } from '@/constants/anchors';

describe('Anclap anchor', () => {
  const anclap = ANCHORS.find((a) => a.id === 'anclap');

  it('is present in ANCHORS list', () => {
    expect(anclap).toBeDefined();
  });

  it('anchors ARS with the correct issuer', () => {
    expect(anclap?.assetCode).toBe('ARS');
    expect(anclap?.assetIssuer).toBe('GCYE7C77EB5AWAA25R5XMWNI2EDOKTTFTTPZKM2SR5DI4B4WFD52DARS');
  });

  // Switched off 2026-12-01: anclap.com's certificate expired 2026-11-23. See
  // tests/anclap-perahub-switched-off.spec.tsx for what that refuses and still reads.
  it('serves no corridor: ars-ars and pen-pen are retired', () => {
    expect(anclap?.corridors).toEqual([]);
    expect(anclap?.retiredCorridors).toEqual(['ars-ars', 'pen-pen']);
    expect(anclap?.retiredCorridors).not.toContain('usdc-ars');
    expect(anclap?.retiredCorridors).not.toContain('usdc-pen');
  });

  it('declares sep6 capability', () => {
    expect(anclap?.seps).toContain('sep6');
  });

  it('declares sep24 capability', () => {
    expect(anclap?.seps).toContain('sep24');
  });

  it('ars-ars corridor exists in CORRIDORS list', () => {
    expect(CORRIDORS.some((c) => c.id === 'ars-ars')).toBe(true);
  });

  it('pen-pen corridor exists in CORRIDORS list', () => {
    expect(CORRIDORS.some((c) => c.id === 'pen-pen')).toBe(true);
  });
});
