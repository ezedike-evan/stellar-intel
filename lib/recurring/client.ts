import type { AuthorizationState } from './due';
import type { StandingExecutionRecord } from './authorization-store';
import type { RecurringControl } from './control';
import type {
  ExecutionSettlement,
  SignedStandingAuthorization,
  StandingAuthorizationPeriod,
  StandingAuthorizationStatus,
  StandingAuthorizationTerms,
} from '@/types/recurring';

// ─── Browser helpers for standing orders ─────────────────────────────────────
//
// The ids of the standing orders this browser created, and thin wrappers over
// the /api/recurring routes. No server imports (types only), so the off-ramp
// page, the reminder banner and the /recurring page can use it.

export const RECURRING_IDS_STORAGE_KEY = 'si_recurring_ids';

/** The stored standing-order ids, or [] when storage is empty, blocked or corrupt. */
export function loadRecurringIds(): string[] {
  try {
    const raw = window.localStorage.getItem(RECURRING_IDS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

function storeRecurringIds(ids: string[]): void {
  try {
    window.localStorage.setItem(RECURRING_IDS_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Storage is blocked or full: the id is not remembered, and nothing breaks.
  }
}

/** Remembers a standing-order id, newest first. An id already stored is moved, not repeated. */
export function saveRecurringId(id: string): void {
  storeRecurringIds([id, ...loadRecurringIds().filter((stored) => stored !== id)]);
}

/** Forgets a standing-order id, for example one the server no longer knows. */
export function forgetRecurringId(id: string): void {
  storeRecurringIds(loadRecurringIds().filter((stored) => stored !== id));
}

/** A fresh replay nonce: 16 random bytes as 32 lowercase hex characters. */
export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The source and destination asset codes named by a corridor id such as `usdc-ngn`. */
export function corridorAssets(corridorId: string): {
  sourceAsset: string;
  destinationAsset: string;
} {
  const [source = '', destination = ''] = corridorId.split('-');
  return { sourceAsset: source.toUpperCase(), destinationAsset: destination.toUpperCase() };
}

export interface StandingOrderInput {
  sender: string;
  corridorId: string;
  amount: string;
  perPeriodCap: string;
  period: StandingAuthorizationPeriod;
  /** An ISO 8601 datetime. It is re-serialised with `toISOString()`. */
  stopAt: string;
  anchorAllowlist: string[];
}

/**
 * The terms the sender signs once (REC001). The assets come from the corridor id,
 * the order starts now and the nonce is fresh, so signing the same choices twice
 * gives two different orders.
 */
export function buildTerms(
  input: StandingOrderInput,
  now: Date = new Date()
): StandingAuthorizationTerms {
  return {
    type: 'recurring-authorization',
    version: 1,
    sender: input.sender,
    corridorId: input.corridorId,
    ...corridorAssets(input.corridorId),
    amount: input.amount,
    perPeriodCap: input.perPeriodCap,
    period: input.period,
    startAt: now.toISOString(),
    stopAt: new Date(input.stopAt).toISOString(),
    anchorAllowlist: [...input.anchorAllowlist],
    nonce: newNonce(),
  };
}

/** How far ahead a stop date may be. Matches STANDING_AUTHORIZATION_MAX_DAYS on the server. */
export const STOP_DATE_MAX_DAYS = 366;

const DAY_MS = 24 * 60 * 60 * 1000;

/** A date as `<input type="date">` holds it (`YYYY-MM-DD`), in the browser's time zone. */
function toDateInputValue(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * The earliest and latest stop dates for an order created now: tomorrow, and
 * STOP_DATE_MAX_DAYS ahead. Midnight of either day is after now and within the
 * server's window.
 */
export function stopDateBounds(now: Date = new Date()): { min: string; max: string } {
  return {
    min: toDateInputValue(new Date(now.getTime() + DAY_MS)),
    max: toDateInputValue(new Date(now.getTime() + STOP_DATE_MAX_DAYS * DAY_MS)),
  };
}

/**
 * A `YYYY-MM-DD` stop date as the ISO instant of midnight that day in the
 * browser's time zone. Throws a RangeError for anything else.
 */
export function stopDateToIso(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new RangeError(`Invalid stop date: ${date}`);
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])).toISOString();
}

/** How long a signed control message stays valid before the server refuses it. */
export const CONTROL_DEADLINE_MS = 10 * 60 * 1000;

/** The pause, resume or cancel message the sender signs for one order (REC008). */
export function buildControl(
  order: { id: string; terms: StandingAuthorizationTerms },
  action: RecurringControl['action'],
  now: Date = new Date()
): RecurringControl {
  return {
    type: 'recurring-control',
    action,
    authorizationId: order.id,
    sender: order.terms.sender,
    sourceAsset: order.terms.sourceAsset,
    destinationAsset: order.terms.destinationAsset,
    amount: order.terms.amount,
    nonce: newNonce(),
    deadline: new Date(now.getTime() + CONTROL_DEADLINE_MS).toISOString(),
  };
}

/** One execution as GET /api/recurring/{id} returns it; `settlement` is null until known. */
export interface StandingExecutionView extends StandingExecutionRecord {
  settlement: ExecutionSettlement | null;
}

export interface StandingOrderView {
  id: string;
  termsHash: string;
  terms: StandingAuthorizationTerms;
  status: StandingAuthorizationStatus;
  state: AuthorizationState;
  executions: StandingExecutionView[];
}

export interface CreatedStandingOrder {
  id: string;
  termsHash: string;
  state: AuthorizationState;
}

export interface ControlRequest {
  control: RecurringControl;
  signature: string;
  publicKey: string;
}

export interface ControlResult {
  id: string;
  status: StandingAuthorizationStatus;
  state: AuthorizationState;
}

/** An Error that carries the API's error `code`. */
export class RecurringApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = 'RecurringApiError';
  }
}

async function parseOrThrow<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as { code?: string; message?: string };
  if (!res.ok) {
    throw new RecurringApiError(
      body.code ?? `HTTP_${res.status}`,
      body.message ?? `Request failed with status ${res.status}`,
      res.status
    );
  }
  return body as T;
}

function postJson(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

/** POST /api/recurring. Throws a RecurringApiError on a non-2xx answer. */
export async function createStandingOrder(
  signed: SignedStandingAuthorization
): Promise<CreatedStandingOrder> {
  return parseOrThrow<CreatedStandingOrder>(await postJson('/api/recurring', signed));
}

/** GET /api/recurring/{id}. Throws a RecurringApiError on a non-2xx answer. */
export async function fetchStandingOrder(id: string): Promise<StandingOrderView> {
  const res = await fetch(`/api/recurring/${encodeURIComponent(id)}`);
  return parseOrThrow<StandingOrderView>(res);
}

/** POST /api/recurring/{id}/control. Throws a RecurringApiError on a non-2xx answer. */
export async function sendControl(id: string, body: ControlRequest): Promise<ControlResult> {
  return parseOrThrow<ControlResult>(
    await postJson(`/api/recurring/${encodeURIComponent(id)}/control`, body)
  );
}

/**
 * The code to show when a standing-order action fails: the API's code, the
 * signer's code (for example SIGN_REJECTED), or NETWORK_ERROR when the request
 * never got an answer.
 */
export function failureCode(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string') {
    return err.code;
  }
  return 'NETWORK_ERROR';
}
