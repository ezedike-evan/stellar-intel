import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The in-process path of the lease (#2528): no DATABASE_URL, so the lock lives in
// a per-process Map. The shared path is covered in shared-state.spec.ts.

vi.mock('@/lib/reputation/pool', () => ({
  hasDatabaseUrl: () => false,
  getSqlExecutor: () => {
    throw new Error('no database in this spec');
  },
  getPool: () => {
    throw new Error('no database in this spec');
  },
  ReputationStoreUnavailableError: class extends Error {},
  _resetPool: async () => {},
}));

import {
  acquireLease,
  acquireLock,
  cleanExpiredLocks,
  isLocked,
  releaseLease,
  releaseLock,
} from '@/lib/reputation/lock';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('acquireLease (in-process)', () => {
  it('hands out a lease, then reports the key held', async () => {
    const first = await acquireLease('lease-a', 60_000);

    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.lease.key).toBe('lease-a');
      expect(first.lease.token).toMatch(/^[0-9a-f-]{36}$/);
      expect(first.lease.expiresAt).toBe(Date.now() + 60_000);
    }
    expect(await acquireLease('lease-a', 60_000)).toEqual({ ok: false, reason: 'held' });
  });

  it('gives each lease its own token and keeps keys independent', async () => {
    const a = await acquireLease('lease-b1', 60_000);
    const b = await acquireLease('lease-b2', 60_000);

    expect(a.ok && b.ok).toBe(true);
    if (a.ok && b.ok) expect(a.lease.token).not.toBe(b.lease.token);
  });

  it('frees the key when its own lease is released', async () => {
    const result = await acquireLease('lease-c', 60_000);
    if (!result.ok) throw new Error('expected a lease');

    await releaseLease(result.lease);

    expect((await acquireLease('lease-c', 60_000)).ok).toBe(true);
  });

  it('does not free the key for a release with a different token', async () => {
    const result = await acquireLease('lease-d', 60_000);
    if (!result.ok) throw new Error('expected a lease');

    await releaseLease({ ...result.lease, token: 'someone-else' });

    expect(await acquireLease('lease-d', 60_000)).toEqual({ ok: false, reason: 'held' });
    expect(await isLocked('lease-d')).toBe(true);
  });

  it('lets another run take the key once the lease has expired', async () => {
    const first = await acquireLease('lease-e', 5_000);
    if (!first.ok) throw new Error('expected a lease');

    vi.advanceTimersByTime(4_999);
    expect(await acquireLease('lease-e', 5_000)).toEqual({ ok: false, reason: 'held' });

    vi.advanceTimersByTime(1);
    const second = await acquireLease('lease-e', 5_000);
    expect(second.ok).toBe(true);

    // The first run finishing late must not free the second run's lease.
    await releaseLease(first.lease);
    expect(await acquireLease('lease-e', 5_000)).toEqual({ ok: false, reason: 'held' });
  });
});

describe('boolean acquireLock / releaseLock (deprecated)', () => {
  it('still acquires, blocks a second caller and releases', async () => {
    expect(await acquireLock('legacy-a', 60_000)).toBe(true);
    expect(await acquireLock('legacy-a', 60_000)).toBe(false);

    await releaseLock('legacy-a');

    expect(await acquireLock('legacy-a', 60_000)).toBe(true);
    await releaseLock('legacy-a');
  });

  it('releaseLock is a no-op for a key this process never took', async () => {
    const result = await acquireLease('legacy-b', 60_000);
    if (!result.ok) throw new Error('expected a lease');

    await releaseLock('legacy-b');

    // It used to free any holder's lock; now the lease taken with acquireLease stays held.
    expect(await acquireLease('legacy-b', 60_000)).toEqual({ ok: false, reason: 'held' });
    await releaseLease(result.lease);
  });

  it('cleanExpiredLocks drops expired entries and isLocked agrees', async () => {
    await acquireLease('legacy-c', 1_000);
    expect(await isLocked('legacy-c')).toBe(true);

    vi.advanceTimersByTime(1_000);
    cleanExpiredLocks();

    expect(await isLocked('legacy-c')).toBe(false);
  });
});
