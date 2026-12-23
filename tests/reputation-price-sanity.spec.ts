import { describe, expect, it } from 'vitest';
import { detectQuoteInversion, priceDeviationBps } from '@/lib/reputation/price-sanity';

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

describe('detectQuoteInversion', () => {
  const check = (sellAmount: number, buyAmount: number, price: number) =>
    detectQuoteInversion({ sellAmount, buyAmount, price });

  it('catches the Zeam quote', () => {
    const result = check(100, 17, 0.17);
    expect(result.inverted).toBe(true);
    expect(result.expectedBuyAmount).toBeCloseTo(588.24, 2);
  });

  it('leaves correct quotes alone, including prices near 1', () => {
    expect(check(100, 585, 0.1709).inverted).toBe(false);
    expect(check(100, 99, 1.01).inverted).toBe(false);
  });

  it.each([0, -1, NaN])('is not inverted for %s and does not throw', (bad) => {
    expect(check(bad, 17, 0.17).inverted).toBe(false);
    expect(check(100, bad, 0.17).inverted).toBe(false);
    expect(check(100, 17, bad).inverted).toBe(false);
  });
});
