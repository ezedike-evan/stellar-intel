import { describe, expect, it } from 'vitest';
import type { AnchorHealth, AnchorHealthLedger } from '@/lib/stellar/anchors';
import { FLEET_TODAY_MAX_AGE_MS, fleetToday } from '@/lib/stellar/fleet-today';

const NOW = new Date('2026-12-17T12:00:00.000Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 60 * 60 * 1000).toISOString();

const entry = (over: Partial<AnchorHealth> = {}): AnchorHealth => ({
  consecutiveFailures: 0,
  degraded: false,
  lastCheckedAt: hoursAgo(1),
  lastStatus: 'ok',
  lastError: null,
  ...over,
});

const ledger = (
  anchors: Record<string, AnchorHealth>,
  updatedAt: string | null = hoursAgo(1)
): AnchorHealthLedger => ({ thresholdNights: 3, updatedAt, anchors });

const ids = (...names: string[]) => names.map((id) => ({ id }));

describe('fleetToday', () => {
  it('counts only the anchor that is ok, not degraded and freshly checked', () => {
    const result = fleetToday(
      ledger({
        clean: entry(),
        failing: entry({ lastStatus: 'fail', consecutiveFailures: 1, lastError: 'timeout' }),
        'degraded-ok': entry({ degraded: true }),
        unknown: entry({ lastStatus: 'unknown' }),
      }),
      ids('clean', 'failing', 'degraded-ok', 'unknown', 'missing'),
      NOW
    );

    expect(result).toEqual({
      watched: 5,
      workingToday: 1,
      ledgerUpdatedAt: hoursAgo(1),
      stale: false,
    });
  });

  it('reports watched as the number of anchors given, whatever the ledger holds', () => {
    const l = ledger({ a: entry(), b: entry(), extra: entry() });

    expect(fleetToday(l, ids('a', 'b'), NOW).watched).toBe(2);
    expect(fleetToday(l, [], NOW)).toMatchObject({ watched: 0, workingToday: 0, stale: false });
  });

  it('does not count ledger entries for anchors outside the registry given', () => {
    expect(fleetToday(ledger({ a: entry(), ghost: entry() }), ids('a'), NOW).workingToday).toBe(1);
  });

  it('claims no count when the ledger is 49 hours old', () => {
    const old = hoursAgo(49);
    const result = fleetToday(ledger({ a: entry({ lastCheckedAt: old }) }, old), ids('a'), NOW);

    expect(result).toEqual({ watched: 1, workingToday: null, ledgerUpdatedAt: old, stale: true });
  });

  it('claims no count when the ledger has no date', () => {
    expect(fleetToday(ledger({ a: entry() }, null), ids('a'), NOW)).toEqual({
      watched: 1,
      workingToday: null,
      ledgerUpdatedAt: null,
      stale: true,
    });
  });

  it('treats a date that cannot be read as no ledger', () => {
    expect(fleetToday(ledger({ a: entry() }, 'last tuesday'), ids('a'), NOW)).toEqual({
      watched: 1,
      workingToday: null,
      ledgerUpdatedAt: null,
      stale: true,
    });
  });

  it('does not count an ok entry that was last checked 3 days ago', () => {
    const result = fleetToday(
      ledger({ old: entry({ lastCheckedAt: hoursAgo(72) }), fresh: entry() }),
      ids('old', 'fresh'),
      NOW
    );

    expect(result.workingToday).toBe(1);
    expect(result.stale).toBe(false);
  });

  it('does not count an entry that was never checked or has an unreadable check time', () => {
    const result = fleetToday(
      ledger({ never: entry({ lastCheckedAt: null }), garbled: entry({ lastCheckedAt: 'soon' }) }),
      ids('never', 'garbled'),
      NOW
    );

    expect(result.workingToday).toBe(0);
  });

  it('draws the line at exactly 48 hours', () => {
    const edge = FLEET_TODAY_MAX_AGE_MS / (60 * 60 * 1000);
    expect(edge).toBe(48);

    const onTheLine = fleetToday(
      ledger({ a: entry({ lastCheckedAt: hoursAgo(48) }) }, hoursAgo(48)),
      ids('a'),
      NOW
    );
    expect(onTheLine).toMatchObject({ workingToday: 1, stale: false });

    const justOver = new Date(NOW.getTime() - FLEET_TODAY_MAX_AGE_MS - 1).toISOString();
    expect(fleetToday(ledger({ a: entry() }, justOver), ids('a'), NOW)).toMatchObject({
      workingToday: null,
      stale: true,
    });
    expect(
      fleetToday(ledger({ a: entry({ lastCheckedAt: justOver }) }), ids('a'), NOW)
    ).toMatchObject({
      workingToday: 0,
      stale: false,
    });
  });
});
