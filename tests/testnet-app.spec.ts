/**
 * @vitest-environment node
 *
 * One build signs for one network. A testnet build must see only testnet anchors, and
 * the default must stay mainnet.
 */
import { Networks } from '@stellar/stellar-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CorridorAllowance } from '@/lib/reputation/allowance';

const TESTNET_USDC = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const NOW = Date.parse('2026-12-24T20:00:00.000Z');

function useNetwork(network: string) {
  vi.resetModules();
  vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', network);
  if (network === 'testnet') {
    vi.stubEnv('NEXT_PUBLIC_USDC_ISSUER', TESTNET_USDC);
    vi.stubEnv('NEXT_PUBLIC_HORIZON_URL', 'https://horizon-testnet.stellar.org');
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const offMarket = {
  passing: [],
  failing: [
    {
      anchorId: 'testnet-testanchor',
      reasons: [{ code: 'PRICE_OFF_MARKET', detail: '' }],
      record: { status: 'ok', priceDeviationBps: -571 },
    },
  ],
} as unknown as CorridorAllowance;

describe('mainnet build', () => {
  beforeEach(() => useNetwork('mainnet'));

  it('signs for mainnet and uses the mainnet registry unchanged', async () => {
    const net = await import('@/lib/stellar/app-network');
    const { ANCHORS, VISIBLE_CORRIDORS } = await import('@/constants/anchors');
    const app = await import('@/constants/app-anchors');
    expect(net.APP_PASSPHRASE).toBe(Networks.PUBLIC);
    expect(net.walletNetworkError('PUBLIC')).toBeNull();
    expect(net.walletNetworkError('TESTNET')).toBe('Please switch Freighter to Mainnet');
    expect(app.APP_ANCHORS).toBe(ANCHORS);
    expect(app.APP_CORRIDORS).toBe(VISIBLE_CORRIDORS);
    expect(app.DEFAULT_CORRIDOR_ID).toBe('usdc-brl');
    expect(app.APP_CORRIDORS.map((c) => c.id)).toContain(app.DEFAULT_CORRIDOR_ID);
  });

  it('still blocks a price far from the market', async () => {
    const { decidePayment } = await import('@/lib/payment-check');
    expect(decidePayment(offMarket, 'testnet-testanchor', 'offramp').decision).toBe('block');
  });

  it('refuses to call a testnet anchor', async () => {
    const { isAllowedAnchorHost } = await import('@/lib/api/anchor-allowlist');
    expect(isAllowedAnchorHost('testanchor.stellar.org')).toBe(false);
  });
});

it('treats any network it does not know as mainnet', async () => {
  useNetwork('futurenet');
  const net = await import('@/lib/stellar/app-network');
  expect(net.APP_PASSPHRASE).toBe(Networks.PUBLIC);
});

describe('testnet build', () => {
  beforeEach(() => useNetwork('testnet'));

  it('signs for testnet and offers only the test anchor', async () => {
    const net = await import('@/lib/stellar/app-network');
    const { APP_CORRIDORS, DEFAULT_CORRIDOR_ID } = await import('@/constants/app-anchors');
    const { getAnchorsByCorridorId, getAnchorById } = await import('@/lib/stellar/anchors');
    expect(net.APP_PASSPHRASE).toBe(Networks.TESTNET);
    expect(net.walletNetworkError('PUBLIC')).toBe('Please switch Freighter to Testnet');
    expect(APP_CORRIDORS.map((c) => c.id)).toEqual(['usdc-usd']);
    expect(DEFAULT_CORRIDOR_ID).toBe('usdc-usd');
    expect(getAnchorsByCorridorId('usdc-usd').map((a) => a.id)).toEqual(['testnet-testanchor']);
    expect(() => getAnchorById('zeam')).toThrow(/Unknown anchor/);
  });

  it('refuses to call a mainnet anchor', async () => {
    const { isAllowedAnchorHost } = await import('@/lib/api/anchor-allowlist');
    expect(isAllowedAnchorHost('testanchor.stellar.org')).toBe(true);
    expect(isAllowedAnchorHost('zeam.money')).toBe(false);
  });

  it('asks about an off-market price, because test tokens have none', async () => {
    const { decidePayment } = await import('@/lib/payment-check');
    const check = decidePayment(offMarket, 'testnet-testanchor', 'offramp');
    expect(check.decision).toBe('confirm');
    expect(check.reasons[0]?.message).toContain('Testnet prices are not real');
  });

  async function load(readOnChainStatus: () => Promise<unknown>) {
    const { loadAllowanceRecord } = await import('@/lib/reputation/allowance');
    return loadAllowanceRecord(
      'testnet-testanchor',
      {},
      {
        now: () => NOW,
        store: null,
        readOnChainStatus: readOnChainStatus as never,
        resolveRates: async () => ({
          corridorId: 'usdc-usd',
          rates: [],
          pending: [],
          bestRateId: '',
        }),
      }
    );
  }

  it('reads the anchor health from the on-chain record', async () => {
    const checkedAt = '2026-12-24T19:55:00.000Z';
    expect(await load(async () => ({ status: 'ok', checkedAt }))).toMatchObject({
      status: 'ok',
      checkedAt,
    });
    expect(await load(async () => ({ status: 'down', checkedAt }))).toMatchObject({
      status: 'down',
    });
  });

  it('stops the payment when the record is empty or cannot be read', async () => {
    const { evaluateAllowance } = await import('@/lib/reputation/allowance');
    for (const read of [
      async () => null,
      async () => {
        throw new Error('rpc down');
      },
    ]) {
      const verdict = evaluateAllowance('testnet-testanchor', await load(read), undefined, NOW);
      expect(verdict.checks).toMatchObject({ clean: false, fresh: false });
    }
  });
});
