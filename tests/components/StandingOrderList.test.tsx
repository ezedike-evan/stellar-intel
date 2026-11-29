import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StandingOrderList } from '@/components/recurring/StandingOrderList';
import { fetchStandingOrder, loadRecurringIds } from '@/lib/recurring/client';

vi.mock('@/contexts/WalletContext', () => ({
  useWallet: () => ({ isConnected: false, publicKey: null }),
}));

vi.mock('@/lib/recurring/client', async () => ({
  ...(await vi.importActual<typeof import('@/lib/recurring/client')>('@/lib/recurring/client')),
  loadRecurringIds: vi.fn(),
  fetchStandingOrder: vi.fn(),
}));

describe('StandingOrderList history (REC012)', () => {
  beforeEach(() => {
    vi.mocked(loadRecurringIds).mockReturnValue(['order-1']);
    vi.mocked(fetchStandingOrder).mockResolvedValue({
      id: 'order-1',
      termsHash: 'a'.repeat(64),
      status: 'active',
      state: { phase: 'scheduled', nextDueAt: null },
      terms: {
        sender: 'G'.padEnd(56, 'A'),
        corridorId: 'usdc-ngn',
        sourceAsset: 'USDC',
        destinationAsset: 'NGN',
        amount: '100',
        perPeriodCap: '100',
        period: 'monthly',
        stopAt: '2027-06-01T00:00:00.000Z',
      },
      executions: [
        {
          id: 'exec-1',
          cycleNumber: 1,
          amount: '100',
          anchorId: 'cowrie',
          status: 'confirmed',
          createdAt: '2026-11-01T00:00:00.000Z',
          settlement: null,
        },
      ],
    } as unknown as Awaited<ReturnType<typeof fetchStandingOrder>>);
  });

  it('shows each order with its payment history', async () => {
    render(<StandingOrderList />);

    expect(await screen.findByText('History (1)')).toBeInTheDocument();
    expect(screen.getByText('Pending')).toBeInTheDocument();
  });
});
