import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../scripts/lib/ipv4-fetch.mjs', () => ({ fetchViaIpv4: vi.fn() }));

import { fetchViaIpv4 } from '../scripts/lib/ipv4-fetch.mjs';
import { ipv4FallbackStats } from '../scripts/lib/survey-fetch.mjs';
import { checkSep10Liveness, classify } from '../scripts/anchor-survey.mjs';

/** What undici throws when the AAAA address never answers. */
function connectTimeout() {
  return new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } });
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

describe('classify on a machine with a broken IPv6 route', () => {
  beforeEach(() => {
    // Every fetch on the global path times out connecting, as it does when the
    // AAAA address is tried first and never answers.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw connectTimeout();
      })
    );
  });

  it('reports an anchor that answers over IPv4 as reachable', async () => {
    vi.mocked(fetchViaIpv4).mockImplementation(async (url) => {
      if (String(url).endsWith('/.well-known/stellar.toml')) {
        return new Response('TRANSFER_SERVER = "https://sep6.example.com"\n');
      }
      if (String(url) === 'https://sep6.example.com/info') {
        return new Response(JSON.stringify({ withdraw: {} }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`unexpected IPv4 fetch: ${url}`);
    });

    const result = await classify('v6broken.example');

    expect(result.reachable).toBe(true);
    expect(result.sep6).toBe(true);
    expect(result.rails.sep6.ok).toBe(true);
    // the stellar.toml and the rail's /info each needed the fallback
    expect(ipv4FallbackStats).toEqual({ attempted: 2, succeeded: 2 });
  });

  it('still reports an anchor that is down on both routes as unreachable, with the original reason', async () => {
    vi.mocked(fetchViaIpv4).mockRejectedValue(
      new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } })
    );

    const result = await classify('down.example');

    expect(result).toEqual({
      domain: 'down.example',
      reachable: false,
      reason: 'TypeError:UND_ERR_CONNECT_TIMEOUT',
    });
    // two tries at the toml, each with a failed fallback
    expect(ipv4FallbackStats).toEqual({ attempted: 2, succeeded: 0 });
  });

  it('keeps the old behaviour when ANCHOR_SURVEY_IPV4_FALLBACK=0', async () => {
    process.env.ANCHOR_SURVEY_IPV4_FALLBACK = '0';

    const result = await classify('v6broken.example');

    expect(result.reachable).toBe(false);
    expect(result.reason).toBe('TypeError:UND_ERR_CONNECT_TIMEOUT');
    expect(fetchViaIpv4).not.toHaveBeenCalled();
  });

  it('checks SEP-10 liveness over IPv4 too', async () => {
    vi.mocked(fetchViaIpv4).mockResolvedValue(new Response('bad request', { status: 400 }));

    const result = await checkSep10Liveness('https://anchor.example/auth');

    expect(result).toMatchObject({ status: 400, alive: true });
    expect(ipv4FallbackStats).toEqual({ attempted: 1, succeeded: 1 });
  });
});
