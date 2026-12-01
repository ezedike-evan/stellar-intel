/**
 * A SEP-38 price is only an answer to the question that was asked. A quote
 * server that echoes a different sell_amount priced a different trade, so its
 * buy_amount must never reach a rate table, a ranking or a payment.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSep38Price, postSep38Quote, Sep38AmountMismatchError } from '@/lib/stellar/sep38';
import { classifyExecuteError, isRetryableExecuteError } from '@/lib/errors/messages';

const QUOTE_SERVER = 'https://anchor.example/sep38';
const USDC = 'stellar:USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';

function respond(body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }))
  );
}

function price(requested: string) {
  return getSep38Price({
    quoteServer: QUOTE_SERVER,
    sell_asset: USDC,
    buy_asset: 'iso4217:BRL',
    sell_amount: requested,
    context: 'sep6',
  });
}

function firmQuote(requested: string) {
  return postSep38Quote(QUOTE_SERVER, 'jwt', {
    sell_asset: USDC,
    buy_asset: 'iso4217:BRL',
    sell_amount: requested,
    context: 'sep24',
  });
}

// A one-for-one price, so every answer here is consistent with itself and only
// the echoed amount is under test.
const priceBody = (sellAmount: string) => ({
  price: '1',
  total_price: '1',
  sell_amount: sellAmount,
  buy_amount: sellAmount,
  fee: { total: '0', asset: 'iso4217:BRL' },
});

const quoteBody = (sellAmount: string, buyAmount = sellAmount) => ({
  id: 'quote-1',
  expires_at: new Date(Date.now() + 60_000).toISOString(),
  price: '1',
  total_price: '1',
  sell_asset: USDC,
  buy_asset: 'iso4217:BRL',
  sell_amount: sellAmount,
  buy_amount: buyAmount,
  fee: { total: '0', asset: 'iso4217:BRL' },
});

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([
  ['GET /price', price, priceBody],
  ['POST /quote', firmQuote, quoteBody],
] as const)('%s echoed sell_amount', (_name, call, body) => {
  it.each([
    ['250', '100'],
    ['1000', '100'],
    ['100', '250'],
    ['100.0000001', '100'],
    ['100', '1000'],
  ])('rejects a request for %s answered for %s', async (requested, echoed) => {
    respond(body(echoed));
    await expect(call(requested)).rejects.toBeInstanceOf(Sep38AmountMismatchError);
  });

  it.each(['abc', '1e2', '1,00', '-100', '100 USDC', '.'])(
    'rejects an echo that is not a plain decimal: %j',
    async (echoed) => {
      respond(body(echoed));
      await expect(call('100')).rejects.toBeInstanceOf(Sep38AmountMismatchError);
    }
  );

  it.each([
    ['100', '100'],
    ['100', '100.00'],
    ['100', '100.0000000'],
    ['100.50', '100.5'],
    ['0100', '100'],
    ['.5', '0.50'],
    ['250.', '250'],
  ])('accepts a request for %s echoed as %s', async (requested, echoed) => {
    respond(body(echoed));
    await expect(call(requested)).resolves.toMatchObject({ sell_amount: echoed });
  });

  it('names both amounts', async () => {
    respond(body('100'));
    await expect(call('250')).rejects.toThrow(/for 100 when 250 was requested/);
  });
});

describe('POST /quote buy_amount', () => {
  // The drawer compares buy_amount with the user's floor, so a value it cannot
  // read must not slip past as "no estimate".
  it.each(['abc', '0', '0.00', '-5', '1e5'])(
    'rejects an unusable buy_amount: %j',
    async (buyAmount) => {
      respond(quoteBody('100', buyAmount));
      await expect(firmQuote('100')).rejects.toThrow(/buy_amount/);
    }
  );
});

describe('execute drawer error handling', () => {
  it('explains a wrong-amount quote and does not offer a blind retry', () => {
    const err = new Sep38AmountMismatchError('250', '100');
    expect(classifyExecuteError(err)).toMatch(/Nothing has been sent/);
    expect(isRetryableExecuteError(err)).toBe(false);
  });
});
