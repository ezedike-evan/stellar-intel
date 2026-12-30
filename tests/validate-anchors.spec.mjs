import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  isWebPage,
  nextCashout,
  nextHealth,
  applyProbes,
  formatLedgerDigest,
  parseAnchors,
  parseCurrencies,
  parseCurrencyDetails,
  parseTransferServers,
  probeDomain,
  resolveExpectedIssuer,
  switchedOffHealth,
  validateIssuer,
  withdrawAssetStatus,
} from '../scripts/validate-anchors.mjs';
import { anchorDomainEntries } from '../scripts/anchor-domains.mjs';

const OK = { ok: true, error: null };
const FAIL = { ok: false, error: 'HTTP 521' };
const NOW = '2026-06-26T04:17:00.000Z';

describe('validate-anchors: failure streak tracking', () => {
  it('increments the streak on failure and resets it on success', () => {
    const after1 = nextHealth(undefined, FAIL, 3, NOW);
    expect(after1.consecutiveFailures).toBe(1);
    expect(after1.degraded).toBe(false);
    expect(after1.lastStatus).toBe('fail');
    expect(after1.lastError).toBe('HTTP 521');

    const after2 = nextHealth(after1, FAIL, 3, NOW);
    expect(after2.consecutiveFailures).toBe(2);
    expect(after2.degraded).toBe(false);

    const recovered = nextHealth(after2, OK, 3, NOW);
    expect(recovered.consecutiveFailures).toBe(0);
    expect(recovered.degraded).toBe(false);
    expect(recovered.lastStatus).toBe('ok');
    expect(recovered.lastError).toBe(null);
  });

  it('flags an anchor degraded after N consecutive failures and clears on recovery', () => {
    let health = nextHealth(undefined, FAIL, 3, NOW);
    health = nextHealth(health, FAIL, 3, NOW);
    expect(health.degraded).toBe(false); // 2 nights — still below threshold

    health = nextHealth(health, FAIL, 3, NOW); // 3rd night hits the threshold
    expect(health.consecutiveFailures).toBe(3);
    expect(health.degraded).toBe(true);

    health = nextHealth(health, OK, 3, NOW); // a single good night clears the flag
    expect(health.degraded).toBe(false);
    expect(health.consecutiveFailures).toBe(0);
  });

  it('respects a custom threshold', () => {
    const oneNight = nextHealth(undefined, FAIL, 1, NOW);
    expect(oneNight.degraded).toBe(true);
  });

  it('rebuilds the ledger from a run, pruning anchors no longer probed', () => {
    const prev = {
      thresholdNights: 3,
      updatedAt: null,
      anchors: {
        moneygram: {
          consecutiveFailures: 2,
          degraded: false,
          lastCheckedAt: null,
          lastStatus: 'fail',
          lastError: 'HTTP 521',
        },
        retired: {
          consecutiveFailures: 0,
          degraded: false,
          lastCheckedAt: null,
          lastStatus: 'ok',
          lastError: null,
        },
      },
    };

    const ledger = applyProbes(prev, { moneygram: FAIL, cowrie: OK }, { threshold: 3, now: NOW });

    expect(ledger.thresholdNights).toBe(3);
    expect(ledger.updatedAt).toBe(NOW);
    expect(ledger.anchors.moneygram.degraded).toBe(true); // 2 + 1 == threshold
    expect(ledger.anchors.cowrie.consecutiveFailures).toBe(0);
    expect(ledger.anchors.retired).toBeUndefined(); // pruned: not probed this run
  });
});

describe('validate-anchors: parseAnchors', () => {
  it('parses id + probe domain (serviceDomain wins over homeDomain)', () => {
    const source = `
      export const ANCHORS: Anchor[] = [
        {
          id: 'moneygram',
          homeDomain: 'mgusd.moneygram.com',
          serviceDomain: 'stellar.moneygram.com',
        },
        {
          id: 'cowrie',
          homeDomain: 'cowrie.exchange',
        },
      ];
      export const CORRIDORS = [{ id: 'usdc-ngn', homeDomain: 'should-not-match' }];
    `;
    expect(parseAnchors(source)).toEqual([
      {
        id: 'moneygram',
        domain: 'stellar.moneygram.com',
        requiresSep24: false,
        homeDomain: 'mgusd.moneygram.com',
        serviceDomain: 'stellar.moneygram.com',
      },
      {
        id: 'cowrie',
        domain: 'cowrie.exchange',
        requiresSep24: false,
        homeDomain: 'cowrie.exchange',
      },
    ]);
  });

  it('uses the corrected live service hosts in the production registry', () => {
    const source = readFileSync(join(process.cwd(), 'constants/anchors.ts'), 'utf8');
    const domains = Object.fromEntries(
      parseAnchors(source)
        .filter(({ id }) => ['cowrie', 'zeam'].includes(id))
        .map(({ id, domain }) => [id, domain])
    );

    expect(domains).toEqual({
      cowrie: 'api.cowrie.exchange',
      zeam: 'zeam.money',
    });
  });

  it('captures assetCode and a literal vs referenced assetIssuer', () => {
    const source = `
      export const ANCHORS: Anchor[] = [
        {
          id: 'cowrie',
          homeDomain: 'cowrie.exchange',
          assetCode: 'USDC',
          assetIssuer: USDC_ISSUER,
        },
        {
          id: 'ntokens',
          homeDomain: 'ntokens.com',
          assetCode: 'BRL',
          assetIssuer: 'GDVKY2GU2DRXWTBEYJJWSFXIGBZV6AZNBVVSUHEPZI54LIS6BA7DVVSP',
        },
      ];
    `;
    expect(parseAnchors(source)).toEqual([
      {
        id: 'cowrie',
        domain: 'cowrie.exchange',
        requiresSep24: false,
        homeDomain: 'cowrie.exchange',
        assetCode: 'USDC',
        assetIssuerRef: 'USDC_ISSUER',
      },
      {
        id: 'ntokens',
        domain: 'ntokens.com',
        requiresSep24: false,
        homeDomain: 'ntokens.com',
        assetCode: 'BRL',
        assetIssuer: 'GDVKY2GU2DRXWTBEYJJWSFXIGBZV6AZNBVVSUHEPZI54LIS6BA7DVVSP',
      },
    ]);
  });

  // #1121 — cowrie (seps: ['sep6', 'sep10']) was flagged DEGRADED for lacking
  // TRANSFER_SERVER_SEP0024, a rail it never registers. requiresSep24 must
  // only be true for an anchor whose own `seps` lists 'sep24'.
  it('sets requiresSep24 only for an anchor whose seps includes sep24', () => {
    const source = `
      export const ANCHORS: Anchor[] = [
        {
          id: 'cowrie',
          homeDomain: 'cowrie.exchange',
          seps: ['sep6', 'sep10'],
        },
        {
          id: 'ngnc',
          homeDomain: 'ngnc.online',
          seps: ['sep24'],
        },
      ];
    `;
    const anchors = parseAnchors(source);
    expect(anchors.find((a) => a.id === 'cowrie')?.requiresSep24).toBe(false);
    expect(anchors.find((a) => a.id === 'ngnc')?.requiresSep24).toBe(true);
  });
});

describe('validate-anchors: probeDomain SEP-24 requirement (#1121)', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  function mockToml(body, status = 200) {
    global.fetch = vi.fn().mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      text: () => Promise.resolve(body),
    });
  }

  it('passes an anchor with no SEP-24 line when it does not require SEP-24', async () => {
    mockToml('SIGNING_KEY = "G..."');
    const result = await probeDomain('cowrie.exchange', false);
    expect(result.ok).toBe(true);
    expect(result.error).toBeNull();
  });

  it('fails an anchor missing SEP-24 when it does require it', async () => {
    mockToml('SIGNING_KEY = "G..."');
    const result = await probeDomain('ngnc.online', true);
    expect(result.ok).toBe(false);
    expect(result.error).toBe('missing TRANSFER_SERVER_SEP0024 (SEP-24)');
  });

  it('passes when SEP-24 is present, regardless of the requirement', async () => {
    mockToml('TRANSFER_SERVER_SEP0024 = "https://example.com/sep24"');
    expect((await probeDomain('example.com', true)).ok).toBe(true);
    expect((await probeDomain('example.com', false)).ok).toBe(true);
  });
});

describe('validate-anchors: asset-issuer validation (#489)', () => {
  const CANONICAL = 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN';
  const LOOKALIKE = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

  it('parses [[CURRENCIES]] code and issuer, defaulting a missing issuer to null', () => {
    const toml = `
      ANCHOR_QUOTE_SERVER = "https://example.com/q"

      [[CURRENCIES]]
      code = "USDC"
      issuer = "${CANONICAL}"

      [[CURRENCIES]]
      code = "EURC"

      [DOCUMENTATION]
      ORG_NAME = "Example"
    `;
    expect(parseCurrencies(toml)).toEqual([
      { code: 'USDC', issuer: CANONICAL },
      { code: 'EURC', issuer: null },
    ]);
  });

  it('resolveExpectedIssuer prefers a literal, else resolves USDC_ISSUER from env', () => {
    expect(resolveExpectedIssuer({ assetIssuer: LOOKALIKE })).toBe(LOOKALIKE);
    expect(
      resolveExpectedIssuer(
        { assetIssuerRef: 'USDC_ISSUER' },
        { NEXT_PUBLIC_USDC_ISSUER: CANONICAL }
      )
    ).toBe(CANONICAL);
    expect(resolveExpectedIssuer({ assetIssuerRef: 'USDC_ISSUER' }, {})).toBeNull();
    expect(resolveExpectedIssuer({}, {})).toBeNull();
  });

  it('flags a look-alike issuer as a mismatch', () => {
    const result = validateIssuer({ assetCode: 'USDC', expectedIssuer: CANONICAL }, [
      { code: 'USDC', issuer: LOOKALIKE },
    ]);
    expect(result).toEqual({ status: 'mismatch', advertisedIssuer: LOOKALIKE });
  });

  it('passes the canonical issuer and reports missing / unverifiable cases', () => {
    expect(
      validateIssuer({ assetCode: 'USDC', expectedIssuer: CANONICAL }, [
        { code: 'USDC', issuer: CANONICAL },
      ])
    ).toEqual({ status: 'match', advertisedIssuer: CANONICAL });

    expect(
      validateIssuer({ assetCode: 'USDC', expectedIssuer: CANONICAL }, [
        { code: 'USDC', issuer: null },
      ])
    ).toEqual({ status: 'missing', advertisedIssuer: null });

    expect(
      validateIssuer({ assetCode: 'USDC', expectedIssuer: null }, [
        { code: 'USDC', issuer: CANONICAL },
      ])
    ).toEqual({ status: 'unverifiable', advertisedIssuer: CANONICAL });
  });
});

describe('validate-anchors: parseTransferServers (#1279)', () => {
  it('parses both SEP-6 and SEP-24 transfer servers from TOML', () => {
    const toml = `
      TRANSFER_SERVER = "https://example.com/sep6"
      TRANSFER_SERVER_SEP0024 = "https://example.com/sep24"
    `;
    expect(parseTransferServers(toml)).toEqual({
      sep6: 'https://example.com/sep6',
      sep24: 'https://example.com/sep24',
    });
  });

  it('parses only one transfer server when the other is omitted', () => {
    const tomlSep6 = 'TRANSFER_SERVER = "https://example.com/sep6"';
    expect(parseTransferServers(tomlSep6)).toEqual({
      sep6: 'https://example.com/sep6',
      sep24: null,
    });

    const tomlSep24 = 'TRANSFER_SERVER_SEP0024 = "https://example.com/sep24"';
    expect(parseTransferServers(tomlSep24)).toEqual({
      sep6: null,
      sep24: 'https://example.com/sep24',
    });
  });

  it('rejects non-https transfer server URLs', () => {
    const toml = `
      TRANSFER_SERVER = "http://insecure.com/sep6"
      TRANSFER_SERVER_SEP0024 = "ftp://insecure.com/sep24"
    `;
    expect(parseTransferServers(toml)).toEqual({
      sep6: null,
      sep24: null,
    });
  });

  it('handles empty or malformed toml gracefully', () => {
    expect(parseTransferServers('')).toEqual({ sep6: null, sep24: null });
    expect(parseTransferServers(null)).toEqual({ sep6: null, sep24: null });
  });
});

describe('validate-anchors: withdrawAssetStatus (#1279)', () => {
  it('identifies enabled withdraw asset', () => {
    const info = {
      withdraw: {
        USDC: { enabled: true },
        ARS: { enabled: false },
      },
    };
    expect(withdrawAssetStatus(info, 'USDC')).toBe('enabled');
  });

  it('identifies disabled withdraw asset', () => {
    const info = {
      withdraw: {
        USDC: { enabled: false },
        ARS: {},
      },
    };
    expect(withdrawAssetStatus(info, 'USDC')).toBe('disabled');
    expect(withdrawAssetStatus(info, 'ARS')).toBe('disabled');
  });

  it('identifies absent asset using census-shaped fixtures (e.g. Anclap)', () => {
    const anclapShape = {
      withdraw: {
        ARS: { enabled: true },
        PEN: { enabled: true },
      },
    };
    expect(withdrawAssetStatus(anclapShape, 'USDC')).toBe('absent');
  });

  it('treats native and XLM as equivalent', () => {
    const nativeEnabled = {
      withdraw: {
        native: { enabled: true },
      },
    };
    expect(withdrawAssetStatus(nativeEnabled, 'native')).toBe('enabled');
    expect(withdrawAssetStatus(nativeEnabled, 'XLM')).toBe('enabled');

    const xlmEnabled = {
      withdraw: {
        XLM: { enabled: true },
      },
    };
    expect(withdrawAssetStatus(xlmEnabled, 'native')).toBe('enabled');
    expect(withdrawAssetStatus(xlmEnabled, 'XLM')).toBe('enabled');

    const nativeDisabled = {
      withdraw: {
        native: { enabled: false },
      },
    };
    expect(withdrawAssetStatus(nativeDisabled, 'XLM')).toBe('disabled');

    const neitherPresent = {
      withdraw: {
        BTC: { enabled: true },
      },
    };
    expect(withdrawAssetStatus(neitherPresent, 'native')).toBe('absent');
    expect(withdrawAssetStatus(neitherPresent, 'XLM')).toBe('absent');
  });

  it('returns absent for invalid /info shapes', () => {
    expect(withdrawAssetStatus(null, 'USDC')).toBe('absent');
    expect(withdrawAssetStatus({}, 'USDC')).toBe('absent');
    expect(withdrawAssetStatus({ withdraw: null }, 'USDC')).toBe('absent');
  });
});

describe('validate-anchors: ledger digest for the nightly alert (#1015)', () => {
  const ledger = {
    thresholdNights: 3,
    updatedAt: NOW,
    anchors: {
      moneygram: {
        consecutiveFailures: 0,
        degraded: false,
        lastCheckedAt: NOW,
        lastStatus: 'ok',
        lastError: null,
      },
      mykobo: {
        consecutiveFailures: 1,
        degraded: false,
        lastCheckedAt: NOW,
        lastStatus: 'fail',
        lastError: 'TypeError:ENOTFOUND',
      },
      zeam: {
        consecutiveFailures: 3,
        degraded: true,
        lastCheckedAt: NOW,
        lastStatus: 'fail',
        lastError: 'HTTP 404',
      },
    },
  };

  it('states status, streak and degraded flag for every anchor', () => {
    const lines = formatLedgerDigest(ledger).split('\n');

    expect(lines[0]).toBe('moneygram | ok   | fails 0 | degraded no');
    expect(lines[1]).toBe('mykobo    | fail | fails 1 | degraded no — TypeError:ENOTFOUND');
    expect(lines[2]).toBe('zeam      | fail | fails 3 | degraded yes — HTTP 404');
  });

  it('counts the failing and degraded anchors against the threshold', () => {
    const digest = formatLedgerDigest(ledger);

    expect(digest).toContain('2 of 3 anchor(s) failing, 1 degraded (threshold 3 night(s)).');
    // The bug this replaces: a down anchor rendering as something a reader
    // scanning the alert could take for an all-clear.
    expect(digest).not.toMatch(/mykobo\s+\|\s+ok/);
  });

  it('says so plainly when nothing was probed', () => {
    expect(formatLedgerDigest({ thresholdNights: 3, anchors: {} })).toBe(
      'ledger is empty — no anchors were probed'
    );
    expect(formatLedgerDigest(undefined)).toBe('ledger is empty — no anchors were probed');
  });
});

describe('nightly alert wiring (#1015)', () => {
  const workflow = readFileSync(join(process.cwd(), '.github/workflows/nightly.yml'), 'utf8');

  it('carries the digest from the probing job into the alert body', () => {
    expect(workflow).toContain('node scripts/validate-anchors.mjs --github-output');
    expect(workflow).toContain('ledger: ${{ steps.probe.outputs.ledger }}');
    expect(workflow).toContain('LEDGER_DIGEST: ${{ needs.anchor-health-ledger.outputs.ledger }}');
    // A failure in the ledger job itself leaves the output empty, so the block
    // needs the same fallback shape the TOML block already has.
    expect(workflow).toContain(
      "process.env.LEDGER_DIGEST || '(anchor-health-ledger did not report)'"
    );
  });

  it('labels the home-domain probe for what it measures', () => {
    expect(workflow).toContain('home-domain TOML resolution');
    expect(workflow).not.toContain('Anchor summary');
  });
});

// The runtime selectors read the committed health ledger, so mock it to prove a
// degraded anchor is hidden from corridor selection while healthy peers remain.
vi.mock('@/constants/anchor-health.json', () => ({
  default: {
    thresholdNights: 3,
    updatedAt: '2026-06-26T04:17:00.000Z',
    anchors: {
      moneygram: {
        consecutiveFailures: 3,
        degraded: true,
        lastCheckedAt: '2026-06-26T04:17:00.000Z',
        lastStatus: 'fail',
        lastError: 'HTTP 521',
      },
      cowrie: {
        consecutiveFailures: 0,
        degraded: false,
        lastCheckedAt: '2026-06-26T04:17:00.000Z',
        lastStatus: 'ok',
        lastError: null,
      },
      anclap: {
        consecutiveFailures: 0,
        degraded: false,
        lastCheckedAt: '2026-06-26T04:17:00.000Z',
        lastStatus: 'ok',
        lastError: null,
      },
    },
  },
}));

describe('anchors selector: degraded anchors are hidden', () => {
  it('omits a degraded anchor from getAnchorsByCorridorId', async () => {
    const mod = await import('@/lib/stellar/anchors');

    expect(mod.isAnchorDegraded('moneygram')).toBe(true);
    expect(mod.getDegradedAnchorIds()).toEqual(['moneygram']);

    // ngnt-ngn is served by moneygram (degraded) + cowrie (healthy) → only cowrie shows.
    const ngn = mod.getAnchorsByCorridorId('ngnt-ngn').map((a) => a.id);
    expect(ngn).toContain('cowrie');
    expect(ngn).not.toContain('moneygram');

    // usdc-kes is served only by moneygram → degraded leaves it empty.
    expect(mod.getAnchorsByCorridorId('usdc-kes')).toEqual([]);
  });
});

// ─── Anchors switched off (perahub 2026-12-01, moneygram 2026-12-25) ─────────────────────
//
// An anchor switched off in constants/anchors.ts (`healthChecksOff: true`) is not probed:
// the probe cannot succeed and a red nightly nobody can act on trains people to ignore it.
// The skip must be visible (named in every report) and reversible (delete one line), and it
// must never touch the other anchors' checks.

describe('validate-anchors: anchors switched off', () => {
  const REGISTRY = readFileSync(join(process.cwd(), 'constants/anchors.ts'), 'utf8');
  const LEDGER_ENTRY = {
    consecutiveFailures: 27,
    degraded: true,
    lastCheckedAt: '2026-11-28T13:00:55.351Z',
    lastStatus: 'fail',
    lastError: 'HTTP 403',
  };

  it('reads healthChecksOff from the registry, for the switched-off anchors only', () => {
    const off = parseAnchors(REGISTRY)
      .filter((a) => a.healthChecksOff)
      .map((a) => a.id);
    expect(off).toEqual(['moneygram', 'perahub']);
  });

  it('keeps the last real observation and adds the marker', () => {
    expect(switchedOffHealth(LEDGER_ENTRY)).toEqual({ ...LEDGER_ENTRY, switchedOff: true });
  });

  it('is idempotent, so a nightly run changes nothing on a switched-off anchor', () => {
    const once = switchedOffHealth(LEDGER_ENTRY);
    expect(switchedOffHealth(once)).toEqual(once);
  });

  it('records an anchor that was never probed as unknown rather than inventing a verdict', () => {
    expect(switchedOffHealth(undefined)).toEqual({
      consecutiveFailures: 0,
      degraded: false,
      lastCheckedAt: null,
      lastStatus: 'unknown',
      lastError: null,
      switchedOff: true,
    });
  });

  it('applyProbes keeps the entry, in registry order, instead of pruning it', () => {
    const prev = { thresholdNights: 3, anchors: { perahub: LEDGER_ENTRY } };
    const ledger = applyProbes(
      prev,
      { moneygram: OK, perahub: { switchedOff: true }, zeam: FAIL },
      { threshold: 3, now: NOW }
    );
    expect(Object.keys(ledger.anchors)).toEqual(['moneygram', 'perahub', 'zeam']);
    expect(ledger.anchors.perahub).toEqual({ ...LEDGER_ENTRY, switchedOff: true });
    // The other anchors are folded exactly as before.
    expect(ledger.anchors.zeam.consecutiveFailures).toBe(1);
    expect(ledger.anchors.moneygram.lastStatus).toBe('ok');
  });

  it('a probe that really fails is still a failure: switching off one anchor weakens nothing else', () => {
    const prev = {
      thresholdNights: 3,
      anchors: { cowrie: { ...LEDGER_ENTRY, consecutiveFailures: 2, degraded: false } },
    };
    const ledger = applyProbes(prev, { cowrie: FAIL }, { threshold: 3, now: NOW });
    expect(ledger.anchors.cowrie.degraded).toBe(true);
    expect(ledger.anchors.cowrie.switchedOff).toBeUndefined();
  });

  it('the digest names the switched-off anchor and does not count it as failing or degraded', () => {
    const digest = formatLedgerDigest({
      thresholdNights: 3,
      anchors: {
        moneygram: {
          ...LEDGER_ENTRY,
          consecutiveFailures: 0,
          degraded: false,
          lastStatus: 'ok',
          lastError: null,
        },
        perahub: switchedOffHealth(LEDGER_ENTRY),
      },
    });
    const lines = digest.split('\n');
    expect(lines[1]).toBe(
      'perahub   | off  | switched off, not probed (last check: fail, HTTP 403)'
    );
    expect(lines.at(-1)).toBe(
      '0 of 2 anchor(s) failing, 0 degraded (threshold 3 night(s)); 1 switched off, not probed.'
    );
    expect(digest).not.toContain('DEGRADED');
  });

  it('the digest of a ledger with nothing switched off is unchanged', () => {
    const digest = formatLedgerDigest({
      thresholdNights: 3,
      anchors: { zeam: { ...LEDGER_ENTRY, consecutiveFailures: 3 } },
    });
    expect(digest.split('\n').at(-1)).toBe(
      '1 of 1 anchor(s) failing, 1 degraded (threshold 3 night(s)).'
    );
  });
});

describe('nightly anchor-domains probe: anchors switched off', () => {
  const REGISTRY = readFileSync(join(process.cwd(), 'constants/anchors.ts'), 'utf8');
  const workflow = readFileSync(join(process.cwd(), '.github/workflows/nightly.yml'), 'utf8');
  const entries = anchorDomainEntries(REGISTRY);

  it('lists every registered domain, marking the switched-off ones instead of dropping them', () => {
    const off = entries.filter((e) => e.state === 'off').map((e) => e.domain);
    expect(off).toEqual(['stellar.moneygram.com', 'stellar.perahub.com.ph']);
    expect(entries.map((e) => e.domain)).toEqual(
      expect.arrayContaining([
        'stellar.moneygram.com',
        'api.anclap.com',
        'stellar.perahub.com.ph',
        'pubnet-sep.latamex.com',
      ])
    );
  });

  it('keeps the SEP-24 expectation for every other anchor, latamex included', () => {
    const state = Object.fromEntries(entries.map((e) => [e.domain, e.state]));
    expect(state['pubnet-sep.latamex.com']).toBe('sep24');
    expect(state['zeam.money']).toBe('sep24');
    expect(state['api.anclap.com']).toBe('sep24');
    expect(state['cowrie.exchange']).toBe('nosep24');
  });

  it('only a block that says healthChecksOff: true is skipped', () => {
    const src = `export const ANCHORS = [
      { id: 'a', homeDomain: 'a.example', seps: ['sep24'], healthChecksOff: true },
      { id: 'b', homeDomain: 'b.example', seps: ['sep24'] },
      { id: 'c', homeDomain: 'c.example', seps: ['sep6'], retiredCorridors: ['x'] },
    ];`;
    expect(anchorDomainEntries(src)).toEqual([
      { domain: 'a.example', state: 'off' },
      { domain: 'b.example', state: 'sep24' },
      { domain: 'c.example', state: 'nosep24' },
    ]);
  });

  it('the workflow reads that list, reports a switched-off domain by name, and does not fail on it', () => {
    expect(workflow).toContain('node scripts/anchor-domains.mjs');
    expect(workflow).toContain('switched off, not probed');
    expect(workflow).toMatch(/\[ "\$WANT" = "off" \]/);
  });

  it('the live anchor test skips them by name and still checks every other anchor', () => {
    const live = readFileSync(join(process.cwd(), 'tests/live/anchor-toml.live.spec.ts'), 'utf8');
    expect(live).toContain('ANCHORS.filter((anchor) => !anchor.healthChecksOff)');
    expect(live).toContain('it.skip.each(SWITCHED_OFF)');
    expect(live).toContain('it.each(PROBED)');
  });
});

describe('parseCurrencyDetails (#2414)', () => {
  it('reads the backing fields, lower-casing the type and nulling what is omitted', () => {
    const toml = `
[[CURRENCIES]]
code = "EURC"
anchor_asset_type = "FIAT"
anchor_asset = "EUR"
status = "live"

[[CURRENCIES]]
code = "ABC"
`;
    expect(parseCurrencyDetails(toml)).toEqual([
      { code: 'EURC', issuer: null, status: 'live', anchorAssetType: 'fiat', anchorAsset: 'EUR' },
      { code: 'ABC', issuer: null, status: null, anchorAssetType: null, anchorAsset: null },
    ]);
  });
});

describe('isWebPage', () => {
  it('spots a page served in place of stellar.toml', () => {
    expect(isWebPage('<!DOCTYPE html>\n<html lang="en">')).toBe(true);
    expect(isWebPage('\n  <html>')).toBe(true);
    expect(isWebPage('# <html> in a comment\nVERSION="2.0.0"')).toBe(false);
  });
});

describe('nextCashout', () => {
  const now = '2026-12-24T11:00:00.000Z';

  it('is open when any rail is open, and clears the streak', () => {
    const prev = { consecutiveFailures: 4, lastCheckedAt: now, lastStatus: 'fail', lastError: 'x' };
    expect(nextCashout(prev, ['HTTP 403', null], now)).toEqual({
      consecutiveFailures: 0,
      lastCheckedAt: now,
      lastStatus: 'ok',
      lastError: null,
    });
  });

  it('counts nights and keeps the reason from the first rail when none is open', () => {
    const first = nextCashout(undefined, ['HTTP 403', 'HTTP 500'], now);
    expect(first).toMatchObject({ consecutiveFailures: 1, lastError: 'HTTP 403' });
    expect(nextCashout(first, ['HTTP 403'], now).consecutiveFailures).toBe(2);
  });
});
