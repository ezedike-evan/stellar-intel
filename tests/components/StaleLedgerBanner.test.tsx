import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StaleLedgerBanner } from '@/components/anchors/StaleLedgerBanner';

const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const iso = (msAgo: number): string => new Date(NOW - msAgo).toISOString();

describe('StaleLedgerBanner', () => {
  it('renders nothing at exactly 48 hours old', () => {
    const { container } = render(<StaleLedgerBanner updatedAt={iso(48 * HOUR)} now={NOW} />);

    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId('stale-ledger-banner')).toBeNull();
  });

  it('renders nothing for a ledger written an hour ago', () => {
    const { container } = render(<StaleLedgerBanner updatedAt={iso(HOUR)} now={NOW} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('renders the banner, saying "2 days ago", at 48 hours and 1 ms', () => {
    render(<StaleLedgerBanner updatedAt={iso(48 * HOUR + 1)} now={NOW} />);

    const banner = screen.getByTestId('stale-ledger-banner');
    expect(banner).toHaveAttribute('role', 'status');
    expect(banner.textContent).toContain('2 days ago');
    expect(screen.getByText('Health data may be out of date')).toBeVisible();
  });

  it('names the age in days and the UTC date for a 17-day-old ledger', () => {
    // 2026-11-23 09:05 UTC is 17 days and a bit before NOW.
    const updatedAt = '2026-11-23T09:05:00.000Z';
    render(<StaleLedgerBanner updatedAt={updatedAt} now={NOW} />);

    const text = screen.getByTestId('stale-ledger-banner').textContent ?? '';
    expect(text).toContain('17 days ago');
    expect(text).toContain('(2026-11-23 09:05 UTC)');
    expect(text).toContain('Statuses on this page may not reflect today');
  });

  it('formats the date in UTC whatever the offset in the stored string', () => {
    render(<StaleLedgerBanner updatedAt="2026-11-23T23:30:00-05:00" now={NOW} />);

    expect(screen.getByTestId('stale-ledger-banner').textContent).toContain(
      '(2026-11-24 04:30 UTC)'
    );
  });

  it('says the ledger has never been refreshed when there is no date', () => {
    render(<StaleLedgerBanner updatedAt={null} now={NOW} />);

    expect(screen.getByTestId('stale-ledger-banner').textContent).toContain(
      'has never been refreshed'
    );
  });

  it('uses only existing status tokens', () => {
    render(<StaleLedgerBanner updatedAt={null} now={NOW} />);

    const banner = screen.getByTestId('stale-ledger-banner');
    expect(banner.className).toContain('border-status-unknown/40');
    expect(screen.getByText('Health data may be out of date').className).toContain(
      'text-status-unknown'
    );
  });
});
