import type { ProbeLedgerRow } from '@/types/reputation';
import type { ReputationStore } from './store';
import type { AnchorHealthStatus } from './thresholds';

export type TimelineDayStatus = AnchorHealthStatus | 'none';

export interface TimelineDay {
  date: string; // YYYY-MM-DD, UTC
  status: TimelineDayStatus;
  probes: number; // uptime rows that day
  answered: number; // of which reachable
  partial: boolean; // true only for today (UTC)
}

export const TIMELINE_DAYS = 90;
export const DAY_HEALTHY_MIN_UPTIME = 0.95;
export const DAY_DOWN_BELOW_UPTIME = 0.5;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function validateDays(days: number): void {
  if (!Number.isInteger(days) || days < 1 || days > TIMELINE_DAYS) {
    throw new RangeError(`days must be an integer between 1 and ${TIMELINE_DAYS}, got ${days}`);
  }
}

function utcDateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function classifyDayStatus(probes: number, answered: number): TimelineDayStatus {
  if (probes === 0) return 'none';
  const ratio = answered / probes;
  if (ratio >= DAY_HEALTHY_MIN_UPTIME) return 'healthy';
  if (ratio < DAY_DOWN_BELOW_UPTIME) return 'down';
  return 'degraded';
}

/**
 * Builds a UTC daily uptime timeline of `days` entries (oldest first, ending on
 * `now`'s UTC date with `partial: true`). Only `kind === 'uptime'` rows inside
 * the window are counted; rows outside the window (including future-dated ones)
 * are ignored.
 */
export function buildStatusTimeline(
  rows: readonly ProbeLedgerRow[],
  now: Date,
  days = TIMELINE_DAYS
): TimelineDay[] {
  validateDays(days);

  const todayMidnightMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const firstDayMs = todayMidnightMs - (days - 1) * MS_PER_DAY;

  const counts = new Map<string, { probes: number; answered: number }>();
  const dates: string[] = [];

  for (let i = 0; i < days; i++) {
    const date = utcDateKey(firstDayMs + i * MS_PER_DAY);
    dates.push(date);
    counts.set(date, { probes: 0, answered: 0 });
  }

  for (const row of rows) {
    if (row.kind !== 'uptime') continue;
    const ms = Date.parse(row.probedAt);
    if (!Number.isFinite(ms)) continue;
    const bucket = counts.get(utcDateKey(ms));
    if (!bucket) continue;
    bucket.probes += 1;
    if (row.reachable) {
      bucket.answered += 1;
    }
  }

  return dates.map((date, idx) => {
    const bucket = counts.get(date)!;
    return {
      date,
      status: classifyDayStatus(bucket.probes, bucket.answered),
      probes: bucket.probes,
      answered: bucket.answered,
      partial: idx === dates.length - 1,
    };
  });
}

export async function loadStatusTimeline(
  store: ReputationStore,
  domain: string,
  now = new Date(),
  days = TIMELINE_DAYS
): Promise<TimelineDay[]> {
  validateDays(days);
  const rows = await store.queryProbeSamples(domain, { kind: 'uptime' });
  return buildStatusTimeline(rows, now, days);
}
