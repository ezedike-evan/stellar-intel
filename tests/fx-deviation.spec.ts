import { describe, it, expect } from 'vitest';
import { isOffMarket, priceDeviationBps } from '@/lib/fx/deviation';

describe('priceDeviationBps', () => {
  it('is signed against the reference', () => {
    expect(priceDeviationBps(0.17, 5.4)).toBe(-9685);
    expect(priceDeviationBps(5.3, 5.4)).toBe(-185);
  });

  it('is null without two usable rates', () => {
    for (const reference of [0, -1, NaN, Infinity]) {
      expect(priceDeviationBps(5, reference)).toBeNull();
    }
  });
});

describe('isOffMarket', () => {
  it('flags only beyond the limit, either way', () => {
    expect(isOffMarket(2000)).toBe(false);
    expect(isOffMarket(2001)).toBe(true);
    expect(isOffMarket(-2001)).toBe(true);
    expect(isOffMarket(null)).toBe(false);
  });
});
