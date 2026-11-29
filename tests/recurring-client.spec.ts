import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import {
  CONTROL_DEADLINE_MS,
  RECURRING_IDS_STORAGE_KEY,
  RecurringApiError,
  STOP_DATE_MAX_DAYS,
  buildControl,
  buildTerms,
  createStandingOrder,
  failureCode,
  forgetRecurringId,
  loadRecurringIds,
  newNonce,
  saveRecurringId,
  sendControl,
  stopDateBounds,
  stopDateToIso,
} from '@/lib/recurring/client';
import { RecurringControlSchema } from '@/lib/recurring/control';
import { STANDING_AUTHORIZATION_MAX_DAYS } from '@/lib/recurring/authorization';
import { StandingAuthorizationTermsSchema } from '@/types/recurring';

// REC010 — browser helpers behind the /recurring page.

const SENDER = Keypair.random().publicKey();
const NOW = new Date('2026-11-28T10:00:00.000Z');
const ID_A = '0b6f1f8e-3a52-4c1d-9a0e-5f2b7c4d8e11';
const ID_B = '6c2d9a4b-1e7f-4b3a-8d5c-2a9e0f1b3c77';

const INPUT = {
  sender: SENDER,
  corridorId: 'usdc-brl',
  amount: '100',
  perPeriodCap: '150',
  period: 'monthly' as const,
  stopAt: '2027-03-01T00:00:00.000Z',
  anchorAllowlist: ['moneygram', 'aps'],
};

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => localStorage.clear());
afterEach(() => localStorage.clear());

describe('buildTerms', () => {
  it('derives the assets from the corridor id and passes StandingAuthorizationTermsSchema', () => {
    const terms = buildTerms(INPUT, NOW);

    expect(terms).toMatchObject({
      type: 'recurring-authorization',
      version: 1,
      sender: SENDER,
      corridorId: 'usdc-brl',
      sourceAsset: 'USDC',
      destinationAsset: 'BRL',
      amount: '100',
      perPeriodCap: '150',
      period: 'monthly',
      startAt: NOW.toISOString(),
      stopAt: '2027-03-01T00:00:00.000Z',
      anchorAllowlist: ['moneygram', 'aps'],
    });
    expect(StandingAuthorizationTermsSchema.safeParse(terms).success).toBe(true);
  });

  it('uses a fresh nonce each time', () => {
    expect(buildTerms(INPUT, NOW).nonce).not.toBe(buildTerms(INPUT, NOW).nonce);
  });

  it('turns a picked stop date into an instant the schema accepts', () => {
    const { max } = stopDateBounds(NOW);
    const terms = buildTerms({ ...INPUT, stopAt: stopDateToIso(max) }, NOW);
    expect(StandingAuthorizationTermsSchema.safeParse(terms).success).toBe(true);
  });
});

describe('stop date helpers', () => {
  it('bounds the stop date from tomorrow to STOP_DATE_MAX_DAYS ahead, within the server window', () => {
    expect(STOP_DATE_MAX_DAYS).toBe(STANDING_AUTHORIZATION_MAX_DAYS);

    const { min, max } = stopDateBounds(NOW);
    const minAt = Date.parse(stopDateToIso(min));
    const maxAt = Date.parse(stopDateToIso(max));
    expect(minAt).toBeGreaterThan(NOW.getTime());
    expect(maxAt - NOW.getTime()).toBeLessThanOrEqual(STANDING_AUTHORIZATION_MAX_DAYS * 86_400_000);
  });

  it('rejects a value that is not YYYY-MM-DD', () => {
    expect(() => stopDateToIso('01/03/2027')).toThrow(RangeError);
  });
});

describe('newNonce', () => {
  it('is 32 lowercase hex characters', () => {
    expect(newNonce()).toMatch(/^[0-9a-f]{32}$/);
    expect(newNonce()).not.toBe(newNonce());
  });
});

describe('stored ids', () => {
  it('saves newest first without repeats, and forgets an id', () => {
    saveRecurringId(ID_A);
    saveRecurringId(ID_B);
    saveRecurringId(ID_A);
    expect(loadRecurringIds()).toEqual([ID_A, ID_B]);
    expect(JSON.parse(localStorage.getItem(RECURRING_IDS_STORAGE_KEY)!)).toEqual([ID_A, ID_B]);

    forgetRecurringId(ID_A);
    expect(loadRecurringIds()).toEqual([ID_B]);
  });

  it('survives a localStorage that throws', () => {
    const getItem = vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('disabled');
    });
    const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    try {
      expect(loadRecurringIds()).toEqual([]);
      expect(() => saveRecurringId(ID_A)).not.toThrow();
      expect(() => forgetRecurringId(ID_A)).not.toThrow();
    } finally {
      getItem.mockRestore();
      setItem.mockRestore();
    }
  });

  it('reads corrupt storage as no ids', () => {
    localStorage.setItem(RECURRING_IDS_STORAGE_KEY, '{not json');
    expect(loadRecurringIds()).toEqual([]);
  });
});

describe('buildControl', () => {
  it('builds a control message RecurringControlSchema accepts, bound to the terms', () => {
    const terms = buildTerms(INPUT, NOW);
    const control = buildControl({ id: ID_A, terms }, 'pause', NOW);

    expect(RecurringControlSchema.safeParse(control).success).toBe(true);
    expect(control).toMatchObject({
      type: 'recurring-control',
      action: 'pause',
      authorizationId: ID_A,
      sender: SENDER,
      sourceAsset: 'USDC',
      destinationAsset: 'BRL',
      amount: '100',
      deadline: new Date(NOW.getTime() + CONTROL_DEADLINE_MS).toISOString(),
    });
    expect(control.nonce).not.toBe(terms.nonce);
  });
});

describe('API wrappers', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  it('createStandingOrder posts the signed terms and returns the parsed body', async () => {
    const created = { id: ID_A, termsHash: 'a'.repeat(64), state: { phase: 'due' } };
    fetchMock.mockResolvedValueOnce(jsonResponse(created, 201));
    const signed = {
      terms: buildTerms(INPUT, NOW),
      termsHash: 'a'.repeat(64),
      signature: 'c2ln',
      publicKey: SENDER,
    };

    await expect(createStandingOrder(signed)).resolves.toEqual(created);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/recurring');
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse(init.body)).toEqual(signed);
  });

  it('sendControl throws an Error carrying the API code', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ code: 'INVALID_TRANSITION', message: 'Invalid status transition' }, 409)
    );
    const control = buildControl({ id: ID_A, terms: buildTerms(INPUT, NOW) }, 'resume', NOW);

    const err = await sendControl(ID_A, { control, signature: 'c2ln', publicKey: SENDER }).catch(
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(RecurringApiError);
    expect(err).toMatchObject({ code: 'INVALID_TRANSITION', status: 409 });
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/recurring/${ID_A}/control`);
  });

  it('failureCode reads the code off API and signer errors, else NETWORK_ERROR', () => {
    expect(failureCode(new RecurringApiError('STOP_IN_PAST', 'x', 422))).toBe('STOP_IN_PAST');
    expect(failureCode(Object.assign(new Error('no'), { code: 'SIGN_REJECTED' }))).toBe(
      'SIGN_REJECTED'
    );
    expect(failureCode(new TypeError('Failed to fetch'))).toBe('NETWORK_ERROR');
  });
});
