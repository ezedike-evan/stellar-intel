import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { RateTable } from '@/components/offramp/RateTable';
import type { AnchorRate, RateComparison } from '@/types';

// The badge and the button must read the same state: a row that says
// "Unavailable" cannot be executed, and a row that can be executed does not say it.

function renderRow(over: Partial<AnchorRate>) {
  const onSelectAnchor = vi.fn();
  const rate: AnchorRate = {
    anchorId: 'quoting',
    anchorName: 'Quoting Anchor',
    corridorId: 'usdc-brl',
    fee: null,
    feeType: 'flat',
    exchangeRate: 5.5,
    totalReceived: 1375,
    source: 'sep38',
    updatedAt: new Date(),
    ...over,
  };
  const rates: RateComparison = {
    corridorId: 'usdc-brl',
    bestRateId: 'quoting',
    pending: [],
    rates: [rate],
  };
  render(
    <RateTable
      rates={rates}
      isLoading={false}
      error={undefined}
      onSelectAnchor={onSelectAnchor}
      executeDisabled={false}
    />
  );
  const row = within(screen.getByRole('link', { name: 'Quoting Anchor' }).closest('tr')!);
  return { row, button: row.getByRole('button', { name: 'Off-ramp' }), onSelectAnchor };
}

describe('RateTable availability', () => {
  it('does not badge a SEP-38 indicative price (no expiry) as unavailable', () => {
    const { row, button } = renderRow({});

    expect(row.queryByText('Unavailable')).not.toBeInTheDocument();
    expect(row.getByText('Indicative')).toBeInTheDocument();
    expect(button).toBeEnabled();
  });

  it.each([
    ['the source is unavailable', { source: 'unavailable' as const }],
    ['the quote has already expired', { expiresAt: new Date(Date.now() - 1000) }],
    ['the quote has under a second left', { expiresAt: new Date(Date.now() + 500) }],
    [
      'the expiry arrived over JSON as a string',
      { expiresAt: new Date(Date.now() - 1000).toISOString() as unknown as Date },
    ],
  ])('cannot execute a row badged unavailable because %s', (_why, over) => {
    const { row, button, onSelectAnchor } = renderRow(over);

    expect(row.getByText('Unavailable')).toBeInTheDocument();
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onSelectAnchor).not.toHaveBeenCalled();
  });

  it('keeps a live firm quote executable', () => {
    const { row, button } = renderRow({ expiresAt: new Date(Date.now() + 60_000) });

    expect(row.getByRole('timer')).toHaveAccessibleName(/Firm quote expires in/);
    expect(button).toBeEnabled();
  });
});
