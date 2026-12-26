import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from '@/lib/mcp/server';
import { RECORD_CONTRACT_TOOL_NAME } from '@/packages/mcp/src/tools/record-contract';
import {
  MAINNET_ORACLE_CONTRACT_ID,
  TESTNET_ORACLE_CONTRACT_ID,
  TESTNET_ORACLE_DEPLOYED_AT,
} from '@/lib/oracle/deployment';
import { RECORD_READ_FUNCTIONS, getRecordContractInfo } from '@/lib/oracle/record-info';
import { resolveReadDefaults } from '@/lib/oracle/read';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('getRecordContractInfo: testnet', () => {
  it('returns the recorded testnet deployment and a command that reads it', () => {
    vi.stubEnv('ORACLE_CONTRACT_ID', '');
    vi.stubEnv('SOROBAN_RPC_URL', '');

    const info = getRecordContractInfo('testnet');

    expect(info.network).toBe('testnet');
    expect(info.contractId).toBe(TESTNET_ORACLE_CONTRACT_ID);
    expect(info.deployedAt).toBe(TESTNET_ORACLE_DEPLOYED_AT);
    expect(info.overridden).toBe(false);
    expect(info.note).toBeNull();
    expect(info.explorerUrl).toBe(
      `https://stellar.expert/explorer/testnet/contract/${TESTNET_ORACLE_CONTRACT_ID}`
    );
    expect(info.rpcUrl).toBe(resolveReadDefaults('testnet').rpcUrl);
    expect(info.networkPassphrase).toBe('Test SDF Network ; September 2015');
    expect(info.verify.cli).toContain(`--id ${TESTNET_ORACLE_CONTRACT_ID}`);
    expect(info.verify.cli).toContain(`--rpc-url ${info.rpcUrl}`);
    expect(info.verify.cli).toContain('--network-passphrase "Test SDF Network ; September 2015"');
    expect(info.verify.cli).toContain('-- get_probe_signals --anchor_id zeam');
    expect(info.verify.steps).toHaveLength(3);
  });

  it("follows the record's network, not the site's, when none is given", () => {
    vi.stubEnv('ORACLE_CONTRACT_ID', '');
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', 'mainnet');
    vi.stubEnv('NEXT_PUBLIC_ORACLE_RECORD_NETWORK', '');

    const info = getRecordContractInfo();

    expect(info.network).toBe('testnet');
    expect(info.contractId).toBe(TESTNET_ORACLE_CONTRACT_ID);

    vi.stubEnv('NEXT_PUBLIC_ORACLE_RECORD_NETWORK', 'mainnet');
    expect(getRecordContractInfo().network).toBe('mainnet');
  });

  it('never returns a private RPC override', () => {
    vi.stubEnv('SOROBAN_RPC_URL', 'https://private.example/rpc?key=secret');

    const info = getRecordContractInfo('testnet');

    expect(JSON.stringify(info)).not.toContain('secret');
    expect(info.rpcUrl).toBe(resolveReadDefaults('testnet').rpcUrl);
  });
});

describe('getRecordContractInfo: mainnet', () => {
  it('reports no deployment, without throwing, while none is recorded', () => {
    // The committed .deployments/mainnet.json is empty on this branch.
    expect(MAINNET_ORACLE_CONTRACT_ID).toBe('');
    vi.stubEnv('ORACLE_CONTRACT_ID', '');

    const info = getRecordContractInfo('mainnet');

    expect(info.network).toBe('mainnet');
    expect(info.contractId).toBeNull();
    expect(info.deployedAt).toBeNull();
    expect(info.explorerUrl).toBeNull();
    expect(info.verify.cli).toBeNull();
    expect(info.note).toBe('No mainnet deployment is recorded yet.');
    expect(info.networkPassphrase).toBe('Public Global Stellar Network ; September 2015');
    expect(info.readFunctions).toBe(RECORD_READ_FUNCTIONS);
  });

  it('points the explorer at the public network once a contract is supplied', () => {
    vi.stubEnv('ORACLE_CONTRACT_ID', 'CMAINNETEXAMPLE');

    const info = getRecordContractInfo('mainnet');

    expect(info.contractId).toBe('CMAINNETEXAMPLE');
    expect(info.explorerUrl).toBe(
      'https://stellar.expert/explorer/public/contract/CMAINNETEXAMPLE'
    );
    expect(info.note).toBeNull();
  });
});

describe('getRecordContractInfo: ORACLE_CONTRACT_ID override', () => {
  it('returns the override, marks it, and drops the recorded date', () => {
    vi.stubEnv('ORACLE_CONTRACT_ID', 'COTHERCONTRACT');

    const info = getRecordContractInfo('testnet');

    expect(info.contractId).toBe('COTHERCONTRACT');
    expect(info.overridden).toBe(true);
    expect(info.deployedAt).toBeNull();
    expect(info.verify.cli).toContain('--id COTHERCONTRACT');
  });

  it('is not an override when it equals the recorded id', () => {
    vi.stubEnv('ORACLE_CONTRACT_ID', TESTNET_ORACLE_CONTRACT_ID);

    const info = getRecordContractInfo('testnet');

    expect(info.overridden).toBe(false);
    expect(info.deployedAt).toBe(TESTNET_ORACLE_DEPLOYED_AT);
  });
});

describe('RECORD_READ_FUNCTIONS', () => {
  it('lists the four read entry points', () => {
    expect(RECORD_READ_FUNCTIONS.map((f) => f.name)).toEqual([
      'list_anchors',
      'get_probe_signals',
      'get_corridor_rate',
      'contract_version',
    ]);
  });

  it('only names functions the contract really has, so the list cannot drift', () => {
    const source = readFileSync(join(process.cwd(), 'contracts/reputation/src/lib.rs'), 'utf8');

    for (const { name } of RECORD_READ_FUNCTIONS) {
      expect(source, `contracts/reputation/src/lib.rs has no "pub fn ${name}"`).toMatch(
        new RegExp(`pub fn ${name}\\b`)
      );
    }
  });
});

describe('intel.record.contract over MCP', () => {
  it('answers a tools/call on a testnet-configured server with the testnet id and a verify command', async () => {
    vi.stubEnv('NEXT_PUBLIC_STELLAR_NETWORK', 'testnet');
    vi.stubEnv('ORACLE_CONTRACT_ID', '');

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = await createServer();
    await server.connect(serverTransport);
    const client = new Client({ name: 'record-contract-test', version: '0.0.0' });
    await client.connect(clientTransport);

    try {
      const tools = await client.listTools();
      const tool = tools.tools.find((t) => t.name === RECORD_CONTRACT_TOOL_NAME);
      expect(tool?.annotations?.readOnlyHint).toBe(true);
      expect(tool?.inputSchema.required ?? []).toEqual([]);

      const result = await client.callTool({ name: RECORD_CONTRACT_TOOL_NAME, arguments: {} });

      expect(result.isError).toBeFalsy();
      const structured = result.structuredContent as ReturnType<typeof getRecordContractInfo>;
      expect(structured.network).toBe('testnet');
      expect(structured.contractId).toBe(TESTNET_ORACLE_CONTRACT_ID);
      expect(structured.verify.cli).toContain(TESTNET_ORACLE_CONTRACT_ID);
      expect(structured.readFunctions.map((f) => f.name)).toContain('get_probe_signals');
    } finally {
      await client.close();
      await server.close();
    }
  });
});
