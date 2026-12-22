import { randomUUID } from 'node:crypto';
import {
  acquireSharedLock,
  hasSharedBackend,
  isSharedLockHeld,
  releaseSharedLock,
} from '@/lib/api/shared-state';
import { getLogger } from '@/lib/logger';

// A shared, owner-checked lease (#911, #2528).
//
// With a database configured, the lease is a row in `advisory_locks` taken with
// an expired-only upsert, so two serverless instances (or Vercel and the GitHub
// cron) cannot both hold it. Each lease carries a random token, and a release
// only deletes the row while that token still owns it, so a run whose lease
// expired cannot free the lease of the run that took over.
//
// The in-process map is used ONLY when no database is configured (local dev and
// tests). A database error while acquiring does not fall back to it: two
// instances would each succeed in their own map, and a flaky database is exactly
// when that would happen. The caller is told `backend-error` and refuses the run.

const log = getLogger('reputation.lock');

interface LockEntry {
  lockedAt: number;
  expiresAt: number;
  token: string;
}

const locks = new Map<string, LockEntry>();
const DEFAULT_TTL_MS = 60_000;

/** A held lock. Pass it back to `releaseLease`; only the holder's token frees it. */
export interface LockLease {
  key: string;
  token: string;
  expiresAt: number;
}

export type LeaseResult =
  { ok: true; lease: LockLease } | { ok: false; reason: 'held' | 'backend-error' };

/**
 * Takes `key` for `ttlMs`. `held` means another run has it; `backend-error`
 * means the shared store could not be asked, so the caller must not run.
 */
export async function acquireLease(key: string, ttlMs = DEFAULT_TTL_MS): Promise<LeaseResult> {
  const now = Date.now();
  const lease: LockLease = { key, token: randomUUID(), expiresAt: now + ttlMs };

  if (!hasSharedBackend()) {
    const existing = locks.get(key);
    if (existing && now < existing.expiresAt) return { ok: false, reason: 'held' };
    locks.set(key, { lockedAt: now, expiresAt: lease.expiresAt, token: lease.token });
    return { ok: true, lease };
  }

  try {
    const acquired = await acquireSharedLock(key, lease.expiresAt, now, lease.token);
    // `null` means the backend went away between the check above and the call.
    if (acquired === null) return { ok: false, reason: 'backend-error' };
    return acquired ? { ok: true, lease } : { ok: false, reason: 'held' };
  } catch (err) {
    log.warn({
      event: 'lock_backend_error',
      key,
      error: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, reason: 'backend-error' };
  }
}

/** Frees the lease if `lease.token` still owns it; otherwise leaves the current holder alone. */
export async function releaseLease(lease: LockLease): Promise<void> {
  if (!hasSharedBackend()) {
    if (locks.get(lease.key)?.token === lease.token) locks.delete(lease.key);
    return;
  }
  try {
    await releaseSharedLock(lease.key, lease.token);
  } catch {
    // A failed release is self-healing: the row carries a TTL, so the lock
    // frees itself rather than wedging the endpoint until someone intervenes.
  }
}

// Leases handed out through the boolean `acquireLock`, so `releaseLock(key)` can
// release the one this process took.
const legacyLeases = new Map<string, LockLease>();

/**
 * @deprecated Use `acquireLease`, which says why it failed and returns the lease
 * that `releaseLease` needs. Returns false for both `held` and `backend-error`.
 */
export async function acquireLock(key: string, ttlMs = DEFAULT_TTL_MS): Promise<boolean> {
  const result = await acquireLease(key, ttlMs);
  if (!result.ok) return false;
  legacyLeases.set(key, result.lease);
  return true;
}

/**
 * @deprecated Use `releaseLease`. Releases the lease this process took through
 * `acquireLock`; a no-op when there is none, so it can no longer free a lock
 * someone else holds.
 */
export async function releaseLock(key: string): Promise<void> {
  const lease = legacyLeases.get(key);
  if (!lease) return;
  legacyLeases.delete(key);
  await releaseLease(lease);
}

/**
 * @deprecated Reads lock state only; kept for existing callers.
 */
export async function isLocked(key: string): Promise<boolean> {
  const now = Date.now();

  if (hasSharedBackend()) {
    try {
      const held = await isSharedLockHeld(key, now);
      if (held !== null) return held;
    } catch {
      // fall through to the in-process map
    }
  }

  const entry = locks.get(key);
  if (!entry) return false;
  if (now >= entry.expiresAt) {
    locks.delete(key);
    return false;
  }
  return true;
}

/**
 * @deprecated Clears expired entries from the in-process map. Shared rows
 * expire by TTL.
 */
export function cleanExpiredLocks(): void {
  const now = Date.now();
  for (const [key, entry] of locks.entries()) {
    if (now >= entry.expiresAt) locks.delete(key);
  }
}
