// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../lib/mcp/server';

async function connect() {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = await createServer();
  const client = new Client({ name: 'test', version: '1.0.0' });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

describe('intel.allowance.check-before-pay', () => {
  it('is listed beside the other prompts with three required arguments', async () => {
    const { prompts } = await (await connect()).listPrompts();
    expect(prompts).toHaveLength(3);
    const prompt = prompts.find((p) => p.name === 'intel.allowance.check-before-pay');
    expect(prompt?.arguments?.map((a) => [a.name, a.required])).toEqual([
      ['from', true],
      ['to', true],
      ['amount', true],
    ]);
  });

  it('shortlists, then quotes, then re-checks', async () => {
    const result = await (
      await connect()
    ).getPrompt({
      name: 'intel.allowance.check-before-pay',
      arguments: { from: 'USDC', to: 'BRL', amount: '100' },
    });
    const text = (result.messages[0]!.content as { text: string }).text;

    expect(text).toContain('corridor="usdc-brl"');
    const at = ['intel.anchors.passing', 'intel.offramp.quote', 'intel.anchor.passes'].map((tool) =>
      text.indexOf(tool)
    );
    expect(at[0]).toBeGreaterThan(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });
});
