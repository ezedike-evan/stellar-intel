import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { ANCHORS } from '@/constants/anchors';
import {
  evaluateAllowance,
  loadAllowanceRecord,
  DEFAULT_ALLOWANCE_THRESHOLDS,
  type AllowanceDeps,
  type AllowanceVerdict,
} from '@/lib/reputation/allowance';

export const ANCHOR_PASSES_TOOL_NAME = 'intel.anchor.passes';

const inputShape = {
  anchor: z.string().min(1).describe('Anchor id, home domain or service domain (any case)'),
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

const statusSchema = z.enum(['ok', 'degraded', 'down', 'unknown']);
const thresholdsSchema = z.object({
  maxStalenessSeconds: z.number(),
  maxDeviationBps: z.number(),
});

export const AllowanceVerdictSchema = z.object({
  anchorId: z.string(),
  passes: z.boolean(),
  reasons: z.array(
    z.object({
      code: z.enum([
        'ANCHOR_UNKNOWN',
        'ANCHOR_UNHEALTHY',
        'RECORD_STALE',
        'PRICE_REJECTED',
        'PRICE_OFF_MARKET',
        'PRICE_UNKNOWN',
      ]),
      detail: z.string(),
    })
  ),
  checks: z.object({ clean: z.boolean(), fresh: z.boolean(), fairlyPriced: z.boolean() }),
  record: z
    .object({
      anchorId: z.string(),
      status: statusSchema,
      checkedAt: z.string().nullable(),
      priceDeviationBps: z.number().nullable(),
      priceCorridor: z.string().nullable(),
      quoteRejected: z.string().optional(),
    })
    .nullable(),
  thresholds: thresholdsSchema,
  evaluatedAt: z.string(),
  source: z.literal('offchain'),
});

export interface CheckAnchorPassesArgs {
  anchor: string;
  maxStalenessSeconds?: number | undefined;
  maxDeviationBps?: number | undefined;
}

/** An unknown anchor is a structured "no", not an error. */
export async function checkAnchorPasses(
  args: CheckAnchorPassesArgs,
  deps: AllowanceDeps = {}
): Promise<AllowanceVerdict> {
  const wanted = args.anchor.trim().toLowerCase();
  const anchor = ANCHORS.find((a) =>
    [a.id, a.homeDomain, a.serviceDomain].some((v) => v?.toLowerCase() === wanted)
  );
  const record = anchor ? await loadAllowanceRecord(anchor.id, {}, deps) : null;
  return evaluateAllowance(
    anchor?.id ?? args.anchor,
    record,
    {
      maxStalenessSeconds:
        args.maxStalenessSeconds ?? DEFAULT_ALLOWANCE_THRESHOLDS.maxStalenessSeconds,
      maxDeviationBps: args.maxDeviationBps ?? DEFAULT_ALLOWANCE_THRESHOLDS.maxDeviationBps,
    },
    deps.now?.() ?? Date.now()
  );
}

export function registerAnchorPassesTool(server: McpServer): void {
  server.registerTool(
    ANCHOR_PASSES_TOOL_NAME,
    {
      title: 'Anchor passes',
      description:
        'Whether an anchor passes the cash-out allowance check right now: its health record is clean, fresh and fairly priced. Returns passes, the reasons it fails (ANCHOR_UNKNOWN, ANCHOR_UNHEALTHY, RECORD_STALE, PRICE_OFF_MARKET, PRICE_UNKNOWN) and the record it judged. Never pay an anchor for which passes is false.',
      inputSchema: inputShape,
      outputSchema: AllowanceVerdictSchema.shape,
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        const verdict = AllowanceVerdictSchema.parse(await checkAnchorPasses(args));
        return {
          content: [{ type: 'text', text: JSON.stringify(verdict) }],
          structuredContent: verdict,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return { isError: true, content: [{ type: 'text', text: message }] };
      }
    }
  );
}
