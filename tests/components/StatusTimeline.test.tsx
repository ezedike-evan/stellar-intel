import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StatusTimeline } from '@/components/anchors/StatusTimeline';
import { buildStatusTimeline } from '@/lib/reputation/status-timeline';
import type { ProbeLedgerRow } from '@/types/reputation';

const NOW = new Date('2026-12-15T12:00:00Z');

function probe(date: string, reachable: boolean): ProbeLedgerRow {
  return {
    domain: 'cowrie.exchange',
    kind: 'uptime',
    corridor: null,
    reachable,
    latencyMs: reachable ? 120 : 0,
    failureType: reachable ? null : 'timeout',
    error: reachable ? null : 'timed out',
    probedAt: `${date}T10:00:00Z`,
  };
}

describe('StatusTimeline', () => {
  it('renders 90 listitems, matching summary counts, level-2 heading, and accessible labels', () => {
    const rows: ProbeLedgerRow[] = [
      // 1 healthy day (2026-12-14: 2/2)
      probe('2026-12-14', true),
      probe('2026-12-14', true),
      // 1 degraded day (2026-12-13: 1/2)
      probe('2026-12-13', true),
      probe('2026-12-13', false),
      // 1 down day (2026-12-12: 0/1)
      probe('2026-12-12', false),
      // today (2026-12-15: 1/1 healthy, partial)
      probe('2026-12-15', true),
    ];

    const days = buildStatusTimeline(rows, NOW);
    render(<StatusTimeline days={days} />);

    const heading = screen.getByRole('heading', { level: 2, name: 'Status, last 90 days' });
    expect(heading).toBeTruthy();

    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(90);

    expect(screen.getByText('2 healthy · 1 degraded · 1 down · 86 not probed')).toBeTruthy();

    const unprobedItem = items[0]!;
    expect(unprobedItem.getAttribute('aria-label')).toContain('not probed');
    expect(unprobedItem.getAttribute('aria-label')).toBe('2026-09-17: not probed');

    const dec14Item = items[88]!;
    expect(dec14Item.getAttribute('aria-label')).toBe(
      '2026-12-14: healthy, 2 of 2 probes answered'
    );

    const todayItem = items[89]!;
    expect(todayItem.getAttribute('aria-label')).toBe(
      '2026-12-15 (today so far): healthy, 1 of 1 probes answered'
    );
  });

  it('renders the fallback message when days is null', () => {
    render(<StatusTimeline days={null} />);

    expect(screen.getByRole('heading', { level: 2, name: 'Status, last 90 days' })).toBeTruthy();
    expect(screen.getByText('No probe history is available for this anchor here.')).toBeTruthy();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
  });
});
