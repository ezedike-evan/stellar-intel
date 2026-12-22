import { describe, it, expect } from 'vitest';
import inverted from './fixtures/sep38/zeam-inverted-price.json';
import consistent from './fixtures/sep38/zeam-consistent-price.json';

/** SEP-38 `price` is sell units per buy unit, so buying divides by it. */
const buyAtMarket = (fixture: typeof inverted) =>
  Number(fixture.response.sell_amount) * fixture.referenceMid;

describe('Zeam inverted quote capture', () => {
  it('pays out what multiplying instead of dividing would give', () => {
    const { sell_amount, price, buy_amount } = inverted.response;
    expect(Number(sell_amount) * Number(price)).toBeCloseTo(Number(buy_amount));
    expect(Number(buy_amount)).toBeLessThan(buyAtMarket(inverted) / 10);
  });

  it('has a consistent counterpart near the market', () => {
    const paid = Number(consistent.response.buy_amount);
    expect(Math.abs(paid - buyAtMarket(consistent)) / buyAtMarket(consistent)).toBeLessThan(0.05);
  });

  // The detector is #2438's to write; its module and reason are not known yet.
  it.todo('is flagged as inverted, with or without the fee');
  it.todo('does not flag the consistent capture, or a bad but not inverted quote');
});
