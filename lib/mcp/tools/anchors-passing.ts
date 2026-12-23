import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  evaluateCorridorAllowance,
  DEFAULT_ALLOWANCE_THRESHOLDS,
  UnknownCorridorError,
  type AllowanceDeps,
  type CorridorAllowance,
} from '@/lib/reputation/allowance';
import { AllowanceVerdictSchema } from './anchor-passes';

export const ANCHORS_PASSING_TOOL_NAME = 'intel.anchors.passing';

const inputShape = {
  corridor: z.string().min(1).describe('Corridor id as listed by intel.corridors, e.g. usdc-brl'),
  maxStalenessSeconds: z
    .number()
    .int()
    .min(60)
    .max(604800)
    .optional()
    .describe('How old the health check may be. Default 3600.'),
  maxDeviationBps: z
    .number()
    .int()
    .min(0)
    .max(10000)
    .optional()
    .describe('How far a quote may sit from the market rate, in basis points. Default 500.'),
};

export const CorridorAllowanceSchema = z.object({
  corridor: z.string(),
  evaluatedAt: z.string(),
  thresholds: z.object({ maxStalenessSeconds: z.number(), maxDeviationBps: z.number() }),
  passing: z.array(AllowanceVerdictSchema),
  failing: z.array(AllowanceVerdictSchema),
});

export interface ListPassingAnchorsArgs {
  corridor: string;
  maxStalenessSeconds?: number | undefined;
  maxDeviationBps?: number | undefined;
}

export async function listPassingAnchors(
  args: ListPassingAnchorsArgs,
  deps: AllowanceDeps = {}
): Promise<CorridorAllowance> {
  return evaluateCorridorAllowance(
    args.corridor,
    {
      maxStalenessSeconds:
        args.maxStalenessSeconds ?? DEFAULT_ALLOWANCE_THRESHOLDS.maxStalenessSeconds,
      maxDeviationBps: args.maxDeviationBps ?? DEFAULT_ALLOWANCE_THRESHOLDS.maxDeviationBps,
    },
    deps
  );
}

export function registerAnchorsPassingTool(server: McpServer): void {
  server.registerTool(
    ANCHORS_PASSING_TOOL_NAME,
    {
      title: 'Anchors passing',
      description:
        'Anchors on a corridor that pass the cash-out allowance check right now, best priced first, and the ones that fail with their reasons. Use it to choose whom to pay; re-check the chosen anchor with intel.anchor.passes just before paying.',
      inputSchema: inputShape,
      outputSchema: CorridorAllowanceSchema.shape,
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        const result = CorridorAllowanceSchema.parse(await listPassingAnchors(args));
        return {
          content: [{ type: 'text', text: JSON.stringify(result) }],
          structuredContent: result,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const text = err instanceof UnknownCorridorError ? `UNKNOWN_CORRIDOR: ${message}` : message;
        return { isError: true, content: [{ type: 'text', text }] };
      }
    }
  );
}
