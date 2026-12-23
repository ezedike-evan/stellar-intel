import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock('@/lib/reputation/store', () => ({ tryGetReputationStore: () => ({}) }));
vi.mock('@/lib/reputation/probeCoverage', () => ({
  loadProbeCoverageReport: async () => ({
    asOfDay: '2026-12-15',
    thresholdDays: 30,
    fleetThresholdMet: false,
    daysUntilFleetThreshold: 27,
    anchors: [{ coveredDays: 3, continuousDays: 3 }],
  }),
}));
vi.mock('@/lib/reputation/cadence', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/reputation/cadence')>()),
  tryLoadProbeCadence: vi.fn(),
}));

import { RecordProof } from '@/components/landing/RecordProof';
import { tryLoadProbeCadence } from '@/lib/reputation/cadence';

describe('RecordProof cadence figure', () => {
  it('shows the measured median between sweeps', async () => {
    vi.mocked(tryLoadProbeCadence).mockResolvedValue({
      windowDays: 7,
      sweeps: 20,
      medianIntervalMs: 900_000,
      p95IntervalMs: 1_200_000,
      lastSweepAt: null,
    });
    const { container } = render(await RecordProof());

    expect(container.textContent).toContain('15minutes');
    expect(container.textContent).toContain('median between sweeps');
  });

  it('leaves the figure out when nothing has been measured', async () => {
    vi.mocked(tryLoadProbeCadence).mockResolvedValue(null);
    const { container } = render(await RecordProof());

    expect(container.textContent).not.toContain('between');
    expect(container.textContent).not.toMatch(/5 ?minutes/);
  });
});
