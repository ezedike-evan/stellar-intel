import { describe, it, expect, vi, afterEach } from 'vitest';
import { TESTNET_ORACLE_CONTRACT_ID } from '@/lib/oracle/deployment';

const seen = vi.hoisted(() => ({ urls: [] as string[], contracts: [] as string[] }));

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  return {
    ...actual,
    Contract: class extends actual.Contract {
      constructor(id: string) {
        super(id);
        seen.contracts.push(id);
      }
    },
    rpc: {
      ...actual.rpc,
      Server: class {
        constructor(url: string) {
          seen.urls.push(url);
        }
        async simulateTransaction() {
          return { result: { retval: actual.nativeToScVal(1, { type: 'u32' }) } };
        }
      },
    },
  };
});

import { listAnchors } from '@/lib/oracle/read';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('record reads on a mainnet site', () => {
  it('target the testnet record while there is no mainnet one', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', 'mainnet');
    vi.stubEnv('NEXT_PUBLIC_ORACLE_RECORD_NETWORK', '');
    vi.stubEnv('ORACLE_CONTRACT_ID', '');
    vi.stubEnv('SOROBAN_RPC_URL', undefined);
    vi.stubEnv('STELLAR_NETWORK_PASSPHRASE', undefined);

    await listAnchors();

    expect(seen.urls).toEqual(['https://soroban-testnet.stellar.org']);
    expect(seen.contracts).toEqual([TESTNET_ORACLE_CONTRACT_ID]);
  });
});
