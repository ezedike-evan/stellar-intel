import { describe, expect, it } from 'vitest';
import { priceDeviationBps } from '@/lib/reputation/price-sanity';

describe('priceDeviationBps', () => {
  it('is signed basis points from the mid', () => {
    expect(priceDeviationBps(5.8, 5.85)).toBe(-85);
    expect(priceDeviationBps(0.17, 5.8)).toBe(-9707);
    expect(priceDeviationBps(5.8, 5.8)).toBe(0);
  });

  it.each([0, -1, NaN, Infinity])('rejects %s on either side', (bad) => {
    expect(() => priceDeviationBps(bad, 5)).toThrow(RangeError);
    expect(() => priceDeviationBps(5, bad)).toThrow(RangeError);
  });
});
