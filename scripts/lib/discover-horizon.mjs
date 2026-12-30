// Anchor survey source: the home domains of every asset on Horizon, SDF's public
// API for the ledger. The other sources only know anchors that somebody listed;
// this one knows every asset that was ever issued.

const HORIZON_ORIGIN = 'https://horizon.stellar.org';
export const HORIZON_ASSETS_URL = `${HORIZON_ORIGIN}/assets?limit=200&order=asc`;

// The all-zero account. It sorts before every real issuer, so `<code>_<this>_...`
// is a cursor that points just before the first asset with that code.
const FIRST_ACCOUNT = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

const MAX_ATTEMPTS = 6;
const REQUEST_TIMEOUT_MS = 25_000;
const RETRY_BASE_MS = 500;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Asset-code prefixes that cut the list into ranges, in the order Horizon sorts
 * codes: digits first, then letters with case ignored.
 */
export const HORIZON_RANGE_STARTS = [
  ...'0123456789',
  ...[...'abcdefghijklmnopqrstuvwxyz'].flatMap((a) => [a, ...[...'aeilorsu'].map((b) => a + b)]),
].sort();

function hostOf(record) {
  try {
    return new URL(record._links.toml.href).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

function trustlinesOf(record) {
  const accounts = record?.accounts ?? {};
  return (accounts.authorized ?? 0) + (accounts.authorized_to_maintain_liabilities ?? 0);
}

/** One page, retried on a network error, HTTP 429 or 5xx. Any other status throws at once. */
async function fetchPage(url, fetchImpl, sleep) {
  let last;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) {
      const wait = last.retryAfterMs ?? RETRY_BASE_MS * 2 ** attempt;
      await sleep(wait);
    }
    let res;
    try {
      res = await fetchImpl(url, {
        headers: { 'User-Agent': 'stellar-intel-anchor-survey/1.0' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (res.status === 200) return await res.json();
    } catch (err) {
      last = { error: err };
      continue;
    }
    const error = new Error(`horizon assets fetch failed: HTTP ${res.status}`);
    if (res.status !== 429 && res.status < 500) throw error;
    const seconds = Number(res.headers?.get?.('retry-after'));
    last = { error, retryAfterMs: seconds > 0 ? Math.min(seconds, 60) * 1000 : undefined };
  }
  throw last.error;
}

/**
 * Collect the home domain of every asset with at least `minTrustlines` holders.
 *
 * Horizon cannot sort by holders and lists assets by code, so stopping after some
 * number of pages would only ever see codes that start with a digit or an "A".
 * This reads the whole list instead, as ranges fetched `concurrency` at a time.
 *
 * A range that keeps failing is warned about and the rest still count. It throws
 * when every range fails.
 *
 * @param {{
 *   minTrustlines?: number,
 *   concurrency?: number,
 *   rangeStarts?: string[],
 *   fetchImpl?: typeof fetch,
 *   sleep?: (ms: number) => Promise<void>,
 * }} [opts]
 * @returns {Promise<Array<{ domain: string, sources: string[] }>>} one row per
 *   domain, sorted by domain.
 */
export async function fetchHorizonAssetDomains({
  minTrustlines = 100,
  concurrency = 6,
  rangeStarts = HORIZON_RANGE_STARTS,
  fetchImpl = fetch,
  sleep = defaultSleep,
} = {}) {
  const domains = new Set();
  const failures = [];

  const ranges = rangeStarts.map((from, i) => ({
    // The first range starts at the top of the list, so nothing sorts before it.
    from: i === 0 ? null : from,
    to: rangeStarts[i + 1] ?? null,
  }));

  const readRange = async ({ from, to }) => {
    let url = from
      ? `${HORIZON_ASSETS_URL}&cursor=${from}_${FIRST_ACCOUNT}_credit_alphanum4`
      : HORIZON_ASSETS_URL;
    while (url) {
      const body = await fetchPage(url, fetchImpl, sleep);
      const records = body?._embedded?.records ?? [];
      if (records.length === 0) return;
      for (const record of records) {
        // Horizon ignores case when it sorts, so the end of the range must too.
        if (to && String(record.asset_code).toLowerCase() >= to) return;
        if (trustlinesOf(record) < minTrustlines) continue;
        const host = hostOf(record);
        if (host) domains.add(host);
      }
      const next = body?._links?.next?.href;
      url = next ? new URL(next, HORIZON_ORIGIN).href : null;
    }
  };

  const queue = [...ranges];
  const worker = async () => {
    for (let range = queue.shift(); range; range = queue.shift()) {
      try {
        await readRange(range);
      } catch (err) {
        failures.push(err);
        console.warn(
          `horizon assets: codes from "${range.from ?? 'the start'}" to "${range.to ?? 'the end'}" failed (${err?.message ?? err})`
        );
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, ranges.length) }, worker));

  if (ranges.length > 0 && failures.length === ranges.length) throw failures[0];

  return [...domains].sort().map((domain) => ({ domain, sources: ['horizon-assets'] }));
}
