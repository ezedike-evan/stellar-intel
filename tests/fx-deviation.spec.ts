import { describe, it, expect } from 'vitest';
import {
  isOffMarket,
  priceDeviationBps,
  quoteDeviationBps,
  summarizeMarketDeviation,
} from '@/lib/fx/deviation';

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

describe('quoteDeviationBps', () => {
  it('inverts the SEP-38 price before comparing', () => {
    expect(quoteDeviationBps('0.185', '5.4')).toBe(Math.round(((1 / 0.185 - 5.4) / 5.4) * 10000));
  });

  it('is null without a usable price and reference', () => {
    for (const reference of [null, undefined, '0', 'abc']) {
      expect(quoteDeviationBps('0.185', reference)).toBeNull();
    }
    expect(quoteDeviationBps('0', '5.4')).toBeNull();
  });
});

describe('summarizeMarketDeviation', () => {
  const row = (totalPrice: string, referenceMid: string | null, observedAt: string) => ({
    totalPrice,
    referenceMid,
    observedAt,
  });

  it('is empty for no rows', () => {
    expect(summarizeMarketDeviation([])).toEqual({
      sampleCount: 0,
      medianBps: null,
      latestBps: null,
      latestObservedAt: null,
    });
  });

  it('skips rows without a reference and takes the median and latest of the rest', () => {
    const rows = [
      row('1', '1', 'a'),
      row('1', '2', 'b'),
      row('1', null, 'c'),
      row('1', '0.8', 'd'),
    ];
    expect(summarizeMarketDeviation(rows)).toEqual({
      sampleCount: 3,
      medianBps: 0,
      latestBps: 2500,
      latestObservedAt: 'd',
    });
    expect(summarizeMarketDeviation(rows.slice(0, 2)).medianBps).toBe(-2500);
  });
});
