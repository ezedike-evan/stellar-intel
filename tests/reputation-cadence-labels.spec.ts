import { describe, it, expect } from 'vitest';
import { cadenceParts, shortCadenceLabel } from '@/lib/reputation/cadence';

const cadence = (medianIntervalMs: number | null) => ({
  windowDays: 7,
  sweeps: 20,
  medianIntervalMs,
  p95IntervalMs: medianIntervalMs,
  lastSweepAt: null,
});

describe('cadence labels', () => {
  it.each([
    [60_000, '1', 'minute'],
    [900_000, '15', 'minutes'],
    [7_140_000, '119', 'minutes'],
    [7_200_000, '2', 'hours'],
    [28_800_000, '8', 'hours'],
  ])('words %i ms', (ms, value, unit) => {
    expect(cadenceParts(ms)).toEqual({ value, unit });
  });

  it('says nothing until something is measured', () => {
    expect(shortCadenceLabel(null)).toBeNull();
    expect(shortCadenceLabel(cadence(null))).toBeNull();
    expect(shortCadenceLabel(cadence(28_800_000))).toBe('checked about every 8 hours');
  });
});
