import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { TlsExpiryNotice } from '@/components/anchors/TlsExpiryNotice';

const checkedAt = '2026-12-15T00:00:00.000Z';
const notice = (daysRemaining: number | null) =>
  render(
    <TlsExpiryNotice
      domain="anchor.example"
      view={daysRemaining === null ? null : { daysRemaining, checkedAt }}
      warnBelowDays={14}
    />
  );

describe('TlsExpiryNotice', () => {
  it.each([null, 14, 90])('renders nothing for %s days', (n) => {
    expect(notice(n).container.firstChild).toBeNull();
  });

  it.each([
    [13, 'expires in 13 days, on 2026-12-28'],
    [1, 'expires in 1 day,'],
    [0, 'expires today'],
    [-3, 'expired 3 days ago'],
  ])('words %i days', (n, text) => {
    notice(n);
    const aside = screen.getByRole('complementary', { name: /TLS certificate/ });
    expect(aside.textContent).toContain(text);
  });
});
