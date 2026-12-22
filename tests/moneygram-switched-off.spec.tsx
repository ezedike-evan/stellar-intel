import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NextRequest } from 'next/server';
import { Keypair } from '@stellar/stellar-sdk';

vi.mock('@/lib/stellar/sep1', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/stellar/sep1')>();
  return { ...actual, resolveToml: vi.fn() };
});

import {
  ANCHORS,
  SERVED_CORRIDOR_IDS,
  V11_CORRIDOR_IDS,
  VISIBLE_CORRIDORS,
  isWithdrawalRetired,
  recordedCorridorIds,
} from '@/constants/anchors';
import {
  CORRIDORS,
  getAnchorHealth,
  getAnchorsByCorridorId,
  getDepositCapableAnchors,
  registryShapeViolations,
} from '@/lib/stellar/anchors';
import { resolveToml } from '@/lib/stellar/sep1';
import { fetchCorridorRates } from '@/lib/stellar/server-rates';
import { fetchDepositRates } from '@/lib/stellar/deposit-rates';
import { resolvers } from '@/lib/graphql/resolvers';
import { clearRateCache } from '@/lib/api/rate-cache';
import { clearRateLimitStore } from '@/lib/api/rate-limit';
import { AppendOutcomeInputSchema } from '@/lib/reputation/schema';
import { GET as ratesGET } from '@/app/api/rates/[corridor]/route';
import { POST as clientDomainPOST } from '@/app/api/sep10/client-domain/route';
import { GET as healthGET } from '@/app/api/v1/anchors/[id]/health/route';
import { parseAllowedTransferServer } from '@/lib/api/anchor-allowlist';
import { anchorDomainEntries } from '../scripts/anchor-domains.mjs';
import { parseAnchors } from '../scripts/validate-anchors.mjs';
import { AnchorCard } from '@/components/anchors/AnchorCard';
import { RetiredWithdrawalNotice } from '@/components/anchors/RetiredWithdrawalNotice';

// 2026-12-08: MoneyGram is switched off.
//
// https://stellar.moneygram.com/.well-known/stellar.toml now answers an HTML page ("Your
// wallet app is using an older version of MoneyGram Ramps that is no longer supported")
// instead of a stellar.toml. Without the TOML there is no SEP-10 signing key or SEP-24
// transfer server to trust, so no rate comes back and NGN, KES, GHS and MXN showed an empty
// table. Nothing may quote, route or start a transfer through MoneyGram, every page and API
// must say why, its health checks stop (by name), and the records already made still read.

const MONEYGRAM = ANCHORS.find((a) => a.id === 'moneygram')!;
const ONLY_MONEYGRAM = ['usdc-ngn', 'usdc-kes', 'usdc-ghs', 'usdc-mxn'] as const;
const REGISTRY = readFileSync(join(process.cwd(), 'constants/anchors.ts'), 'utf8');

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  clearRateLimitStore();
  clearRateCache();
  vi.mocked(resolveToml).mockReset();
  fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllEnvs();
  document.body.innerHTML = '';
});

describe('registry: MoneyGram stays registered, serving nothing', () => {
  it('retires every lane it had and turns its health checks off', () => {
    expect(MONEYGRAM.corridors).toEqual([]);
    expect(MONEYGRAM.retiredCorridors).toEqual([
      'usdc-ngn',
      'usdc-kes',
      'usdc-ghs',
      'usdc-mxn',
      'usdc-brl',
    ]);
    expect(MONEYGRAM.healthChecksOff).toBe(true);
    expect(isWithdrawalRetired(MONEYGRAM)).toBe(true);
    expect(recordedCorridorIds(MONEYGRAM)).toEqual(MONEYGRAM.retiredCorridors);
  });

  it('says why, and links to what we checked', () => {
    expect(MONEYGRAM.retiredNotice).toMatch(/no longer supported/);
    expect(MONEYGRAM.retiredSourceUrl).toMatch(
      /^https:\/\/github\.com\/.+\/docs\/anchors\/delisted\.md#moneygram/
    );
    expect(MONEYGRAM.retiredSourceLabel).toBe('Read what we checked');
    expect(registryShapeViolations(ANCHORS, CORRIDORS)).toEqual([]);
  });
});

describe('nothing is served or offered through MoneyGram', () => {
  it.each(ONLY_MONEYGRAM)('%s has no anchor left and leaves the selectors', (corridor) => {
    expect(SERVED_CORRIDOR_IDS.has(corridor)).toBe(false);
    expect(VISIBLE_CORRIDORS.map((c) => c.id)).not.toContain(corridor);
    expect(V11_CORRIDOR_IDS.has(corridor)).toBe(true);
    expect(getAnchorsByCorridorId(corridor)).toEqual([]);
    expect(getDepositCapableAnchors(corridor)).toEqual([]);
  });

  it('usdc-brl is still served by the other anchors, without MoneyGram', () => {
    const ids = getAnchorsByCorridorId('usdc-brl').map((a) => a.id);
    expect(ids).not.toContain('moneygram');
    expect(ids.length).toBeGreaterThan(0);
    expect(VISIBLE_CORRIDORS.map((c) => c.id)).toContain('usdc-brl');
  });
});

describe('the rates APIs say MoneyGram is switched off', () => {
  it.each(ONLY_MONEYGRAM)(
    '%s returns no rate, one "Switched off" error for MoneyGram, and calls nobody',
    async (corridor) => {
      const result = await fetchCorridorRates(corridor, '100');
      expect(result.rates).toEqual([]);
      expect(result.errors).toEqual([
        {
          anchorId: 'moneygram',
          anchorName: 'MoneyGram',
          reason: `Switched off: ${MONEYGRAM.retiredNotice}`,
        },
      ]);
      expect(resolveToml).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    }
  );

  it('usdc-brl lists MoneyGram as switched off next to the anchors still quoted', async () => {
    const result = await fetchCorridorRates('usdc-brl', '100');
    const moneygram = result.errors.filter((e) => e.anchorId === 'moneygram');
    expect(moneygram).toHaveLength(1);
    expect(moneygram[0]?.reason).toMatch(/^Switched off: /);
    expect(vi.mocked(resolveToml).mock.calls.map(([domain]) => domain)).not.toContain(
      'stellar.moneygram.com'
    );
  });

  it('GET /api/rates/usdc-ngn carries the reason', async () => {
    const res = await ratesGET(
      new NextRequest('http://localhost/api/rates/usdc-ngn?amount=100&forceRefresh=true'),
      { params: { corridor: 'usdc-ngn' } }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rates).toEqual([]);
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0]).toMatchObject({ anchorId: 'moneygram', anchorName: 'MoneyGram' });
    expect(body.errors[0].reason).toMatch(/^Switched off: /);
  });

  it.each(ONLY_MONEYGRAM)('GraphQL rates(corridor: "%s") carries the reason', async (corridor) => {
    const comparison = await resolvers.Query.rates(null, { corridor, amount: '100' });
    expect(comparison.rates).toEqual([]);
    expect(comparison.errors!).toHaveLength(1);
    expect(comparison.errors![0]).toMatchObject({ anchorId: 'moneygram' });
    expect(comparison.errors![0]?.reason).toMatch(/^Switched off: /);
  });

  it.each(ONLY_MONEYGRAM)(
    'the on-ramp deposit comparison for %s says so too, and probes nothing',
    async (corridor) => {
      const resolveAnchor = vi.fn();
      const getSep24Info = vi.fn();
      const result = await fetchDepositRates(corridor, '100', {
        deps: { resolveAnchor, getSep24Info },
      });
      expect(result.rates).toEqual([]);
      expect(result.errors).toEqual([
        {
          anchorId: 'moneygram',
          anchorName: 'MoneyGram',
          reason: `Switched off: ${MONEYGRAM.retiredNotice}`,
        },
      ]);
      expect(resolveAnchor).not.toHaveBeenCalled();
      expect(getSep24Info).not.toHaveBeenCalled();
    }
  );
});

describe('no help to start a transfer, and the past still reads', () => {
  it('does not co-sign a MoneyGram login challenge', async () => {
    vi.stubEnv('CLIENT_DOMAIN', 'stellarintel.test');
    vi.stubEnv('CLIENT_DOMAIN_SIGNING_SECRET', Keypair.random().secret());
    const res = await clientDomainPOST(
      new NextRequest('http://localhost/api/sep10/client-domain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transaction: 'AAAA', homeDomain: 'stellar.moneygram.com' }),
      })
    );
    expect(res.status).toBe(410);
    expect((await res.json()).code).toBe('WITHDRAWAL_SWITCHED_OFF');
    expect(resolveToml).not.toHaveBeenCalled();
  });

  it('still accepts outcomes on its lanes and lets a past transaction be polled', () => {
    for (const corridor of MONEYGRAM.retiredCorridors ?? []) {
      expect(
        AppendOutcomeInputSchema.safeParse({
          intentHash: 'a'.repeat(64),
          anchorId: 'moneygram',
          corridor,
          quotedRate: '1',
          quotedAmount: '100',
          outcome: 'completed',
          publicKey: Keypair.random().publicKey(),
          signature: 'c2ln',
        }).success
      ).toBe(true);
    }
    expect(
      parseAllowedTransferServer('https://stellar.moneygram.com/stellaradapterservice/sep24')
    ).not.toBeNull();
  });
});

describe('health checks skip MoneyGram, by name', () => {
  it('the hourly and nightly ledger probe reads it as switched off', () => {
    const off = parseAnchors(REGISTRY)
      .filter((a: { healthChecksOff?: boolean }) => a.healthChecksOff)
      .map((a: { id: string }) => a.id);
    expect(off).toContain('moneygram');
  });

  it('the nightly TOML probe lists stellar.moneygram.com as off instead of probing it', () => {
    const state = Object.fromEntries(
      anchorDomainEntries(REGISTRY).map((e: { domain: string; state: string }) => [
        e.domain,
        e.state,
      ])
    );
    expect(state['stellar.moneygram.com']).toBe('off');
  });

  it('the live anchor test skips it (it reads healthChecksOff)', () => {
    expect(ANCHORS.filter((a) => a.healthChecksOff).map((a) => a.id)).toContain('moneygram');
  });

  it('the ledger keeps its last real check, marked switched off', async () => {
    const health = getAnchorHealth('moneygram');
    expect(health).toMatchObject({
      lastStatus: 'fail',
      lastError: 'missing TRANSFER_SERVER_SEP0024 (SEP-24)',
      switchedOff: true,
    });

    const res = await healthGET(
      new NextRequest('http://localhost/api/v1/anchors/moneygram/health'),
      {
        params: Promise.resolve({ id: 'moneygram' }),
      }
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ anchorId: 'moneygram', switchedOff: true });
  });
});

describe('what people are told', () => {
  it('the anchor page says which payouts are off, why, and links to the record', () => {
    render(<RetiredWithdrawalNotice anchor={MONEYGRAM} />);
    expect(
      screen.getByRole('heading', { name: 'NGN, KES, GHS, MXN, BRL withdrawal is switched off' })
    ).toBeTruthy();
    expect(screen.getByText(/no longer supported/)).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Read what we checked' });
    expect(link.getAttribute('href')).toBe(MONEYGRAM.retiredSourceUrl);
  });

  it('the anchor card marks the lanes switched off', () => {
    render(<AnchorCard anchor={MONEYGRAM} />);
    expect(screen.getByText('NGN, KES, GHS, MXN, BRL withdrawal switched off')).toBeTruthy();
  });
});
