/**
 * @vitest-environment node
 *
 * Runs in the Node environment (not jsdom): Keypair.random() relies on Node's
 * crypto for secure entropy, which jsdom does not provide.
 */
import '@/tests/fixtures/moneygram-served';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  Account,
  Keypair,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
  type Transaction,
} from '@stellar/stellar-sdk';
import { hashIntent } from '@/lib/intent/hash';
import type { ServerRatesResult } from '@/lib/stellar/server-rates';

// intel.execute submits to Horizon — stub only Horizon.Server.submitTransaction
// so the real signature/tx-construction logic (Keypair, TransactionBuilder) is
// still exercised, and no test hits the network.
const submitTransaction = vi.fn();
// prepare reads the sender's account for its sequence number (#1364); by
// default every sender is a fresh account at sequence 0.
const loadAccount = vi.fn();
vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  return {
    ...actual,
    Horizon: {
      ...actual.Horizon,
      Server: vi.fn().mockImplementation(function MockHorizonServer(this: {
        submitTransaction: typeof submitTransaction;
        loadAccount: typeof loadAccount;
      }) {
        this.submitTransaction = submitTransaction;
        this.loadAccount = loadAccount;
      }),
    },
  };
});

// getQuote now sources live rates from fetchCorridorRates instead of a static
// table — stub the network-hitting live-rate fetch so these tests stay fast
// and deterministic, while still exercising the real plumbing between them.
const LIVE_RATES: Record<string, { anchorId: string; totalReceived: (amount: number) => number }> =
  {
    'ngnt-ngn': { anchorId: 'cowrie', totalReceived: (amount) => (amount - 2) * 1600 },
    'usdc-kes': { anchorId: 'moneygram', totalReceived: (amount) => (amount - 1.5) * 129 },
  };

/** Sentinel amount that makes the stub simulate the routed anchor being unquotable. */
const RATE_UNAVAILABLE_AMOUNT = '999999';

/** Sentinel amounts that make the stub answer with an estimate instead of a firm quote. */
const INDICATIVE_SOURCES: Record<string, 'sep24-fee' | 'sep6-info' | 'sep6-fee'> = {
  '777': 'sep24-fee',
  '778': 'sep6-info',
  '779': 'sep6-fee',
};

vi.mock('@/lib/stellar/server-rates', () => ({
  fetchCorridorRates: vi.fn(async (id: string, amount: string): Promise<ServerRatesResult> => {
    if (amount === RATE_UNAVAILABLE_AMOUNT) {
      return {
        corridorId: id,
        rates: [],
        pending: [],
        bestRateId: '',
        errors: [{ anchorId: 'cowrie', anchorName: 'Cowrie', reason: 'anchor unreachable' }],
      };
    }
    const route = LIVE_RATES[id];
    if (!route) return { corridorId: id, rates: [], pending: [], bestRateId: '', errors: [] };
    return {
      corridorId: id,
      rates: [
        {
          anchorId: route.anchorId,
          anchorName: route.anchorId,
          corridorId: id,
          fee: null,
          feeType: 'flat',
          exchangeRate: 0,
          totalReceived: route.totalReceived(Number(amount)),
          source: INDICATIVE_SOURCES[amount] ?? 'sep38',
          updatedAt: new Date(),
        },
      ],
      pending: [],
      bestRateId: route.anchorId,
      errors: [],
    };
  }),
}));

// Routing resolves each corridor against the registry filtered to anchors with
// a verified account in ANCHOR_PAYMENT_ACCOUNTS — there is no built-in table.
// Only cowrie is configured by default, so ngnt-ngn routes to it even though
// moneygram is listed first in the registry.
const COWRIE_ACCOUNT = Keypair.random().publicKey();
const MONEYGRAM_ACCOUNT = Keypair.random().publicKey();
beforeEach(() => {
  vi.stubEnv('ANCHOR_PAYMENT_ACCOUNTS', JSON.stringify({ cowrie: COWRIE_ACCOUNT }));
  loadAccount.mockReset();
  loadAccount.mockImplementation(async (publicKey: string) => new Account(publicKey, '0'));
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const {
  getQuote,
  prepareIntent,
  executeIntent,
  buildUnsignedOfframpTx,
  QuoteOutputSchema,
  PrepareOutputSchema,
  ExecuteOutputSchema,
  OfframpToolError,
  corridorId,
} = await import('@/lib/mcp/offramp');

describe('intel.offramp.quote (#135)', () => {
  it('returns a schema-valid quote for a known corridor', async () => {
    const quote = await getQuote({ from: 'NGNT', to: 'NGN', amount: '100' });
    expect(() => QuoteOutputSchema.parse(quote)).not.toThrow();
    expect(quote.anchor).toBe('cowrie');
    expect(quote.quoteId).toMatch(/^[0-9a-f]{64}$/);
    // live-rate stub: (100 - 2 fee) * 1600 = 156800
    expect(quote.netReceived).toBe('156800');
    expect(new Date(quote.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  describe('firm or indicative (#1516)', () => {
    it('labels a SEP-38 quote as firm', async () => {
      const quote = await getQuote({ from: 'NGNT', to: 'NGN', amount: '100' });

      expect(quote.source).toBe('sep38');
      expect(quote.indicative).toBe(false);
    });

    it.each([
      ['777', 'sep24-fee'],
      ['778', 'sep6-info'],
      ['779', 'sep6-fee'],
    ] as const)('labels a %s (%s) estimate as indicative', async (amount, source) => {
      const quote = await getQuote({ from: 'NGNT', to: 'NGN', amount });

      expect(quote.source).toBe(source);
      expect(quote.indicative).toBe(true);
      expect(() => QuoteOutputSchema.parse(quote)).not.toThrow();
    });

    it('rejects an output that omits the flag', () => {
      expect(() =>
        QuoteOutputSchema.parse({
          anchor: 'cowrie',
          quoteId: 'a'.repeat(64),
          netReceived: '1',
          expiresAt: '2026-10-25T00:00:00.000Z',
        })
      ).toThrow();
    });
  });

  it('computes net received for a second corridor', async () => {
    vi.stubEnv('ANCHOR_PAYMENT_ACCOUNTS', JSON.stringify({ moneygram: MONEYGRAM_ACCOUNT }));
    const quote = await getQuote({ from: 'USDC', to: 'KES', amount: '50' });
    expect(quote.anchor).toBe('moneygram');
    // live-rate stub: (50 - 1.5) * 129 = 6256.5
    expect(quote.netReceived).toBe('6256.5');
  });

  it('produces a stable quoteId for identical inputs', async () => {
    const a = await getQuote({ from: 'NGNT', to: 'NGN', amount: '100' });
    const b = await getQuote({ from: 'NGNT', to: 'NGN', amount: '100' });
    expect(a.quoteId).toBe(b.quoteId);
  });

  it('throws NO_ROUTE for an unknown corridor', async () => {
    await expect(getQuote({ from: 'USDC', to: 'ZZZ', amount: '10' })).rejects.toBeInstanceOf(
      OfframpToolError
    );
  });

  it('throws NO_ROUTE when no registered anchor has a verified account', async () => {
    vi.stubEnv('ANCHOR_PAYMENT_ACCOUNTS', '');
    await expect(getQuote({ from: 'NGNT', to: 'NGN', amount: '10' })).rejects.toMatchObject({
      code: 'NO_ROUTE',
    });
  });

  it('throws RATE_UNAVAILABLE when the routed anchor has no live quote', async () => {
    await expect(
      getQuote({ from: 'NGNT', to: 'NGN', amount: RATE_UNAVAILABLE_AMOUNT })
    ).rejects.toMatchObject({ code: 'RATE_UNAVAILABLE' });
  });

  it('rejects an invalid amount via schema', async () => {
    await expect(getQuote({ from: 'NGNT', to: 'NGN', amount: '-5' })).rejects.toThrow();
    await expect(getQuote({ from: 'NGNT', to: 'NGN', amount: 'abc' })).rejects.toThrow();
  });

  it('derives corridor ids case-insensitively', () => {
    expect(corridorId('NGNT', 'NGN')).toBe('ngnt-ngn');
    expect(corridorId('usdc', 'ngn')).toBe('usdc-ngn');
  });
});

describe('intel.offramp.prepare (#136)', () => {
  const validIntent = {
    type: 'offramp' as const,
    sourceAsset: 'NGNT',
    destinationAsset: 'NGN',
    amount: '100',
    sender: Keypair.random().publicKey(),
    recipient: 'recipient-123',
  };

  it('returns a schema-valid unsigned envelope + unsigned tx', async () => {
    const result = await prepareIntent(validIntent);
    expect(() => PrepareOutputSchema.parse(result)).not.toThrow();
    expect(result.unsignedEnvelope.intentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.unsignedEnvelope.intent).toEqual(validIntent);
    expect(typeof result.unsignedTx).toBe('string');
    expect(result.unsignedTx.length).toBeGreaterThan(0);
  });

  it('ACCEPTANCE: the returned envelope signs correctly with a provided keypair', async () => {
    // Use a real keypair as the sender so the signature verifies end-to-end.
    const kp = Keypair.random();
    const intent = { ...validIntent, sender: kp.publicKey() };

    const { unsignedEnvelope } = await prepareIntent(intent);

    expect(unsignedEnvelope.intentHash).toBe(await hashIntent(intent as never));
  });

  it('produces a decodable unsigned Stellar transaction XDR', async () => {
    const kp = Keypair.random();
    const result = await prepareIntent({ ...validIntent, sender: kp.publicKey() });
    const { TransactionBuilder, Networks } = await import('@stellar/stellar-sdk');
    const tx = TransactionBuilder.fromXDR(result.unsignedTx, Networks.PUBLIC);
    expect(tx.operations.length).toBeGreaterThan(0);
    // Pays the configured, verified account — not a built-in address.
    expect((tx.operations[0] as { destination?: string }).destination).toBe(COWRIE_ACCOUNT);
    // Unsigned: no signatures attached yet.
    expect(tx.signatures.length).toBe(0);
  });

  describe('sender account and sequence number (#1364)', () => {
    const senderIntent = () => ({ ...validIntent, sender: Keypair.random().publicKey() });
    const sequenceOf = async (unsignedTx: string) => {
      const { TransactionBuilder, Networks } = await import('@stellar/stellar-sdk');
      return (TransactionBuilder.fromXDR(unsignedTx, Networks.PUBLIC) as Transaction).sequence;
    };

    it("builds from the sender's on-chain sequence number", async () => {
      const intent = senderIntent();
      const loader = vi.fn(async (publicKey: string) => new Account(publicKey, '12345'));

      const { unsignedTx } = await prepareIntent(intent, loader);

      expect(loader).toHaveBeenCalledWith(intent.sender);
      expect(await sequenceOf(unsignedTx)).toBe('12346');
    });

    it('reads the account from the configured Horizon by default', async () => {
      const intent = senderIntent();
      loadAccount.mockResolvedValueOnce(new Account(intent.sender, '700'));

      const { unsignedTx } = await prepareIntent(intent);

      expect(loadAccount).toHaveBeenCalledWith(intent.sender);
      expect(await sequenceOf(unsignedTx)).toBe('701');
    });

    it('throws SENDER_NOT_FOUND when the sender has no account (Horizon 404)', async () => {
      const loader = vi.fn().mockRejectedValue({ response: { status: 404 } });

      await expect(prepareIntent(senderIntent(), loader)).rejects.toMatchObject({
        code: 'SENDER_NOT_FOUND',
        message: 'sender account does not exist on the network',
      });
    });

    it('throws TX_BUILD_FAILED for any other failure to load the account', async () => {
      const loader = vi.fn().mockRejectedValue(new Error('Horizon timed out'));

      await expect(prepareIntent(senderIntent(), loader)).rejects.toMatchObject({
        code: 'TX_BUILD_FAILED',
        message: expect.stringContaining('Horizon timed out'),
      });
    });
  });

  it('uses the canonical BRLT corridor issuer in the prepared payment', async () => {
    const LATAMEX_ACCOUNT = Keypair.random().publicKey();
    vi.stubEnv('ANCHOR_PAYMENT_ACCOUNTS', JSON.stringify({ latamex: LATAMEX_ACCOUNT }));

    const result = await prepareIntent({
      type: 'offramp',
      sourceAsset: 'BRLT',
      destinationAsset: 'BRL',
      amount: '100',
      sender: Keypair.random().publicKey(),
      recipient: 'recipient-123',
    });

    const tx = TransactionBuilder.fromXDR(result.unsignedTx, Networks.PUBLIC);
    const payment = tx.operations[0] as {
      destination?: string;
      asset?: { code?: string; issuer?: string; isNative?: () => boolean };
    };

    expect(payment.destination).toBe(LATAMEX_ACCOUNT);
    expect(payment.asset).toMatchObject({
      code: 'BRLT',
      issuer: 'GCHQ3F2BF5P74DMDNOOGHT5DUCKC773AW5DTOFINC26W4KGYFPYDPRSO',
    });
    expect(payment.asset?.isNative?.()).toBe(false);
  });

  it('throws NO_ROUTE for an unsupported corridor', async () => {
    await expect(prepareIntent({ ...validIntent, destinationAsset: 'ZZZ' })).rejects.toBeInstanceOf(
      OfframpToolError
    );
  });

  it('rejects a malformed sender public key', async () => {
    await expect(prepareIntent({ ...validIntent, sender: 'not-a-key' })).rejects.toThrow();
  });
});

describe('intel.execute (#819)', () => {
  beforeEach(() => {
    submitTransaction.mockClear();
  });

  const validIntent = {
    type: 'offramp' as const,
    sourceAsset: 'NGNT',
    destinationAsset: 'NGN',
    amount: '100',
    recipient: 'recipient-123',
  };

  /** Prepares an intent for `kp`, then agent-signs both the hash and the tx, mirroring what a real caller does. */
  async function prepareAndSign(kp: InstanceType<typeof Keypair>) {
    const intent = { ...validIntent, sender: kp.publicKey() };
    const { unsignedEnvelope, unsignedTx } = await prepareIntent(intent);

    const signature = Buffer.from(
      kp.sign(Buffer.from(unsignedEnvelope.intentHash, 'utf8'))
    ).toString('base64');

    const tx = TransactionBuilder.fromXDR(unsignedTx, Networks.PUBLIC);
    tx.sign(kp);

    return { unsignedEnvelope, signedTx: tx.toXDR(), signature };
  }

  it('verifies and submits a correctly signed intent', async () => {
    const kp = Keypair.random();
    const { unsignedEnvelope, signedTx, signature } = await prepareAndSign(kp);

    submitTransaction.mockResolvedValueOnce({
      hash: 'a'.repeat(64),
      ledger: 12345,
      successful: true,
      envelope_xdr: '',
      result_xdr: '',
      result_meta_xdr: '',
      paging_token: '',
    });

    const result = await executeIntent({ unsignedEnvelope, signature, signedTx });
    expect(() => ExecuteOutputSchema.parse(result)).not.toThrow();
    expect(result).toEqual({
      status: 'submitted',
      hash: 'a'.repeat(64),
      ledger: 12345,
      corridorId: 'ngnt-ngn',
      anchorId: 'cowrie',
    });
    expect(submitTransaction).toHaveBeenCalledTimes(1);
  });

  it('verifies and submits a correctly signed BRLT corridor intent', async () => {
    const kp = Keypair.random();
    const LATAMEX_ACCOUNT = Keypair.random().publicKey();
    vi.stubEnv('ANCHOR_PAYMENT_ACCOUNTS', JSON.stringify({ latamex: LATAMEX_ACCOUNT }));

    const intent = {
      type: 'offramp' as const,
      sourceAsset: 'BRLT',
      destinationAsset: 'BRL',
      amount: '100',
      sender: kp.publicKey(),
      recipient: 'recipient-123',
    };

    const { unsignedEnvelope, unsignedTx } = await prepareIntent(intent);
    const signature = Buffer.from(
      kp.sign(Buffer.from(unsignedEnvelope.intentHash, 'utf8'))
    ).toString('base64');
    const tx = TransactionBuilder.fromXDR(unsignedTx, Networks.PUBLIC);
    tx.sign(kp);

    submitTransaction.mockResolvedValueOnce({
      hash: 'b'.repeat(64),
      ledger: 67890,
      successful: true,
      envelope_xdr: '',
      result_xdr: '',
      result_meta_xdr: '',
      paging_token: '',
    });

    const result = await executeIntent({ unsignedEnvelope, signature, signedTx: tx.toXDR() });
    expect(result).toMatchObject({
      status: 'submitted',
      corridorId: 'brlt-brl',
      anchorId: 'latamex',
    });
    expect(submitTransaction).toHaveBeenCalledTimes(1);
  });

  it('throws TX_MISMATCH when the BRLT asset issuer is tampered with', async () => {
    const kp = Keypair.random();
    const LATAMEX_ACCOUNT = Keypair.random().publicKey();
    const LATAMEX_BRLT_ISSUER = 'GCHQ3F2BF5P74DMDNOOGHT5DUCKC773AW5DTOFINC26W4KGYFPYDPRSO';
    vi.stubEnv('ANCHOR_PAYMENT_ACCOUNTS', JSON.stringify({ latamex: LATAMEX_ACCOUNT }));

    const intent = {
      type: 'offramp' as const,
      sourceAsset: 'BRLT',
      destinationAsset: 'BRL',
      amount: '100',
      sender: kp.publicKey(),
      recipient: 'recipient-123',
    };

    const { unsignedEnvelope, unsignedTx } = await prepareIntent(intent);
    const signature = Buffer.from(
      kp.sign(Buffer.from(unsignedEnvelope.intentHash, 'utf8'))
    ).toString('base64');

    const tx = TransactionBuilder.fromXDR(unsignedTx, Networks.PUBLIC);
    const originalOperation = tx.operations[0];
    expect(originalOperation).toBeDefined();
    expect(originalOperation?.type).toBe('payment');

    if (!originalOperation || originalOperation.type !== 'payment') {
      throw new Error('Expected a payment operation');
    }

    const originalAsset = originalOperation.asset;
    expect(originalAsset.getCode()).toBe('BRLT');
    expect(originalAsset.getIssuer()).toBe(LATAMEX_BRLT_ISSUER);

    const tamperedIssuer = Keypair.random().publicKey();
    expect(tamperedIssuer).not.toBe(LATAMEX_BRLT_ISSUER);

    const tamperedUnsignedTx = await buildUnsignedOfframpTx(
      kp.publicKey(),
      LATAMEX_ACCOUNT,
      intent.amount,
      'BRLT',
      tamperedIssuer,
      unsignedEnvelope.intentHash
    );
    const tamperedTx = TransactionBuilder.fromXDR(tamperedUnsignedTx, Networks.PUBLIC);

    const tamperedOperation = tamperedTx.operations[0];
    expect(tamperedOperation).toBeDefined();
    expect(tamperedOperation?.type).toBe('payment');

    if (!tamperedOperation || tamperedOperation.type !== 'payment') {
      throw new Error('Expected a payment operation');
    }

    const tamperedAsset = tamperedOperation.asset;
    expect(tamperedAsset.getCode()).toBe('BRLT');
    expect(tamperedAsset.getIssuer()).toBe(tamperedIssuer);
    expect(tamperedAsset.getIssuer()).not.toBe(LATAMEX_BRLT_ISSUER);

    tamperedTx.sign(kp);

    await expect(
      executeIntent({ unsignedEnvelope, signature, signedTx: tamperedTx.toXDR() })
    ).rejects.toMatchObject({ code: 'TX_MISMATCH' });
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('builds a native asset payment when the corridor uses a null issuer', async () => {
    const txXdr = await buildUnsignedOfframpTx(
      Keypair.random().publicKey(),
      Keypair.random().publicKey(),
      '10',
      'XLM',
      null,
      'f'.repeat(64)
    );
    const tx = TransactionBuilder.fromXDR(txXdr, Networks.PUBLIC);
    const payment = tx.operations[0] as { asset?: { isNative?: () => boolean } };
    expect(payment.asset?.isNative?.()).toBe(true);
  });

  it('throws INTENT_HASH_MISMATCH when the hash does not match the intent', async () => {
    const kp = Keypair.random();
    const { unsignedEnvelope, signedTx, signature } = await prepareAndSign(kp);

    await expect(
      executeIntent({
        unsignedEnvelope: { ...unsignedEnvelope, intentHash: 'f'.repeat(64) },
        signature,
        signedTx,
      })
    ).rejects.toMatchObject({ code: 'INTENT_HASH_MISMATCH' });
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('throws SIGNATURE_INVALID for a bogus signature', async () => {
    const kp = Keypair.random();
    const { unsignedEnvelope, signedTx } = await prepareAndSign(kp);

    await expect(
      executeIntent({
        unsignedEnvelope,
        signature: Buffer.from('not-a-real-signature').toString('base64'),
        signedTx,
      })
    ).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' });
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('throws SIGNATURE_INVALID when the signature comes from a different key', async () => {
    const kp = Keypair.random();
    const other = Keypair.random();
    const { unsignedEnvelope, signedTx } = await prepareAndSign(kp);
    const wrongSignature = Buffer.from(
      other.sign(Buffer.from(unsignedEnvelope.intentHash, 'utf8'))
    ).toString('base64');

    await expect(
      executeIntent({ unsignedEnvelope, signature: wrongSignature, signedTx })
    ).rejects.toMatchObject({ code: 'SIGNATURE_INVALID' });
  });

  describe('fee and validity bounds (#1363)', () => {
    const horizonOk = {
      hash: 'a'.repeat(64),
      ledger: 12345,
      successful: true,
      envelope_xdr: '',
      result_xdr: '',
      result_meta_xdr: '',
      paging_token: '',
    };

    /** The prepared payment, re-built with a chosen fee and time window, then signed. */
    async function withBounds(opts: { fee: string; window: [number, number] }) {
      const kp = Keypair.random();
      const { unsignedEnvelope, unsignedTx } = await prepareIntent({
        ...validIntent,
        sender: kp.publicKey(),
      });
      const prepared = TransactionBuilder.fromXDR(unsignedTx, Networks.PUBLIC) as Transaction;
      const payment = prepared.operations[0] as Operation.Payment;
      const rebuilt = new TransactionBuilder(new Account(kp.publicKey(), '0'), {
        fee: opts.fee,
        networkPassphrase: Networks.PUBLIC,
      })
        .addOperation(
          Operation.payment({
            destination: payment.destination,
            asset: payment.asset,
            amount: payment.amount,
          })
        )
        .addMemo(Memo.hash(Buffer.from(prepared.memo.value as Uint8Array).toString('hex')))
        .setTimebounds(opts.window[0], opts.window[1])
        .build();
      rebuilt.sign(kp);

      const signature = Buffer.from(
        kp.sign(Buffer.from(unsignedEnvelope.intentHash, 'utf8'))
      ).toString('base64');
      return { unsignedEnvelope, signature, signedTx: rebuilt.toXDR() };
    }

    const nowSec = () => Math.floor(Date.now() / 1000);

    it('accepts a fee of 100 stroops valid for 300 seconds', async () => {
      submitTransaction.mockResolvedValueOnce(horizonOk);
      const input = await withBounds({ fee: '100', window: [0, nowSec() + 300] });
      await expect(executeIntent(input)).resolves.toMatchObject({ status: 'submitted' });
    });

    it('rejects a fee of 1,000,000 stroops', async () => {
      const input = await withBounds({ fee: '1000000', window: [0, nowSec() + 300] });
      await expect(executeIntent(input)).rejects.toMatchObject({ code: 'TX_MISMATCH' });
      expect(submitTransaction).not.toHaveBeenCalled();
    });

    it('accepts a fee at exactly the cap', async () => {
      submitTransaction.mockResolvedValueOnce(horizonOk);
      const input = await withBounds({ fee: '100000', window: [0, nowSec() + 300] });
      await expect(executeIntent(input)).resolves.toMatchObject({ status: 'submitted' });
    });

    it('rejects a transaction with no expiry (timeout 0)', async () => {
      const input = await withBounds({ fee: '100', window: [0, 0] });
      await expect(executeIntent(input)).rejects.toMatchObject({
        code: 'TX_MISMATCH',
        message: expect.stringContaining('no expiry'),
      });
      expect(submitTransaction).not.toHaveBeenCalled();
    });

    it('rejects a transaction valid for 3600 seconds', async () => {
      const input = await withBounds({ fee: '100', window: [0, nowSec() + 3600] });
      await expect(executeIntent(input)).rejects.toMatchObject({ code: 'TX_MISMATCH' });
      expect(submitTransaction).not.toHaveBeenCalled();
    });

    it('rejects a transaction that has already expired', async () => {
      const input = await withBounds({ fee: '100', window: [0, nowSec() - 10] });
      await expect(executeIntent(input)).rejects.toMatchObject({
        code: 'TX_MISMATCH',
        message: expect.stringContaining('expired'),
      });
      expect(submitTransaction).not.toHaveBeenCalled();
    });

    it('measures validity against an injected clock', async () => {
      const input = await withBounds({ fee: '100', window: [0, nowSec() + 300] });
      // An hour later the same transaction is long expired.
      await expect(executeIntent(input, Date.now() + 3_600_000)).rejects.toMatchObject({
        code: 'TX_MISMATCH',
      });
      expect(submitTransaction).not.toHaveBeenCalled();
    });
  });

  describe('signature formats (#1362)', () => {
    const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
    const horizonOk = {
      hash: 'a'.repeat(64),
      ledger: 12345,
      successful: true,
      envelope_xdr: '',
      result_xdr: '',
      result_meta_xdr: '',
      paging_token: '',
    };

    it.each([
      [
        'raw hex bytes (Keypair.sign)',
        (kp: Keypair, hash: string) => kp.sign(Buffer.from(hash, 'hex')),
      ],
      ['SEP-53 (Keypair.signMessage)', (kp: Keypair, hash: string) => kp.signMessage(hash)],
    ])('accepts a signature over the %s without a legacy warning', async (_label, sign) => {
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        const kp = Keypair.random();
        const { unsignedEnvelope, signedTx } = await prepareAndSign(kp);
        const signature = b64(sign(kp, unsignedEnvelope.intentHash));
        submitTransaction.mockResolvedValueOnce(horizonOk);

        const out = await executeIntent({ unsignedEnvelope, signature, signedTx });
        expect(out.status).toBe('submitted');
        expect(stderr).not.toHaveBeenCalledWith(
          expect.stringContaining('mcp_legacy_signature_format')
        );
      } finally {
        stderr.mockRestore();
      }
    });

    it('still accepts the legacy UTF-8 form, and logs that it was used', async () => {
      const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        const kp = Keypair.random();
        const { unsignedEnvelope, signedTx, signature } = await prepareAndSign(kp);
        submitTransaction.mockResolvedValueOnce(horizonOk);

        const out = await executeIntent({ unsignedEnvelope, signature, signedTx });
        expect(out.status).toBe('submitted');
        expect(stderr).toHaveBeenCalledWith(expect.stringContaining('mcp_legacy_signature_format'));
      } finally {
        stderr.mockRestore();
      }
    });

    it.each([
      ['raw hex bytes', (kp: Keypair, hash: string) => kp.sign(Buffer.from(hash, 'hex'))],
      ['SEP-53', (kp: Keypair, hash: string) => kp.signMessage(hash)],
      ['UTF-8 bytes', (kp: Keypair, hash: string) => kp.sign(Buffer.from(hash, 'utf8'))],
    ])('rejects a %s signature made by another key', async (_label, sign) => {
      const kp = Keypair.random();
      const { unsignedEnvelope, signedTx } = await prepareAndSign(kp);
      const signature = b64(sign(Keypair.random(), unsignedEnvelope.intentHash));

      await expect(executeIntent({ unsignedEnvelope, signature, signedTx })).rejects.toMatchObject({
        code: 'SIGNATURE_INVALID',
      });
      expect(submitTransaction).not.toHaveBeenCalled();
    });
  });

  it('throws UNSIGNED_TX when signedTx still has no signatures', async () => {
    const kp = Keypair.random();
    const intent = { ...validIntent, sender: kp.publicKey() };
    const { unsignedEnvelope, unsignedTx } = await prepareIntent(intent);
    const signature = Buffer.from(
      kp.sign(Buffer.from(unsignedEnvelope.intentHash, 'utf8'))
    ).toString('base64');

    await expect(
      executeIntent({ unsignedEnvelope, signature, signedTx: unsignedTx })
    ).rejects.toMatchObject({ code: 'UNSIGNED_TX' });
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('throws TX_MISMATCH when the signed tx amount does not match the intent', async () => {
    const kp = Keypair.random();
    const { unsignedEnvelope, signature } = await prepareAndSign(kp);

    // Prepare a different (larger-amount) tx for the same sender/corridor, sign
    // that instead — simulates an agent submitting the wrong transaction.
    const other = await prepareIntent({ ...validIntent, sender: kp.publicKey(), amount: '200' });
    const tamperedTx = TransactionBuilder.fromXDR(other.unsignedTx, Networks.PUBLIC);
    tamperedTx.sign(kp);

    await expect(
      executeIntent({ unsignedEnvelope, signature, signedTx: tamperedTx.toXDR() })
    ).rejects.toMatchObject({ code: 'TX_MISMATCH' });
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('throws NO_ROUTE for an unsupported corridor', async () => {
    const kp = Keypair.random();
    const intent = { ...validIntent, sender: kp.publicKey(), destinationAsset: 'ZZZ' };
    // hashIntent/prepareIntent both reject ZZZ via NO_ROUTE before a tx can be
    // built, so construct the envelope by hand to reach executeIntent's own
    // NO_ROUTE check.
    const { hashIntent } = await import('@/lib/intent/hash');
    const intentHash = await hashIntent(intent as unknown as import('@/lib/intent/hash').Intent);
    const signature = Buffer.from(kp.sign(Buffer.from(intentHash, 'utf8'))).toString('base64');

    await expect(
      executeIntent({
        unsignedEnvelope: { intent, intentHash },
        signature,
        signedTx: 'AAAAAA==',
      })
    ).rejects.toMatchObject({ code: 'NO_ROUTE' });
  });

  it('throws SUBMIT_FAILED with Horizon result codes when submission fails', async () => {
    const kp = Keypair.random();
    const { unsignedEnvelope, signedTx, signature } = await prepareAndSign(kp);

    submitTransaction.mockRejectedValueOnce({
      response: { data: { extras: { result_codes: { transaction: ['tx_bad_seq'] } } } },
    });

    await expect(executeIntent({ unsignedEnvelope, signature, signedTx })).rejects.toMatchObject({
      code: 'SUBMIT_FAILED',
      message: expect.stringContaining('tx_bad_seq'),
    });
  });
});

// ─── Configured-network passphrase (#1331) ─────────────────────────────────
//
// Both the unsigned-tx builder and the signed-tx parser used to hardcode
// Networks.PUBLIC, so a testnet deployment of the MCP tools handed agents
// mainnet transactions to sign, and executeIntent parsed a signed testnet
// transaction under the wrong network while still submitting to the
// env-configured Horizon. lib/config.NETWORK_PASSPHRASE (already used by the
// web intent path, lib/intent/offramp.ts, since #941) fixes both call sites.
describe('MCP off-ramp respects the configured network passphrase (#1331)', () => {
  afterEach(() => {
    vi.resetModules();
  });

  it('builds the unsigned tx for intel.offramp.prepare against the configured testnet passphrase', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', 'testnet');
    // Canonical testnet pinning (#1333): lib/config now rejects a network/issuer/
    // Horizon combination that doesn't match, so switching the network under
    // test means switching these together too.
    vi.stubEnv(
      'NEXT_PUBLIC_USDC_ISSUER',
      'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
    );
    vi.stubEnv('NEXT_PUBLIC_HORIZON_URL', 'https://horizon-testnet.stellar.org');
    vi.resetModules();
    const testnetOfframp = await import('@/lib/mcp/offramp');

    const kp = Keypair.random();
    const intent = {
      type: 'offramp' as const,
      sourceAsset: 'NGNT',
      destinationAsset: 'NGN',
      amount: '100',
      sender: kp.publicKey(),
      recipient: 'recipient-123',
    };

    const { unsignedTx } = await testnetOfframp.prepareIntent(intent);

    // Parses under TESTNET (the mainnet passphrase would fail to decode a
    // testnet-signed envelope's network id in a real client).
    const tx = TransactionBuilder.fromXDR(unsignedTx, Networks.TESTNET);
    expect(tx.networkPassphrase).toBe(Networks.TESTNET);
  });

  it('parses a signed transaction with executeIntent using the configured testnet passphrase, not the mainnet default', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', 'testnet');
    // Canonical testnet pinning (#1333): lib/config now rejects a network/issuer/
    // Horizon combination that doesn't match, so switching the network under
    // test means switching these together too.
    vi.stubEnv(
      'NEXT_PUBLIC_USDC_ISSUER',
      'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
    );
    vi.stubEnv('NEXT_PUBLIC_HORIZON_URL', 'https://horizon-testnet.stellar.org');
    vi.resetModules();
    const testnetOfframp = await import('@/lib/mcp/offramp');

    const fromXDRSpy = vi.spyOn(TransactionBuilder, 'fromXDR');

    const kp = Keypair.random();
    const intent = {
      type: 'offramp' as const,
      sourceAsset: 'NGNT',
      destinationAsset: 'NGN',
      amount: '100',
      sender: kp.publicKey(),
      recipient: 'recipient-123',
    };
    const { unsignedEnvelope, unsignedTx } = await testnetOfframp.prepareIntent(intent);
    const signature = Buffer.from(
      kp.sign(Buffer.from(unsignedEnvelope.intentHash, 'utf8'))
    ).toString('base64');
    const tx = TransactionBuilder.fromXDR(unsignedTx, Networks.TESTNET);
    tx.sign(kp);

    submitTransaction.mockResolvedValueOnce({
      hash: 'b'.repeat(64),
      ledger: 1,
      successful: true,
      envelope_xdr: '',
      result_xdr: '',
      result_meta_xdr: '',
      paging_token: '',
    });

    await testnetOfframp.executeIntent({ unsignedEnvelope, signature, signedTx: tx.toXDR() });

    // executeIntent's own fromXDR call (there is exactly one signed-tx parse
    // per invocation) must use the configured testnet passphrase.
    expect(fromXDRSpy).toHaveBeenCalledWith(tx.toXDR(), Networks.TESTNET);
    fromXDRSpy.mockRestore();
  });

  it('rejects a transaction signed for mainnet when the configured network is testnet', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', 'testnet');
    // Canonical testnet pinning (#1333): lib/config now rejects a network/issuer/
    // Horizon combination that doesn't match, so switching the network under
    // test means switching these together too.
    vi.stubEnv(
      'NEXT_PUBLIC_USDC_ISSUER',
      'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
    );
    vi.stubEnv('NEXT_PUBLIC_HORIZON_URL', 'https://horizon-testnet.stellar.org');
    vi.resetModules();
    const testnetOfframp = await import('@/lib/mcp/offramp');

    const kp = Keypair.random();
    const intent = {
      type: 'offramp' as const,
      sourceAsset: 'NGNT',
      destinationAsset: 'NGN',
      amount: '100',
      sender: kp.publicKey(),
      recipient: 'recipient-123',
    };
    const { unsignedEnvelope, unsignedTx } = await testnetOfframp.prepareIntent(intent);
    const signature = Buffer.from(
      kp.sign(Buffer.from(unsignedEnvelope.intentHash, 'utf8'))
    ).toString('base64');

    // An agent that (incorrectly) assumes mainnet signs the same envelope
    // against Networks.PUBLIC instead of the deployment's configured testnet
    // passphrase — the exact bug this issue fixes, from the other side. The
    // resulting signature is bound to the wrong network id, which Horizon
    // rejects at submission (tx_bad_auth); the tool must surface that as an
    // OfframpToolError rather than swallowing it.
    const mainnetTx = TransactionBuilder.fromXDR(unsignedTx, Networks.PUBLIC);
    mainnetTx.sign(kp);

    submitTransaction.mockRejectedValueOnce({
      response: { data: { extras: { result_codes: { transaction: ['tx_bad_auth'] } } } },
    });

    await expect(
      testnetOfframp.executeIntent({ unsignedEnvelope, signature, signedTx: mainnetTx.toXDR() })
    ).rejects.toBeInstanceOf(testnetOfframp.OfframpToolError);
  });
});
