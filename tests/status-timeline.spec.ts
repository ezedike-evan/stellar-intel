import { describe, it, expect } from 'vitest';
import {
  buildStatusTimeline,
  loadStatusTimeline,
  TIMELINE_DAYS,
} from '@/lib/reputation/status-timeline';
import { InMemoryReputationStore } from '@/lib/reputation/store';
import type { ProbeKind, ProbeLedgerRow } from '@/types/reputation';

const NOW = new Date('2026-12-15T12:00:00Z');

function makeProbe(overrides: Partial<ProbeLedgerRow> & { probedAt: string }): ProbeLedgerRow {
  return {
    domain: 'cowrie.exchange',
    kind: 'uptime',
    corridor: null,
    reachable: true,
    latencyMs: 120,
    failureType: null,
    error: null,
    ...overrides,
  };
}

function makeDayProbes(
  date: string,
  total: number,
  answered: number,
  kind: ProbeKind = 'uptime',
  domain = 'cowrie.exchange'
): ProbeLedgerRow[] {
  const rows: ProbeLedgerRow[] = [];
  for (let i = 0; i < total; i++) {
    const reachable = i < answered;
    rows.push(
      makeProbe({
        domain,
        kind,
        corridor: kind === 'quote' ? 'usdc-ngn' : null,
        reachable,
        latencyMs: reachable ? 100 : 0,
        failureType: reachable ? null : 'timeout',
        error: reachable ? null : 'timed out',
        probedAt: `${date}T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`,
      })
    );
  }
  return rows;
}

describe('buildStatusTimeline', () => {
  it('returns 90 entries oldest first with exact date bounds and partial set only on today', () => {
    const days = buildStatusTimeline([], NOW);

    expect(days).toHaveLength(TIMELINE_DAYS);
    expect(days[0]!.date).toBe('2026-09-17');
    expect(days[days.length - 1]!.date).toBe('2026-12-15');
    expect(days[days.length - 1]!.partial).toBe(true);
    for (const day of days.slice(0, -1)) {
      expect(day.partial).toBe(false);
    }
  });

  it('classifies uptime thresholds accurately and marks empty days as none', () => {
    const rows = [
      ...makeDayProbes('2026-12-10', 100, 100), // healthy
      ...makeDayProbes('2026-12-11', 100, 95), // healthy
      ...makeDayProbes('2026-12-12', 100, 94), // degraded
      ...makeDayProbes('2026-12-13', 100, 50), // degraded
      ...makeDayProbes('2026-12-14', 100, 49), // down
    ];

    const byDate = new Map(buildStatusTimeline(rows, NOW).map((d) => [d.date, d]));

    expect(byDate.get('2026-12-09')).toMatchObject({ status: 'none', probes: 0, answered: 0 });
    expect(byDate.get('2026-12-10')).toMatchObject({
      status: 'healthy',
      probes: 100,
      answered: 100,
    });
    expect(byDate.get('2026-12-11')).toMatchObject({
      status: 'healthy',
      probes: 100,
      answered: 95,
    });
    expect(byDate.get('2026-12-12')).toMatchObject({
      status: 'degraded',
      probes: 100,
      answered: 94,
    });
    expect(byDate.get('2026-12-13')).toMatchObject({
      status: 'degraded',
      probes: 100,
      answered: 50,
    });
    expect(byDate.get('2026-12-14')).toMatchObject({ status: 'down', probes: 100, answered: 49 });
  });

  it('ignores non-uptime rows when computing daily status', () => {
    const rows = [
      ...makeDayProbes('2026-12-14', 10, 10, 'uptime'),
      ...makeDayProbes('2026-12-14', 20, 0, 'quote'),
    ];

    const byDate = new Map(buildStatusTimeline(rows, NOW).map((d) => [d.date, d]));
    expect(byDate.get('2026-12-14')).toMatchObject({
      status: 'healthy',
      probes: 10,
      answered: 10,
    });
  });

  it('ignores rows before the window start and after today', () => {
    const rows = [
      makeProbe({ probedAt: '2026-09-16T23:59:59Z', reachable: false, failureType: 'http' }),
      makeProbe({ probedAt: '2026-12-16T00:00:00Z', reachable: false, failureType: 'http' }),
    ];

    const days = buildStatusTimeline(rows, NOW);
    expect(days.every((d) => d.status === 'none' && d.probes === 0)).toBe(true);
  });

  it('throws RangeError when days is outside 1..90', () => {
    expect(() => buildStatusTimeline([], NOW, 0)).toThrow(RangeError);
    expect(() => buildStatusTimeline([], NOW, 91)).toThrow(RangeError);
  });
});

describe('loadStatusTimeline', () => {
  it('reads uptime probes for the requested domain and ignores other domains', async () => {
    const store = new InMemoryReputationStore();
    await store.recordProbeSample(
      makeProbe({ domain: 'alpha.example', probedAt: '2026-12-14T10:00:00Z', reachable: true })
    );
    await store.recordProbeSample(
      makeProbe({
        domain: 'beta.example',
        probedAt: '2026-12-14T10:00:00Z',
        reachable: false,
        failureType: 'timeout',
        error: 'timed out',
      })
    );
    await store.recordProbeSample(
      makeProbe({
        domain: 'alpha.example',
        kind: 'quote',
        corridor: 'usdc-ngn',
        probedAt: '2026-12-14T10:05:00Z',
        reachable: false,
        failureType: 'http',
        error: '500',
      })
    );

    const days = await loadStatusTimeline(store, 'alpha.example', NOW);
    const dec14 = days.find((d) => d.date === '2026-12-14');
    expect(dec14).toMatchObject({ status: 'healthy', probes: 1, answered: 1 });
  });
});
