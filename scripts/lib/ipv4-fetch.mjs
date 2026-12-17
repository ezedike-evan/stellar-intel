// A minimal GET over IPv4 only, for the anchor survey's fallback path.
//
// Node's global `fetch` (undici) tries the address list in resolver order. On a
// machine with a broken IPv6 route the AAAA address is tried first and the
// connection never completes, so a domain that answers fine over IPv4 looks
// unreachable. `scripts/lib/survey-fetch.mjs` calls this once, after such a
// failure, with `family: 4` so the connection goes to the A record.
//
// Deliberately small: https only, GET only, bounded redirects and body size, one
// timer for the whole call. It does not decompress, so callers must not send an
// `accept-encoding` header. `undici` is only a transitive dependency of this
// repo, so this uses `node:https`.

import https from 'node:https';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
// A `Response` with a body is a TypeError for these (fetch "null body status").
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

/**
 * @param {string} url  absolute https URL
 * @param {object} [options]
 * @param {Record<string, string>} [options.headers]
 * @param {number} [options.timeoutMs]    covers connect, redirects and body together
 * @param {number} [options.maxRedirects]
 * @param {number} [options.maxBytes]     largest body accepted
 * @param {typeof https.request} [options.request]  injectable for tests
 * @returns {Promise<Response>}
 */
export async function fetchViaIpv4(
  url,
  {
    headers = {},
    timeoutMs = 12_000,
    maxRedirects = 5,
    maxBytes = 2_000_000,
    request = https.request,
  } = {}
) {
  const first = new URL(url);
  if (first.protocol !== 'https:') {
    throw new TypeError('IPv4 fallback only fetches https URLs');
  }

  return await new Promise((resolve, reject) => {
    let settled = false;
    let activeReq = null;
    let activeRes = null;

    const timer = setTimeout(() => {
      const err = new Error('IPv4 fallback timed out');
      err.name = 'AbortError';
      finish(reject, err);
    }, timeoutMs);

    // Settle exactly once, stop the timer and tear down whatever is in flight.
    function finish(settle, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      settle(value);
      activeRes?.destroy();
      activeReq?.destroy();
    }

    const failed = (err) => finish(reject, new TypeError('fetch failed', { cause: err }));

    function get(target, redirectsLeft) {
      const req = request(target, { method: 'GET', family: 4, headers }, (res) => {
        activeRes = res;
        const status = res.statusCode;
        const location = res.headers.location;

        if (REDIRECT_STATUSES.has(status) && location) {
          res.resume(); // drain so the socket is released
          if (redirectsLeft <= 0) return finish(reject, new Error('too many redirects'));
          let next;
          try {
            next = new URL(location, target);
          } catch (err) {
            return failed(err);
          }
          if (next.protocol !== 'https:') {
            return finish(reject, new TypeError('IPv4 fallback only fetches https URLs'));
          }
          return get(next, redirectsLeft - 1);
        }

        if (!(status >= 200 && status <= 599)) {
          res.resume();
          return finish(reject, new RangeError(`unexpected status ${status}`));
        }

        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > maxBytes) return finish(reject, new Error('response too large'));
          chunks.push(chunk);
        });
        res.on('error', failed);
        res.on('end', () => {
          const responseHeaders = new Headers();
          for (const [name, value] of Object.entries(res.headers)) {
            if (value === undefined) continue;
            responseHeaders.append(name, Array.isArray(value) ? value.join(', ') : value);
          }
          const body = NULL_BODY_STATUSES.has(status) ? null : Buffer.concat(chunks);
          finish(resolve, new Response(body, { status, headers: responseHeaders }));
        });
      });
      activeReq = req;
      req.on('error', failed);
      req.end();
    }

    get(first, maxRedirects);
  });
}
