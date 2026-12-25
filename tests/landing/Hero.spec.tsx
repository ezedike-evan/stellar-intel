import { afterEach, describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const live = {
  bestRateId: 'latamex',
  rates: [
    {
      anchorId: 'latamex',
      anchorName: 'Latamex',
      exchangeRate: 5.6,
      totalReceived: 548.8,
      source: 'sep6-fee',
    },
    {
      anchorId: 'zeam',
      anchorName: 'Zeam Money',
      exchangeRate: 5.5,
      totalReceived: 539,
      source: 'sep24-fee',
    },
  ],
};
let rates: unknown = live;

vi.mock('@/hooks/useAnchorRates', () => ({
  useAnchorRates: () => ({ rates, isLoading: false }),
}));

afterEach(() => {
  rates = live;
});

import { Hero } from '@/components/landing/Hero';

describe('Hero', () => {
  it('matches the visual snapshot with live rate + leaderboard data', () => {
    const { container } = render(<Hero />);
    expect(container.firstChild).toMatchSnapshot();
  });

  it('never shows a refused quote as the best value', () => {
    // Zeam on usdc-brl, 2026-12-25: its quote contradicts itself, so nothing is ranked.
    rates = {
      bestRateId: '',
      rates: [
        {
          anchorId: 'zeam',
          anchorName: 'Zeam Money',
          exchangeRate: 5.56,
          totalReceived: 556.4,
          source: 'sep24-fee',
          quoteRejected: "The anchor's SEP-38 quote contradicts itself",
        },
      ],
    };
    const { container } = render(<Hero />);
    expect(container.textContent).not.toContain('556');
    expect(container.textContent).toContain('No anchor gives a price we can stand behind');
  });
});

describe('Hero cadence label', () => {
  it('shows the measured cadence it is given', () => {
    const { container } = render(<Hero cadenceLabel="checked about every 8 hours" />);
    expect(container.textContent).toContain('checked about every 8 hours · 4 signals');
    expect(container.textContent).not.toMatch(/5 minutes/);
  });

  it('names no interval when nothing has been measured', () => {
    const { container } = render(<Hero />);
    expect(container.textContent).toContain('probed on a schedule · 4 signals');
    expect(container.textContent).not.toMatch(/5 minutes/);
  });
});
