// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../lib/mcp/server';
import { CorridorAllowanceSchema, listPassingAnchors } from '../lib/mcp/tools/anchors-passing';

describe('intel.anchors.passing', () => {
  it('returns output that matches its schema', async () => {
    const result = await listPassingAnchors(
      { corridor: 'usdc-brl' },
      { store: null, resolveRates: async () => Promise.reject(new Error('offline')) }
    );

    expect(CorridorAllowanceSchema.parse(result)).toEqual(result);
    expect(result.passing.length + result.failing.length).toBeGreaterThan(0);
  });

  it('answers an unknown corridor with UNKNOWN_CORRIDOR', async () => {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const server = await createServer();
    const client = new Client({ name: 'test', version: '1.0.0' });
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);

    const result = await client.callTool({
      name: 'intel.anchors.passing',
      arguments: { corridor: 'usdc-zzz' },
    });

    expect(result.isError).toBe(true);
    const [first] = result.content as { text: string }[];
    expect(first?.text).toMatch(/^UNKNOWN_CORRIDOR:/);
    await client.close();
  });
});
