import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { CorridorSelector } from '@/components/ui/CorridorSelector';

vi.mock('@/constants/anchor-health.json', () => ({
  default: {
    thresholdNights: 3,
    updatedAt: '2026-01-01T00:00:00.000Z',
    anchors: { cowrie: { degraded: true, consecutiveFailures: 16 } },
  },
}));

// Choosing NGNT used to leave this list empty while Cowrie, its only anchor, was failing.
it('keeps a failing corridor in the list and says it is down', () => {
  render(<CorridorSelector value="ngnt-ngn" onChange={vi.fn()} assetCode="NGNT" />);
  const option = screen.getByRole('option', { name: /NGNT → NGN/ });
  expect(option.textContent).toContain('down');
  expect(screen.getByRole('combobox')).toHaveProperty('value', 'ngnt-ngn');
});
