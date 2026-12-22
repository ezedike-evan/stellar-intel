import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchViaIpv4 } from '../scripts/lib/ipv4-fetch.mjs';

/** A response as `https.request` hands it to its callback. */
function reply(body, statusCode = 200, headers = {}) {
  return Object.assign(Readable.from([Buffer.from(body)]), { statusCode, headers });
}

/**
 * A stand-in for `https.request`. `respond(n)` gets the 1-based call number and
 * returns the response to deliver, or `null` to never answer. A string
 * `{ error }` object makes the request itself fail.
 */
function fakeRequest(respond) {
  const seen = [];
  const request = vi.fn((url, options, callback) => {
    const req = new EventEmitter();
    req.destroy = vi.fn();
    req.end = vi.fn(() => {
      const n = seen.length;
      const out = respond(n);
      if (out === null) return;
      queueMicrotask(() => {
        if (out.error) req.emit('error', out.error);
        else callback(out);
      });
    });
    seen.push({ url: String(url), options, req });
    return req;
  });
  return { request, seen };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('fetchViaIpv4', () => {
  it('asks node:https for an IPv4 GET with the caller headers', async () => {
    const { request, seen } = fakeRequest(() => reply('ok'));
    await fetchViaIpv4('https://anchor.example/.well-known/stellar.toml', {
      headers: { 'User-Agent': 'survey/1.0' },
      request,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toBe('https://anchor.example/.well-known/stellar.toml');
    expect(seen[0].options).toMatchObject({
      method: 'GET',
      family: 4,
      headers: { 'User-Agent': 'survey/1.0' },
    });
  });

  it('resolves a Response with the body, status and headers', async () => {
    const { request } = fakeRequest(() =>
      reply('TRANSFER_SERVER = "https://x.example"', 200, {
        'content-type': 'text/plain',
        vary: ['Accept', 'Origin'],
      })
    );
    const res = await fetchViaIpv4('https://anchor.example/', { request });
    expect(res).toBeInstanceOf(Response);
    expect(res.status).toBe(200);
    expect(res.ok).toBe(true);
    expect(res.headers.get('content-type')).toBe('text/plain');
    expect(res.headers.get('vary')).toBe('Accept, Origin');
    expect(await res.text()).toBe('TRANSFER_SERVER = "https://x.example"');
  });

  it('keeps non-2xx statuses as a Response instead of throwing', async () => {
    const { request } = fakeRequest(() => reply('nope', 404));
    const res = await fetchViaIpv4('https://anchor.example/', { request });
    expect(res.status).toBe(404);
    expect(res.ok).toBe(false);
  });

  it.each([204, 304])('gives a %i response a null body', async (status) => {
    const { request } = fakeRequest(() => reply('', status));
    const res = await fetchViaIpv4('https://anchor.example/', { request });
    expect(res.status).toBe(status);
    expect(res.body).toBeNull();
  });

  it('rejects a status outside 200-599', async () => {
    const { request } = fakeRequest(() => reply('', 700));
    await expect(fetchViaIpv4('https://anchor.example/', { request })).rejects.toThrow(
      /unexpected status 700/
    );
  });

  describe('redirects', () => {
    it('follows a 302 to an https URL, resolving a relative location', async () => {
      const { request, seen } = fakeRequest((n) =>
        n === 1 ? reply('', 302, { location: '/moved/stellar.toml' }) : reply('landed', 200, {})
      );
      const res = await fetchViaIpv4('https://anchor.example/.well-known/stellar.toml', {
        request,
      });
      expect(await res.text()).toBe('landed');
      expect(seen.map((s) => s.url)).toEqual([
        'https://anchor.example/.well-known/stellar.toml',
        'https://anchor.example/moved/stellar.toml',
      ]);
      expect(seen[1].options.family).toBe(4);
    });

    it.each([301, 303, 307, 308])('follows a %i', async (status) => {
      const { request } = fakeRequest((n) =>
        n === 1 ? reply('', status, { location: 'https://other.example/' }) : reply('there')
      );
      const res = await fetchViaIpv4('https://anchor.example/', { request });
      expect(await res.text()).toBe('there');
    });

    it('rejects a redirect to http://', async () => {
      const { request, seen } = fakeRequest(() =>
        reply('', 302, { location: 'http://anchor.example/plain' })
      );
      await expect(fetchViaIpv4('https://anchor.example/', { request })).rejects.toThrow(
        new TypeError('IPv4 fallback only fetches https URLs')
      );
      expect(seen).toHaveLength(1);
    });

    it('returns a redirect status that has no location as the response', async () => {
      const { request } = fakeRequest(() => reply('', 302, {}));
      const res = await fetchViaIpv4('https://anchor.example/', { request });
      expect(res.status).toBe(302);
    });

    it('rejects after more than maxRedirects redirects', async () => {
      const { request, seen } = fakeRequest((n) =>
        reply('', 302, { location: `https://anchor.example/${n}` })
      );
      await expect(fetchViaIpv4('https://anchor.example/', { request })).rejects.toThrow(
        'too many redirects'
      );
      // the first request plus five followed redirects
      expect(seen).toHaveLength(6);
    });
  });

  it('rejects a body larger than maxBytes and stops reading', async () => {
    const { request } = fakeRequest(() => reply('x'.repeat(100)));
    await expect(
      fetchViaIpv4('https://anchor.example/', { maxBytes: 10, request })
    ).rejects.toThrow('response too large');
  });

  it('accepts a body of exactly maxBytes', async () => {
    const { request } = fakeRequest(() => reply('x'.repeat(10)));
    const res = await fetchViaIpv4('https://anchor.example/', { maxBytes: 10, request });
    expect(await res.text()).toBe('x'.repeat(10));
  });

  it('rejects with an AbortError, and destroys the request, when nothing answers in time', async () => {
    vi.useFakeTimers();
    const { request, seen } = fakeRequest(() => null);
    const pending = fetchViaIpv4('https://anchor.example/', { timeoutMs: 5_000, request });
    const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(5_000);
    await assertion;
    expect(seen[0].req.destroy).toHaveBeenCalled();
  });

  it('does not time out a call that finished in time', async () => {
    vi.useFakeTimers();
    const { request, seen } = fakeRequest(() => reply('fast'));
    const res = await fetchViaIpv4('https://anchor.example/', { timeoutMs: 5_000, request });
    expect(await res.text()).toBe('fast');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(vi.getTimerCount()).toBe(0);
    expect(seen).toHaveLength(1);
  });

  it.each(['http://anchor.example/', 'ftp://anchor.example/'])(
    'rejects %s without making a request',
    async (url) => {
      const { request } = fakeRequest(() => reply('x'));
      await expect(fetchViaIpv4(url, { request })).rejects.toThrow(
        new TypeError('IPv4 fallback only fetches https URLs')
      );
      expect(request).not.toHaveBeenCalled();
    }
  );

  it('turns a request error into TypeError("fetch failed") carrying the cause', async () => {
    const cause = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const { request } = fakeRequest(() => ({ error: cause }));
    const err = await fetchViaIpv4('https://anchor.example/', { request }).catch((e) => e);
    expect(err).toBeInstanceOf(TypeError);
    expect(err.message).toBe('fetch failed');
    expect(err.cause).toBe(cause);
    expect(err.cause.code).toBe('ECONNREFUSED');
  });
});
