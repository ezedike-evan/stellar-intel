import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import {
  PriceDeviationChart,
  type PriceDeviationPoint,
} from '@/components/anchors/PriceDeviationChart';

describe('PriceDeviationChart (#2487)', () => {
  it('renders sparkline, signed min/max percentages, check count, and UTC dates for >= 2 points', () => {
    const points: PriceDeviationPoint[] = [
      { observedAt: '2026-12-01T08:00:00.000Z', deviationBps: -50 },
      { observedAt: '2026-12-10T12:00:00.000Z', deviationBps: -120 },
      { observedAt: '2026-12-20T18:00:00.000Z', deviationBps: -80 },
    ];

    render(<PriceDeviationChart corridor="usdc-brl" points={points} />);

    const region = screen.getByRole('region', { name: 'Price vs market, last 30 days' });
    expect(region).toBeTruthy();
    expect(screen.getByText('USDC-BRL')).toBeTruthy();
    expect(screen.getByTestId('sparkline-svg')).toBeTruthy();
    expect(screen.queryByTestId('sparkline-empty')).toBeNull();
    expect(
      screen.getByText(
        'Between -1.20% and -0.50% from the market rate across 3 checks, from 2026-12-01 to 2026-12-20 (UTC).'
      )
    ).toBeTruthy();
  });

  it('renders empty state sentence and no sparkline when fewer than two points exist', () => {
    render(
      <PriceDeviationChart
        corridor="usdc-ngn"
        points={[{ observedAt: '2026-12-20T00:00:00.000Z', deviationBps: 25 }]}
      />
    );

    expect(screen.getByText('Not enough price checks yet to draw a trend.')).toBeTruthy();
    expect(screen.queryByTestId('sparkline-svg')).toBeNull();
    expect(screen.queryByTestId('sparkline-empty')).toBeNull();
  });

  it('caps the visually hidden table at the newest 30 points when given 40 points', () => {
    const points: PriceDeviationPoint[] = Array.from({ length: 40 }, (_, i) => ({
      observedAt: new Date(Date.UTC(2026, 10, 1 + i)).toISOString(),
      deviationBps: -40 + i,
    }));

    render(<PriceDeviationChart corridor="usdc-usd" points={points} />);

    const table = screen.getByRole('table');
    const bodyRows = within(table).getAllByRole('row').slice(1); // exclude header row
    expect(bodyRows).toHaveLength(30);
    // Oldest kept row is index 10 (2026-11-11, -30 bps = -0.30%)
    expect(bodyRows[0]?.textContent).toContain('2026-11-11');
    expect(bodyRows[0]?.textContent).toContain('-0.30%');
    // Newest kept row is index 39 (2026-12-10, -1 bps = -0.01%)
    expect(bodyRows[29]?.textContent).toContain('2026-12-10');
    expect(bodyRows[29]?.textContent).toContain('-0.01%');
  });
});
