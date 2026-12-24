import { describe, expect, it } from 'vitest';
import {
  InMemoryProbeStore,
  probeAllAnchorWithdrawals,
  probeWithdrawAvailability,
  type WithdrawProbeDeps,
} from '@/lib/reputation/probe';
import { Sep6AssetDisabledError } from '@/lib/stellar/sep6';
import type { Sep24InfoResponse } from '@/lib/stellar/sep24';
import type { TomlResult } from '@/lib/stellar/sep1';
import type { Anchor, Sep1TomlData } from '@/types';

const anchor = {
  id: 'example',
  name: 'Example',
  homeDomain: 'example.com',
  corridors: ['usdc-brl'],
  assetCode: 'USDC',
  assetIssuer: 'G',
} as Anchor;

const toml = (over: Partial<Sep1TomlData>) => async (): Promise<TomlResult> => ({
  ok: true,
  data: { TRANSFER_SERVER_SEP0024: null, TRANSFER_SERVER: null, ...over } as Sep1TomlData,
});

const sep24 =
  (enabled?: boolean): NonNullable<WithdrawProbeDeps['fetchSep24Info']> =>
  async () =>
    ({
      deposit: {},
      withdraw: enabled === undefined ? {} : { USDC: { enabled } },
    }) as unknown as Sep24InfoResponse;

async function probe(deps: WithdrawProbeDeps) {
  const store = new InMemoryProbeStore();
  const samples = await probeWithdrawAvailability(anchor, store, deps);
  expect(store.samples()).toEqual(samples);
  return samples[0];
}

const SEP24 = { TRANSFER_SERVER_SEP0024: 'https://example.com/sep24' };
const SEP6 = { TRANSFER_SERVER: 'https://example.com/sep6' };

describe('probeWithdrawAvailability', () => {
  it('passes when SEP-24 takes cash-outs for the asset', async () => {
    const sample = await probe({ fetchToml: toml(SEP24), fetchSep24Info: sep24(true) });
    expect(sample).toMatchObject({ reachable: true, corridor: 'withdraw:USDC', failureType: null });
  });

  it.each([
    [false, 'USDC withdraw is disabled on SEP-24 /info'],
    [undefined, 'USDC withdraw is absent on SEP-24 /info'],
  ])('fails when enabled is %s', async (enabled, error) => {
    const sample = await probe({ fetchToml: toml(SEP24), fetchSep24Info: sep24(enabled) });
    expect(sample).toMatchObject({ reachable: false, error });
  });

  it('passes on SEP-6 when SEP-24 is closed', async () => {
    const sample = await probe({
      fetchToml: toml({ ...SEP24, ...SEP6 }),
      fetchSep24Info: sep24(false),
      fetchSep6Info: async () => ({}),
    });
    expect(sample?.reachable).toBe(true);
  });

  it('reports a closed SEP-6-only anchor', async () => {
    const sample = await probe({
      fetchToml: toml(SEP6),
      fetchSep6Info: async () => {
        throw new Sep6AssetDisabledError('USDC', 'https://example.com/sep6');
      },
    });
    expect(sample?.error).toBe('USDC withdraw is disabled on SEP-6 /info');
  });

  it('separates an address we refuse from one the anchor never listed', async () => {
    const refused = await probe({ fetchToml: toml({ rejectedServers: ['TRANSFER_SERVER'] }) });
    expect(refused?.error).toContain('TRANSFER_SERVER not accepted');
    const missing = await probe({ fetchToml: toml({}) });
    expect(missing?.error).toContain('missing TRANSFER_SERVER');
  });

  it('records nothing when stellar.toml cannot be read', async () => {
    expect(await probe({ fetchToml: async () => ({ ok: false, error: 'HTTP 500' }) })).toBe(
      undefined
    );
    expect(await probe({ fetchToml: () => Promise.reject(new Error('down')) })).toBe(undefined);
  });

  it('skips anchors with no live corridor', async () => {
    const samples = await probeAllAnchorWithdrawals(
      new InMemoryProbeStore(),
      { fetchToml: toml(SEP24), fetchSep24Info: sep24(true) },
      [anchor, { ...anchor, corridors: [] }]
    );
    expect(samples).toHaveLength(1);
  });
});
