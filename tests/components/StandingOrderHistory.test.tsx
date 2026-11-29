import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { StandingOrderHistory, settlementLabel } from '@/components/recurring/StandingOrderHistory';
import type { StandingExecutionView } from '@/lib/recurring/client';

// REC012 — the per-order history rows with their settlement outcome.

const ORDER_ID = '0b6f1f8e-3a52-4c1d-9a0e-5f2b7c4d8e11';
const TX_HASH = 'ab'.repeat(32);

function execution(overrides: Partial<StandingExecutionView>): StandingExecutionView {
  return {
    id: `exec-${overrides.cycleNumber ?? 1}-${overrides.status ?? 'confirmed'}`,
    authorizationId: ORDER_ID,
    cycleNumber: 1,
    periodIndex: 0,
    amount: '100',
    anchorId: 'moneygram',
    intentHash: 'c'.repeat(64),
    transactionId: 'anchor-tx-1',
    status: 'confirmed',
    rejectCode: null,
    createdAt: '2026-11-02T09:05:00.000Z',
    settlement: null,
    ...overrides,
  };
}

function renderHistory(executions: StandingExecutionView[]) {
  return render(
    <StandingOrderHistory executions={executions} sourceAsset="USDC" destinationAsset="NGN" />
  );
}

function rowFor(cycle: number): HTMLElement {
  const row = screen.getByText(new RegExp(`^Cycle ${cycle} ·`)).closest('li');
  if (!row) throw new Error(`no row for cycle ${cycle}`);
  return row;
}

describe('StandingOrderHistory (REC012)', () => {
  it('is a collapsed History section with one row per execution', () => {
    const { container } = renderHistory([
      execution({ cycleNumber: 1 }),
      execution({ cycleNumber: 2, createdAt: '2026-11-09T09:05:00.000Z' }),
    ]);

    const details = container.querySelector('details');
    expect(details).not.toBeNull();
    expect(details).not.toHaveAttribute('open');
    expect(screen.getByText('History (2)')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('renders the outcome label, delivered amount and explorer link for a settled cycle', () => {
    renderHistory([
      execution({
        cycleNumber: 3,
        settlement: {
          outcome: 'completed',
          deliveredAmount: '149800',
          reconciledAt: '2026-11-16T09:20:00.000Z',
          stellarTransactionId: TX_HASH,
        },
      }),
    ]);

    const row = rowFor(3);
    expect(within(row).getByText(/100 USDC via/)).toBeInTheDocument();
    expect(within(row).getByText(/Confirmed/)).toBeInTheDocument();
    expect(within(row).getByText('Settled')).toBeInTheDocument();
    expect(within(row).getByText('149800 NGN received')).toBeInTheDocument();
    const link = within(row).getByRole('link', {
      name: 'View the cycle 3 payment on stellar.expert',
    });
    expect(link).toHaveAttribute('href', `https://stellar.expert/explorer/public/tx/${TX_HASH}`);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('shows Refunded, and Pending with no link before an outcome is recorded', () => {
    renderHistory([
      execution({
        cycleNumber: 1,
        settlement: {
          outcome: 'refunded',
          deliveredAmount: null,
          reconciledAt: null,
          stellarTransactionId: null,
        },
      }),
      execution({ cycleNumber: 2, createdAt: '2026-11-09T09:05:00.000Z' }),
    ]);

    expect(within(rowFor(1)).getByText('Refunded')).toBeInTheDocument();
    expect(within(rowFor(2)).getByText('Pending')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('shows a rejected cycle with its reject code and no settlement label', () => {
    renderHistory([
      execution({ cycleNumber: 4, status: 'rejected', rejectCode: 'PERIOD_CAP_EXCEEDED' }),
    ]);

    const row = rowFor(4);
    expect(within(row).getByText(/Rejected \(PERIOD_CAP_EXCEEDED\)/)).toBeInTheDocument();
    expect(within(row).queryByText('Pending')).not.toBeInTheDocument();
  });

  it('lists the newest cycle first', () => {
    renderHistory([
      execution({ cycleNumber: 1 }),
      execution({ cycleNumber: 2, createdAt: '2026-11-09T09:05:00.000Z' }),
    ]);

    const rows = screen.getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent(/^Cycle 2/);
    expect(rows[1]).toHaveTextContent(/^Cycle 1/);
  });

  it('says so when no payment is recorded yet', () => {
    renderHistory([]);
    expect(screen.getByText('History (0)')).toBeInTheDocument();
    expect(screen.getByText('No payments recorded yet.')).toBeInTheDocument();
  });

  it('labels every outcome status', () => {
    const base = { deliveredAmount: null, reconciledAt: null, stellarTransactionId: null };
    expect(settlementLabel(null)).toBe('Pending');
    expect(settlementLabel({ ...base, outcome: 'completed' })).toBe('Settled');
    expect(settlementLabel({ ...base, outcome: 'refunded' })).toBe('Refunded');
    expect(settlementLabel({ ...base, outcome: 'partial' })).toBe('Partially settled');
    expect(settlementLabel({ ...base, outcome: 'expired' })).toBe('Expired');
    expect(settlementLabel({ ...base, outcome: 'error' })).toBe('Failed');
  });
});
