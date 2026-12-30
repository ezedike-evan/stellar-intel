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
  VISIBLE_CORRIDORS,
  SERVED_CORRIDOR_IDS,
  isWithdrawalRetired,
  recordedCorridorIds,
} from '@/constants/anchors';
import {
  getAnchorHealth,
  getAnchorsByCorridorId,
  getDepositCapableAnchors,
  getDegradedAnchorIds,
  registryShapeViolations,
  CORRIDORS,
} from '@/lib/stellar/anchors';
import { resolveToml } from '@/lib/stellar/sep1';
import { fetchCorridorRates } from '@/lib/stellar/server-rates';
import { registeredAnchorsForCorridor } from '@/lib/intent/anchor-accounts';
import { getQuote } from '@/lib/mcp/offramp';
import { listCorridors } from '@/lib/mcp/tools/corridors';
import { resolvers } from '@/lib/graphql/resolvers';
import { GET as ratesGET } from '@/app/api/rates/[corridor]/route';
import { POST as sep6POST, GET as sep6GET } from '@/app/api/sep6/withdraw/route';
import { POST as clientDomainPOST } from '@/app/api/sep10/client-domain/route';
import { GET as slaGET } from '@/app/api/reputation/[anchor]/sla/route';
import { GET as healthGET } from '@/app/api/v1/anchors/[id]/health/route';
import { parseAllowedTransferServer } from '@/lib/api/anchor-allowlist';
import { clearRateLimitStore } from '@/lib/api/rate-limit';
import { AppendOutcomeInputSchema } from '@/lib/reputation/schema';
import { buildFeedItems } from '@/lib/stellar/feed';
import { AnchorCard } from '@/components/anchors/AnchorCard';
import { AnchorRegistry } from '@/components/landing/AnchorRegistry';
import { RetiredWithdrawalNotice } from '@/components/anchors/RetiredWithdrawalNotice';

// 2026-12-01: Anclap and PeraHub are switched off rather than left red.
//
// anclap.com's TLS certificate expired on 2026-11-23 and its host did not answer the nightly
// check. Since 2026-12-30 Anclap is watched again at api.anclap.com, the home domain its issuer
// accounts name: probed and shown, with its lanes still off. PeraHub answers HTTP 403 to every check we make, has been degraded for 27+ nights,
// and only offers SEP-31, which is never routed. Nothing may quote, route or start a transfer
// through either, every page and API must say so, and the records already made still read.

const ANCLAP = ANCHORS.find((a) => a.id === 'anclap')!;
const PERAHUB = ANCHORS.find((a) => a.id === 'perahub')!;
const SWITCHED_OFF = [ANCLAP, PERAHUB];

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  clearRateLimitStore();
  vi.mocked(resolveToml).mockReset();
  fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('registry: both anchors stay registered, serving nothing', () => {
  it('anclap: ARS and PEN are retired, watch-only, health checks are on', () => {
    expect(ANCLAP.corridors).toEqual([]);
    expect(ANCLAP.retiredCorridors).toEqual(['ars-ars', 'pen-pen']);
    expect(ANCLAP.watchOnly).toBe(true);
    expect(ANCLAP.healthChecksOff).toBeUndefined();
    expect(isWithdrawalRetired(ANCLAP)).toBe(true);
    expect(recordedCorridorIds(ANCLAP)).toEqual(['ars-ars', 'pen-pen']);
    expect(ANCLAP.retiredNotice).toMatch(/certificate expired/);
  });

  it('perahub: PHP is retired, health checks are off, the SEP-31 lane moved with it', () => {
    expect(PERAHUB.corridors).toEqual([]);
    expect(PERAHUB.sep31Corridors ?? []).toEqual([]);
    expect(PERAHUB.retiredCorridors).toEqual(['usdc-php']);
    expect(PERAHUB.healthChecksOff).toBe(true);
    expect(isWithdrawalRetired(PERAHUB)).toBe(true);
    expect(recordedCorridorIds(PERAHUB)).toEqual(['usdc-php']);
    expect(PERAHUB.retiredNotice).toMatch(/403/);
  });

  it('is a registry that passes its own shape rules, with a reason and a source for each', () => {
    expect(registryShapeViolations(ANCHORS, CORRIDORS)).toEqual([]);
    for (const anchor of SWITCHED_OFF) {
      expect(anchor.retiredNotice).toBeTruthy();
      expect(anchor.retiredSourceUrl).toMatch(/^https:\/\//);
    }
  });

  it('only the unreachable anchors stop their health checks, and no other lane is retired', () => {
    // MoneyGram was switched off with its health checks on 2026-12-25 (see
    // tests/moneygram-switched-off.spec.tsx).
    expect(ANCHORS.filter((a) => a.healthChecksOff).map((a) => a.id)).toEqual([
      'moneygram',
      'perahub',
    ]);
    // nTokens and Anclap are off too, but their endpoints answer, so they keep being probed.
    const ntokens = ANCHORS.find((a) => a.id === 'ntokens')!;
    expect(ntokens.healthChecksOff).toBeUndefined();
    expect(
      ANCHORS.filter(isWithdrawalRetired)
        .map((a) => a.id)
        .sort()
    ).toEqual(['anclap', 'moneygram', 'ntokens', 'perahub']);
  });

  it('leaves Latamex alone: same lanes, not retired, still probed', () => {
    const latamex = ANCHORS.find((a) => a.id === 'latamex')!;
    expect(latamex.corridors).toEqual(['arst-ars', 'brlt-brl', 'usdc-ars', 'usdc-brl']);
    expect(latamex.retiredCorridors).toBeUndefined();
    expect(latamex.healthChecksOff).toBeUndefined();
  });

  it('rejects health checks switched off for an anchor that is not switched off', () => {
    const bad = { ...ANCHORS.find((a) => a.id === 'cowrie')!, healthChecksOff: true };
    expect(registryShapeViolations([bad], CORRIDORS).join('\n')).toContain('healthChecksOff');
  });
});

describe('nothing is served, visible or discoverable', () => {
  it.each(['ars-ars', 'pen-pen', 'usdc-php'])('%s', async (corridor) => {
    expect(SERVED_CORRIDOR_IDS.has(corridor)).toBe(false);
    expect(VISIBLE_CORRIDORS.map((c) => c.id)).not.toContain(corridor);
    expect(getAnchorsByCorridorId(corridor)).toEqual([]);
    expect(getDepositCapableAnchors(corridor)).toEqual([]);
    expect(registeredAnchorsForCorridor(corridor)).toEqual([]);
  });

  it('Argentina is still served, by Latamex', () => {
    expect(getAnchorsByCorridorId('usdc-ars').map((a) => a.id)).toEqual(['latamex']);
    expect(VISIBLE_CORRIDORS.map((c) => c.id)).toContain('arst-ars');
  });
});

describe('no quote, and the empty answer says why', () => {
  it.each([
    ['ars-ars', 'anclap'],
    ['pen-pen', 'anclap'],
    ['usdc-php', 'perahub'],
    ['brl-brl', 'ntokens'],
  ])('%s returns no rate, names %s as switched off, and calls nobody', async (corridor, id) => {
    const result = await fetchCorridorRates(corridor, '100');
    expect(result.rates).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ anchorId: id });
    expect(result.errors[0]?.reason).toMatch(/^Switched off: /);
    expect(resolveToml).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('REST /api/rates carries the same reason', async () => {
    const res = await ratesGET(
      new NextRequest('http://localhost/api/rates/ars-ars?amount=100&forceRefresh=true'),
      { params: { corridor: 'ars-ars' } }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rates).toEqual([]);
    expect(body.errors[0]).toMatchObject({ anchorId: 'anclap' });
    expect(body.errors[0].reason).toMatch(/Switched off/);
  });

  it('gives MCP agents NO_ROUTE and leaves the corridors out of intel.corridors', async () => {
    await expect(getQuote({ from: 'ARS', to: 'ARS', amount: '100' })).rejects.toMatchObject({
      code: 'NO_ROUTE',
    });
    const listed = JSON.stringify(listCorridors());
    for (const corridor of ['ars-ars', 'pen-pen', 'usdc-php']) {
      expect(listCorridors().map((c) => c.id)).not.toContain(corridor);
    }
    expect(listed).not.toContain('anclap');
    expect(listed).not.toContain('perahub');
  });

  it('lists no GraphQL anchor for the corridors', () => {
    for (const corridorId of ['ars-ars', 'pen-pen', 'usdc-php']) {
      expect(resolvers.Query.anchors(null, { corridorId })).toEqual([]);
    }
  });
});

describe('no help to start a transfer', () => {
  it('does not proxy a SEP-6 withdraw or KYC lookup to either, by any of their hosts', async () => {
    for (const transferServer of [
      'https://api.anclap.com/transfer6',
      'https://API.ANCLAP.COM/transfer6',
      'https://stellar.perahub.com.ph/sep6',
    ]) {
      const post = await sep6POST(
        new NextRequest('http://localhost/api/sep6/withdraw', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            transferServer,
            assetCode: 'ARS',
            account: Keypair.random().publicKey(),
            amount: '100',
            jwt: 'token',
          }),
        })
      );
      expect(post.status).toBe(410);
      expect((await post.json()).code).toBe('WITHDRAWAL_SWITCHED_OFF');

      const get = await sep6GET(
        new NextRequest(
          `http://localhost/api/sep6/withdraw?transferServer=${encodeURIComponent(transferServer)}`
        )
      );
      expect(get.status).toBe(410);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not co-sign a login challenge for either', async () => {
    vi.stubEnv('CLIENT_DOMAIN', 'stellarintel.test');
    vi.stubEnv('CLIENT_DOMAIN_SIGNING_SECRET', Keypair.random().secret());
    for (const homeDomain of ['api.anclap.com', 'stellar.perahub.com.ph']) {
      const res = await clientDomainPOST(
        new NextRequest('http://localhost/api/sep10/client-domain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ transaction: 'AAAA', homeDomain }),
        })
      );
      expect(res.status).toBe(410);
      expect((await res.json()).code).toBe('WITHDRAWAL_SWITCHED_OFF');
    }
    expect(resolveToml).not.toHaveBeenCalled();
  });
});

describe('anclap.com, the old domain with the expired certificate', () => {
  it('is no longer an accepted host for a transfer or a login', async () => {
    expect(parseAllowedTransferServer('https://anclap.com/sep24')).toBeNull();
    vi.stubEnv('CLIENT_DOMAIN', 'stellarintel.test');
    vi.stubEnv('CLIENT_DOMAIN_SIGNING_SECRET', Keypair.random().secret());
    const res = await clientDomainPOST(
      new NextRequest('http://localhost/api/sep10/client-domain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transaction: 'AAAA', homeDomain: 'anclap.com' }),
      })
    );
    expect(res.status).toBe(400);
    expect(resolveToml).not.toHaveBeenCalled();
  });
});

describe('records already made still read', () => {
  const outcome = (anchorId: string, corridor: string) => ({
    intentHash: 'a'.repeat(64),
    anchorId,
    corridor,
    quotedRate: '1',
    quotedAmount: '100',
    outcome: 'completed',
    publicKey: Keypair.random().publicKey(),
    signature: 'c2ln',
  });

  it('accepts an outcome recorded on a retired lane, and still rejects a lane never served', () => {
    for (const [anchorId, corridor] of [
      ['anclap', 'ars-ars'],
      ['anclap', 'pen-pen'],
      ['perahub', 'usdc-php'],
    ] as const) {
      expect(AppendOutcomeInputSchema.safeParse(outcome(anchorId, corridor)).success).toBe(true);
    }
    expect(AppendOutcomeInputSchema.safeParse(outcome('anclap', 'usdc-ngn')).success).toBe(false);
  });

  it('still answers the SLA for a retired corridor, over REST and GraphQL', async () => {
    for (const [anchor, corridor] of [
      ['anclap', 'ars-ars'],
      ['perahub', 'usdc-php'],
    ] as const) {
      const res = await slaGET(
        new NextRequest(`http://localhost/api/reputation/${anchor}/sla?corridor=${corridor}`),
        { params: { anchor } }
      );
      expect(res.status).toBe(200);

      const report = await resolvers.Query.anchorSla(null, {
        anchorId: anchor,
        corridorId: corridor,
      });
      expect(report?.anchorId).toBe(anchor);
    }
  });

  it('still lets a past transaction be polled', () => {
    expect(parseAllowedTransferServer('https://api.anclap.com/transfer24')).not.toBeNull();
    expect(parseAllowedTransferServer('https://stellar.perahub.com.ph/sep31')).not.toBeNull();
  });
});

describe('the health ledger says which of the two is being probed', () => {
  it('perahub keeps the last real observation and is marked switched off', () => {
    const health = getAnchorHealth('perahub');
    expect(health?.switchedOff).toBe(true);
    expect(health?.consecutiveFailures).toBeGreaterThan(0);
    expect(health?.lastError).toBeTruthy();
    expect(health?.lastCheckedAt).toBeTruthy();
    expect(getDegradedAnchorIds()).toContain('perahub');
  });

  // No verdict is asserted: the nightly job rewrites it.
  it('anclap is probed again, so its entry is not marked switched off', () => {
    const health = getAnchorHealth('anclap');
    expect(health?.lastCheckedAt).toBeTruthy();
    expect(health?.switchedOff).toBeUndefined();
  });

  it('marks no other anchor switched off', () => {
    for (const anchor of ANCHORS) {
      if (anchor.healthChecksOff) continue;
      expect(getAnchorHealth(anchor.id)?.switchedOff).toBeUndefined();
    }
  });

  it('GET /api/v1/anchors/:id/health says the anchor is switched off, and keeps its status values', async () => {
    const read = async (id: string) => {
      const res = await healthGET(new NextRequest(`http://localhost/api/v1/anchors/${id}/health`), {
        params: Promise.resolve({ id }),
      });
      expect(res.status).toBe(200);
      return res.json();
    };
    const body = await read('perahub');
    expect(body).toMatchObject({ anchorId: 'perahub', switchedOff: true });
    // Its last real check is old by design; the existing status values are unchanged, so
    // no client that reads `status` breaks.
    expect(['ok', 'fail', 'unknown', 'stale']).toContain(body.status);
    expect(body.lastError).toBeTruthy();

    expect(await read('anclap')).toMatchObject({ anchorId: 'anclap', switchedOff: false });
  });

  it('the status feed says switched off instead of reporting a fresh outage', () => {
    const ledger = {
      thresholdNights: 3,
      updatedAt: '2026-12-01T00:00:00.000Z',
      anchors: {
        anclap: {
          consecutiveFailures: 4,
          degraded: true,
          lastCheckedAt: '2026-11-28T13:00:55.351Z',
          lastStatus: 'fail',
          lastError: 'TypeError:CERT_HAS_EXPIRED',
          switchedOff: true,
        },
      },
    };
    const [item] = buildFeedItems(ledger);
    expect(item?.title).toContain('[SWITCHED OFF]');
    expect(item?.title).not.toContain('[DEGRADED]');
    expect(item?.category).toBe('Switched off');
  });
});

describe('what people are told', () => {
  it('says why on the anchor page, attributed, with a link', () => {
    const { unmount } = render(<RetiredWithdrawalNotice anchor={ANCLAP} />);
    expect(
      screen.getByRole('heading', { name: 'ARS, PEN withdrawal is switched off' })
    ).toBeTruthy();
    expect(screen.getByText(/certificate expired/)).toBeTruthy();
    expect(screen.getByRole('link').getAttribute('href')).toBe(ANCLAP.retiredSourceUrl);
    unmount();

    render(<RetiredWithdrawalNotice anchor={PERAHUB} />);
    expect(screen.getByRole('heading', { name: 'PHP withdrawal is switched off' })).toBeTruthy();
    expect(screen.getByText(/403/)).toBeTruthy();
    expect(screen.getByRole('link').getAttribute('href')).toBe(PERAHUB.retiredSourceUrl);
  });

  it('does not call a record of our own check "Anclap\'s notice"', () => {
    render(<RetiredWithdrawalNotice anchor={ANCLAP} />);
    expect(screen.queryByRole('link', { name: /Anclap' notice/ })).toBeNull();
    expect(screen.getByRole('link', { name: /Read what we checked/ })).toBeTruthy();
  });

  it('marks the lanes as switched off on the anchor cards and the registry list', () => {
    const { unmount } = render(<AnchorCard anchor={ANCLAP} />);
    expect(screen.getByText('ARS, PEN withdrawal switched off')).toBeTruthy();
    unmount();
    render(<AnchorCard anchor={PERAHUB} />);
    expect(screen.getByText('PHP withdrawal switched off')).toBeTruthy();
    cleanupAll();

    render(<AnchorRegistry />);
    expect(screen.getAllByText('ARS, PEN withdrawal switched off')).toHaveLength(1);
    expect(screen.getAllByText('PHP withdrawal switched off')).toHaveLength(1);
  });
});

function cleanupAll(): void {
  document.body.innerHTML = '';
}
