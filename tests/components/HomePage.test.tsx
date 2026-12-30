import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render } from '@testing-library/react';
import HomePage from '@/app/page';

vi.mock('@/constants', () => ({
  KNOWN_ANCHORS: [{ id: 'anchor-a' }, { id: 'anchor-b' }, { id: 'anchor-c' }],
  ANCHORS: [
    { id: 'anchor-a', name: 'Anchor A', homeDomain: 'anchor-a.example', corridors: [] },
    { id: 'anchor-b', name: 'Anchor B', homeDomain: 'anchor-b.example', corridors: [] },
    { id: 'anchor-c', name: 'Anchor C', homeDomain: 'anchor-c.example', corridors: [] },
  ],
  CORRIDORS: [
    { id: 'usdc-ngn', from: 'USDC', to: 'NGN', countryCode: 'NG', countryName: 'Nigeria' },
    { id: 'usdc-kes', from: 'USDC', to: 'KES', countryCode: 'KE', countryName: 'Kenya' },
  ],
  registryStats: () => ({ anchors: 3, corridors: 2, countries: 2 }),
}));

// RecordProof is an async server component that reads the probe ledger. The
// unit suite has no store, so the real one would return null anyway — stubbing
// it keeps the page renderable by Testing Library, which cannot render an
// async component, and keeps this file about the page's own structure.
vi.mock('@/components/landing/RecordProof', () => ({
  RecordProof: () => <section aria-label="record proof stub" />,
}));

// RatePreview fetches /api/snapshot?amount=100 on mount, which in happy-dom is an
// unmocked network call that only passed because the failure was swallowed.
// It has its own spec (RatePreview.test.tsx), so stub it here and keep this file
// about the page's own structure.
vi.mock('@/components/landing/RatePreview', () => ({
  RatePreview: () => <section aria-label="rate preview stub" />,
}));

// The stat bar reads the committed nightly ledger. Fixed here (the suite also freezes
// the clock) so the counts do not move when the real ledger is refreshed.
const { ledger } = vi.hoisted(() => ({
  ledger: {
    thresholdNights: 3,
    updatedAt: '2025-12-31T23:00:00.000Z' as string | null,
    anchors: {
      'anchor-a': {
        consecutiveFailures: 0,
        degraded: false,
        lastCheckedAt: '2025-12-31T23:00:00.000Z',
        lastStatus: 'ok',
        lastError: null,
      },
      'anchor-b': {
        consecutiveFailures: 4,
        degraded: true,
        lastCheckedAt: '2025-12-31T23:00:00.000Z',
        lastStatus: 'fail',
        lastError: 'timeout',
      },
    },
  },
}));
vi.mock('@/lib/stellar/anchors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/stellar/anchors')>()),
  getAnchorHealthLedger: () => ledger,
}));

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

vi.mock('@/hooks/useAnchorRates', () => ({
  useAnchorRates: () => ({
    rates: {
      rates: [
        {
          anchorId: 'anchor-a',
          anchorName: 'Anchor A',
          exchangeRate: 1600,
          fee: 1,
          totalReceived: 158000,
          source: 'sep38',
          // Fixed rather than relative to Date.now(): the test suite freezes
          // system time to 2026-01-01T00:00:00Z, so this must stay in sync
          // with that value to keep the QuotePill countdown deterministic.
          expiresAt: new Date('2026-01-01T00:01:00Z'),
        },
      ],
      bestRateId: 'anchor-a',
    },
    anchorErrors: [],
    isLoading: false,
    error: undefined,
  }),
}));

describe('HomePage', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('makes no network request while rendering', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    render(await HomePage());

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('renders health-monitor hero copy', async () => {
    const { getByRole } = render(await HomePage());
    const heading = getByRole('heading', { level: 1 });
    // The hero states the declaration/observation gap directly rather than
    // describing the category.
    expect(heading.textContent).toContain('What anchors say.');
    expect(heading.textContent).toContain('What anchors did.');
  });

  it('subcopy leads with the probe/reputation framing', async () => {
    const { getByText } = render(await HomePage());
    expect(getByText(/registered off-ramp anchors, probed on a recurring schedule/i)).toBeTruthy();
  });

  it('promises no probe interval anywhere on the page', async () => {
    const { container } = render(await HomePage());
    expect(container.textContent).not.toMatch(/five minutes|5 minutes/i);
  });

  it('keeps no intent framing above the fold', async () => {
    const { getByRole, getByText } = render(await HomePage());
    expect(getByRole('heading', { level: 1 }).textContent).not.toMatch(/intent/i);
    expect(
      getByText(/registered off-ramp anchors, probed on a recurring schedule/i).textContent
    ).not.toMatch(/intent/i);
  });

  it('keeps the intent framing further down the page', async () => {
    const { getByText } = render(await HomePage());
    expect(getByText(/sign a single intent in freighter/i)).toBeTruthy();
  });

  it('off-ramp card is the primary CTA and links to /offramp', async () => {
    const { getByRole } = render(await HomePage());
    // The Hero now also renders an "Off-ramp now" CTA to the same route, so
    // match on the card's distinguishing body copy rather than "off-ramp"
    // alone to keep this query unambiguous.
    const link = getByRole('link', { name: /route a usdc off-ramp to the cheapest anchor/i });
    expect(link).toBeTruthy();
    expect((link as HTMLAnchorElement).href).toContain('/offramp');
  });

  it('renders valid FinancialProduct JSON-LD structured data', async () => {
    const { container } = render(await HomePage());
    const script = container.querySelector('script[type="application/ld+json"]');
    expect(script).not.toBeNull();
    const data = JSON.parse(script!.textContent ?? '{}');
    expect(data['@context']).toBe('https://schema.org');
    expect(data['@type']).toBe('FinancialProduct');
    expect(data.name).toBe('Stellar Intel');
    expect(typeof data.url).toBe('string');
  });

  describe('registry coverage', () => {
    const cell = (container: HTMLElement, label: string) =>
      Array.from(container.querySelectorAll('dt'))
        .find((dt) => dt.textContent === label)
        ?.parentElement?.querySelector('dd')?.textContent;

    afterEach(() => {
      ledger.updatedAt = '2025-12-31T23:00:00.000Z';
    });

    it('shows how many anchors are watched and how many work today, from data', async () => {
      const { container, getByRole } = render(await HomePage());
      const coverage = getByRole('region', { name: 'Registry coverage' });

      expect(cell(coverage, 'watched')).toBe('3');
      expect(cell(coverage, 'working today')).toBe('1');
      expect(cell(coverage, 'corridors')).toBe('2');
      expect(cell(coverage, 'countries')).toBe('2');
      expect(coverage.textContent).toContain(
        'Working today means the anchor passed its most recent nightly check, within the last 48 hours.'
      );
      expect(container.textContent).not.toContain('not shown until it refreshes');
    });

    it('shows a dash and the ledger date when the ledger is older than 48 hours', async () => {
      ledger.updatedAt = '2025-12-28T00:00:00.000Z';
      const { getByRole } = render(await HomePage());
      const coverage = getByRole('region', { name: 'Registry coverage' });

      expect(cell(coverage, 'watched')).toBe('3');
      expect(cell(coverage, 'working today')).toBe('—');
      const time = coverage.querySelector('time');
      expect(time?.getAttribute('datetime')).toBe('2025-12-28T00:00:00.000Z');
      expect(time?.textContent).toBe('2025-12-28');
      expect(coverage.textContent).toContain("today's count is not shown until it refreshes");
    });

    it('says the ledger has not run when it has no date', async () => {
      ledger.updatedAt = null;
      const { getByRole } = render(await HomePage());
      const coverage = getByRole('region', { name: 'Registry coverage' });

      expect(cell(coverage, 'working today')).toBe('—');
      expect(coverage.textContent).toContain('Health ledger has not run yet.');
      expect(coverage.querySelector('time')).toBeNull();
    });
  });

  it('matches snapshot', async () => {
    const { container } = render(await HomePage());
    expect(container.firstChild).toMatchSnapshot();
  });
});
