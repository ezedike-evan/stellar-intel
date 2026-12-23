// @vitest-environment node
import { describe, it, expect, beforeAll } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../lib/mcp/server';

/**
 * The declaration an agent reads before calling: pinned so a rename or a dropped
 * field is a deliberate change.
 */
const TOOLS = [
  { name: 'intel.anchor.passes', required: ['anchor'], says: /allowance/i },
  { name: 'intel.anchors.passing', required: ['corridor'], says: /allowance/i },
  { name: 'intel.record.contract', required: [], says: /contract/i },
] as const;

describe('allowance and record tool declarations', () => {
  let client: Client;

  beforeAll(async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const server = await createServer();
    client = new Client({ name: 'test', version: '1.0.0' });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  });

  it.each(TOOLS)('declares $name', async ({ name, required, says }) => {
    const listed = (await client.listTools()).tools.filter((t) => t.name === name);
    expect(listed).toHaveLength(1);
    const tool = listed[0]!;
    expect(tool.description).toMatch(says);
    expect(tool.outputSchema?.type).toBe('object');
    expect(tool.inputSchema.required ?? []).toEqual([...required]);
  });

  it.each(TOOLS.filter((t) => t.required.length > 0))(
    'answers $name with an error result when an argument is missing',
    async ({ name }) => {
      const result = await client.callTool({ name, arguments: {} });
      expect(result.isError).toBe(true);
    }
  );

  it('refuses an unknown anchor with reasons rather than an error', async () => {
    const result = await client.callTool({
      name: 'intel.anchor.passes',
      arguments: { anchor: 'no-such-anchor' },
    });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toMatchObject({
      passes: false,
      reasons: [{ code: 'ANCHOR_UNKNOWN', detail: expect.any(String) }],
    });
  });

  it('gives the testnet record contract id', async () => {
    const result = await client.callTool({
      name: 'intel.record.contract',
      arguments: {},
    });
    const info = result.structuredContent as { network: string; contractId: string | null };
    expect(['testnet', 'mainnet']).toContain(info.network);
    if (info.network === 'testnet') expect(info.contractId).toMatch(/^C[A-Z2-7]{55}$/);
  });
});
