import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  runSep6Withdraw,
  Sep6CashOutError,
  type Sep6Question,
  type Sep6WithdrawParams,
} from '@/lib/stellar/sep6-withdraw';
import { classifyExecuteError, isRetryableExecuteError } from '@/lib/errors/messages';

// The answers below are the shapes testanchor.stellar.org gave on 2026-12-26.

const PARAMS: Sep6WithdrawParams = {
  anchorName: 'Test Anchor',
  transferServer: 'https://anchor.example/sep6/',
  kycServer: 'https://anchor.example/sep12/',
  jwt: 'jwt',
  account: 'GUSER',
  assetCode: 'USDC',
  amount: '5',
};

const USDC = {
  enabled: true,
  min_amount: 1,
  max_amount: 10,
  funding_methods: ['bank_account', 'cash'],
  types: { cash: { fields: {} }, bank_account: { fields: {} } },
};
const INFO = { withdraw: { USDC }, 'withdraw-exchange': { USDC } };
const ONE_METHOD = {
  withdraw: { USDC: { enabled: true, types: { bank_account: { fields: {} } } } },
};

const NEEDS_NAME = {
  status: 'NEEDS_INFO',
  fields: {
    first_name: { type: 'string', description: "The customer's first name", optional: false },
    city: { type: 'string', description: "The customer's city", optional: true },
  },
};
const NEEDS_BRANCH = {
  id: 'cust-1',
  status: 'NEEDS_INFO',
  fields: { bank_branch_number: { type: 'string', optional: false } },
};
const ACCEPTED = { id: 'cust-1', status: 'ACCEPTED' };

const INCOMPLETE = { transaction: { id: 'tx-1', status: 'incomplete' } };
const NEEDS_CUSTOMER = { transaction: { id: 'tx-1', status: 'pending_customer_info_update' } };
const PAYABLE = {
  transaction: {
    id: 'tx-1',
    status: 'pending_user_transfer_start',
    withdraw_anchor_account: 'GANCHOR',
    withdraw_memo: '42',
    withdraw_memo_type: 'id',
    amount_out: '3.81',
  },
};

type Reply = { status?: number; body: unknown };
type Call = { path: string; query: URLSearchParams; init: RequestInit | undefined };

let calls: Call[];

/** Answers each endpoint from its own list; the last answer repeats. */
function anchor(replies: Record<string, (Reply | object)[]>) {
  const used: Record<string, number> = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const name = `${init?.method === 'PUT' ? 'PUT ' : ''}${url.pathname}`;
      calls.push({ path: name, query: url.searchParams, init });
      const list = replies[name];
      if (!list) throw new Error(`unexpected request: ${name}`);
      const index = Math.min(used[name] ?? 0, list.length - 1);
      used[name] = index + 1;
      const reply = list[index]!;
      const { status = 200, body } = 'body' in reply ? (reply as Reply) : { body: reply };
      return new Response(JSON.stringify(body), { status });
    })
  );
}

/** Runs the flow with timers advancing by themselves, answering each form in turn. */
async function run(answers: Record<string, string | File>[], params = PARAMS) {
  const questions: Sep6Question[] = [];
  const waits: string[] = [];
  const ask = vi.fn(async (question: Sep6Question) => {
    questions.push(question);
    return answers[questions.length - 1] ?? {};
  });
  const result = runSep6Withdraw(params, { ask, onWait: (m) => waits.push(m) }).then(
    (payment) => ({ payment, error: null }),
    (error: Error) => ({ payment: null, error })
  );
  await vi.runAllTimersAsync();
  return { ...(await result), questions, waits };
}

const sentTo = (path: string) => calls.filter((c) => c.path === path);
const bodyOf = (call: Call | undefined) => JSON.parse(String(call?.init?.body));

beforeEach(() => {
  calls = [];
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('runSep6Withdraw', () => {
  it('asks how to be paid, then for each detail the anchor still needs, and says where to pay', async () => {
    anchor({
      '/sep6/info': [INFO],
      '/sep6/withdraw': [{ id: 'tx-1' }],
      '/sep6/transaction': [INCOMPLETE, NEEDS_CUSTOMER, PAYABLE],
      '/sep12/customer': [NEEDS_NAME, NEEDS_BRANCH, ACCEPTED],
      'PUT /sep12/customer': [{ status: 202, body: { id: 'cust-1' } }],
    });

    const { payment, questions } = await run([
      { type: 'bank_account' },
      { first_name: 'Ada', city: '' },
      { bank_branch_number: '7' },
    ]);

    expect(payment).toEqual({
      transactionId: 'tx-1',
      withdrawAnchorAccount: 'GANCHOR',
      memo: '42',
      memoType: 'id',
      amountOut: '3.81',
    });
    expect(questions.map((q) => [q.kind, Object.keys(q.fields)])).toEqual([
      ['method', ['type']],
      ['details', ['first_name', 'city']],
      ['details', ['bank_branch_number']],
    ]);

    const withdraw = sentTo('/sep6/withdraw')[0]!.query;
    expect(Object.fromEntries(withdraw)).toEqual({
      asset_code: 'USDC',
      type: 'bank_account',
      funding_method: 'bank_account',
      account: 'GUSER',
      amount: '5',
    });
    // Blank optional answers are left out; the record they belong to is named.
    expect(bodyOf(sentTo('PUT /sep12/customer')[0])).toEqual({
      first_name: 'Ada',
      transaction_id: 'tx-1',
    });
    expect(bodyOf(sentTo('PUT /sep12/customer')[1])).toMatchObject({ id: 'cust-1' });
  });

  it('sends every request to the anchor and none to us', async () => {
    anchor({
      '/sep6/info': [ONE_METHOD],
      '/sep6/withdraw': [{ id: 'tx-1' }],
      '/sep6/transaction': [NEEDS_CUSTOMER, PAYABLE],
      '/sep12/customer': [NEEDS_NAME, ACCEPTED],
      'PUT /sep12/customer': [{ body: { id: 'cust-1' } }],
    });

    await run([{ first_name: 'Ada' }]);

    const hosts = vi.mocked(fetch).mock.calls.map(([input]) => new URL(String(input)).host);
    expect(new Set(hosts)).toEqual(new Set(['anchor.example']));
  });

  it('starts against a firm quote when there is one', async () => {
    anchor({
      '/sep6/info': [INFO],
      '/sep6/withdraw-exchange': [{ id: 'tx-1' }],
      '/sep6/transaction': [PAYABLE],
    });

    await run([{ type: 'cash' }], {
      ...PARAMS,
      quote: { id: 'q-1', destinationAsset: 'iso4217:USD' },
    });

    const query = Object.fromEntries(sentTo('/sep6/withdraw-exchange')[0]!.query);
    expect(query).toMatchObject({
      source_asset: 'USDC',
      destination_asset: 'iso4217:USD',
      quote_id: 'q-1',
      type: 'cash',
    });
    expect(query).not.toHaveProperty('asset_code');
  });

  it('gives refused details back with the reason, to be corrected', async () => {
    const reason = "Invalid 'birth_date'. Expected format: YYYY-MM-DD";
    anchor({
      '/sep6/info': [ONE_METHOD],
      '/sep6/withdraw': [{ id: 'tx-1' }],
      '/sep6/transaction': [NEEDS_CUSTOMER, PAYABLE],
      '/sep12/customer': [NEEDS_NAME, NEEDS_NAME, ACCEPTED],
      'PUT /sep12/customer': [{ status: 400, body: { error: reason } }, { body: { id: 'c' } }],
    });

    const { payment, questions } = await run([{ first_name: 'A' }, { first_name: 'Ada' }]);

    expect(payment).not.toBeNull();
    expect(questions[1]).toMatchObject({ error: reason, answers: { first_name: 'A' } });
  });

  it('asks again for a detail the anchor rejected after reading it', async () => {
    anchor({
      '/sep6/info': [ONE_METHOD],
      '/sep6/withdraw': [{ id: 'tx-1' }],
      '/sep6/transaction': [NEEDS_CUSTOMER, PAYABLE],
      '/sep12/customer': [
        {
          status: 'NEEDS_INFO',
          provided_fields: {
            photo_id_front: { type: 'binary', status: 'REJECTED', error: 'blurry' },
          },
        },
        ACCEPTED,
      ],
      'PUT /sep12/customer': [{ body: { id: 'c' } }],
    });
    const photo = new File(['x'], 'id.png', { type: 'image/png' });

    const { questions } = await run([{ photo_id_front: photo }]);

    expect(questions[0]!.error).toBe('Photo ID front: blurry');
    const put = sentTo('PUT /sep12/customer')[0]!;
    // A file needs a form, and the browser sets that content type itself.
    expect(put.init?.body).toBeInstanceOf(FormData);
    expect(put.init?.headers).not.toHaveProperty('Content-Type');
    expect([...(put.init!.body as FormData).keys()]).toEqual(['transaction_id', 'photo_id_front']);
  });

  it('handles an anchor that wants the details before it opens a transaction', async () => {
    anchor({
      '/sep6/info': [ONE_METHOD],
      '/sep6/withdraw': [
        {
          status: 403,
          body: { type: 'non_interactive_customer_info_needed', fields: ['last_name'] },
        },
        { status: 403, body: { type: 'customer_info_status', status: 'pending' } },
        { id: 'tx-1', account_id: 'GLEGACY', memo: 'abc', memo_type: 'text' },
      ],
      '/sep6/transaction': [{ transaction: { id: 'tx-1', status: 'pending_user_transfer_start' } }],
      '/sep12/customer': [ACCEPTED],
      'PUT /sep12/customer': [{ body: { id: 'c' } }],
    });

    const { payment, questions } = await run([{ last_name: 'Lovelace' }]);

    expect(Object.keys(questions[0]!.fields)).toEqual(['last_name']);
    // An older anchor names the account when the withdrawal starts, not on the transaction.
    expect(payment).toMatchObject({ withdrawAnchorAccount: 'GLEGACY', memo: 'abc' });
  });

  it('stops after two minutes when the anchor accepts the request and then does nothing', async () => {
    anchor({
      '/sep6/info': [ONE_METHOD],
      '/sep6/withdraw': [{ id: 'tx-1' }],
      '/sep6/transaction': [INCOMPLETE],
    });

    const { error, waits } = await run([]);

    expect(error).toBeInstanceOf(Sep6CashOutError);
    expect(error!.message).toContain('has not acted on it for 2 minutes');
    expect(error!.message).toContain('Nothing has been sent');
    expect(isRetryableExecuteError(error)).toBe(true);
    expect(waits.at(-1)).toBe('Waiting for Test Anchor to set up your cash-out…');
  });

  it.each([
    ['too much', '11', 'at most 10 USDC'],
    ['too little', '0.5', 'at least 1 USDC'],
  ])('refuses %s before asking anything', async (_name, amount, limit) => {
    anchor({ '/sep6/info': [INFO] });

    const { error, questions } = await run([], { ...PARAMS, amount });

    expect(error!.message).toContain(limit);
    expect(questions).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it.each([
    ['the anchor rejects the customer', { status: 'REJECTED', message: 'sanctioned country' }],
    ['the anchor closes the transaction', null],
  ])('ends without a payment when %s', async (_name, customer) => {
    anchor({
      '/sep6/info': [ONE_METHOD],
      '/sep6/withdraw': [{ id: 'tx-1' }],
      '/sep6/transaction': customer
        ? [NEEDS_CUSTOMER]
        : [{ transaction: { status: 'expired', message: 'took too long' } }],
      ...(customer ? { '/sep12/customer': [customer] } : {}),
    });

    const { payment, error } = await run([]);

    expect(payment).toBeNull();
    expect(error).toBeInstanceOf(Sep6CashOutError);
    // Shown as written, not collapsed into the "challenge expired" hint.
    expect(classifyExecuteError(error)).toBe(error!.message);
  });

  it('will not name a payment when the anchor gives no account', async () => {
    anchor({
      '/sep6/info': [ONE_METHOD],
      '/sep6/withdraw': [{ id: 'tx-1' }],
      '/sep6/transaction': [{ transaction: { status: 'pending_user_transfer_start' } }],
    });

    const { error } = await run([]);
    expect(error!.message).toContain('did not say where to send the payment');
  });

  it('gives up on an anchor that never stops asking', async () => {
    anchor({
      '/sep6/info': [ONE_METHOD],
      '/sep6/withdraw': [{ id: 'tx-1' }],
      '/sep6/transaction': [NEEDS_CUSTOMER],
      '/sep12/customer': [NEEDS_NAME],
      'PUT /sep12/customer': [{ body: { id: 'c' } }],
    });

    const { error, questions } = await run([]);
    expect(error!.message).toContain('keeps asking for more details');
    expect(questions).toHaveLength(8);
  });

  it('stops at once when the user cancels', async () => {
    anchor({
      '/sep6/info': [ONE_METHOD],
      '/sep6/withdraw': [{ id: 'tx-1' }],
      '/sep6/transaction': [INCOMPLETE],
    });
    const abort = new AbortController();
    const result = runSep6Withdraw(PARAMS, {
      ask: vi.fn(),
      onWait: vi.fn(),
      signal: abort.signal,
    }).catch((err: Error) => err);
    await vi.advanceTimersByTimeAsync(4_000);
    abort.abort();

    expect(((await result) as Error).name).toBe('AbortError');
  });
});
