/**
 * @vitest-environment node
 *
 * Issue #2502 — the shared `?network=` parser.
 */
import { describe, expect, it } from 'vitest';
import { parseNetworkParam } from '@/lib/api/network-param';

describe('parseNetworkParam', () => {
  it.each([null, '', 'mainnet'])('reads %j as mainnet', (value) => {
    expect(parseNetworkParam(value)).toEqual({ ok: true, network: 'mainnet' });
  });

  it('reads testnet as testnet', () => {
    expect(parseNetworkParam('testnet')).toEqual({ ok: true, network: 'testnet' });
  });

  it.each(['Testnet', 'futurenet', 'all'])('rejects %j', (value) => {
    expect(parseNetworkParam(value)).toEqual({
      ok: false,
      message: `Invalid network "${value}" — expected one of mainnet, testnet.`,
    });
  });
});
