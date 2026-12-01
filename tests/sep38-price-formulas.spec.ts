/**
 * SEP-38 "Price Formulas": every price and quote must satisfy
 * `sell_amount = total_price * buy_amount`, and the matching fee formula. An
 * answer that contradicts itself has no trustworthy buy_amount, even when the
 * sell_amount matches what was asked.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getSep38Price, postSep38Quote, Sep38RejectedQuoteError } from '@/lib/stellar/sep38';
import { classifyExecuteError, isRetryableExecuteError } from '@/lib/errors/messages';

const QUOTE_SERVER = 'https://anchor.example/sep38';
const USDC = 'stellar:USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const SRT = 'stellar:SRT:GCDNJUBQSX7AJWLJACMJ7I4BC3Z47BQUTMHEICZLE6MU4KQBRYG5JY6B';
const BRL = 'iso4217:BRL';
const USD = 'iso4217:USD';

interface Answer {
  sell: string;
  buy: string;
  body: {
    price: string;
    total_price: string;
    sell_amount: string;
    buy_amount: string;
    fee: { total: string; asset: string };
  };
}

// SEP-38 requires a fee object, so an answer with nothing charged says "0".
const answer = (
  sell: string,
  buy: string,
  [price, totalPrice, sellAmount, buyAmount]: [string, string, string, string],
  [feeTotal, feeAsset]: [string, string] = ['0', sell]
): Answer => ({
  sell,
  buy,
  body: {
    price,
    total_price: totalPrice,
    sell_amount: sellAmount,
    buy_amount: buyAmount,
    fee: { total: feeTotal, asset: feeAsset },
  },
});

// GET /price answers recorded from testanchor.stellar.org (SDF's reference
// deployment) on 2026-12-01.
const RECORDED: Answer[] = [
  answer(USDC, USD, ['1.0500035', '1.1666705555', '10', '8.5714'], ['1.00', USDC]),
  answer(USDC, USD, ['1.0500004287', '1.0585753607', '123.45', '116.619'], ['1.00', USDC]),
  answer(USD, USDC, ['1.0199999977', '1.0200826243', '12345.6789', '12102.6264'], ['1.00', USD]),
  answer(SRT, USD, ['6.9002530093', '7.666947788', '10', '1.3043'], ['1.00', SRT]),
  answer(USD, SRT, ['0.1449999194', '0.1611110216', '10', '62.069'], ['1.00', USD]),
];

// The worked examples in the SEP-38 text, fee in the sell and in the buy asset.
const SPEC_EXAMPLES: Answer[] = [
  answer(BRL, USDC, ['5.00', '5.42', '542', '100'], ['42.00', BRL]),
  answer(BRL, USDC, ['5.00', '5.42', '542', '100'], ['8.40', USDC]),
  answer(USDC, BRL, ['0.18', '0.20', '100', '500'], ['55.5556', BRL]),
  answer(USDC, BRL, ['0.18', '0.20', '100', '500'], ['10.00', USDC]),
];

// Honest rounding at two decimals, with no fee.
const COARSE: Answer[] = [
  answer(USDC, BRL, ['0.18', '0.18', '250', '1389.35']),
  answer(BRL, USDC, ['5.56', '5.56', '1000', '179.89']),
];

// Zero padding says nothing about precision: these are two-decimal figures.
const PADDED: Answer[] = [
  answer(USDC, BRL, ['0.1800000', '0.1800000', '100', '555.5500000'], ['0.0000000', BRL]),
  answer(USDC, BRL, ['0.1800000000', '0.1800000000', '100.0000000', '555.5500']),
];

const CONTRADICTIONS: [string, Answer][] = [
  // The answer a live quote server gave for 100 USDC on 2026-12-01.
  ['the price runs the wrong way', answer(USDC, BRL, ['0.17', '0.18', '100', '17'], ['1.00', BRL])],
  [
    'total_price alone disagrees with the amounts',
    answer(BRL, USDC, ['5.00', '6.00', '542', '100'], ['42.00', BRL]),
  ],
  [
    'the fee is in an asset that is neither sold nor bought',
    answer(USDC, BRL, ['0.18', '0.18', '100', '555.55'], ['1.00', USD]),
  ],
  [
    'price and a sell-asset fee disagree with the amounts',
    answer(BRL, USDC, ['4.00', '5.42', '542', '100'], ['42.00', BRL]),
  ],
  [
    'price and a buy-asset fee disagree with the amounts',
    answer(BRL, USDC, ['5.42', '5.42', '542', '100'], ['8.40', USDC]),
  ],
  // Coarse digits must not widen the allowance past 5%.
  ['the digits are coarse and 15% out', answer(BRL, USDC, ['5', '5', '100', '17'])],
  ['total_price is zero', answer(USDC, BRL, ['0.18', '0', '100', '500'])],
  ['total_price is not a number', answer(USDC, BRL, ['0.18', 'n/a', '100', '500'])],
  ['price is not a number', answer(USDC, BRL, ['n/a', '0.20', '100', '500'])],
  ['buy_amount is zero', answer(USDC, BRL, ['0.18', '0.20', '100', '0'])],
  ['the fee is not a number', answer(USDC, BRL, ['0.18', '0.20', '100', '500'], ['free', BRL])],
];

function respond(body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status: 200 }))
  );
}

function getPrice({ sell, buy, body }: Answer) {
  respond(body);
  return getSep38Price({
    quoteServer: QUOTE_SERVER,
    sell_asset: sell,
    buy_asset: buy,
    sell_amount: body.sell_amount,
    context: 'sep6',
  });
}

function postQuote(
  { sell, buy, body }: Answer,
  overrides: Record<string, unknown> = {}
): ReturnType<typeof postSep38Quote> {
  respond({
    id: 'quote-1',
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    sell_asset: sell,
    buy_asset: buy,
    ...body,
    ...overrides,
  });
  return postSep38Quote(QUOTE_SERVER, 'jwt', {
    sell_asset: sell,
    buy_asset: buy,
    sell_amount: body.sell_amount,
    context: 'sep24',
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([
  ['GET /price', getPrice],
  ['POST /quote', postQuote],
] as const)('%s price formulas', (_name, call) => {
  it.each(RECORDED)('accepts a recorded reference-server answer: $body', async (honest) => {
    await expect(call(honest)).resolves.toMatchObject({ buy_amount: honest.body.buy_amount });
  });

  it.each(SPEC_EXAMPLES)('accepts a worked example from the SEP: $body', async (example) => {
    await expect(call(example)).resolves.toMatchObject({ buy_amount: example.body.buy_amount });
  });

  it.each(COARSE)('accepts two-decimal rounding: $body', async (rounded) => {
    await expect(call(rounded)).resolves.toMatchObject({ buy_amount: rounded.body.buy_amount });
  });

  it.each(PADDED)('accepts zero-padded figures: $body', async (padded) => {
    await expect(call(padded)).resolves.toMatchObject({ buy_amount: padded.body.buy_amount });
  });

  it.each(CONTRADICTIONS)('rejects an answer where %s', async (_why, bad) => {
    await expect(call(bad)).rejects.toBeInstanceOf(Sep38RejectedQuoteError);
  });
});

// total_price and fee are required response fields: without them there is
// nothing to hold buy_amount to.
describe('GET /price with required fields missing', () => {
  it.each([
    // Consistent apart from the gap, so only the missing field can reject it.
    { missing: ['total_price'], buyAmount: '555.55' },
    { missing: ['fee'], buyAmount: '555.55' },
    // With neither, nothing constrains buy_amount at all.
    { missing: ['total_price', 'fee'], buyAmount: '999999' },
  ])('rejects an answer without $missing', async ({ missing, buyAmount }) => {
    const body: Record<string, unknown> = {
      ...answer(USDC, BRL, ['0.18', '0.18', '100', buyAmount]).body,
    };
    for (const field of missing) delete body[field];
    respond(body);

    await expect(
      getSep38Price({
        quoteServer: QUOTE_SERVER,
        sell_asset: USDC,
        buy_asset: BRL,
        sell_amount: '100',
        context: 'sep6',
      })
    ).rejects.toThrow(new RegExp(`"${missing[0]}"`));
  });
});

describe('POST /quote asset pair', () => {
  const honest = RECORDED[0]!;

  it.each([
    ['another sell_asset', { sell_asset: SRT }],
    ['another buy_asset', { buy_asset: BRL }],
    ['no sell_asset', { sell_asset: undefined }],
    ['no buy_asset', { buy_asset: undefined }],
  ])('rejects a quote for %s', async (_why, overrides) => {
    await expect(postQuote(honest, overrides)).rejects.toThrow(/_asset/);
  });

  it('rejects a fee with no asset', async () => {
    await expect(postQuote(honest, { fee: { total: '1.00' } })).rejects.toThrow(/asset/);
  });
});

describe('execute drawer error handling', () => {
  it('explains a contradictory quote and does not offer a blind retry', async () => {
    const err = await postQuote(CONTRADICTIONS[0]![1]).catch((e: unknown) => e);

    expect(classifyExecuteError(err)).toMatch(/contradicts itself.*Nothing has been sent/);
    expect(isRetryableExecuteError(err)).toBe(false);
  });
});
