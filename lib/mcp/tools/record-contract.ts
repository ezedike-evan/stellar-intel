import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { getRecordContractInfo } from '@/lib/oracle/record-info';

export const RECORD_CONTRACT_TOOL_NAME = 'intel.record.contract';

const ReadFunctionSchema = z.object({
  name: z.string(),
  args: z.string(),
  returns: z.string(),
});

export const RecordContractInfoSchema = z.object({
  network: z.enum(['mainnet', 'testnet']),
  contractId: z.string().nullable(),
  deployedAt: z.string().nullable(),
  overridden: z.boolean(),
  rpcUrl: z.string(),
  networkPassphrase: z.string(),
  explorerUrl: z.string().nullable(),
  readFunctions: z.array(ReadFunctionSchema),
  verify: z.object({
    cli: z.string().nullable(),
    steps: z.array(z.string()),
  }),
  note: z.string().nullable(),
});

export type RecordContractInfoOutput = z.infer<typeof RecordContractInfoSchema>;

export function registerRecordContractTool(server: McpServer): void {
  server.registerTool(
    RECORD_CONTRACT_TOOL_NAME,
    {
      title: 'Record contract',
      description:
        "Where the on-chain anchor health record lives (network, contract id, RPC) and how to read it yourself, so you can verify Stellar Intel's answers without trusting its API.",
      inputSchema: {},
      outputSchema: RecordContractInfoSchema.shape,
      annotations: { readOnlyHint: true },
    },
    async () => {
      // Parsing keeps the answer and its published schema from drifting apart.
      const info: RecordContractInfoOutput =
        RecordContractInfoSchema.parse(getRecordContractInfo());
      return {
        content: [{ type: 'text', text: JSON.stringify(info) }],
        structuredContent: info,
      };
    }
  );
}
