import { describe, it, expect, vi } from 'vitest';
import type { ReactNode } from 'react';
import { render } from '@testing-library/react';

vi.mock('@/lib/reputation/store', () => ({
  getReputationStore: () => { throw new Error('no store'); },
  tryGetReputationStore: () => null,
}));

vi.mock('@/lib/reputation/cadence', () => ({
  tryLoadProbeCadence: vi.fn(),
  describeCadence: vi.fn(),
}));

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: any }) => (
    <a href={href}>{children}</a>
  ),
}));

import StandingsPage from '@/app/anchors/standings/page';

describe('standings cadence', () => {
  let tryLoadProbeCadenceMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    tryLoadProbeCadenceMock.mockReset();
  });

  it('shows measured cadence sentence when store has cadence', async () => {
    tryLoadProbeCadenceMock.mockReturnValue({
      sweeps: 20,
      medianIntervalMs: 28800000,
      p95IntervalMs: 36000000,
      windowDays: 7,
      lastSweepAt: '2026-12-10T00:00:00Z',
    });
    const { container } = render(await StandingsPage());
    expect(container.textContent).toContain('mock cadence');
    expect(container.textContent).not.toMatch(/every (5|five) minutes/i);
  });

  it('shows fallback when cadence is null', async () => {
    tryLoadProbeCadenceMock.mockReturnValue(null);
    const { container } = render(await StandingsPage());
    expect(container.textContent).toContain('How often anchors are actually probed is measured on the methodology page.');
    expect(container.textContent).not.toMatch(/every (5|five) minutes/i);
  });
});
