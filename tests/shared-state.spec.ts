import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Tests for the cross-instance limiter and lock (#911).
//
// The point of the change is that two *instances* agree. A single-process test
// cannot observe that directly, so these drive the shared-state layer with a
// fake executor and assert the SQL contracts the guarantee actually rests on:
// the limiter's atomic upsert, and the lock's expired-only overwrite.

const ORIGINAL_ENV = { ...process.env };

function resetEnv(): void {
  process.env = { ...ORIGINAL_ENV };
}

/** Minimal LIKE matcher for the fake executor: `%` is any run, `_` is
 * one character, `\x` is a literal x. Mirrors the `ESCAPE '\'` in the
 * real query, so a test that forgets to escape a wildcard fails here.
 */
function likeToRegExp(pattern: string): RegExp {
  let re = '^';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern.charAt(i);
    if (ch === '\\' && i + 1 < pattern.length) {
      re += pattern.charAt(i + 1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i++;
    } else if (ch === '%') {
      re += '.*';
    } else if (ch === '_') {
      re += '.';
    } else {
      re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(re + '$');
}

/** Minimal in-memory stand-in for the tables the shared layer uses. */
function makeFakeDb() {
  const buckets = new Map<string, number>();
  const locks = new Map<string, { expiresAt: number; owner: string }>();
  const nonces = new Map<string, number>();
  /** Set `error` to make the next `advisory_locks` INSERTs throw, as a flaky database would. */
  const failLockInsert: { error: Error | null } = { error: null };

  const query = vi.fn(async (sql: string, params: unknown[] = []) => {
    if (sql.includes('CREATE TABLE')) return { rows: [] };

    if (sql.includes('INSERT INTO rate_limit_buckets')) {
      const [key, windowStart] = params as [string, number];
      const id = `${key}@${windowStart}`;
      const next = (buckets.get(id) ?? 0) + 1;
      buckets.set(id, next);
      return { rows: [{ count: next }] };
    }

    if (sql.includes('DELETE FROM rate_limit_buckets')) {
      const [cutoff] = params as [number];
      for (const id of [...buckets.keys()]) {
        if (Number(id.split('@')[1]) < cutoff) buckets.delete(id);
      }
      return { rows: [] };
    }

    if (sql.includes('SELECT bucket_key, count FROM rate_limit_buckets')) {
      const [pattern, windowStart] = params as [string, number];
      const re = likeToRegExp(pattern);
      const rows: Array<{ bucket_key: string; count: number }> = [];
      for (const [id, count] of buckets) {
        const at = id.lastIndexOf('@');
        const key = id.slice(0, at);
        const start = Number(id.slice(at + 1));
        if (start !== windowStart) continue;
        if (!re.test(key)) continue;
        rows.push({ bucket_key: key, count });
      }
      return { rows };
    }

    if (sql.includes('INSERT INTO advisory_locks')) {
      if (failLockInsert.error) throw failLockInsert.error;
      const [key, expiresAt, now, owner] = params as [string, number, number, string];
      const held = locks.get(key);
      // Mirrors `DO UPDATE ... WHERE advisory_locks.expires_at <= $3`.
      if (held !== undefined && held.expiresAt > now) return { rows: [] };
      locks.set(key, { expiresAt, owner });
      return { rows: [{ lock_key: key }] };
    }

    if (sql.includes('DELETE FROM advisory_locks')) {
      const [key, owner] = params as [string, string];
      // Mirrors `DELETE ... WHERE lock_key = $1 AND owner = $2`.
      if (locks.get(key)?.owner === owner) locks.delete(key);
      return { rows: [] };
    }

    if (sql.includes('SELECT 1 FROM advisory_locks')) {
      const [key, now] = params as [string, number];
      const held = locks.get(key);
      return { rows: held !== undefined && held.expiresAt > now ? [{ '?column?': 1 }] : [] };
    }

    if (sql.includes('INSERT INTO intent_nonces')) {
      const [publicKey, nonce, expiresAt, now] = params as [string, string, number, number];
      const id = `${publicKey}/${nonce}`;
      const held = nonces.get(id);
      // Mirrors `DO UPDATE ... WHERE intent_nonces.expires_at <= $4`.
      if (held !== undefined && held > now) return { rows: [] };
      nonces.set(id, expiresAt);
      return { rows: [{ nonce }] };
    }

    if (sql.includes('DELETE FROM intent_nonces')) {
      const [now] = params as [number];
      for (const [id, expiresAt] of [...nonces]) {
        if (expiresAt <= now) nonces.delete(id);
      }
      return { rows: [] };
    }

    return { rows: [] };
  });

  return { query, buckets, locks, nonces, failLockInsert };
}

async function loadWithFakeDb() {
  process.env.DATABASE_URL = 'postgres://user:pw@localhost:5432/testdb';
  const db = makeFakeDb();

  vi.doMock('@/lib/reputation/pool', () => ({
    getSqlExecutor: () => db,
    getPool: () => db,
    hasDatabaseUrl: () => true,
    ReputationStoreUnavailableError: class extends Error {},
    _resetPool: async () => {},
  }));

  const rateLimit = await import('@/lib/api/rate-limit');
  const lock = await import('@/lib/reputation/lock');
  const sharedState = await import('@/lib/api/shared-state');
  const replay = await import('@/lib/intent/replay');
  return { db, ...rateLimit, ...lock, ...sharedState, ...replay };
}

describe('shared rate limiter (#911)', () => {
  beforeEach(() => {
    vi.resetModules();
    resetEnv();
  });

  afterEach(() => {
    vi.doUnmock('@/lib/reputation/pool');
    resetEnv();
  });

  it('counts through shared state and reports shared: true', async () => {
    const { checkRateLimit } = await loadWithFakeDb();

    const first = await checkRateLimit('1.2.3.4', { bucket: 'b', maxRequests: 3 });
    expect(first.allowed).toBe(true);
    expect(first.shared).toBe(true);
    expect(first.remaining).toBe(2);
  });

  it('blocks once the shared count passes the cap', async () => {
    const { checkRateLimit } = await loadWithFakeDb();
    const opts = { bucket: 'b', maxRequests: 2 };

    expect((await checkRateLimit('1.2.3.4', opts)).allowed).toBe(true);
    expect((await checkRateLimit('1.2.3.4', opts)).allowed).toBe(true);

    const third = await checkRateLimit('1.2.3.4', opts);
    expect(third.allowed).toBe(false);
    expect(third.remaining).toBe(0);
    expect(third.retryAfter).toBeGreaterThan(0);
  });

  it('keys the window so separate instances derive the same bucket', async () => {
    const { checkRateLimit, db } = await loadWithFakeDb();
    await checkRateLimit('1.2.3.4', { bucket: 'b', windowMs: 60_000 });

    const insert = db.query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO rate_limit_buckets')
    );
    const [, params] = insert as [string, unknown[]];
    const windowStart = params[1] as number;

    // Floored to the window, not "now" — otherwise every instance would open
    // its own window and the cap would multiply by instance count.
    expect(windowStart % 60_000).toBe(0);
  });

  it('falls back to per-instance counting when the backend errors', async () => {
    process.env.DATABASE_URL = 'postgres://user:pw@localhost:5432/testdb';
    vi.doMock('@/lib/reputation/pool', () => ({
      getSqlExecutor: () => ({
        query: async () => {
          throw new Error('connection refused');
        },
      }),
      getPool: () => ({}),
      hasDatabaseUrl: () => true,
      ReputationStoreUnavailableError: class extends Error {},
      _resetPool: async () => {},
    }));

    const { checkRateLimit } = await import('@/lib/api/rate-limit');
    const result = await checkRateLimit('1.2.3.4', { bucket: 'b', maxRequests: 3 });

    // Degraded, but still limiting and still honest about it.
    expect(result.allowed).toBe(true);
    expect(result.shared).toBe(false);
  });

  it('reports shared: false when no backend is configured', async () => {
    delete process.env.DATABASE_URL;
    const { checkRateLimit } = await import('@/lib/api/rate-limit');
    expect((await checkRateLimit('1.2.3.4')).shared).toBe(false);
  });

  it('getRateLimitCounts reads the current window and escapes LIKE wildcards', async () => {
    const { checkRateLimit, getRateLimitCounts, db } = await loadWithFakeDb();

    // Two keys that differ only where `_` sits: an unescaped `_` in the
    // LIKE pattern would match both.
    await checkRateLimit('user_name', { bucket: 'b', windowMs: 60_000 });
    await checkRateLimit('userXname', { bucket: 'b', windowMs: 60_000 });

    const windowStart = Math.floor(Date.now() / 60_000) * 60_000;
    // A bucket in another window: same key, must not be returned.
    db.buckets.set(`b:user_name@${windowStart - 60_000}`, 7);

    const rows = await getRateLimitCounts('user_name', windowStart);
    expect(rows).toEqual([{ bucketKey: 'b:user_name', count: 1 }]);

    // And the contract the read actually sent: a LIKE pattern with the suffix
    // escaped, filtered to this window.
    const select = db.query.mock.calls.find(([sql]) =>
      String(sql).includes('SELECT bucket_key, count FROM rate_limit_buckets')
    );
    expect(select).toBeDefined();
    const [, params] = select as [string, unknown[]];
    expect(params[0]).toBe('%:user\\_name');
    expect(params[1]).toBe(windowStart);
  });
});

describe('shared lock (#911)', () => {
  beforeEach(() => {
    vi.resetModules();
    resetEnv();
  });

  afterEach(() => {
    vi.doUnmock('@/lib/reputation/pool');
    resetEnv();
  });

  it('refuses a second holder while the lock is live', async () => {
    const { acquireLock } = await loadWithFakeDb();

    expect(await acquireLock('tick', 60_000)).toBe(true);
    // The in-process map would have said true here for a second instance;
    // shared state is what makes this false.
    expect(await acquireLock('tick', 60_000)).toBe(false);
  });

  it('lets a new holder take an expired lock', async () => {
    const { acquireLock, db } = await loadWithFakeDb();

    expect(await acquireLock('tick', 1)).toBe(true);
    db.locks.set('tick', { expiresAt: Date.now() - 1000, owner: 'gone' }); // simulate expiry
    expect(await acquireLock('tick', 60_000)).toBe(true);
  });

  it('frees the lock on release', async () => {
    const { acquireLock, releaseLock, isLocked } = await loadWithFakeDb();

    expect(await acquireLock('tick', 60_000)).toBe(true);
    expect(await isLocked('tick')).toBe(true);

    await releaseLock('tick');

    expect(await isLocked('tick')).toBe(false);
    expect(await acquireLock('tick', 60_000)).toBe(true);
  });
});

describe('owner-checked lease (#2528)', () => {
  beforeEach(() => {
    vi.resetModules();
    resetEnv();
  });

  afterEach(() => {
    vi.doUnmock('@/lib/reputation/pool');
    resetEnv();
  });

  it('refuses a second lease while the first is live', async () => {
    const { acquireLease } = await loadWithFakeDb();

    expect((await acquireLease('tick', 60_000)).ok).toBe(true);
    expect(await acquireLease('tick', 60_000)).toEqual({ ok: false, reason: 'held' });
  });

  it('records the lease token as the row owner', async () => {
    const { acquireLease, db } = await loadWithFakeDb();

    const result = await acquireLease('tick', 60_000);

    if (!result.ok) throw new Error('expected a lease');
    expect(db.locks.get('tick')?.owner).toBe(result.lease.token);
    expect(result.lease.token).not.toBe('');
  });

  it('does not let an expired run free the lease of the run that took over', async () => {
    const { acquireLease, releaseLease, isLocked, db } = await loadWithFakeDb();

    const a = await acquireLease('tick', 60_000);
    if (!a.ok) throw new Error('A should have the lease');
    // A's lease runs out and B takes over.
    db.locks.set('tick', { expiresAt: Date.now() - 1000, owner: a.lease.token });
    const b = await acquireLease('tick', 60_000);
    if (!b.ok) throw new Error('B should take the expired lease');

    // A finishes late and releases. B's row must survive.
    await releaseLease(a.lease);
    expect(db.locks.get('tick')?.owner).toBe(b.lease.token);
    expect(await isLocked('tick')).toBe(true);

    await releaseLease(b.lease);
    expect(await isLocked('tick')).toBe(false);
  });

  it('refuses the run, and does not fall back to a per-instance lock, when the database errors', async () => {
    const { acquireLease, db } = await loadWithFakeDb();
    db.failLockInsert.error = new Error('connection terminated');

    expect(await acquireLease('tick', 60_000)).toEqual({ ok: false, reason: 'backend-error' });
    // Still failing: a second instance would also be refused rather than both running.
    expect(await acquireLease('tick', 60_000)).toEqual({ ok: false, reason: 'backend-error' });
    expect(db.locks.has('tick')).toBe(false);

    // And once the database is back, the lock is available as normal.
    db.failLockInsert.error = null;
    expect((await acquireLease('tick', 60_000)).ok).toBe(true);
  });

  it('boolean acquireLock reports a database error as not acquired', async () => {
    const { acquireLock, db } = await loadWithFakeDb();
    db.failLockInsert.error = new Error('connection terminated');

    expect(await acquireLock('tick', 60_000)).toBe(false);
  });

  it('adds the owner column without breaking rows written before it existed', async () => {
    const { db, acquireLease } = await loadWithFakeDb();

    await acquireLease('tick', 60_000);

    const schemaSql = db.query.mock.calls
      .map(([sql]) => String(sql))
      .find((sql) => sql.includes('CREATE TABLE IF NOT EXISTS advisory_locks'));
    expect(schemaSql).toContain('ADD COLUMN IF NOT EXISTS owner TEXT NOT NULL DEFAULT');
  });

  it('scopes the release DELETE to the owner and passes the token', async () => {
    const { db, acquireLease, releaseLease } = await loadWithFakeDb();

    const result = await acquireLease('tick', 60_000);
    if (!result.ok) throw new Error('expected a lease');
    await releaseLease(result.lease);

    const del = db.query.mock.calls.find(([sql]) =>
      String(sql).includes('DELETE FROM advisory_locks')
    );
    expect(String(del?.[0])).toMatch(/WHERE lock_key = \$1 AND owner = \$2/);
    expect(del?.[1]).toEqual(['tick', result.lease.token]);
  });

  it('only overwrites an expired row, and sets the owner when it does', async () => {
    const { db, acquireLease } = await loadWithFakeDb();

    await acquireLease('tick', 60_000);

    const insert = db.query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO advisory_locks')
    );
    const sql = String(insert?.[0]);
    expect(sql).toContain('DO UPDATE SET expires_at = $2, owner = $4');
    expect(sql).toContain('WHERE advisory_locks.expires_at <= $3');
  });

  it('writes the owner as the fourth parameter of the acquire query', async () => {
    const { db, acquireLease } = await loadWithFakeDb();

    const result = await acquireLease('tick', 60_000);

    if (!result.ok) throw new Error('expected a lease');
    const insert = db.query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO advisory_locks')
    );
    expect(insert?.[1]).toEqual([
      'tick',
      result.lease.expiresAt,
      expect.any(Number),
      result.lease.token,
    ]);
  });
});

describe('shared intent nonces (#1335)', () => {
  const KEY = 'GABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKLMNOPQRSTUVWXYZABCDE';
  const NOW = Date.parse('2026-05-29T12:00:00.000Z');
  const INPUT = { publicKey: KEY, nonce: 'nonce-1', deadline: NOW + 60_000 };

  beforeEach(() => {
    vi.resetModules();
    resetEnv();
  });

  afterEach(() => {
    vi.doUnmock('@/lib/reputation/pool');
    resetEnv();
  });

  it('claims a nonce once and refuses a second claim while it is live', async () => {
    const { claimSharedIntentNonce } = await loadWithFakeDb();

    expect(await claimSharedIntentNonce(KEY, 'nonce-1', NOW + 60_000, NOW)).toBe(true);
    // A second instance with its own empty Map would have accepted this.
    expect(await claimSharedIntentNonce(KEY, 'nonce-1', NOW + 60_000, NOW)).toBe(false);
  });

  it('lets a nonce be claimed again after it expires', async () => {
    const { claimSharedIntentNonce } = await loadWithFakeDb();

    expect(await claimSharedIntentNonce(KEY, 'nonce-1', NOW + 1_000, NOW)).toBe(true);
    expect(await claimSharedIntentNonce(KEY, 'nonce-1', NOW + 60_000, NOW + 1_000)).toBe(true);
  });

  it('reports no backend when DATABASE_URL is unset', async () => {
    delete process.env.DATABASE_URL;
    const { claimSharedIntentNonce } = await import('@/lib/api/shared-state');

    expect(await claimSharedIntentNonce(KEY, 'nonce-1', NOW + 60_000, NOW)).toBeNull();
  });

  it('rejects a replay through shared state with the existing 409', async () => {
    const { registerIntentReplay, clearIntentReplayStore } = await loadWithFakeDb();

    expect(await registerIntentReplay(INPUT, NOW)).toEqual({ ok: true });
    // Simulate the replay landing on a different instance.
    clearIntentReplayStore();

    const replay = await registerIntentReplay(INPUT, NOW);
    expect(replay).toMatchObject({ ok: false, status: 409, code: 'replay_detected' });
  });

  it('still rejects a shared-path nonce from the Map when the database later errors', async () => {
    const { registerIntentReplay, db } = await loadWithFakeDb();

    expect(await registerIntentReplay(INPUT, NOW)).toEqual({ ok: true });
    db.query.mockRejectedValue(new Error('connection refused'));

    const replay = await registerIntentReplay(INPUT, NOW);
    expect(replay).toMatchObject({ ok: false, status: 409, code: 'replay_detected' });
  });

  it('prunes expired nonces periodically without blocking the claim', async () => {
    const { registerIntentReplay, db } = await loadWithFakeDb();

    for (let i = 0; i < 500; i++) {
      await registerIntentReplay({ ...INPUT, nonce: `nonce-${i}` }, NOW);
    }

    // Fire and forget, so the DELETE lands after the claim has returned.
    await vi.waitFor(() => {
      const prunes = db.query.mock.calls.filter(([sql]) =>
        String(sql).includes('DELETE FROM intent_nonces')
      );
      expect(prunes).toHaveLength(1);
    });
  });
});

describe('webhook health snapshot (#1342)', () => {
  it('returns null and does nothing without a database', async () => {
    const { getHealthSnapshot, setHealthSnapshot } = await import('@/lib/api/shared-state');

    await expect(getHealthSnapshot()).resolves.toBeNull();
    await expect(setHealthSnapshot('{"a":true}')).resolves.toBeUndefined();
    await expect(getHealthSnapshot()).resolves.toBeNull();
  });
});
