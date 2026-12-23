import { describe, it, expect } from 'vitest';
import { detectQuoteInversion } from '@/lib/reputation/price-sanity';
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

  const detect = (response: { sell_amount: string; buy_amount: string; price: string }) =>
    detectQuoteInversion({
      sellAmount: Number(response.sell_amount),
      buyAmount: Number(response.buy_amount),
      price: Number(response.price),
    });

  it('is flagged as inverted, with or without the fee', () => {
    const { fee: _fee, ...withoutFee } = inverted.response;
    expect(detect(inverted.response).inverted).toBe(true);
    expect(detect(inverted.response).expectedBuyAmount).toBeCloseTo(588.24, 2);
    expect(detect(withoutFee).inverted).toBe(true);
  });

  it('does not flag the consistent capture, or a bad but not inverted quote', () => {
    expect(detect(consistent.response).inverted).toBe(false);
    expect(detect({ sell_amount: '100', buy_amount: '400', price: '0.25' }).inverted).toBe(false);
  });
});
