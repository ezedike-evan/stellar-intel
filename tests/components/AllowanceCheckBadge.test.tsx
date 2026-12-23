import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { AllowanceCheckBadge } from '@/components/anchors/AllowanceCheckBadge';

describe('AllowanceCheckBadge', () => {
  it('says an anchor passes, under a level 2 heading', () => {
    render(<AllowanceCheckBadge view={{ passes: true, reasons: [], checkedAt: null }} />);
    expect(screen.getByText('Passes now')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Allowance check' })).toBeTruthy();
  });

  it('lists failing reasons first, each with a word', () => {
    render(
      <AllowanceCheckBadge
        view={{
          passes: false,
          checkedAt: '2026-12-15T00:00:00.000Z',
          reasons: [
            { code: 'A', ok: true, message: 'fine' },
            { code: 'B', ok: false, message: 'broken' },
          ],
        }}
      />
    );
    const items = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual(['Failbroken', 'Passfine']);
    expect(document.querySelector('time')?.getAttribute('datetime')).toBe(
      '2026-12-15T00:00:00.000Z'
    );
  });

  it('says so when there is no record', () => {
    render(<AllowanceCheckBadge view={{ passes: null, reasons: [], checkedAt: null }} />);
    expect(screen.getByText('No record yet')).toBeTruthy();
    expect(screen.getByText('The record has not been checked yet.')).toBeTruthy();
  });
});
