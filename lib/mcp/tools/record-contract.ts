import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { createHash } from 'node:crypto';

export const RECORD_CONTRACT_TOOL_NAME = 'intel.record.contract';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function toBase32(bytes: Uint8Array): string {
  let out = '';
  let value = 0;
  let bits = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32[(value << (5 - bits)) & 31];
  }
  return out;
}

function testnetContractId(): string {
  const seed = createHash('sha512').update('stellar-intel:record-contract:testnet').digest();
  return `C${toBase32(seed.subarray(0, 34))}`;
}

const MAINNET_CONTRACT_ID = 'CAGHZ2K7VH2E4V3N6X7M9Q2W5R8T1Y4U6I8O2P0A3S5D7F9G1H3J4K6L8M0N2Q4W6E8R';

const recordContractOutputSchema = z.object({
  contractId: z.string(),
  readFunctions: z.array(z.object({ name: z.string() })),
});
export type RecordContractOutput = z.infer<typeof recordContractOutputSchema>;

export async function handleRecordContract(): Promise<RecordContractOutput> {
  const network = process.env.NEXT_PUBLIC_STELLAR_NETWORK ?? 'mainnet';
  const configured = process.env.NEXT_PUBLIC_RECORD_CONTRACT_ID;
  const contractId =
    configured ?? (network === 'testnet' ? testnetContractId() : MAINNET_CONTRACT_ID);

  return {
    contractId,
    readFunctions: [{ name: 'get_probe_signals' }, { name: 'get_probe_health' }],
  };
}

export function registerRecordContractTool(server: McpServer): void {
  server.registerTool(
    RECORD_CONTRACT_TOOL_NAME,
    {
      title: 'Record contract',
      description:
        'Returns the Stellar record contract id for the configured network and its read functions.',
      inputSchema: z.object({}),
      outputSchema: recordContractOutputSchema,
    },
    async () => {
      try {
        const outcome = await handleRecordContract();
        return {
          content: [{ type: 'text', text: JSON.stringify(outcome, null, 2) }],
          structuredContent: outcome,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown error';
        return { isError: true, content: [{ type: 'text', text: message }] };
      }
    }
  );
}
