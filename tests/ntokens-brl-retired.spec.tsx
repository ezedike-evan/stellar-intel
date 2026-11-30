import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'crypto';
import { render, screen } from '@testing-library/react';
import { NextRequest } from 'next/server';
import { Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk';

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
  getAnchorsByCorridorId,
  getDepositCapableAnchors,
  discoverAnchorsForCorridor,
  registryShapeViolations,
  CORRIDORS,
} from '@/lib/stellar/anchors';
import { resolveToml } from '@/lib/stellar/sep1';
import { fetchCorridorRates } from '@/lib/stellar/server-rates';
import { registeredAnchorsForCorridor } from '@/lib/intent/anchor-accounts';
import { createOfframpIntent } from '@/lib/intent/offramp';
import { getQuote, prepareIntent, executeIntent, buildUnsignedOfframpTx } from '@/lib/mcp/offramp';
import { hashIntent, type Intent } from '@/lib/intent/hash';
import { listCorridors } from '@/lib/mcp/tools/corridors';
import { resolvers } from '@/lib/graphql/resolvers';
import { GET as ratesGET } from '@/app/api/rates/[corridor]/route';
import { POST as sep6POST, GET as sep6GET } from '@/app/api/sep6/withdraw/route';
import { POST as clientDomainPOST } from '@/app/api/sep10/client-domain/route';
import { GET as slaGET } from '@/app/api/reputation/[anchor]/sla/route';
import { GET as dueGET } from '@/app/api/recurring/due/route';
import { parseAllowedTransferServer } from '@/lib/api/anchor-allowlist';
import { clearRateLimitStore } from '@/lib/api/rate-limit';
import { AppendOutcomeInputSchema } from '@/lib/reputation/schema';
import { flags } from '@/lib/flags';
import {
  InMemoryStandingAuthorizationStore,
  _setStandingAuthorizationStore,
  hashStandingAuthorization,
  type StandingAuthorizationTerms,
} from '@/lib/recurring';
import { verifyStandingAuthorization } from '@/lib/recurring/authorization';
import { computeAuthorizationState } from '@/lib/recurring/due';
import { isTemplateCorridorAvailable, type IntentTemplate } from '@/lib/templates/schema';
import { TemplatePicker } from '@/components/templates/TemplatePicker';
import { AnchorCard } from '@/components/anchors/AnchorCard';
import { AnchorRegistry } from '@/components/landing/AnchorRegistry';
import { RetiredWithdrawalNotice } from '@/components/anchors/RetiredWithdrawalNotice';

// nTokens' own site (https://ntokens.com/) says BRL is discontinued and that withdrawal for
// fiat reais is not ensured after 1 January 2026, while its /info still reports withdraw
// enabled. So the lane is switched off here: nothing may quote it, route to it or help start
// it, and every record already made about it must still read.

const NTOKENS = ANCHORS.find((a) => a.id === 'ntokens')!;
const BRL_ISSUER = 'GDVKY2GU2DRXWTBEYJJWSFXIGBZV6AZNBVVSUHEPZI54LIS6BA7DVVSP';
const SEP6 = 'https://ntokens-box.bpventures.us/sep6';
const ACCOUNT = Keypair.random().publicKey();
const DAY_MS = 24 * 60 * 60 * 1000;

let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  clearRateLimitStore();
  vi.mocked(resolveToml).mockReset();
  // The operator has an account configured for nTokens, as production may.
  vi.stubEnv('ANCHOR_PAYMENT_ACCOUNTS', JSON.stringify({ ntokens: ACCOUNT }));
  fetchSpy = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const brlIntent = (sender = Keypair.random().publicKey()) => ({
  type: 'offramp' as const,
  sourceAsset: 'BRL',
  destinationAsset: 'BRL',
  amount: '100',
  sender,
  recipient: 'recipient-123',
});

describe('registry: the brl-brl lane is switched off', () => {
  it('keeps nTokens registered, serving no corridor, and records the retired one', () => {
    expect(NTOKENS.corridors).toEqual([]);
    expect(NTOKENS.retiredCorridors).toEqual(['brl-brl']);
    expect(NTOKENS.retiredSourceUrl).toBe('https://ntokens.com/');
    expect(isWithdrawalRetired(NTOKENS)).toBe(true);
    expect(recordedCorridorIds(NTOKENS)).toEqual(['brl-brl']);
    expect(registryShapeViolations(ANCHORS, CORRIDORS)).toEqual([]);
  });

  it('is not served, visible or discoverable', async () => {
    expect(SERVED_CORRIDOR_IDS.has('brl-brl')).toBe(false);
    expect(VISIBLE_CORRIDORS.map((c) => c.id)).not.toContain('brl-brl');
    expect(getAnchorsByCorridorId('brl-brl')).toEqual([]);
    expect(getDepositCapableAnchors('brl-brl')).toEqual([]);
    expect(registeredAnchorsForCorridor('brl-brl')).toEqual([]);
    expect(await discoverAnchorsForCorridor('brl-brl')).toEqual([]);
  });

  it('rejects a shape that both serves and retires a corridor, or gives no source', () => {
    const bad = { ...NTOKENS, corridors: ['brl-brl'] };
    delete bad.retiredSourceUrl;
    const violations = registryShapeViolations([bad], CORRIDORS).join('\n');
    expect(violations).toContain('disjoint');
    expect(violations).toContain('retiredSourceUrl');
  });
});

describe('no quote', () => {
  it('returns no rate and never calls nTokens', async () => {
    expect((await fetchCorridorRates('brl-brl', '100')).rates).toEqual([]);

    const res = await ratesGET(
      new NextRequest('http://localhost/api/rates/brl-brl?amount=100&forceRefresh=true'),
      { params: { corridor: 'brl-brl' } }
    );
    expect(res.status).toBe(200);
    expect((await res.json()).rates).toEqual([]);

    expect(resolveToml).not.toHaveBeenCalled();
    expect(JSON.stringify(fetchSpy.mock.calls)).not.toContain('ntokens');
  });

  it('gives MCP agents NO_ROUTE and leaves the corridor out of intel.corridors', async () => {
    await expect(getQuote({ from: 'BRL', to: 'BRL', amount: '100' })).rejects.toMatchObject({
      code: 'NO_ROUTE',
    });
    expect(listCorridors().map((c) => c.id)).not.toContain('brl-brl');
    expect(JSON.stringify(listCorridors())).not.toContain('ntokens');
  });

  it('lists no GraphQL anchor for the corridor', () => {
    expect(resolvers.Query.anchors(null, { corridorId: 'brl-brl' })).toEqual([]);
  });
});

describe('no route and no help to start', () => {
  it('refuses the off-ramp intent used by REST v1, the app route and GraphQL', async () => {
    const result = await createOfframpIntent(brlIntent() as Intent);
    expect(result).toMatchObject({ ok: false, code: 'NO_ROUTE' });

    await expect(
      resolvers.Mutation.submitOfframpIntent(null, { input: brlIntent() }, {
        caller: { scopes: ['admin'] },
      } as never)
    ).rejects.toMatchObject({ extensions: { code: 'NO_ROUTE' } });
  });

  it('refuses to prepare, and to execute an envelope prepared before the switch-off', async () => {
    const loader = vi.fn();
    await expect(prepareIntent(brlIntent(), loader)).rejects.toMatchObject({ code: 'NO_ROUTE' });
    expect(loader).not.toHaveBeenCalled();

    const kp = Keypair.random();
    const intent = brlIntent(kp.publicKey());
    const intentHash = await hashIntent(intent as unknown as Intent);
    const { Account } = await import('@stellar/stellar-sdk');
    const xdr = await buildUnsignedOfframpTx(
      kp.publicKey(),
      ACCOUNT,
      '100',
      'BRL',
      BRL_ISSUER,
      intentHash,
      async (publicKey) => new Account(publicKey, '1')
    );
    const tx = TransactionBuilder.fromXDR(xdr, Networks.PUBLIC);
    tx.sign(kp);
    await expect(
      executeIntent({
        unsignedEnvelope: { intent, intentHash },
        signature: Buffer.from(kp.sign(Buffer.from(intentHash, 'hex'))).toString('base64'),
        signedTx: tx.toXDR(),
      })
    ).rejects.toMatchObject({ code: 'NO_ROUTE' });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not proxy a SEP-6 withdraw or KYC lookup to nTokens, by any of its hosts', async () => {
    for (const transferServer of [
      SEP6,
      'https://NTOKENS-BOX.bpventures.us/sep6',
      'https://ntokens.com/sep6',
      'https://api.ntokens.com/sep6',
    ]) {
      const post = await sep6POST(
        new NextRequest('http://localhost/api/sep6/withdraw', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            transferServer,
            assetCode: 'BRL',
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

  it('does not co-sign a login challenge for nTokens', async () => {
    vi.stubEnv('CLIENT_DOMAIN', 'stellarintel.test');
    vi.stubEnv('CLIENT_DOMAIN_SIGNING_SECRET', Keypair.random().secret());
    for (const homeDomain of ['ntokens.com', 'ntokens-box.bpventures.us']) {
      const res = await clientDomainPOST(
        new NextRequest('http://localhost/api/sep10/client-domain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ transaction: 'AAAA', homeDomain }),
        })
      );
      expect(res.status).toBe(410);
    }
    expect(resolveToml).not.toHaveBeenCalled();
  });
});

async function signedTerms() {
  const keypair = Keypair.random();
  const now = Date.now();
  const terms: StandingAuthorizationTerms = {
    type: 'recurring-authorization',
    version: 1,
    sender: keypair.publicKey(),
    corridorId: 'brl-brl',
    sourceAsset: 'BRL',
    destinationAsset: 'BRL',
    amount: '100',
    perPeriodCap: '500',
    period: 'weekly',
    startAt: new Date(now - DAY_MS).toISOString(),
    stopAt: new Date(now + 60 * DAY_MS).toISOString(),
    anchorAllowlist: ['ntokens'],
    nonce: randomUUID().replace(/-/g, ''),
  };
  const termsHash = await hashStandingAuthorization(terms);
  const signature = Buffer.from(keypair.sign(Buffer.from(termsHash, 'hex'))).toString('base64');
  return { terms, termsHash, signature, publicKey: keypair.publicKey() };
}

describe('standing orders that point at brl-brl', () => {
  afterEach(() => {
    flags.recurringIntents = false;
    _setStandingAuthorizationStore(null);
  });

  it('cannot be created', async () => {
    const verified = await verifyStandingAuthorization(await signedTerms());
    expect(verified).toMatchObject({ ok: false, code: 'anchor_not_in_corridor' });
  });

  it('an existing one is never due, and says it is unavailable', async () => {
    const authorization = await signedTerms();
    const nowIso = new Date().toISOString();
    const record = {
      id: randomUUID(),
      termsHash: authorization.termsHash,
      authorization,
      status: 'active' as const,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    expect(computeAuthorizationState(record, [], new Date())).toMatchObject({
      phase: 'unavailable',
      due: null,
      nextDueAt: null,
    });
    expect(
      computeAuthorizationState({ ...record, status: 'cancelled' }, [], new Date()).phase
    ).toBe('cancelled');

    const store = new InMemoryStandingAuthorizationStore();
    await store.create(record);
    _setStandingAuthorizationStore(store);
    flags.recurringIntents = true;
    const res = await dueGET(
      new NextRequest(`http://localhost/api/recurring/due?ids=${record.id}`)
    );
    expect(await res.json()).toEqual({ reminders: [] });
  });
});

describe('saved templates that point at brl-brl', () => {
  const template: IntentTemplate = {
    schemaVersion: 1,
    id: 't1',
    direction: 'offramp',
    label: 'Reais',
    corridorId: 'brl-brl',
    amount: '100',
    anchorId: 'ntokens',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  };

  it('still lists, but cannot be applied', () => {
    const visible = new Set(VISIBLE_CORRIDORS.map((c) => c.id));
    expect(isTemplateCorridorAvailable(template, visible)).toBe(false);

    render(
      <TemplatePicker templates={[template]} visibleCorridorIds={visible} onApply={vi.fn()} />
    );
    const option = screen.getByRole<HTMLOptionElement>('option', { name: /Reais/ });
    expect(option.disabled).toBe(true);
    expect(option.textContent).toContain('nTokens');
    expect(option.textContent).toContain('corridor unavailable');
  });
});

describe('records already made still read', () => {
  const outcome = {
    intentHash: 'a'.repeat(64),
    anchorId: 'ntokens',
    corridor: 'brl-brl',
    quotedRate: '1',
    quotedAmount: '100',
    outcome: 'completed',
    publicKey: Keypair.random().publicKey(),
    signature: 'c2ln',
  };

  it('accepts the outcome of a withdrawal started before the switch-off', () => {
    expect(AppendOutcomeInputSchema.safeParse(outcome).success).toBe(true);
    expect(AppendOutcomeInputSchema.safeParse({ ...outcome, corridor: 'usdc-ngn' }).success).toBe(
      false
    );
  });

  it('still answers the SLA for the retired corridor, over REST and GraphQL', async () => {
    const res = await slaGET(
      new NextRequest('http://localhost/api/reputation/ntokens/sla?corridor=brl-brl'),
      { params: { anchor: 'ntokens' } }
    );
    expect(res.status).toBe(200);

    const report = await resolvers.Query.anchorSla(null, {
      anchorId: 'ntokens',
      corridorId: 'brl-brl',
    });
    expect(report?.anchorId).toBe('ntokens');
  });

  it('still lets a past transaction be polled', () => {
    expect(parseAllowedTransferServer('https://ntokens-box.bpventures.us/sep24')).not.toBeNull();
  });
});

describe('what people are told', () => {
  it('says why on the anchor page, attributed to nTokens, with a link', () => {
    render(<RetiredWithdrawalNotice anchor={NTOKENS} />);
    expect(screen.getByRole('heading', { name: 'BRL withdrawal is switched off' })).toBeTruthy();
    expect(screen.getByText(/nTokens' own site says BRL is discontinued/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /nTokens' notice/ }).getAttribute('href')).toBe(
      'https://ntokens.com/'
    );
  });

  it('renders no notice for an anchor with nothing retired', () => {
    const { container } = render(
      <RetiredWithdrawalNotice anchor={ANCHORS.find((a) => a.id === 'moneygram')!} />
    );
    expect(container.innerHTML).toBe('');
  });

  it('marks the lane as switched off on the anchor card and the registry list', () => {
    render(<AnchorCard anchor={NTOKENS} />);
    expect(screen.getByText('BRL withdrawal switched off')).toBeTruthy();

    render(<AnchorRegistry />);
    expect(screen.getAllByText('BRL withdrawal switched off')).toHaveLength(2);
  });
});
