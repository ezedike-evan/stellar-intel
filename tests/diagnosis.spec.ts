import { describe, expect, it } from 'vitest';
import { ANCHORS } from '@/constants/anchors';
import {
  diagnoseAnchor,
  faultCode,
  loadAnchorDiagnosis,
  observeRows,
  type DiagnosisInput,
} from '@/lib/reputation/diagnosis';
import type { AnchorHealth } from '@/lib/stellar/anchors';
import type { ProbeLedgerRow } from '@/types/reputation';

const NOW = Date.parse('2026-12-24T18:00:00.000Z');
const HOUR = 3_600_000;
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * HOUR).toISOString();

/** Rows six hours apart, oldest first; a string is a failure with that error. */
function rows(
  kind: ProbeLedgerRow['kind'],
  results: (string | null)[],
  corridor: string | null = null
): ProbeLedgerRow[] {
  return results.map((error, i) => ({
    domain: 'anchor.example',
    kind,
    corridor,
    reachable: error === null,
    latencyMs: 10,
    failureType: error === null ? null : 'unknown',
    error,
    probedAt: at((results.length - 1 - i) * 6 + 1),
  }));
}

function health(over: Partial<AnchorHealth> = {}): AnchorHealth {
  return {
    consecutiveFailures: 0,
    degraded: false,
    lastCheckedAt: at(6),
    lastStatus: 'ok',
    lastError: null,
    ...over,
  };
}

const failed = (lastError: string, consecutiveFailures: number) => ({
  consecutiveFailures,
  lastCheckedAt: at(6),
  lastStatus: 'fail',
  lastError,
});

function diagnose(over: Partial<DiagnosisInput>) {
  return diagnoseAnchor({
    anchorId: 'example',
    servesCashout: true,
    health: health(),
    uptime: rows('uptime', [null]),
    withdraw: [],
    price: [],
    now: NOW,
    ...over,
  });
}

// Recorded from live anchors on 2026-12-24.
const MONEYGRAM_NIGHTLY = 'stellar.toml is a web page (HTML)';
const MONEYGRAM_PRODUCTION =
  'Failed to resolve stellar.toml for "stellar.moneygram.com": stellar.toml is invalid - Parsing error on line 1, column 1: Invalid TOML document\n\n1:  <!DOCTYPE html>\n    ^';
const ZEAM_QUOTE =
  "The anchor's SEP-38 quote contradicts itself: total_price x buy_amount is 3.06, not 100";

describe('faultCode', () => {
  it.each([
    ['site', MONEYGRAM_NIGHTLY, 'TOML_IS_WEB_PAGE'],
    ['site', MONEYGRAM_PRODUCTION, 'TOML_IS_WEB_PAGE'],
    ['site', 'stellar.toml is invalid - Parsing error on line 9', 'TOML_INVALID'],
    ['site', 'missing TRANSFER_SERVER_SEP0024 (SEP-24)', 'CASHOUT_SERVER_MISSING'],
    ['site', 'TypeError:CERT_HAS_EXPIRED', 'CERTIFICATE_INVALID'],
    ['site', 'TypeError:ECONNRESET', 'NO_CONNECTION'],
    ['site', 'TypeError:ENOTFOUND', 'DOMAIN_NOT_FOUND'],
    ['site', 'AbortError', 'TIMEOUT'],
    ['cashout', 'Failed to fetch /info from https://a.example/sep24: HTTP 403', 'ACCESS_REFUSED'],
    ['cashout', 'HTTP 502', 'HTTP_ERROR'],
    ['cashout', `Unexpected token '<', "<!DOCTYPE "... is not valid JSON`, 'CASHOUT_NOT_JSON'],
    ['cashout', 'USDC withdraw is disabled on sep24 /info', 'CASHOUT_DISABLED'],
    [
      'cashout',
      'TRANSFER_SERVER not accepted: the address is not on a registered domain',
      'CASHOUT_SERVER_NOT_ACCEPTED',
    ],
    ['price', ZEAM_QUOTE, 'QUOTE_CONTRADICTS_ITSELF'],
    ['price', "The anchor's SEP-38 quote is for 100 when 101 was requested", 'QUOTE_WRONG_AMOUNT'],
    ['price', 'quote is -900 bps from market: 5 BRL per USDC', 'QUOTE_OFF_MARKET'],
    ['price', 'Unsupported asset pair or parameters', 'QUOTE_NOT_OFFERED'],
    ['site', 'fetch failed (CERT_HAS_EXPIRED)', 'CERTIFICATE_INVALID'],
    ['site', 'Request failed with status code 403', 'ACCESS_REFUSED'],
    ['site', 'Request failed with status code 502', 'HTTP_ERROR'],
    ['site', 'certificate has expired', 'CERTIFICATE_INVALID'],
    ['site', 'timeout of 30000ms exceeded', 'TIMEOUT'],
    ['site', 'something new', 'UNCLASSIFIED'],
  ] as const)('%s: %s', (area, detail, code) => {
    expect(faultCode(area, detail)).toBe(code);
  });

  it('is not misled by words inside an address', () => {
    expect(faultCode('site', 'could not read https://cert-timeout.example/x')).toBe('UNCLASSIFIED');
  });
});

describe('diagnoseAnchor', () => {
  it('blames the anchor when both places see the fault, and says how to fix it', () => {
    const { status, findings } = diagnose({
      health: health(failed(MONEYGRAM_NIGHTLY, 21)),
      uptime: rows('uptime', [null, MONEYGRAM_PRODUCTION, MONEYGRAM_PRODUCTION]),
    });
    expect(status).toBe('problem');
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      code: 'TOML_IS_WEB_PAGE',
      side: 'anchor',
      confidence: 'confirmed',
      since: at(7),
    });
    expect(findings[0]!.fix).toContain('/.well-known/stellar.toml');
  });

  it('takes the more specific of the two descriptions', () => {
    const { findings } = diagnose({
      health: health(failed('missing TRANSFER_SERVER_SEP0024 (SEP-24)', 21)),
      uptime: rows('uptime', [MONEYGRAM_PRODUCTION]),
    });
    expect(findings[0]?.code).toBe('TOML_IS_WEB_PAGE');
  });

  it('says it is probably us when only our server is refused, however often', () => {
    const refused = 'Failed to fetch /info: HTTP 403';
    const { findings } = diagnose({
      health: health({ cashout: { ...failed('', 0), lastStatus: 'ok', lastError: null } }),
      withdraw: rows('withdraw', [refused, refused, refused, refused], 'withdraw:NGNC'),
    });
    expect(findings[0]).toMatchObject({ code: 'ACCESS_REFUSED', side: 'ours', fix: null });
  });

  it('does not take a side on a connection fault seen from one place only', () => {
    const { findings } = diagnose({
      health: null,
      uptime: rows('uptime', ['fetch failed', 'fetch failed', 'fetch failed']),
    });
    expect(findings[0]).toMatchObject({ side: 'unclear', confidence: 'repeated' });
  });

  it('does not blame anyone for a fault seen once', () => {
    const { findings } = diagnose({ price: rows('price', [ZEAM_QUOTE], 'usdc-brl') });
    expect(findings[0]).toMatchObject({ side: 'unclear', confidence: 'early' });
  });

  it('names the corridor of a price fault the anchor keeps publishing', () => {
    const { findings } = diagnose({
      price: [
        ...rows('price', [ZEAM_QUOTE, ZEAM_QUOTE, ZEAM_QUOTE], 'usdc-brl'),
        ...rows('price', [null, null, null], 'usdc-zar'),
      ],
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      area: 'price',
      corridor: 'usdc-brl',
      side: 'anchor',
      confidence: 'repeated',
    });
  });

  it('owns up when we are the ones refusing the address', () => {
    const { findings } = diagnose({
      health: health({ cashout: failed('HTTP 403', 9) }),
      withdraw: rows('withdraw', [
        'TRANSFER_SERVER not accepted: the address is not on a registered domain',
      ]),
    });
    expect(findings[0]).toMatchObject({
      code: 'CASHOUT_SERVER_NOT_ACCEPTED',
      side: 'ours',
      fix: null,
    });
  });

  it('reports the cause once, not every check that follows from it', () => {
    const { findings } = diagnose({
      health: health(failed('TypeError:CERT_HAS_EXPIRED', 9)),
      withdraw: rows('withdraw', ['fetch failed']),
      price: rows('price', ['fetch failed'], 'usdc-brl'),
    });
    expect(findings.map((f) => f.code)).toEqual(['CERTIFICATE_INVALID']);
  });

  it('never counts our missing reference rate against the anchor', () => {
    const { status } = diagnose({
      price: rows('price', ['reference mid unavailable: FX sources disagree'], 'usdc-brl'),
    });
    expect(status).toBe('ok');
  });

  it('ignores the cash-out of an anchor with no live corridor', () => {
    const { status } = diagnose({
      servesCashout: false,
      health: health({ cashout: failed('CLPX withdraw is disabled on sep24 /info', 9) }),
    });
    expect(status).toBe('ok');
  });

  it('says it does not know when every check is older than 48 hours', () => {
    const result = diagnose({
      health: health({ ...failed('HTTP 500', 9), lastCheckedAt: at(49) }),
      uptime: [],
    });
    expect(result).toMatchObject({
      status: 'unknown',
      findings: [],
      covered: [],
      checkedAt: null,
    });
  });
});

describe('covered', () => {
  it('lists only what the recent checks looked at', () => {
    expect(diagnose({})).toMatchObject({ status: 'ok', covered: ['site'] });
    expect(
      diagnose({
        withdraw: rows('withdraw', [null]),
        price: rows('price', [null], 'usdc-brl'),
      }).covered
    ).toEqual(['site', 'cashout', 'price']);
  });
});

describe('observeRows', () => {
  it('counts only the current run of failures', () => {
    expect(observeRows(rows('uptime', ['a', null, 'b', 'c']))).toMatchObject({
      ok: false,
      detail: 'c',
      failures: 2,
      since: at(7),
    });
    expect(observeRows(rows('uptime', ['a', null]))).toMatchObject({ ok: true, failures: 0 });
    expect(observeRows([])).toBeNull();
  });
});

describe('loadAnchorDiagnosis', () => {
  it('falls back to the nightly ledger when the store cannot be read', async () => {
    const result = await loadAnchorDiagnosis(ANCHORS[0]!, {
      now: () => NOW,
      getLedgerEntry: () => health(failed(MONEYGRAM_NIGHTLY, 21)),
      store: {
        queryProbeSamples: async () => {
          throw new Error('down');
        },
      },
    });
    expect(result.findings[0]).toMatchObject({ code: 'TOML_IS_WEB_PAGE', confidence: 'repeated' });
  });
});
