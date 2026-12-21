import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ANCHORS, CORRIDORS } from '@/constants/anchors';
import { badInput } from '@/lib/mcp/errors';
import { resolveCorridorRates } from '@/lib/api/rates-resolver';
import { getAnchorHealth } from '@/lib/stellar/anchors';
import type { AnchorRate, RateComparison } from '@/types';

export const ANCHOR_PASSES_TOOL_NAME = 'intel.anchor.passes';
export const ANCHORS_PASSING_TOOL_NAME = 'intel.anchors.passing';

const DEFAULT_MAX_DEVIATION_BPS = 500;

type AllowanceRate = AnchorRate & {
  marketDeviationBps?: number;
  offMarket?: boolean;
};

const _anchorPassesOutputSchema = z.object({
  anchor: z.string(),
  corridor: z.string(),
  maxDeviationBps: z.number(),
  passes: z.boolean(),
  code: z.string(),
  reasons: z.array(z.string()),
  checks: z.object({
    fairlyPriced: z.boolean(),
  }),
});
export type AnchorPassesOutput = z.infer<typeof _anchorPassesOutputSchema>;

function assessAnchor(
  anchorId: string,
  comparison: RateComparison,
  maxDeviationBps: number
): AnchorPassesOutput {
  const anchor = ANCHORS.find((a) => a.id === anchorId);
  if (!anchor) {
    return {
      anchor: anchorId,
      corridor: '',
      maxDeviationBps,
      passes: false,
      code: 'ANCHOR_UNKNOWN',
      reasons: [`Unknown anchor "${anchorId}"`],
      checks: { fairlyPriced: false },
    };
  }

  const rate = comparison.rates.find((r) => r.anchorId === anchorId) as AllowanceRate | undefined;
  const error = comparison.errors?.find((e) => e.anchorId === anchorId);

  if (!rate) {
    return {
      anchor: anchorId,
      corridor: '',
      maxDeviationBps,
      passes: false,
      code: 'PRICE_UNKNOWN',
      reasons: [error ? `${anchorId}: ${error.reason}` : `${anchorId}: no rate on corridor`],
      checks: { fairlyPriced: false },
    };
  }

  const deviation = rate.marketDeviationBps ?? 0;
  const fairlyPriced = Math.abs(deviation) <= maxDeviationBps;

  if (rate.offMarket) {
    return {
      anchor: anchorId,
      corridor: '',
      maxDeviationBps,
      passes: false,
      code: 'PRICE_OFF_MARKET',
      reasons: [`${anchorId}: off market`],
      checks: { fairlyPriced },
    };
  }

  if (!fairlyPriced) {
    return {
      anchor: anchorId,
      corridor: '',
      maxDeviationBps,
      passes: false,
      code: 'PRICE_OFF_MARKET',
      reasons: [
        `${anchorId}: market deviation ${deviation} bps exceeds tolerance ${maxDeviationBps} bps`,
      ],
      checks: { fairlyPriced: false },
    };
  }

  return {
    anchor: anchorId,
    corridor: '',
    maxDeviationBps,
    passes: true,
    code: '',
    reasons: [],
    checks: { fairlyPriced: true },
  };
}

const anchorPassesInput = {
  anchor: z.string().min(1).describe('Anchor id, e.g. aps'),
  corridor: z.string().min(1).describe('Corridor id, e.g. usdc-brl'),
  maxDeviationBps: z.coerce
    .number()
    .min(0, 'maxDeviationBps must be zero or greater')
    .default(DEFAULT_MAX_DEVIATION_BPS)
    .describe('Maximum allowed absolute market deviation in basis points; defaults to 500.'),
};

export async function handleAnchorPasses(args: {
  anchor: string;
  corridor: string;
  maxDeviationBps: number;
}): Promise<AnchorPassesOutput> {
  // Amount is not part of the agent-facing contract; the resolver requires one,
  // so a representative amount is used and the corridor comparison is what matters.
  const { comparison } = await resolveCorridorRates(args.corridor, '100');
  const outcome = assessAnchor(args.anchor, comparison, args.maxDeviationBps);
  return { ...outcome, corridor: args.corridor };
}

const _anchorsPassingOutputSchema = z.object({
  corridor: z.string(),
  passing: z.array(z.string()),
  failing: z.array(z.string()),
});
export type AnchorsPassingOutput = z.infer<typeof _anchorsPassingOutputSchema>;

const anchorsPassingInput = {
  corridor: z.string().min(1).describe('Corridor id, e.g. usdc-brl'),
};

export async function handleAnchorsPassing(args: {
  corridor: string;
}): Promise<AnchorsPassingOutput> {
  const corridor = CORRIDORS.find((c) => c.id === args.corridor);
  if (!corridor) {
    throw badInput(`Unknown corridor "${args.corridor}"`, 'UNKNOWN_CORRIDOR');
  }

  const { comparison } = await resolveCorridorRates(args.corridor, '100');
  const registered = ANCHORS.filter((a) => a.corridors.includes(args.corridor));

  const passing: string[] = [];
  const failing: string[] = [];

  for (const anchor of registered) {
    const health = getAnchorHealth(anchor.id);
    if (health?.degraded === true) {
      failing.push(anchor.id);
      continue;
    }
    const outcome = assessAnchor(anchor.id, comparison, DEFAULT_MAX_DEVIATION_BPS);
    if (outcome.passes) {
      passing.push(anchor.id);
    } else {
      failing.push(anchor.id);
    }
  }

  return { corridor: args.corridor, passing, failing };
}

export function registerAnchorPassesTool(server: McpServer): void {
  server.registerTool(
    ANCHOR_PASSES_TOOL_NAME,
    {
      title: 'Anchor passes allowance',
      description:
        'Reports whether an anchor is within the price allowance for a corridor, with the deviation check and failure reason.',
      inputSchema: anchorPassesInput,
    },
    async (args) => {
      try {
        const outcome = await handleAnchorPasses(args);
        return {
          isError: false,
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

export function registerAnchorsPassingTool(server: McpServer): void {
  server.registerTool(
    ANCHORS_PASSING_TOOL_NAME,
    {
      title: 'Anchors passing allowance',
      description:
        'Lists every anchor registered on a corridor split into passing and failing against the price allowance.',
      inputSchema: anchorsPassingInput,
    },
    async (args) => {
      try {
        const outcome = await handleAnchorsPassing(args);
        return {
          isError: false,
          content: [{ type: 'text', text: JSON.stringify(outcome, null, 2) }],
          structuredContent: outcome,
        };
      } catch (err) {
        const mcpErr = err as { code?: string; message: string };
        if (mcpErr.code === 'UNKNOWN_CORRIDOR') {
          return {
            isError: true,
            content: [{ type: 'text', text: `UNKNOWN_CORRIDOR: ${args.corridor}` }],
          };
        }
        const message = err instanceof Error ? err.message : 'Unknown error';
        return { isError: true, content: [{ type: 'text', text: message }] };
      }
    }
  );
}
