// The anchor survey's fetch: the global `fetch`, plus one retry over IPv4.
//
// On a machine with a broken IPv6 route, `fetch` connects to the AAAA address
// and never completes, so the survey reported working anchors as unreachable
// (2026-12-15). When a request fails that way, this retries it once with
// `fetchViaIpv4` instead of leaving the failure to be classified as "down".
//
// The retry has its own 12 s budget and does not use the caller's `signal`, since
// by the time the first attempt has failed most of the caller's 12 s is spent. A
// fallback can therefore add up to 12 s to a lookup. Set
// `ANCHOR_SURVEY_IPV4_FALLBACK=0` to switch it off.
//
// `globalThis.fetch` is read at call time, not captured, because the tests stub it.

import { fetchViaIpv4 } from './ipv4-fetch.mjs';

const FALLBACK_TIMEOUT_MS = 12_000;

// Connection-level failures that a working IPv4 route can get around. DNS errors
// (ENOTFOUND, EAI_AGAIN), TLS errors and HTTP statuses are not in this set: they
// would fail the same way over IPv4.
export const IPV4_FALLBACK_CODES = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'ETIMEDOUT',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'EADDRNOTAVAIL',
]);

/** How many fetches needed the fallback this run, and how many of those worked. */
export const ipv4FallbackStats = { attempted: 0, succeeded: 0 };

/**
 * True when `err` is a connection failure that retrying over IPv4 could fix.
 * Node's address selection reports one error per address as an `AggregateError`
 * on `err.cause.errors`, so those are checked too.
 * @param {any} err
 * @returns {boolean}
 */
export function shouldFallBackToIpv4(err) {
  if (err?.name === 'AbortError') return false;
  const cause = err?.cause;
  if (IPV4_FALLBACK_CODES.has(cause?.code)) return true;
  return Array.isArray(cause?.errors) && cause.errors.some((e) => IPV4_FALLBACK_CODES.has(e?.code));
}

function isHttps(input) {
  try {
    return new URL(String(input)).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * `fetch(input, init)`, retried once over IPv4 after a connection failure. When
 * the retry also fails the ORIGINAL error is thrown, so the survey's failure
 * reasons (`TypeError:UND_ERR_CONNECT_TIMEOUT`, ...) are the same as without it.
 * @param {string | URL} input
 * @param {RequestInit} [init]
 * @returns {Promise<Response>}
 */
export async function surveyFetch(input, init = {}) {
  try {
    return await globalThis.fetch(input, init);
  } catch (err) {
    if (
      process.env.ANCHOR_SURVEY_IPV4_FALLBACK === '0' ||
      !shouldFallBackToIpv4(err) ||
      !isHttps(input) ||
      init.signal?.aborted
    ) {
      throw err;
    }
    ipv4FallbackStats.attempted++;
    try {
      const res = await fetchViaIpv4(String(input), {
        headers: init.headers ?? {},
        timeoutMs: FALLBACK_TIMEOUT_MS,
      });
      ipv4FallbackStats.succeeded++;
      return res;
    } catch {
      throw err;
    }
  }
}
