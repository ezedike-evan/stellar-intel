import { SepError, parseSepErrorBody } from './errors';
import { getCustomer, putCustomer, type KycAnswers } from './sep12';
import { humanizeKey, type RawKycField } from './sep6-form';
import type { Sep12CustomerResponse } from '@/types';

/**
 * A SEP-6 withdrawal from the browser, up to the point where the anchor can be paid.
 *
 * Every request goes from the user's browser to the anchor. Identity and bank details
 * never pass through a Stellar Intel server, and nothing here stores or logs them.
 * The caller shows the forms (`ask`) and makes the payment.
 */

const POLL_MS = 3_000;
/** Failed status reads in a row before giving up; a single dropped request is normal. */
const MAX_FAILED_POLLS = 5;
/** How long the anchor may take to act on a request it has accepted. */
const SETUP_TIMEOUT_MS = 2 * 60_000;
/** How long the anchor may take to review details it has been given. */
const REVIEW_TIMEOUT_MS = 10 * 60_000;
/** An anchor that keeps asking after this many forms is not going to be satisfied. */
const MAX_FORMS = 8;

const ENDED = new Set(['error', 'expired', 'no_market', 'too_small', 'too_large', 'refunded']);

/** A SEP-6 withdrawal that cannot go on. The message is written for the user. */
export class Sep6CashOutError extends Error {
  readonly retryable: boolean;

  constructor(message: string, options: { retryable?: boolean } = {}) {
    super(message);
    this.name = 'Sep6CashOutError';
    this.retryable = options.retryable ?? false;
  }
}

/** One form for the user to fill in. */
export interface Sep6Question {
  /** `method`: how to be paid. `details`: what the anchor needs to know. */
  kind: 'method' | 'details';
  fields: Record<string, RawKycField>;
  /** What the user typed last time, when the anchor refused it. */
  answers?: KycAnswers;
  /** Why the anchor refused it. */
  error?: string;
}

export interface Sep6WithdrawParams {
  anchorName: string;
  transferServer: string;
  kycServer: string;
  jwt: string;
  account: string;
  assetCode: string;
  amount: string;
  /** A firm SEP-38 quote, with the payout asset it was given for. */
  quote?: { id: string; destinationAsset: string };
}

export interface Sep6WithdrawIo {
  ask(question: Sep6Question): Promise<KycAnswers>;
  /** Called with what the anchor is doing whenever there is nothing for the user to do. */
  onWait(message: string): void;
  signal?: AbortSignal;
}

/** Where to pay, once the anchor has everything it needs. */
export interface Sep6Payment {
  transactionId: string;
  withdrawAnchorAccount: string;
  memo: string;
  memoType: string;
  amountOut?: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    if (signal?.aborted) {
      reject(new DOMException('Cancelled', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

async function getJson(
  url: string,
  jwt: string | null,
  signal?: AbortSignal
): Promise<{ ok: boolean; status: number; body: unknown }> {
  const res = await fetch(url, {
    headers: jwt ? { Authorization: `Bearer ${jwt}` } : {},
    ...(signal ? { signal } : {}),
  });
  return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) };
}

// ─── GET /info ────────────────────────────────────────────────────────────────

interface PayoutOptions {
  min: number | null;
  max: number | null;
  methods: { id: string; fields: Record<string, RawKycField> }[];
}

/** The ways an anchor pays out an asset. `funding_methods` is current; `types` is older. */
function parsePayoutOptions(asset: Record<string, unknown>): PayoutOptions {
  const types = isRecord(asset['types']) ? asset['types'] : {};
  const funding = Array.isArray(asset['funding_methods'])
    ? asset['funding_methods'].filter((m): m is string => typeof m === 'string')
    : [];
  const ids = [...new Set([...funding, ...Object.keys(types)])];

  return {
    min: typeof asset['min_amount'] === 'number' ? asset['min_amount'] : null,
    max: typeof asset['max_amount'] === 'number' ? asset['max_amount'] : null,
    methods: ids.map((id) => {
      const type = types[id];
      const fields = isRecord(type) && isRecord(type['fields']) ? type['fields'] : {};
      return { id, fields: fields as Record<string, RawKycField> };
    }),
  };
}

async function getPayoutOptions(
  params: Sep6WithdrawParams,
  signal?: AbortSignal
): Promise<PayoutOptions> {
  const { ok, status, body } = await getJson(`${params.transferServer}/info`, null, signal);
  if (!ok) throw parseSepErrorBody(body, status);

  const map = isRecord(body) ? body[params.quote ? 'withdraw-exchange' : 'withdraw'] : null;
  const asset = isRecord(map) ? map[params.assetCode] : null;
  if (!isRecord(asset) || asset['enabled'] === false) {
    throw new Sep6CashOutError(
      `${params.anchorName} is not taking ${params.assetCode} cash-outs here right now. Nothing has been sent.`
    );
  }
  return parsePayoutOptions(asset);
}

function checkAmount({ min, max }: PayoutOptions, params: Sep6WithdrawParams): void {
  const amount = Number(params.amount);
  const low = min !== null && amount < min;
  // Some anchors publish 0 for "no limit".
  const high = max !== null && max > 0 && amount > max;
  if (!low && !high) return;
  const limit = low ? `at least ${min}` : `at most ${max}`;
  throw new Sep6CashOutError(
    `${params.anchorName} accepts ${limit} ${params.assetCode} per cash-out. Nothing has been sent. Change the amount and try again.`
  );
}

// ─── SEP-12 details ───────────────────────────────────────────────────────────

/** The fields still to be given: the ones asked for, and any the anchor turned down. */
function openFields(customer: Sep12CustomerResponse): {
  fields: Record<string, RawKycField>;
  errors: string[];
} {
  const fields: Record<string, RawKycField> = { ...customer.fields };
  const errors: string[] = [];
  for (const [key, field] of Object.entries(customer.provided_fields ?? {})) {
    if (field.status !== 'REJECTED') continue;
    fields[key] = { ...field, optional: false };
    errors.push(`${humanizeKey(key)}: ${field.error ?? 'the anchor did not accept this'}`);
  }
  return { fields, errors };
}

class Cashout {
  private formsShown = 0;

  constructor(
    private readonly params: Sep6WithdrawParams,
    private readonly io: Sep6WithdrawIo
  ) {}

  private async ask(question: Sep6Question): Promise<KycAnswers> {
    this.formsShown += 1;
    if (this.formsShown > MAX_FORMS) {
      throw new Sep6CashOutError(
        `${this.params.anchorName} keeps asking for more details. Nothing has been sent. Choose another anchor.`
      );
    }
    return this.io.ask(question);
  }

  private reviewTimedOut(): Sep6CashOutError {
    return new Sep6CashOutError(
      `${this.params.anchorName} is still reviewing your details. Nothing has been sent. Start the cash-out again later.`,
      { retryable: true }
    );
  }

  /**
   * Gives the anchor the details it asks for, until it accepts them.
   * `needed` are keys that `/withdraw` named and SEP-12 may not.
   */
  async giveDetails(transactionId?: string, needed: string[] = []): Promise<void> {
    const { anchorName, kycServer, jwt } = this.params;
    let stillNeeded = needed;
    let refused: { answers: KycAnswers; error: string } | null = null;
    let sent = false;
    let waited = 0;

    while (true) {
      const customer = await getCustomer(kycServer, jwt, {
        ...(transactionId ? { transaction_id: transactionId } : {}),
        ...(this.io.signal ? { signal: this.io.signal } : {}),
      });
      if (customer.status === 'REJECTED') {
        throw new Sep6CashOutError(
          `${anchorName} did not accept your details${customer.message ? ` (${customer.message})` : ''}. Nothing has been sent. Choose another anchor.`
        );
      }

      const { fields, errors } = openFields(customer);
      for (const key of stillNeeded) fields[key] ??= {};
      const required = Object.values(fields).some((field) => field.optional !== true);

      if (customer.status === 'ACCEPTED' && stillNeeded.length === 0) return;

      // Nothing the user has to add: the anchor is reading what it was given.
      const waiting = customer.status === 'PROCESSING' || (sent && !required && !refused);
      if (waiting) {
        this.io.onWait(`${anchorName} is reviewing your details…`);
        if (waited >= REVIEW_TIMEOUT_MS) throw this.reviewTimedOut();
        await pause(POLL_MS, this.io.signal);
        waited += POLL_MS;
        continue;
      }

      const error: string | undefined = refused?.error ?? (errors.join('. ') || undefined);
      const answers: KycAnswers = await this.ask({
        kind: 'details',
        fields,
        ...(refused ? { answers: refused.answers } : {}),
        ...(error ? { error } : {}),
      });
      this.io.onWait(`Sending your details to ${anchorName}…`);
      try {
        await putCustomer(kycServer, jwt, {
          ...answers,
          ...(customer.id ? { id: customer.id } : {}),
          ...(transactionId ? { transaction_id: transactionId } : {}),
        });
        sent = true;
        refused = null;
        stillNeeded = [];
        waited = 0;
      } catch (err) {
        // A 400 is about what was typed, so give it back to be corrected.
        if (!(err instanceof SepError) || err.httpStatus !== 400) throw err;
        refused = { answers, error: err.message };
      }
    }
  }

  // ─── GET /withdraw ──────────────────────────────────────────────────────────

  /** How the user wants to be paid, and what `/withdraw` needs to know about it. */
  async chooseMethod(options: PayoutOptions): Promise<Record<string, string>> {
    const { methods } = options;
    let method = methods[0];
    if (methods.length > 1) {
      const choices = methods.map((m) => m.id);
      const { type } = await this.ask({
        kind: 'method',
        fields: { type: { label: 'How do you want to be paid?', choices } },
      });
      method = methods.find((m) => m.id === type);
    }
    if (!method) return {};

    const extra =
      Object.keys(method.fields).length > 0
        ? await this.ask({ kind: 'details', fields: method.fields })
        : {};
    return {
      ...Object.fromEntries(
        Object.entries(extra).filter((e): e is [string, string] => typeof e[1] === 'string')
      ),
      type: method.id,
      funding_method: method.id,
    };
  }

  async start(method: Record<string, string>): Promise<Record<string, unknown>> {
    const { anchorName, transferServer, jwt, account, assetCode, amount, quote } = this.params;
    const url = new URL(`${transferServer}/${quote ? 'withdraw-exchange' : 'withdraw'}`);
    const query = {
      ...(quote
        ? { source_asset: assetCode, destination_asset: quote.destinationAsset, quote_id: quote.id }
        : { asset_code: assetCode }),
      ...method,
      account,
      amount,
    };
    for (const [key, value] of Object.entries(query)) if (value) url.searchParams.set(key, value);

    let waited = 0;
    while (true) {
      this.io.onWait(`Starting your cash-out with ${anchorName}…`);
      const { ok, status, body } = await getJson(url.toString(), jwt, this.io.signal);
      const answer = isRecord(body) ? body : {};

      if (ok && text(answer['id'])) return answer;
      if (ok) {
        throw new Sep6CashOutError(
          `${anchorName} did not say how to track this cash-out, so it is not safe to pay. Nothing has been sent.`
        );
      }

      const type = answer['type'];
      if (type === 'non_interactive_customer_info_needed') {
        const keys = Array.isArray(answer['fields']) ? answer['fields'] : [];
        await this.giveDetails(
          undefined,
          keys.filter((key): key is string => typeof key === 'string')
        );
        continue;
      }
      if (type === 'customer_info_status' && answer['status'] !== 'denied') {
        this.io.onWait(`${anchorName} is reviewing your details…`);
        if (waited >= REVIEW_TIMEOUT_MS) throw this.reviewTimedOut();
        await pause(POLL_MS, this.io.signal);
        waited += POLL_MS;
        continue;
      }
      if (type === 'customer_info_status') {
        throw new Sep6CashOutError(
          `${anchorName} did not accept your details. Nothing has been sent. Choose another anchor.`
        );
      }
      if (type === 'interactive_customer_info_needed') {
        throw new Sep6CashOutError(
          `${anchorName} needs you to finish on its own page. Nothing has been sent.`
        );
      }
      throw parseSepErrorBody(body, status);
    }
  }

  // ─── GET /transaction ───────────────────────────────────────────────────────

  async waitUntilPayable(started: Record<string, unknown>): Promise<Sep6Payment> {
    const { anchorName, transferServer, jwt } = this.params;
    const transactionId = String(started['id']);
    const url = `${transferServer}/transaction?id=${encodeURIComponent(transactionId)}`;
    let failures = 0;
    let waited = 0;
    let lastStatus = '';

    while (true) {
      let tx: Record<string, unknown> | null = null;
      try {
        const { ok, status, body } = await getJson(url, jwt, this.io.signal);
        if (!ok) throw parseSepErrorBody(body, status);
        tx = isRecord(body) && isRecord(body['transaction']) ? body['transaction'] : {};
        failures = 0;
      } catch (err) {
        if (this.io.signal?.aborted) throw err;
        failures += 1;
        if (failures >= MAX_FAILED_POLLS) throw err;
      }

      if (tx) {
        const status = text(tx['status']) ?? '';
        if (status !== lastStatus) waited = 0;
        lastStatus = status;

        if (status === 'pending_user_transfer_start') {
          const account = text(tx['withdraw_anchor_account']) ?? text(started['account_id']);
          if (!account) {
            throw new Sep6CashOutError(
              `${anchorName} did not say where to send the payment. Nothing has been sent.`
            );
          }
          const amountOut = text(tx['amount_out']);
          return {
            transactionId,
            withdrawAnchorAccount: account,
            memo: text(tx['withdraw_memo']) ?? text(started['memo']) ?? '',
            memoType: text(tx['withdraw_memo_type']) ?? text(started['memo_type']) ?? 'text',
            ...(amountOut ? { amountOut } : {}),
          };
        }
        if (ENDED.has(status)) {
          throw new Sep6CashOutError(
            `${anchorName} closed this cash-out (${text(tx['message']) ?? status.replaceAll('_', ' ')}). Nothing has been sent.`,
            { retryable: status === 'expired' }
          );
        }
        if (status === 'pending_customer_info_update') await this.giveDetails(transactionId);
        if (status === 'pending_transaction_info_update') {
          throw new Sep6CashOutError(
            `${anchorName} asks for something this form cannot send. Nothing has been sent. Choose another anchor.`
          );
        }
      }

      const settingUp = lastStatus === '' || lastStatus === 'incomplete';
      this.io.onWait(
        settingUp
          ? `Waiting for ${anchorName} to set up your cash-out…`
          : `${anchorName} is reviewing your cash-out…`
      );
      if (settingUp && waited >= SETUP_TIMEOUT_MS) {
        throw new Sep6CashOutError(
          `${anchorName} accepted your request but has not acted on it for 2 minutes, so it may be having trouble. Nothing has been sent. Try again later.`,
          { retryable: true }
        );
      }
      if (waited >= REVIEW_TIMEOUT_MS) throw this.reviewTimedOut();
      await pause(POLL_MS, this.io.signal);
      waited += POLL_MS;
    }
  }
}

/** Runs the withdrawal until the anchor says where to pay. Sends no money. */
export async function runSep6Withdraw(
  params: Sep6WithdrawParams,
  io: Sep6WithdrawIo
): Promise<Sep6Payment> {
  // Some anchors publish their servers with a trailing slash.
  const trimmed = {
    ...params,
    transferServer: params.transferServer.replace(/\/+$/, ''),
    kycServer: params.kycServer.replace(/\/+$/, ''),
  };
  io.onWait(`Asking ${params.anchorName} how it pays out…`);
  const options = await getPayoutOptions(trimmed, io.signal);
  checkAmount(options, trimmed);

  const cashout = new Cashout(trimmed, io);
  const method = await cashout.chooseMethod(options);
  const started = await cashout.start(method);
  return cashout.waitUntilPayable(started);
}
