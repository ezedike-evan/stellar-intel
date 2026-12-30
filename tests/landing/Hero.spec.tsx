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
let anchorErrors: unknown[] = [];

vi.mock('@/hooks/useAnchorRates', () => ({
  useAnchorRates: () => ({ rates, anchorErrors, isLoading: false }),
}));

afterEach(() => {
  rates = live;
  anchorErrors = [];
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
    anchorErrors = [
      {
        anchorId: 'aps',
        anchorName: 'APS Money',
        reason: 'Failed to resolve stellar.toml for "ramp.aps.money": status code 502',
      },
    ];
    const { container, getByRole } = render(<Hero />);
    expect(container.textContent).not.toContain('556');
    expect(container.textContent).toContain('No anchor gives a price we can stand behind');
    // It names who, and why, and links to the evidence.
    expect(container.textContent).toContain('The price quote does not add up.');
    expect(container.textContent).toContain('The server answers with an error.');
    expect(getByRole('link', { name: 'Zeam Money' }).getAttribute('href')).toBe('/anchors/zeam');
    expect(getByRole('link', { name: 'APS Money' }).getAttribute('href')).toBe('/anchors/aps');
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
