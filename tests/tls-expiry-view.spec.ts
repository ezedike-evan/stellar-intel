import { beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryReputationStore, ReputationStoreUnavailableError } from '@/lib/reputation/store';
import { DurableProbeStore } from '@/lib/reputation/probe';

const getStore = vi.hoisted(() => vi.fn());
vi.mock('@/lib/reputation/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/reputation/store')>()),
  getReputationStore: getStore,
}));

import { loadTlsExpiry } from '@/lib/reputation/tls-expiry-view';

const anchor = { homeDomain: 'a.example', serviceDomain: 'svc.a.example' };

describe('loadTlsExpiry', () => {
  let store: InMemoryReputationStore;
  beforeEach(() => {
    store = new InMemoryReputationStore();
    getStore.mockReset().mockReturnValue(store);
  });

  it('returns the newest value for the service domain', async () => {
    const sink = new DurableProbeStore(store, 'tls-expiry');
    const at = (day: number) => Date.parse(`2026-12-${day}T00:00:00.000Z`);
    const base = { domain: 'svc.a.example', reachable: true, latencyMs: 1 };
    sink.record({ ...base, at: at(10), value: 20 });
    sink.record({ ...base, at: at(15), value: 15 });
    sink.record({ ...base, at: at(16), value: null, reachable: false });
    await sink.drain();

    expect(await loadTlsExpiry(anchor)).toEqual({
      daysRemaining: 15,
      checkedAt: '2026-12-15T00:00:00.000Z',
    });
  });

  it('is null with no rows', async () => {
    expect(await loadTlsExpiry(anchor)).toBeNull();
  });

  it('is null when the store is unavailable', async () => {
    getStore.mockImplementation(() => {
      throw new ReputationStoreUnavailableError('down');
    });
    expect(await loadTlsExpiry(anchor)).toBeNull();
  });
});
