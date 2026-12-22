import { describe, it, expect } from 'vitest';
import { describeCadence, measureProbeCadence } from '@/lib/reputation/cadence';
import type { ProbeLedgerRow } from '@/types/reputation';

const NOW = Date.parse('2026-12-20T00:00:00.000Z');
const MIN = 60_000;

function row(msAgo: number, kind: ProbeLedgerRow['kind'] = 'uptime'): ProbeLedgerRow {
  return {
    domain: 'a.example',
    kind,
    corridor: null,
    reachable: true,
    latencyMs: 1,
    failureType: null,
    error: null,
    probedAt: new Date(NOW - msAgo).toISOString(),
  };
}

const every = (gapMs: number, count: number) =>
  Array.from({ length: count }, (_, i) => row(i * gapMs));
const measure = (rows: ProbeLedgerRow[]) => measureProbeCadence(rows, { now: NOW });

describe('measureProbeCadence', () => {
  it('measures a fifteen-minute sweep', () => {
    const c = measure(every(15 * MIN, 96));
    expect(c.medianIntervalMs).toBe(900_000);
    expect(c.sweeps).toBe(96);
    expect(c.lastSweepAt).toBe(new Date(NOW).toISOString());
  });

  it('measures eight-hour gaps', () => {
    expect(measure(every(8 * 60 * MIN, 10)).medianIntervalMs).toBe(28_800_000);
  });

  it('counts rows thirty seconds apart as one sweep', () => {
    expect(measure([row(60_000), row(30_000), row(0)]).sweeps).toBe(1);
  });

  it('ignores rows outside the window and rows that are not uptime', () => {
    const c = measure([row(8 * 24 * 60 * MIN), row(60 * MIN, 'quote'), row(0)]);
    expect(c.sweeps).toBe(1);
  });

  it('has no intervals with fewer than two sweeps', () => {
    expect(measure([])).toMatchObject({ sweeps: 0, medianIntervalMs: null, lastSweepAt: null });
    expect(measure([row(0)])).toMatchObject({ medianIntervalMs: null, p95IntervalMs: null });
  });
});

describe('describeCadence', () => {
  it('words short gaps in minutes', () => {
    expect(describeCadence(measure(every(15 * MIN, 4)))).toContain(
      'ran 4 times, a median of every 15 minutes (95% of gaps under 15 minutes)'
    );
  });

  it('words long gaps in hours', () => {
    expect(describeCadence(measure(every(8 * 60 * MIN, 3)))).toContain('every 8 hours');
  });

  it('says when there is not enough to measure', () => {
    expect(describeCadence(measure([]))).toBe(
      'Not enough sweeps in the last 7 days to measure a cadence.'
    );
  });
});
