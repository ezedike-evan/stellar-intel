import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
// The census cases below are about the census table. Keep the listed registry out of
// them, so adding an operator can never change what they find on the page; the
// listed section has its own spec (tests/anchors-directory-listed.spec.tsx).
vi.mock('@/constants/listed-anchors', () => ({ LISTED_ANCHORS: [] }));

import AnchorDirectoryPage, { metadata } from '@/app/anchors/directory/page';
import type { AnchorCensus } from '@/types';

afterEach(() => cleanup());

const MOCK_CENSUS: AnchorCensus = {
  generatedAt: '2026-09-27T12:00:00.000Z',
  sources: ['stellar.expert', 'anchors.ts'],
  counts: {
    routable: 1,
    healthOnly: 1,
    listed: 1,
    excluded: 0,
  },
  rows: [
    {
      domain: 'anclap.com',
      tier: 'routable',
      seps: {
        sep6: true,
        sep24: true,
        sep31: false,
        sep38: true,
        sep10: true,
      },
      fiat: 'fiat',
      withdrawAssets: ['ARS', 'USD'],
      depositAssets: ['ARS'],
      receiveAssets: [],
      sources: ['stellar.expert', 'anchors.ts'],
      registeredAnchorId: 'anclap',
      listedAnchorId: null,
      listedKind: null,
      checkedAt: '2026-09-27T12:00:00.000Z',
    },
    {
      domain: 'mykobo.co',
      tier: 'health-only',
      seps: {
        sep6: false,
        sep24: true,
        sep31: true,
        sep38: false,
        sep10: true,
      },
      fiat: 'crypto-only',
      withdrawAssets: [],
      depositAssets: ['EUR'],
      receiveAssets: ['EUR'],
      sources: ['stellar.expert'],
      registeredAnchorId: null,
      listedAnchorId: null,
      listedKind: null,
      checkedAt: '2026-09-27T12:00:00.000Z',
    },
    {
      domain: 'example-issuer.org',
      tier: 'listed',
      seps: {
        sep6: false,
        sep24: false,
        sep31: false,
        sep38: false,
        sep10: false,
      },
      withdrawAssets: [],
      depositAssets: [],
      receiveAssets: [],
      sources: ['stellar.expert'],
      registeredAnchorId: null,
      listedAnchorId: null,
      listedKind: null,
      checkedAt: '2026-09-27T12:00:00.000Z',
    },
  ],
};

describe('Anchor directory page (ANC057)', () => {
  it('exports valid metadata with title and description', () => {
    expect(metadata.title).toBe('Anchor directory');
    expect(typeof metadata.description).toBe('string');
  });

  it('renders rows from a mocked census', async () => {
    const jsx = await AnchorDirectoryPage({ census: MOCK_CENSUS });
    render(jsx);

    expect(screen.getByRole('heading', { level: 1, name: 'Anchor directory' })).toBeTruthy();
    expect(screen.getByText('2026-09-27T12:00:00.000Z')).toBeTruthy();

    // Check domains and links to stellar.toml
    const anclapLink = screen.getByRole('link', { name: /^anclap\.com/ });
    expect(anclapLink.getAttribute('href')).toBe('https://anclap.com/.well-known/stellar.toml');
    expect(anclapLink.getAttribute('rel')).toBe('noopener noreferrer');

    const mykoboLink = screen.getByRole('link', { name: /^mykobo\.co/ });
    expect(mykoboLink.getAttribute('href')).toBe('https://mykobo.co/.well-known/stellar.toml');

    const exampleLink = screen.getByRole('link', { name: /^example-issuer\.org/ });
    expect(exampleLink.getAttribute('href')).toBe(
      'https://example-issuer.org/.well-known/stellar.toml'
    );

    // Check tier labels
    expect(screen.getByText('routable')).toBeTruthy();
    expect(screen.getByText('health-only')).toBeTruthy();
    expect(screen.getByText('listed')).toBeTruthy();

    // Check assets and sources
    expect(screen.getByText('ARS, USD')).toBeTruthy();
    expect(screen.getByText('EUR')).toBeTruthy();
    expect(screen.getByText('stellar.expert, anchors.ts')).toBeTruthy();
  });

  it('tier filter narrows rows to routable and marks filter aria-current', async () => {
    const jsx = await AnchorDirectoryPage({
      census: MOCK_CENSUS,
      searchParams: Promise.resolve({ tier: 'routable' }),
    });
    render(jsx);

    expect(screen.getByRole('link', { name: /^anclap\.com/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^mykobo\.co/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /^example-issuer\.org/ })).toBeNull();

    const routableFilterLink = screen.getByRole('link', { name: 'Routable' });
    expect(routableFilterLink.getAttribute('aria-current')).toBe('page');
  });

  it('tier filter narrows rows to health-only and marks filter aria-current', async () => {
    const jsx = await AnchorDirectoryPage({
      census: MOCK_CENSUS,
      searchParams: { tier: 'health-only' },
    });
    render(jsx);

    expect(screen.queryByRole('link', { name: /^anclap\.com/ })).toBeNull();
    expect(screen.getByRole('link', { name: /^mykobo\.co/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^example-issuer\.org/ })).toBeNull();

    const healthOnlyFilterLink = screen.getByRole('link', { name: 'Health-only' });
    expect(healthOnlyFilterLink.getAttribute('aria-current')).toBe('page');
  });

  it('shows empty state when rows is empty', async () => {
    const emptyCensus: AnchorCensus = {
      generatedAt: null,
      sources: [],
      counts: { routable: 0, healthOnly: 0, listed: 0, excluded: 0 },
      rows: [],
    };

    const jsx = await AnchorDirectoryPage({ census: emptyCensus });
    render(jsx);

    expect(screen.getByText('The census has not been generated yet.')).toBeTruthy();
    expect(screen.getAllByRole('table').map((t) => t.getAttribute('aria-label'))).toEqual([
      'Testnet reference anchors',
    ]);
  });

  it('lists testnet anchors apart, without a link for the known-bad one', async () => {
    render(await AnchorDirectoryPage({ census: MOCK_CENSUS }));

    const table = screen.getByRole('table', { name: 'Testnet reference anchors' });
    expect(table.textContent).toContain('Stellar test anchor (testnet)');
    expect(table.textContent).toContain('Known-bad reference');
    expect([...table.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual([
      'https://testanchor.stellar.org/.well-known/stellar.toml',
    ]);
  });

  it('registered rows link to /anchors/<id>', async () => {
    const jsx = await AnchorDirectoryPage({ census: MOCK_CENSUS });
    render(jsx);

    const registeredLink = screen.getByRole('link', { name: /view/i });
    expect(registeredLink.getAttribute('href')).toBe('/anchors/anclap');
  });

  it('table has a caption or aria-label', async () => {
    const jsx = await AnchorDirectoryPage({ census: MOCK_CENSUS });
    render(jsx);

    const table = screen.getByRole('table', { name: /anchor directory/i });
    expect(table).toBeTruthy();
    expect(
      table.getAttribute('aria-label') === 'Anchor directory' ||
        table.querySelector('caption')?.textContent === 'Anchor directory'
    ).toBe(true);
  });

  it('renders "Crypto only" badge for a row with listedKind: "crypto-rails"', async () => {
    const cryptoCensus: AnchorCensus = {
      ...MOCK_CENSUS,
      rows: [
        {
          domain: 'ultracapital.xyz',
          tier: 'routable',
          seps: { sep6: true, sep24: true, sep31: false, sep38: false, sep10: true },
          withdrawAssets: ['ETH'],
          depositAssets: ['ETH', 'BTC'],
          receiveAssets: [],
          sources: ['stellar.expert'],
          registeredAnchorId: null,
          listedAnchorId: 'ultra-capital',
          listedKind: 'crypto-rails',
          checkedAt: '2026-09-27T12:00:00.000Z',
        },
      ],
    };
    const jsx = await AnchorDirectoryPage({ census: cryptoCensus });
    render(jsx);

    expect(screen.getByText('Crypto only', { ignore: 'a' })).toBeTruthy();
  });

  it('filters by cap=sep38, preserves cap on tier links, and handles empty filter matches', async () => {
    const jsx = await AnchorDirectoryPage({
      census: MOCK_CENSUS,
      searchParams: { cap: 'sep38' },
    });
    render(jsx);

    expect(screen.getByRole('link', { name: /^anclap\.com/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^mykobo\.co/ })).toBeNull();
    expect(screen.getByRole('link', { name: 'SEP-38' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Routable' }).getAttribute('href')).toContain(
      'cap=sep38'
    );

    cleanup();
    const emptyJsx = await AnchorDirectoryPage({
      census: MOCK_CENSUS,
      searchParams: { tier: 'listed', cap: 'sep38' },
    });
    render(emptyJsx);
    expect(screen.getByText(/No anchors match these filters\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Clear filters' }).getAttribute('href')).toBe(
      '/anchors/directory'
    );
  });

  it('treats unknown cap values as All and filters by status=unknown', async () => {
    const jsx = await AnchorDirectoryPage({
      census: MOCK_CENSUS,
      searchParams: { cap: 'bogus', status: 'unknown' },
    });
    render(jsx);
    expect(screen.getByRole('link', { name: /^mykobo\.co/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /^example-issuer\.org/ })).toBeTruthy();
  });

  it('gives every census cell a data-label matching the column headers in order', async () => {
    const jsx = await AnchorDirectoryPage({ census: MOCK_CENSUS });
    render(jsx);

    const tables = screen.getAllByRole('table', { name: 'Anchor directory' });
    expect(tables).toHaveLength(1);
    const table = tables[0]!;

    const headers = Array.from(table.querySelectorAll('thead th')).map((th) =>
      th.textContent?.trim()
    );
    const allCells = Array.from(table.querySelectorAll('tbody th, tbody td'));
    expect(allCells.length).toBeGreaterThan(0);
    for (const cell of allCells) {
      expect(cell.getAttribute('data-label')?.trim()).toBeTruthy();
    }

    const firstRowLabels = Array.from(
      table.querySelectorAll('tbody tr')[0]!.querySelectorAll('th, td')
    ).map((td) => td.getAttribute('data-label'));
    expect(firstRowLabels).toEqual(headers);
  });

  it('filters by fiat and leaves unknown rows out of both', async () => {
    render(await AnchorDirectoryPage({ census: MOCK_CENSUS, searchParams: { fiat: 'crypto' } }));

    expect(screen.getByRole('link', { name: /^mykobo\.co/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^anclap\.com/ })).toBeNull();
    expect(screen.queryByRole('link', { name: /^example-issuer\.org/ })).toBeNull();
    expect(screen.getByRole('link', { name: 'Routable' }).getAttribute('href')).toContain(
      'fiat=crypto'
    );
  });
});
