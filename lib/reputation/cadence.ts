import type { ProbeLedgerRow } from '@/types/reputation';
import { nearestRankPercentile } from './percentile';
import { tryGetReputationStore, type ReputationStore } from './store';

/** How often the probe sweep is meant to run. */
export const PROBE_CADENCE_TARGET_MS = 15 * 60 * 1000;

/** Rows closer together than this belong to the same sweep. */
const SWEEP_GAP_MS = 120_000;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export interface ProbeCadence {
  windowDays: number;
  sweeps: number;
  medianIntervalMs: number | null;
  p95IntervalMs: number | null;
  lastSweepAt: string | null;
}

function median(sorted: readonly number[]): number | null {
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Measure how often sweeps actually ran, from the `uptime` rows in the ledger. */
export function measureProbeCadence(
  rows: ProbeLedgerRow[],
  opts: { now: number; windowDays?: number }
): ProbeCadence {
  const windowDays = opts.windowDays ?? 7;
  const since = opts.now - windowDays * DAY_MS;
  const times = rows
    .filter((r) => r.kind === 'uptime')
    .map((r) => Date.parse(r.probedAt))
    .filter((t) => t >= since && t <= opts.now)
    .sort((a, b) => a - b);

  // A sweep starts at the first row after a quiet gap.
  const sweeps = times.filter((t, i) => i === 0 || t - times[i - 1]! > SWEEP_GAP_MS);
  const gaps = sweeps
    .slice(1)
    .map((t, i) => t - sweeps[i]!)
    .sort((a, b) => a - b);
  const last = sweeps[sweeps.length - 1];

  return {
    windowDays,
    sweeps: sweeps.length,
    medianIntervalMs: median(gaps),
    p95IntervalMs: nearestRankPercentile(gaps, 95),
    lastSweepAt: last === undefined ? null : new Date(last).toISOString(),
  };
}

export async function loadProbeCadence(
  store: Pick<ReputationStore, 'queryProbeSamples'>,
  now = Date.now()
): Promise<ProbeCadence> {
  const rows = await store.queryProbeSamples(undefined, { kind: 'uptime' });
  return measureProbeCadence(rows, { now });
}

/** A duration as a whole number of minutes, or of hours from two hours up. */
export function cadenceParts(ms: number): { value: string; unit: string } {
  const [value, unit] =
    ms < 2 * HOUR_MS ? [Math.round(ms / MINUTE_MS), 'minute'] : [Math.round(ms / HOUR_MS), 'hour'];
  return { value: String(value), unit: value === 1 ? unit : `${unit}s` };
}

function duration(ms: number): string {
  const { value, unit } = cadenceParts(ms);
  return `${value} ${unit}`;
}

/** A short line for a headline, or null when nothing has been measured. */
export function shortCadenceLabel(c: ProbeCadence | null): string | null {
  if (c === null || c.medianIntervalMs === null) return null;
  return `checked about every ${duration(c.medianIntervalMs)}`;
}

export function describeCadence(c: ProbeCadence): string {
  if (c.medianIntervalMs === null || c.p95IntervalMs === null) {
    return `Not enough sweeps in the last ${c.windowDays} days to measure a cadence.`;
  }
  return (
    `Over the last ${c.windowDays} days the probe sweep ran ${c.sweeps} times, ` +
    `a median of every ${duration(c.medianIntervalMs)} ` +
    `(95% of gaps under ${duration(c.p95IntervalMs)}). ` +
    `The target is every ${duration(PROBE_CADENCE_TARGET_MS)}.`
  );
}

/** The measured cadence, or null when there is no ledger or it cannot be read. */
export async function tryLoadProbeCadence(now = Date.now()): Promise<ProbeCadence | null> {
  try {
    const store = tryGetReputationStore();
    return store ? await loadProbeCadence(store, now) : null;
  } catch {
    return null;
  }
}
