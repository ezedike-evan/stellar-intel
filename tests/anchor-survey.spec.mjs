import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { StrKey } from '@stellar/stellar-sdk';
import { parseAnchors } from '../scripts/validate-anchors.mjs';
import { lookalikeOf } from '../scripts/lib/impersonation.mjs';

// Wrap the real reader so one test can substitute the listed domains and the rest
// keep reading constants/listed-anchors.
vi.mock('../scripts/lib/listed-seeds.mjs', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, readListedDomains: vi.fn(actual.readListedDomains) };
});
import { readListedDomains } from '../scripts/lib/listed-seeds.mjs';
import {
  FAILURE_KINDS,
  PROBE_ACCOUNT,
  SURVEY_SOURCES,
  checkSep10Liveness,
  classify,
  collectCandidates,
  dropPlainIssuers,
  failureKindOf,
  parseTomlEndpoints,
  fiatClassOf,
  capabilitiesOf,
  summarizeSep31Info,
  summarizeSep38Info,
  summarizeTransferInfo,
  buildCensus,
  summarizeRailFailures,
  tierOf,
} from '../scripts/anchor-survey.mjs';

// #1319 — every surveyed domain is classified into one of four fleet tiers.
// One fixture per tier, mirroring the shapes the multi-source survey produces.

describe('anchor-survey: tierOf', () => {
  it('classifies a live withdraw rail (SEP-24 exchange-only USDC) as routable', () => {
    // Latamex-like: SEP-24 /info offers no plain withdraw asset, only an
    // exchange withdraw for USDC. A single enabled withdraw code is enough.
    const latamex = {
      domain: 'latamex.example',
      reachable: true,
      sep6: false,
      sep24: true,
      sep31: false,
      rails: {
        sep24: { ok: true, withdraw: [], withdrawExchange: ['USDC'] },
      },
    };
    expect(tierOf(latamex)).toBe('routable');
  });

  it('classifies a SEP-6 anchor whose /info probe failed as health-only', () => {
    const infoDown = {
      domain: 'info-down.example',
      reachable: true,
      sep6: true,
      sep24: false,
      sep31: false,
      rails: {
        sep6: { ok: false },
      },
    };
    expect(tierOf(infoDown)).toBe('health-only');
  });

  it('classifies a SEP-31-only anchor as health-only', () => {
    const sep31Only = {
      domain: 'payments-only.example',
      reachable: true,
      sep6: false,
      sep24: false,
      sep31: true,
    };
    expect(tierOf(sep31Only)).toBe('health-only');
  });

  it('classifies a reachable issuer-only toml as listed', () => {
    const issuerOnly = {
      domain: 'issuer.example',
      reachable: true,
      sep6: false,
      sep24: false,
      sep31: false,
    };
    expect(tierOf(issuerOnly)).toBe('listed');
  });

  it('classifies an unreachable domain as listed', () => {
    const dead = { domain: 'dead.example', reachable: false, reason: 'HTTP 404' };
    expect(tierOf(dead)).toBe('listed');
  });

  it('classifies an impersonation result as excluded, ahead of any rail', () => {
    const impersonator = {
      domain: 'impersonator.example',
      reachable: true,
      sep6: true,
      sep24: true,
      excluded: 'impersonates cowrie.exchange',
      rails: {
        sep24: { ok: true, withdraw: ['USDC'] },
      },
    };
    expect(tierOf(impersonator)).toBe('excluded');
  });

  it('does not treat an advertised-but-unprobed rail as routable', () => {
    // A toml-only result: the SEP is advertised but no /info withdraw asset is
    // confirmed, so it must not be counted routable.
    const advertisedOnly = {
      domain: 'advertised.example',
      reachable: true,
      sep6: true,
      sep24: true,
    };
    expect(tierOf(advertisedOnly)).toBe('health-only');
  });
});

describe('anchor-survey: tierOf with misconfigured rails (#2527)', () => {
  const misconfigured = { ok: false, failureKind: 'misconfigured' };

  it('stays health-only while one advertised rail failed for another reason', () => {
    const result = {
      reachable: true,
      sep6: true,
      sep24: true,
      rails: { sep6: misconfigured, sep24: { ok: false, failureKind: 'timeout' } },
    };
    expect(tierOf(result)).toBe('health-only');
  });

  it('stays health-only while one advertised rail was never probed', () => {
    const result = { reachable: true, sep6: true, sep24: true, rails: { sep6: misconfigured } };
    expect(tierOf(result)).toBe('health-only');
  });
});

describe('failureKindOf', () => {
  it.each([
    ['HTTP 403', 'http-403'],
    ['HTTP 404', 'http-404'],
    ['HTTP 500', 'http-5xx'],
    ['HTTP 521', 'http-5xx'],
    ['HTTP 400', 'http-other'],
    ['HTML instead of TOML', 'html-not-toml'],
    ['TypeError:CERT_HAS_EXPIRED', 'cert-expired'],
    ['TypeError:ERR_TLS_CERT_ALTNAME_INVALID', 'cert-invalid'],
    ['TypeError:UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'cert-invalid'],
    ['TypeError:UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'cert-invalid'],
    ['TypeError:DEPTH_ZERO_SELF_SIGNED_CERT', 'cert-invalid'],
    ['TypeError:SELF_SIGNED_CERT_IN_CHAIN', 'cert-invalid'],
    ['TypeError:ENOTFOUND', 'dns'],
    ['TypeError:EAI_AGAIN', 'dns'],
    ['AbortError', 'timeout'],
    ['TypeError:UND_ERR_CONNECT_TIMEOUT', 'timeout'],
    ['TypeError:UND_ERR_HEADERS_TIMEOUT', 'timeout'],
    ['TypeError:ETIMEDOUT', 'timeout'],
    ['TypeError:ECONNREFUSED', 'refused'],
    ['TypeError:ECONNRESET', 'refused'],
    ['TypeError', 'other'],
    ['HTML instead of JSON', 'misconfigured'],
    ['invalid JSON', 'misconfigured'],
    ['placeholder endpoint: placeholder host api.domain.com', 'misconfigured'],
    [undefined, 'other'],
  ])('sorts %s as %s', (reason, kind) => {
    expect(failureKindOf(reason)).toBe(kind);
    expect(FAILURE_KINDS).toContain(kind);
  });
});

function tomlResponse(toml) {
  return {
    ok: true,
    status: 200,
    text: async () => toml,
    json: async () => JSON.parse(toml),
  };
}

function infoResponse(json) {
  return {
    ok: true,
    status: 200,
    json: async () => json,
    text: async () => JSON.stringify(json),
  };
}

function httpError(status = 500) {
  return { ok: false, status, text: async () => '', json: async () => ({}) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('fiatClassOf', () => {
  const c = (anchorAssetType, status = null) => ({ anchorAssetType, status });

  it('lets fiat win over crypto', () => {
    expect(fiatClassOf([c('crypto'), c('fiat', 'live')])).toBe('fiat');
  });

  it('says crypto-only when every typed live currency is crypto', () => {
    expect(fiatClassOf([c('crypto'), c(null)])).toBe('crypto-only');
    expect(fiatClassOf([c('fiat', 'test'), c('crypto', 'live')])).toBe('crypto-only');
  });

  it('says unknown without a fiat or crypto type', () => {
    expect(fiatClassOf([c(null)])).toBe('unknown');
    expect(fiatClassOf([c('googolplexian token')])).toBe('unknown');
    expect(fiatClassOf([])).toBe('unknown');
  });
});

describe('capabilitiesOf', () => {
  const none = {
    sep6: false,
    sep10: false,
    sep12: false,
    sep24: false,
    sep31: false,
    sep38: false,
    sep45: false,
  };

  it('does not read the SEP-24 key as SEP-6', () => {
    expect(capabilitiesOf('TRANSFER_SERVER_SEP0024 = "https://a.example"')).toEqual({
      ...none,
      sep24: true,
    });
  });

  it('finds SEP-45 and SEP-12', () => {
    const toml =
      'WEB_AUTH_FOR_CONTRACTS_ENDPOINT = "https://a.example"\nKYC_SERVER = "https://b.example"';
    expect(capabilitiesOf(toml)).toEqual({ ...none, sep12: true, sep45: true });
  });

  it('is all false for an empty toml', () => {
    expect(capabilitiesOf('')).toEqual(none);
  });
});

describe('parseTomlEndpoints', () => {
  it('returns sep45 for https only', () => {
    const key = 'WEB_AUTH_FOR_CONTRACTS_ENDPOINT';
    expect(parseTomlEndpoints(`${key} = "https://c.example"`).sep45).toBe('https://c.example');
    expect(parseTomlEndpoints(`${key} = "http://c.example"`).sep45).toBeNull();
  });

  it('extracts https URLs from quoted values', () => {
    const toml = `
TRANSFER_SERVER = "https://sep6.example.com"
TRANSFER_SERVER_SEP0024 = 'https://sep24.example.com/'
DIRECT_PAYMENT_SERVER = "https://sep31.example.com/sep31"
ANCHOR_QUOTE_SERVER = "https://quotes.example.com"
WEB_AUTH_ENDPOINT = "https://auth.example.com"
KYC_SERVER = "https://kyc.example.com"
`;
    expect(parseTomlEndpoints(toml)).toEqual({
      sep6: 'https://sep6.example.com',
      sep24: 'https://sep24.example.com/',
      sep31: 'https://sep31.example.com/sep31',
      sep38: 'https://quotes.example.com',
      sep10: 'https://auth.example.com',
      sep12: 'https://kyc.example.com',
      sep45: null,
    });
  });

  it('returns null for missing keys and non-https URLs', () => {
    const toml = `
TRANSFER_SERVER = "http://insecure.example.com"
TRANSFER_SERVER_SEP0024 = "/relative/path"
`;
    const parsed = parseTomlEndpoints(toml);
    expect(parsed.sep6).toBeNull();
    expect(parsed.sep24).toBeNull();
    expect(parsed.sep31).toBeNull();
    expect(parsed.sep38).toBeNull();
    expect(parsed.sep10).toBeNull();
    expect(parsed.sep12).toBeNull();
  });
});

describe('summarizeTransferInfo', () => {
  it('latamex-like: withdraw ARST/BRLT enabled, withdraw-exchange USDC enabled, USDC withdraw disabled', () => {
    const json = {
      deposit: {
        ARST: { enabled: true },
      },
      withdraw: {
        ARST: { enabled: true },
        BRLT: { enabled: true },
        USDC: { enabled: false },
      },
      'withdraw-exchange': {
        USDC: { enabled: true },
      },
    };
    const summary = summarizeTransferInfo(json);
    expect(summary.withdraw).toEqual(expect.arrayContaining(['ARST', 'BRLT']));
    expect(summary.withdraw).not.toContain('USDC');
    expect(summary.withdrawExchange).toEqual(['USDC']);
  });

  it('ntokens-like: empty deposit, withdraw BRL types map', () => {
    const json = {
      deposit: {},
      withdraw: {
        BRL: {
          enabled: true,
          types: {
            orange_mm: {},
            bank_account: {},
            mts_mm: {},
          },
        },
      },
    };
    const summary = summarizeTransferInfo(json);
    expect(summary.deposit).toEqual([]);
    expect(summary.withdraw).toEqual(['BRL']);
    expect(summary.withdrawTypes.BRL).toEqual(['bank_account', 'mts_mm', 'orange_mm']);
  });
});

describe('summarizeSep31Info / summarizeSep38Info', () => {
  it('sep31 receive map keeps codes with enabled !== false', () => {
    const summary = summarizeSep31Info({
      receive: {
        USDC: { enabled: true },
        BRL: {},
        CLP: { enabled: false },
      },
    });
    expect(summary.receive).toEqual(expect.arrayContaining(['USDC', 'BRL']));
    expect(summary.receive).not.toContain('CLP');
  });

  it('sep38 assets lists asset strings', () => {
    const summary = summarizeSep38Info({
      assets: [{ asset: 'stellar:USDC:GA5Z' }, { asset: 'stellar:BRL:GBBD' }],
    });
    expect(summary.assets).toEqual(['stellar:USDC:GA5Z', 'stellar:BRL:GBBD']);
  });
});

describe('classify with /info', () => {
  it('attaches per-rail summaries and currencies, keeping boolean fields', async () => {
    const toml = `
TRANSFER_SERVER = "https://sep6.example.com"
TRANSFER_SERVER_SEP0024 = "https://sep24.example.com"
DIRECT_PAYMENT_SERVER = "https://sep31.example.com"
ANCHOR_QUOTE_SERVER = "https://sep38.example.com"
[[CURRENCIES]]
code = "USDC"
anchor_asset_type = "fiat"
anchor_asset = "ARS"
issuer = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"
`;
    const sep6Info = {
      withdraw: { ARST: { enabled: true }, BRLT: { enabled: true }, USDC: { enabled: false } },
      'withdraw-exchange': { USDC: { enabled: true } },
    };
    const sep24Info = { deposit: { USDC: { enabled: true } }, withdraw: {} };
    const sep31Info = { receive: { USDC: { enabled: true }, CLP: { enabled: false } } };
    const sep38Info = { assets: [{ asset: 'stellar:USDC:GA5Z' }] };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith('/.well-known/stellar.toml')) return tomlResponse(toml);
        if (url === 'https://sep6.example.com/info') return infoResponse(sep6Info);
        if (url === 'https://sep24.example.com/info') return infoResponse(sep24Info);
        if (url === 'https://sep31.example.com/info') return infoResponse(sep31Info);
        if (url === 'https://sep38.example.com/info') return infoResponse(sep38Info);
        throw new Error(`unexpected fetch: ${url}`);
      })
    );

    const result = await classify('survey.example');
    expect(result.reachable).toBe(true);
    expect(result.sep6).toBe(true);
    expect(result.sep24).toBe(true);
    expect(result.sep31).toBe(true);
    expect(result.sep38).toBe(true);
    expect(result.fiat).toBe('fiat');
    expect(result.fiatAssets).toEqual(['ARS']);
    expect(result.capabilities).toEqual({
      sep6: true,
      sep10: false,
      sep12: false,
      sep24: true,
      sep31: true,
      sep38: true,
      sep45: false,
    });
    expect(result.currencies).toEqual([
      {
        code: 'USDC',
        issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
      },
    ]);
    expect(result.rails.sep6.ok).toBe(true);
    expect(result.rails.sep6.withdraw).toEqual(expect.arrayContaining(['ARST', 'BRLT']));
    expect(result.rails.sep6.withdrawExchange).toEqual(['USDC']);
    expect(result.rails.sep24.deposit).toEqual(['USDC']);
    expect(result.rails.sep31.receive).toEqual(['USDC']);
    expect(result.rails.sep38.assets).toEqual(['stellar:USDC:GA5Z']);
  });

  it('records a failing /info as ok:false', async () => {
    const toml = 'TRANSFER_SERVER = "https://down.example.com"\n';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = String(input);
        if (url.endsWith('/.well-known/stellar.toml')) return tomlResponse(toml);
        if (url === 'https://down.example.com/info') return httpError(500);
        throw new Error(`unexpected fetch: ${url}`);
      })
    );

    const result = await classify('down.example');
    expect(result.reachable).toBe(true);
    expect(result.rails.sep6.ok).toBe(false);
    expect(typeof result.rails.sep6.error).toBe('string');
    expect(result.rails.sep6.failureKind).toBe('http-5xx');
  });
});

describe('classify with misconfigured endpoints (#2527)', () => {
  /** Serves the toml, plus `others` by URL; any other request throws. */
  function stubFetch(toml, others = {}) {
    const fetchMock = vi.fn(async (input) => {
      const url = String(input);
      if (url.endsWith('/.well-known/stellar.toml')) return tomlResponse(toml);
      if (others[url]) return others[url];
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('never requests a placeholder transfer server, and lists the toml', async () => {
    const fetchMock = stubFetch('TRANSFER_SERVER = "https://api.domain.com"\n');

    const result = await classify('dcboboame.com');

    expect(result.rails.sep6).toEqual({
      url: 'https://api.domain.com',
      ok: false,
      error: 'placeholder endpoint: placeholder host api.domain.com',
      failureKind: 'misconfigured',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(tierOf(result)).toBe('listed');
  });

  it('flags a Stellar network host and keeps the impersonation exclusion', async () => {
    const fetchMock = stubFetch('TRANSFER_SERVER = "https://api.stellar.org/auth"\n');

    const result = await classify('metaversestudios.pages.dev');

    expect(result.rails.sep6.failureKind).toBe('misconfigured');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(tierOf(result)).toBe('excluded');
  });

  it.each([
    ['by content type', { headers: new Headers({ 'content-type': 'text/html' }) }, '<p>hi</p>'],
    ['by body, without headers', {}, '<!DOCTYPE html><html></html>'],
  ])('records an HTML /info as misconfigured, %s', async (_name, extra, body) => {
    stubFetch('TRANSFER_SERVER_SEP0024 = "https://unitoken.web.app/sep24"\n', {
      'https://unitoken.web.app/sep24/info': {
        ok: true,
        status: 200,
        text: async () => body,
        ...extra,
      },
    });

    const result = await classify('unitoken.web.app');

    expect(result.rails.sep24).toMatchObject({
      ok: false,
      error: 'HTML instead of JSON',
      failureKind: 'misconfigured',
    });
    expect(tierOf(result)).toBe('listed');
  });

  it('never requests a placeholder WEB_AUTH_ENDPOINT', async () => {
    const fetchMock = stubFetch('WEB_AUTH_ENDPOINT = "https://api.domain.com/auth"\n');

    const result = await classify('placeholder-auth.example');

    expect(result.sep10).toEqual({
      url: 'https://api.domain.com/auth',
      status: null,
      alive: false,
      error: 'placeholder endpoint: placeholder host api.domain.com',
      failureKind: 'misconfigured',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('summarizeRailFailures', () => {
  it('counts every kind, zeros included, and lists misconfigured domains once', () => {
    const misconfigured = { ok: false, failureKind: 'misconfigured' };
    const { railFailureKinds, misconfiguredDomains } = summarizeRailFailures([
      { domain: 'z.example', rails: { sep6: misconfigured, sep24: misconfigured } },
      { domain: 'a.example', rails: { sep6: { ok: true } }, sep10: misconfigured },
      { domain: 'slow.example', rails: { sep31: { ok: false, failureKind: 'timeout' } } },
      { domain: 'dead.example', reachable: false },
    ]);

    expect(Object.keys(railFailureKinds)).toEqual(FAILURE_KINDS);
    expect(railFailureKinds).toMatchObject({ misconfigured: 2, timeout: 1, dns: 0 });
    expect(misconfiguredDomains).toEqual(['a.example', 'z.example']);
  });
});

const MONEYGRAM_AUTH = 'https://stellar.moneygram.com/stellaradapterservice/auth';

describe('anchor-survey: PROBE_ACCOUNT', () => {
  it('is a valid Stellar public key', () => {
    expect(StrKey.isValidEd25519PublicKey(PROBE_ACCOUNT)).toBe(true);
  });
});

describe('anchor-survey: checkSep10Liveness', () => {
  it('marks a MoneyGram-style endpoint alive and never issues a bare GET', async () => {
    const fetchImpl = vi.fn(async (url) => {
      const hasAccount = new URL(url).searchParams.has('account');
      return new Response(null, { status: hasAccount ? 400 : 500 });
    });
    const result = await checkSep10Liveness(MONEYGRAM_AUTH, { fetchImpl });
    expect(result).toEqual({ url: MONEYGRAM_AUTH, status: 400, alive: true });
    expect(fetchImpl).toHaveBeenCalled();
    for (const [url] of fetchImpl.mock.calls) {
      expect(new URL(url).searchParams.get('account')).toBe(PROBE_ACCOUNT);
    }
  });

  it('marks a 5xx response with account as not alive', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 502 }));
    const result = await checkSep10Liveness(MONEYGRAM_AUTH, { fetchImpl });
    expect(result.status).toBe(502);
    expect(result.alive).toBe(false);
  });

  it('marks a network failure as not alive', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } });
    });
    const result = await checkSep10Liveness(MONEYGRAM_AUTH, { fetchImpl });
    expect(result.alive).toBe(false);
    expect(result.error).toBe('TypeError:ENOTFOUND');
  });

  it('appends &account= when the URL already has a query', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 400 }));
    await checkSep10Liveness('https://a.example/auth?v=1', { fetchImpl });
    expect(fetchImpl.mock.calls[0][0]).toBe(`https://a.example/auth?v=1&account=${PROBE_ACCOUNT}`);
  });
});

const DIRECTORY_URL = 'https://api.stellar.expert/explorer/public/directory?limit=200';
const ASSET_URL = 'https://api.stellar.expert/explorer/public/asset';
const SDF_URL = 'https://anchors.stellar.org/';

function jsonResponse(body) {
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
}

function htmlResponse(html) {
  return { ok: true, status: 200, json: async () => ({}), text: async () => html };
}

/**
 * Stub global fetch with one canned response per source. `overrides` may
 * replace a response with a function (called with the URL — may throw) or an
 * error to reject with.
 */
function stubSources(overrides = {}) {
  const respond = (url, fallback) => {
    const value = overrides[url] ?? fallback;
    if (value instanceof Error) throw value;
    if (typeof value === 'function') return value(url);
    return value;
  };

  return vi.fn(async (input) => {
    const url = String(input);
    if (url.startsWith(DIRECTORY_URL)) {
      return respond('directory', jsonResponse({ _embedded: { records: [] } }));
    }
    if (url.startsWith(ASSET_URL)) {
      return respond('assets', jsonResponse({ _embedded: { records: [] } }));
    }
    if (url.startsWith(SDF_URL)) {
      return respond('sdf', htmlResponse('<html></html>'));
    }
    if (url.startsWith('https://horizon.stellar.org/assets')) {
      return respond('horizon', jsonResponse({ _embedded: { records: [] } }));
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
}

const DIRECTORY_RECORDS = [
  { domain: 'shared.example', name: 'Shared', address: 'GASHARED' },
  { domain: 'onlydirectory.example', name: 'OnlyDir', address: 'GAONLYDIR' },
  { domain: 'localhost', name: 'Local', address: 'GALOCAL' },
  { domain: '1.2.3.4', name: 'IP', address: 'GAIP' },
  { domain: 'a b', name: 'Spaced', address: 'GASPACED' },
];

const ASSET_RECORDS = [
  { asset: 'SHARED-GDALPHA-1', code: 'SHARED', domain: 'shared.example' },
  { asset: 'ONLY-GDBETA-1', code: 'ONLY', domain: 'onlyassets.example' },
  { asset: 'NODOMAIN-GDGAMMA-1', code: 'NODOMAIN' },
];

const SDF_HTML = '<script>{"website":"https://sdfanchor.example/"}</script>';

describe('collectCandidates', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('merges overlapping domains across sources, recording every source', async () => {
    vi.stubGlobal(
      'fetch',
      stubSources({
        directory: jsonResponse({ _embedded: { records: DIRECTORY_RECORDS } }),
        assets: jsonResponse({ _embedded: { records: ASSET_RECORDS } }),
        sdf: htmlResponse(SDF_HTML),
      })
    );

    const { candidates, sources, failed } = await collectCandidates();

    expect(failed).toEqual([]);
    expect(sources).toEqual([...SURVEY_SOURCES]);

    const shared = candidates.find((c) => c.domain === 'shared.example');
    expect(shared.sources).toEqual(
      expect.arrayContaining(['stellar.expert-directory', 'stellar.expert-assets'])
    );
    expect(candidates.map((c) => c.domain)).toEqual(
      expect.arrayContaining(['onlydirectory.example', 'onlyassets.example', 'sdfanchor.example'])
    );
  });

  it('merges a Horizon asset into a domain another source already found', async () => {
    vi.stubGlobal(
      'fetch',
      stubSources({
        directory: jsonResponse({ _embedded: { records: DIRECTORY_RECORDS } }),
        horizon: jsonResponse({
          _embedded: {
            records: [
              {
                asset_code: '0',
                accounts: { authorized: 500 },
                _links: { toml: { href: 'https://shared.example/.well-known/stellar.toml' } },
              },
            ],
          },
        }),
      })
    );

    const { candidates } = await collectCandidates();

    expect(candidates.find((c) => c.domain === 'shared.example').sources).toEqual(
      expect.arrayContaining(['stellar.expert-directory', 'horizon-assets'])
    );
  });

  it('always includes the registry home and service domains', async () => {
    vi.stubGlobal('fetch', stubSources());

    const { candidates } = await collectCandidates();

    const registry = candidates.filter((c) => c.sources.includes('registry'));
    const domains = registry.map((c) => c.domain);
    // cowrie registers both a home domain and a distinct service subdomain.
    expect(domains).toEqual(expect.arrayContaining(['cowrie.exchange', 'api.cowrie.exchange']));
    expect(registry.every((c) => c.sources.length >= 1)).toBe(true);
  });

  it('drops invalid hostnames (localhost, bare IPs, malformed)', async () => {
    vi.stubGlobal(
      'fetch',
      stubSources({
        directory: jsonResponse({ _embedded: { records: DIRECTORY_RECORDS } }),
        assets: jsonResponse({ _embedded: { records: ASSET_RECORDS } }),
        sdf: htmlResponse(SDF_HTML),
      })
    );

    const { candidates } = await collectCandidates();
    const domains = candidates.map((c) => c.domain);

    expect(domains).not.toContain('localhost');
    expect(domains).not.toContain('1.2.3.4');
    expect(domains).not.toContain('a b');
    expect(domains).toContain('shared.example');
  });

  it('skips a source that throws and runs the rest, warning about it', async () => {
    vi.stubGlobal(
      'fetch',
      stubSources({
        directory: jsonResponse({ _embedded: { records: DIRECTORY_RECORDS } }),
        assets: jsonResponse({ _embedded: { records: ASSET_RECORDS } }),
        sdf: new Error('sdf is down'),
      })
    );

    const { candidates, sources, failed } = await collectCandidates();

    expect(failed).toEqual(['sdf-anchor-directory']);
    expect(sources).toEqual([
      'registry',
      'listed',
      'stellar.expert-directory',
      'stellar.expert-assets',
      'horizon-assets',
    ]);
    expect(candidates.map((c) => c.domain)).toEqual(
      expect.arrayContaining(['onlydirectory.example', 'onlyassets.example', 'cowrie.exchange'])
    );
    expect(candidates.some((c) => c.sources.includes('sdf-anchor-directory'))).toBe(false);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('source sdf-anchor-directory failed')
    );
  });

  it('throws when every remote source fails so the survey can exit 1', async () => {
    vi.stubGlobal(
      'fetch',
      stubSources({
        directory: new Error('directory down'),
        assets: new Error('assets down'),
        sdf: new Error('sdf down'),
      })
    );

    // fetchTopAssetDomains swallows its own per-sort failures (#1732), so it
    // never throws; the throwing remote sources are the directory and SDF.
    await expect(
      collectCandidates({
        sources: ['registry', 'stellar.expert-directory', 'sdf-anchor-directory'],
      })
    ).rejects.toThrow(/all remote candidate sources failed/);
    const warned = console.warn.mock.calls.flat().map(String).join('\n');
    expect(warned).toContain('source stellar.expert-directory failed');
    expect(warned).toContain('source sdf-anchor-directory failed');
  });

  describe('the listed source (#1586)', () => {
    it('is a default source, consulted right after the registry', () => {
      expect(SURVEY_SOURCES.slice(0, 2)).toEqual(['registry', 'listed']);
    });

    it('returns the listed domains with listed:<id> sources', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      vi.mocked(readListedDomains).mockReturnValueOnce([
        { domain: 'issuer-a.example', sources: ['listed:issuer-a'] },
        { domain: 'rails.example', sources: ['listed:rails-op', 'listed:rails-op-two'] },
      ]);

      const { candidates, sources, failed } = await collectCandidates({ sources: ['listed'] });

      expect(fetchMock).not.toHaveBeenCalled();
      expect(sources).toEqual(['listed']);
      expect(failed).toEqual([]);
      expect(candidates).toEqual([
        { domain: 'issuer-a.example', sources: ['listed', 'listed:issuer-a'] },
        { domain: 'rails.example', sources: ['listed', 'listed:rails-op', 'listed:rails-op-two'] },
      ]);
    });

    it('merges a listed domain that is also in the registry', async () => {
      vi.stubGlobal('fetch', vi.fn());
      vi.mocked(readListedDomains).mockReturnValueOnce([
        { domain: 'cowrie.exchange', sources: ['listed:cowrie-issuer'] },
      ]);

      const { candidates } = await collectCandidates({ sources: ['registry', 'listed'] });

      const cowrie = candidates.find((c) => c.domain === 'cowrie.exchange');
      expect(cowrie.sources).toEqual(
        expect.arrayContaining(['registry', 'listed', 'listed:cowrie-issuer'])
      );
    });

    it('drops an invalid listed hostname', async () => {
      vi.stubGlobal('fetch', vi.fn());
      vi.mocked(readListedDomains).mockReturnValueOnce([
        { domain: 'localhost', sources: ['listed:bad'] },
        { domain: 'ok.example', sources: ['listed:ok'] },
      ]);

      const { candidates } = await collectCandidates({ sources: ['listed'] });

      expect(candidates.map((c) => c.domain)).toEqual(['ok.example']);
    });

    it('warns and skips the source when the listed files cannot be read', async () => {
      vi.stubGlobal('fetch', vi.fn());
      vi.mocked(readListedDomains).mockImplementationOnce(() => {
        throw new Error('Failed to parse broken.json: Unexpected token');
      });

      const { candidates, sources, failed } = await collectCandidates({
        sources: ['registry', 'listed'],
      });

      expect(failed).toEqual(['listed']);
      expect(sources).toEqual(['registry']);
      expect(candidates.length).toBeGreaterThan(0);
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('source listed failed'));
    });

    it('does not count as a remote source: its failure alone does not abort the survey', async () => {
      vi.stubGlobal('fetch', vi.fn());
      vi.mocked(readListedDomains).mockImplementationOnce(() => {
        throw new Error('boom');
      });

      await expect(collectCandidates({ sources: ['listed'] })).resolves.toMatchObject({
        candidates: [],
        failed: ['listed'],
      });
    });
  });

  it('limits the run to the requested sources', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const { candidates, sources } = await collectCandidates({ sources: ['registry'] });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(sources).toEqual(['registry']);
    expect(candidates.length).toBeGreaterThan(0);
    expect(candidates.every((c) => c.sources.includes('registry'))).toBe(true);
  });

  it('accepts a comma-separated --sources value and ignores unknown names', async () => {
    vi.stubGlobal('fetch', stubSources());

    const { sources } = await collectCandidates({
      sources: 'registry, sdf-anchor-directory, bogus',
    });

    expect(sources).toEqual(['registry', 'sdf-anchor-directory']);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('unknown source(s) ignored: bogus')
    );
  });
});

const GENERATED_AT = '2026-09-27T00:00:00.000Z';

const REGISTRY = [
  { id: 'cowrie', homeDomain: 'cowrie.exchange', serviceDomain: 'api.cowrie.exchange' },
];

const RESULTS = [
  {
    domain: 'api.cowrie.exchange',
    reachable: true,
    sep6: true,
    sep24: false,
    sep31: false,
    sep38: false,
    sep10: true,
    rails: { sep6: { ok: true, withdraw: ['USDC'] } },
    withdrawAssets: ['USDC'],
    depositAssets: [],
    receiveAssets: [],
    sources: ['https://api.stellar.expert/explorer/public/directory?tag[]=anchor&limit=200'],
    checkedAt: GENERATED_AT,
  },
  {
    domain: 'healthonly.example',
    reachable: true,
    sep6: false,
    sep24: false,
    sep31: true,
    sep38: false,
    sep10: false,
    withdrawAssets: [],
    depositAssets: [],
    receiveAssets: ['USDC'],
    sources: ['https://api.stellar.expert/explorer/public/directory?tag[]=anchor&limit=200'],
    checkedAt: GENERATED_AT,
  },
  {
    domain: 'listed.example',
    reachable: true,
    sep6: false,
    sep24: false,
    sep31: false,
    sep38: false,
    sep10: false,
    withdrawAssets: [],
    depositAssets: [],
    receiveAssets: [],
    sources: ['https://api.stellar.expert/explorer/public/directory?tag[]=anchor&limit=200'],
    checkedAt: GENERATED_AT,
  },
  {
    domain: 'fake.example',
    reachable: true,
    sep6: true,
    excluded: 'impersonation',
  },
  {
    domain: 'dead.example',
    reachable: false,
    reason: 'HTTP 404',
    checkedAt: GENERATED_AT,
  },
];

describe('anchor-survey: buildCensus', () => {
  it('produces one row per non-excluded result, only counting excluded ones', () => {
    const census = buildCensus(RESULTS, REGISTRY, GENERATED_AT);

    expect(census.generatedAt).toBe(GENERATED_AT);
    expect(census.rows).toHaveLength(4);
    expect(census.counts).toEqual({ routable: 1, healthOnly: 1, listed: 2, excluded: 1 });
  });

  it('carries capabilities and fiat into a row, with defaults when absent', () => {
    const base = { reachable: true, sep6: false, sep24: false, sep31: false, rails: {} };
    const { rows } = buildCensus(
      [
        {
          ...base,
          domain: 'a.example',
          capabilities: { sep45: true },
          fiat: 'fiat',
          fiatAssets: ['EUR'],
        },
        { ...base, domain: 'b.example' },
      ],
      [],
      GENERATED_AT
    );
    expect(rows[0]).toMatchObject({
      capabilities: { sep45: true },
      fiat: 'fiat',
      fiatAssets: ['EUR'],
    });
    expect(rows[1]).toMatchObject({ capabilities: null, fiat: 'unknown', fiatAssets: [] });
  });

  it('sorts rows by tier then domain', () => {
    const census = buildCensus(RESULTS, REGISTRY, GENERATED_AT);
    expect(census.rows.map((r) => r.tier)).toEqual(['routable', 'health-only', 'listed', 'listed']);
    expect(census.rows.map((r) => r.domain)).toEqual([
      'api.cowrie.exchange',
      'healthonly.example',
      'dead.example',
      'listed.example',
    ]);
  });

  it('matches registeredAnchorId on home or service domain', () => {
    const census = buildCensus(RESULTS, REGISTRY, GENERATED_AT);
    const cowrie = census.rows.find((r) => r.domain === 'api.cowrie.exchange');
    const healthOnly = census.rows.find((r) => r.domain === 'healthonly.example');

    expect(cowrie.registeredAnchorId).toBe('cowrie');
    expect(healthOnly.registeredAnchorId).toBeNull();
  });

  it('carries the seps and asset fields through for each row', () => {
    const census = buildCensus(RESULTS, REGISTRY, GENERATED_AT);
    const cowrie = census.rows.find((r) => r.domain === 'api.cowrie.exchange');

    expect(cowrie.seps).toEqual({
      sep6: true,
      sep24: false,
      sep31: false,
      sep38: false,
      sep10: true,
    });
    expect(cowrie.withdrawAssets).toEqual(['USDC']);
  });

  it('defaults missing asset/source fields to empty arrays', () => {
    const census = buildCensus(
      [{ domain: 'bare.example', reachable: true, sep6: false }],
      [],
      GENERATED_AT
    );
    const [row] = census.rows;
    expect(row.withdrawAssets).toEqual([]);
    expect(row.depositAssets).toEqual([]);
    expect(row.receiveAssets).toEqual([]);
    expect(row.sources).toEqual([]);
  });

  it('sets listedAnchorId and listedKind on matching rows from listedAnchors', () => {
    const listedAnchors = [
      {
        id: 'ultra-capital',
        kind: 'crypto-rails',
        domains: ['ultracapital.xyz'],
      },
    ];
    const results = [
      { domain: 'ultracapital.xyz', reachable: true, sep6: true },
      { domain: 'other.example', reachable: true, sep6: false },
    ];
    const census = buildCensus(results, [], GENERATED_AT, listedAnchors);
    const ultra = census.rows.find((r) => r.domain === 'ultracapital.xyz');
    const other = census.rows.find((r) => r.domain === 'other.example');

    expect(ultra.listedAnchorId).toBe('ultra-capital');
    expect(ultra.listedKind).toBe('crypto-rails');
    expect(other.listedAnchorId).toBeNull();
    expect(other.listedKind).toBeNull();
  });
});

describe('anchor-survey: look-alike exclusion', () => {
  it('excludes look-alike domains before fetching, with a reason, and drops them from census rows', async () => {
    const fetchStub = vi.fn(() => {
      throw new Error('fetch must not be called for look-alike domains');
    });
    vi.stubGlobal('fetch', fetchStub);

    const res = await classify('etfs.grayscale.co.com');

    expect(fetchStub).not.toHaveBeenCalled();
    expect(res.reachable).toBe(false);
    expect(res.excluded).toBe('lookalike');
    expect(res.excludedReason).toContain('grayscale');
    expect(res.excludedReason).toContain('co.com');
    expect(tierOf(res)).toBe('excluded');

    const census = buildCensus([res], [], null);
    expect(census.rows).toHaveLength(0);
    expect(census.counts.excluded).toBe(1);
  });

  it('never flags any registered anchor or listed operator domain as a look-alike', () => {
    const source = readFileSync(join(process.cwd(), 'constants/anchors.ts'), 'utf8');
    const registryAnchors = parseAnchors(source);
    expect(registryAnchors.length).toBeGreaterThan(0);

    for (const anchor of registryAnchors) {
      if (anchor.homeDomain) {
        expect(lookalikeOf(anchor.homeDomain), anchor.homeDomain).toBeNull();
      }
      if (anchor.serviceDomain) {
        expect(lookalikeOf(anchor.serviceDomain), anchor.serviceDomain).toBeNull();
      }
    }

    const listedDomains = readListedDomains();
    expect(listedDomains.length).toBeGreaterThan(0);
    for (const domain of listedDomains) {
      expect(lookalikeOf(domain), domain).toBeNull();
    }
  });
});

describe('dropPlainIssuers', () => {
  const issuer = { reachable: true, rails: {} };
  const anchor = { reachable: true, sep24: true, rails: {} };

  it.each([
    'horizon-assets',
    'stellar.expert-directory',
    'stellar.expert-assets',
    'top-assets:trustlines',
  ])('drops a plain issuer or dead site that only %s knows', (source) => {
    const rows = [
      { ...issuer, domain: 'token.example', sources: [source] },
      { domain: 'dead.example', reachable: false, sources: [source] },
    ];

    expect(dropPlainIssuers(rows)).toEqual([]);
  });

  it('keeps an anchor, a look-alike, and any domain a curated source knows', () => {
    const rows = [
      { ...anchor, domain: 'anchor.example', sources: ['horizon-assets'] },
      { domain: 'fake.example', excluded: 'lookalike', sources: ['stellar.expert-directory'] },
      { ...issuer, domain: 'both.example', sources: ['registry', 'horizon-assets'] },
      { ...issuer, domain: 'sdf.example', sources: ['sdf-anchor-directory'] },
      { ...issuer, domain: 'census.example', sources: ['census'] },
    ];

    expect(dropPlainIssuers(rows)).toEqual(rows);
  });

  it('keeps a dead site that is already on the roster', () => {
    const rows = [
      { domain: 'quiet.example', reachable: false, sources: ['stellar.expert-directory'] },
      { domain: 'dead.example', reachable: false, sources: ['stellar.expert-directory'] },
    ];

    expect(dropPlainIssuers(rows, ['quiet.example']).map((r) => r.domain)).toEqual([
      'quiet.example',
    ]);
  });
});
