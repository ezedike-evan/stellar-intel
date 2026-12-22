import { describe, it, expect, vi } from 'vitest';
import { GET } from '@/app/llms.txt/route';
import { tryGetReputationStore, type ReputationStore } from '@/lib/reputation/store';

vi.mock('@/lib/reputation/store', () => ({ tryGetReputationStore: vi.fn(() => null) }));

const storeWith = (queryProbeSamples: () => Promise<unknown[]>) =>
  ({ queryProbeSamples }) as unknown as ReputationStore;

async function text() {
  const response = await GET();
  expect(response.headers.get('Content-Type')).toContain('text/plain');
  return response.text();
}

describe('/llms.txt probe cadence (#2460)', () => {
  it('points at /methodology without a ledger, and promises no interval', async () => {
    const body = await text();
    expect(body).toContain('/methodology.');
    expect(body).not.toContain('five minutes');
  });

  it('states the measured cadence', async () => {
    const at = (minutesAgo: number) => ({
      kind: 'uptime',
      probedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    });
    vi.mocked(tryGetReputationStore).mockReturnValueOnce(storeWith(async () => [at(31), at(1)]));

    expect(await text()).toContain('a median of every 30 minutes');
  });

  it('falls back when the ledger cannot be read', async () => {
    vi.mocked(tryGetReputationStore).mockReturnValueOnce(
      storeWith(() => Promise.reject(new Error('down')))
    );

    expect(await text()).toContain('The measured probe cadence is published at');
  });
});
