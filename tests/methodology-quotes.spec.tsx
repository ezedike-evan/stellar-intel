import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import MethodologyPage from '@/app/methodology/page';
import { MIN_RECEIVE_TOLERANCE } from '@/lib/rate-ranking';
import { MAX_SPREAD_RATIO } from '@/lib/fx/reference-mid';
import { tryGetReputationStore, type ReputationStore } from '@/lib/reputation/store';

vi.mock('@/lib/reputation/store', () => ({ tryGetReputationStore: vi.fn(() => null) }));

const storeWith = (queryProbeSamples: () => Promise<unknown[]>) =>
  ({ queryProbeSamples }) as unknown as ReputationStore;

describe('Methodology page — quotes and estimates (#1517)', () => {
  it('renders the quotes, estimates and what actually lands heading', async () => {
    const { getByRole } = render(await MethodologyPage());

    expect(
      getByRole('heading', { level: 2, name: 'Quotes, estimates and what actually lands' })
    ).toBeDefined();
  });

  it('states the constants as they exist in code', async () => {
    const { container } = render(await MethodologyPage());
    const text = container.textContent ?? '';

    expect(text).toContain('MIN_RECEIVE_TOLERANCE');
    expect(text).toContain(`${MIN_RECEIVE_TOLERANCE * 100}%`);
    expect(text).toContain(`${MAX_SPREAD_RATIO * 100}%`);
  });
});

describe('Methodology page — measured probe cadence (#2459)', () => {
  it('states the cadence measured from the ledger', async () => {
    const at = (minutesAgo: number) => ({
      kind: 'uptime',
      probedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    });
    vi.mocked(tryGetReputationStore).mockReturnValueOnce(
      storeWith(async () => [at(30), at(15), at(0)])
    );

    const { container } = render(await MethodologyPage());

    expect(container.textContent).toContain('a median of every 15 minutes');
  });

  it('says so when the ledger cannot be read', async () => {
    vi.mocked(tryGetReputationStore).mockReturnValueOnce(
      storeWith(() => Promise.reject(new Error('down')))
    );

    const { container } = render(await MethodologyPage());

    expect(container.textContent).toContain('not available in this environment');
  });
});
