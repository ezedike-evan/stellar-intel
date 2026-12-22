import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactNode } from 'react';
import { render } from '@testing-library/react';
import StandingsPage from '@/app/anchors/standings/page';
import { describeCadence, tryLoadProbeCadence } from '@/lib/reputation/cadence';

vi.mock('@/lib/reputation/store', () => ({
  getReputationStore: () => {
    throw new Error('no store');
  },
  tryGetReputationStore: () => null,
}));

vi.mock('@/lib/reputation/cadence', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/reputation/cadence')>()),
  tryLoadProbeCadence: vi.fn(),
}));

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const EVERY_EIGHT_HOURS = {
  windowDays: 7,
  sweeps: 20,
  medianIntervalMs: 28_800_000,
  p95IntervalMs: 36_000_000,
  lastSweepAt: '2025-12-31T20:00:00.000Z',
};

async function pageText() {
  return render(await StandingsPage()).container.textContent ?? '';
}

describe('Standings page probe cadence (#2524)', () => {
  beforeEach(() => vi.mocked(tryLoadProbeCadence).mockReset());

  it('states the measured cadence', async () => {
    vi.mocked(tryLoadProbeCadence).mockResolvedValue(EVERY_EIGHT_HOURS);

    const text = await pageText();

    expect(text).toContain(describeCadence(EVERY_EIGHT_HOURS));
    expect(text).not.toMatch(/every (5|five) minutes/i);
  });

  it('says where to find it when there is nothing to measure', async () => {
    vi.mocked(tryLoadProbeCadence).mockResolvedValue(null);

    const text = await pageText();

    expect(text).toContain(
      'How often anchors are actually probed is measured on the methodology page.'
    );
    expect(text).not.toMatch(/every (5|five) minutes/i);
  });
});
