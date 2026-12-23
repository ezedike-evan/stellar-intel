import { describe, expect, it } from 'vitest';
import { LEDGER_STALE_AFTER_MS, isLedgerStale, ledgerAgeMs } from '@/lib/stellar/health-ledger';

const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const ago = (ms: number): string => new Date(NOW - ms).toISOString();

describe('ledgerAgeMs', () => {
  it('is null for a null or unparsable updatedAt', () => {
    expect(ledgerAgeMs(null, NOW)).toBeNull();
    expect(ledgerAgeMs('not-a-date', NOW)).toBeNull();
    expect(ledgerAgeMs('', NOW)).toBeNull();
  });

  it('is the distance from updatedAt to now', () => {
    expect(ledgerAgeMs(ago(5_000), NOW)).toBe(5_000);
    expect(ledgerAgeMs(new Date(NOW).toISOString(), NOW)).toBe(0);
  });
});

describe('isLedgerStale', () => {
  it('uses a 48 hour threshold', () => {
    expect(LEDGER_STALE_AFTER_MS).toBe(48 * 60 * 60 * 1000);
  });

  it('is fresh at exactly 48 hours and stale one millisecond later', () => {
    expect(isLedgerStale(ago(LEDGER_STALE_AFTER_MS), NOW)).toBe(false);
    expect(isLedgerStale(ago(LEDGER_STALE_AFTER_MS + 1), NOW)).toBe(true);
  });

  it('is fresh for a ledger written an hour ago', () => {
    expect(isLedgerStale(ago(60 * 60 * 1000), NOW)).toBe(false);
  });

  it('is stale when there is no readable date', () => {
    expect(isLedgerStale(null, NOW)).toBe(true);
    expect(isLedgerStale('not-a-date', NOW)).toBe(true);
  });
});
