import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../scripts/lib/ipv4-fetch.mjs', () => ({ fetchViaIpv4: vi.fn() }));

import { fetchViaIpv4 } from '../scripts/lib/ipv4-fetch.mjs';
import {
  IPV4_FALLBACK_CODES,
  ipv4FallbackStats,
  shouldFallBackToIpv4,
  surveyFetch,
} from '../scripts/lib/survey-fetch.mjs';

const URL_TOML = 'https://anchor.example/.well-known/stellar.toml';

/** What undici throws when the connection never completes. */
function fetchFailed(cause) {
  return new TypeError('fetch failed', { cause });
}

function abortError() {
  const err = new Error('This operation was aborted');
  err.name = 'AbortError';
  return err;
}

beforeEach(() => {
  ipv4FallbackStats.attempted = 0;
  ipv4FallbackStats.succeeded = 0;
  vi.mocked(fetchViaIpv4).mockReset();
  delete process.env.ANCHOR_SURVEY_IPV4_FALLBACK;
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.ANCHOR_SURVEY_IPV4_FALLBACK;
});

describe('shouldFallBackToIpv4', () => {
  it.each([...IPV4_FALLBACK_CODES])('is true for a %s cause', (code) => {
    expect(shouldFallBackToIpv4(fetchFailed({ code }))).toBe(true);
  });

  it('is true when an AggregateError lists a fallback code', () => {
    const cause = Object.assign(new AggregateError([{ code: 'ENETUNREACH' }]), {});
    expect(shouldFallBackToIpv4(fetchFailed(cause))).toBe(true);
  });

  it('is true when only one of several aggregated errors qualifies', () => {
    const cause = { errors: [{ code: 'ECONNREFUSED' }, { code: 'EHOSTUNREACH' }] };
    expect(shouldFallBackToIpv4(fetchFailed(cause))).toBe(true);
  });

  it.each(['ENOTFOUND', 'EAI_AGAIN', 'CERT_HAS_EXPIRED', 'ECONNREFUSED', 'ECONNRESET'])(
    'is false for %s',
    (code) => {
      expect(shouldFallBackToIpv4(fetchFailed({ code }))).toBe(false);
    }
  );

  it('is false for an AbortError, even with a fallback code on its cause', () => {
    expect(shouldFallBackToIpv4(abortError())).toBe(false);
    const err = abortError();
    err.cause = { code: 'ETIMEDOUT' };
    expect(shouldFallBackToIpv4(err)).toBe(false);
  });

  it('is false for errors with no cause, and for non-errors', () => {
    expect(shouldFallBackToIpv4(new Error('boom'))).toBe(false);
    expect(shouldFallBackToIpv4(undefined)).toBe(false);
    expect(shouldFallBackToIpv4(null)).toBe(false);
  });
});

describe('surveyFetch', () => {
  it('passes a successful fetch through and never calls the fallback', async () => {
    const response = new Response('ok');
    const fetchMock = vi.fn(async () => response);
    vi.stubGlobal('fetch', fetchMock);

    const init = { redirect: 'follow', headers: { 'User-Agent': 'x' } };
    await expect(surveyFetch(URL_TOML, init)).resolves.toBe(response);
    expect(fetchMock).toHaveBeenCalledWith(URL_TOML, init);
    expect(fetchViaIpv4).not.toHaveBeenCalled();
    expect(ipv4FallbackStats).toEqual({ attempted: 0, succeeded: 0 });
  });

  it('reads the global fetch at call time', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('first'))
    );
    expect(await (await surveyFetch(URL_TOML)).text()).toBe('first');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('second'))
    );
    expect(await (await surveyFetch(URL_TOML)).text()).toBe('second');
  });

  it('retries a connect timeout over IPv4 with the URL and headers', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw fetchFailed({ code: 'UND_ERR_CONNECT_TIMEOUT' });
      })
    );
    const viaIpv4 = new Response('over ipv4');
    vi.mocked(fetchViaIpv4).mockResolvedValue(viaIpv4);

    const headers = { 'User-Agent': 'stellar-intel-anchor-survey/1.0' };
    const res = await surveyFetch(URL_TOML, { redirect: 'follow', headers });

    expect(res).toBe(viaIpv4);
    expect(fetchViaIpv4).toHaveBeenCalledTimes(1);
    expect(fetchViaIpv4).toHaveBeenCalledWith(URL_TOML, { headers, timeoutMs: 12_000 });
    expect(ipv4FallbackStats).toEqual({ attempted: 1, succeeded: 1 });
  });

  it('sends no headers when the caller gave none, and accepts a URL object', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw fetchFailed({ code: 'ETIMEDOUT' });
      })
    );
    vi.mocked(fetchViaIpv4).mockResolvedValue(new Response('ok'));
    await surveyFetch(new URL(URL_TOML));
    expect(fetchViaIpv4).toHaveBeenCalledWith(URL_TOML, { headers: {}, timeoutMs: 12_000 });
  });

  it('retries when the cause is an AggregateError holding ENETUNREACH', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw fetchFailed(new AggregateError([{ code: 'ENETUNREACH' }]));
      })
    );
    vi.mocked(fetchViaIpv4).mockResolvedValue(new Response('ok'));
    await surveyFetch(URL_TOML);
    expect(fetchViaIpv4).toHaveBeenCalledTimes(1);
    expect(ipv4FallbackStats).toEqual({ attempted: 1, succeeded: 1 });
  });

  it.each([
    ['ENOTFOUND', fetchFailed({ code: 'ENOTFOUND' })],
    ['CERT_HAS_EXPIRED', fetchFailed({ code: 'CERT_HAS_EXPIRED' })],
    ['an AbortError', abortError()],
  ])('rethrows %s without falling back', async (_name, error) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw error;
      })
    );
    await expect(surveyFetch(URL_TOML)).rejects.toBe(error);
    expect(fetchViaIpv4).not.toHaveBeenCalled();
    expect(ipv4FallbackStats.attempted).toBe(0);
  });

  it('throws the original error when the fallback fails too, and counts the attempt', async () => {
    const original = fetchFailed({ code: 'UND_ERR_CONNECT_TIMEOUT' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw original;
      })
    );
    vi.mocked(fetchViaIpv4).mockRejectedValue(fetchFailed({ code: 'ECONNREFUSED' }));

    await expect(surveyFetch(URL_TOML)).rejects.toBe(original);
    expect(ipv4FallbackStats).toEqual({ attempted: 1, succeeded: 0 });
  });

  it('does not fall back when ANCHOR_SURVEY_IPV4_FALLBACK=0', async () => {
    process.env.ANCHOR_SURVEY_IPV4_FALLBACK = '0';
    const original = fetchFailed({ code: 'UND_ERR_CONNECT_TIMEOUT' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw original;
      })
    );
    await expect(surveyFetch(URL_TOML)).rejects.toBe(original);
    expect(fetchViaIpv4).not.toHaveBeenCalled();
  });

  it('still falls back for other values of ANCHOR_SURVEY_IPV4_FALLBACK', async () => {
    process.env.ANCHOR_SURVEY_IPV4_FALLBACK = '1';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw fetchFailed({ code: 'UND_ERR_CONNECT_TIMEOUT' });
      })
    );
    vi.mocked(fetchViaIpv4).mockResolvedValue(new Response('ok'));
    await surveyFetch(URL_TOML);
    expect(fetchViaIpv4).toHaveBeenCalledTimes(1);
  });

  it('does not fall back for an http:// URL', async () => {
    const original = fetchFailed({ code: 'UND_ERR_CONNECT_TIMEOUT' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw original;
      })
    );
    await expect(surveyFetch('http://anchor.example/info')).rejects.toBe(original);
    expect(fetchViaIpv4).not.toHaveBeenCalled();
  });

  it('does not fall back once the caller signal has aborted', async () => {
    const original = fetchFailed({ code: 'UND_ERR_CONNECT_TIMEOUT' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw original;
      })
    );
    const ctrl = new AbortController();
    ctrl.abort();
    await expect(surveyFetch(URL_TOML, { signal: ctrl.signal })).rejects.toBe(original);
    expect(fetchViaIpv4).not.toHaveBeenCalled();
  });

  it('does not hand the caller signal to the fallback', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw fetchFailed({ code: 'UND_ERR_CONNECT_TIMEOUT' });
      })
    );
    vi.mocked(fetchViaIpv4).mockResolvedValue(new Response('ok'));
    const ctrl = new AbortController();
    await surveyFetch(URL_TOML, { signal: ctrl.signal });
    expect(vi.mocked(fetchViaIpv4).mock.calls[0][1]).not.toHaveProperty('signal');
  });
});
