import {
  evaluateCorridorAllowance,
  DEFAULT_ALLOWANCE_THRESHOLDS,
  UnknownCorridorError,
} from '@/lib/reputation/allowance';
import { GraphQLError } from 'graphql';
import {
  ANCHORS,
  getAnchorById,
  getAnchorsByCorridorId,
  getAnchorHealth,
  getDegradedAnchorIds,
  isAnchorDegraded,
  isValidCorridorId,
  recordedCorridorIds,
} from '@/lib/stellar/anchors';
import { resolveCorridorRates } from '@/lib/api/rates-resolver';
import { getPublisherHealth, getMetricsSnapshot } from '@/lib/metrics';
import { IntentSchema, createOfframpIntent } from '@/lib/intent/offramp';
import { AMOUNT_PATTERN } from '@/lib/patterns';
import { hasScope } from '@/lib/auth/api-keys';
import { tryGetReputationStore } from '@/lib/reputation/store';
import { buildExecutionSlaReport } from '@/lib/reputation/execution-sla';
import { getLogger } from '@/lib/logger';
import type { GraphQLContext } from '@/lib/graphql/context';
import type { Anchor, AnchorRate } from '@/types';
import type { Intent } from '@/lib/intent/hash';
import type { OutcomeLogRow } from '@/types/reputation';

// ─── Shared field resolvers ────────────────────────────────────────────────────

function toGraphAnchor(anchor: Anchor) {
  return { ...anchor, degraded: isAnchorDegraded(anchor.id) };
}

function toGraphRate(rate: AnchorRate) {
  return {
    ...rate,
    updatedAt: rate.updatedAt.toISOString(),
    expiresAt: rate.expiresAt ? rate.expiresAt.toISOString() : null,
  };
}

// ─── Query ──────────────────────────────────────────────────────────────────────

function resolveAnchor(_root: unknown, args: { id: string }) {
  try {
    return toGraphAnchor(getAnchorById(args.id));
  } catch {
    return null;
  }
}

function resolveAnchors(_root: unknown, args: { corridorId?: string | null }) {
  const anchors = args.corridorId ? getAnchorsByCorridorId(args.corridorId) : ANCHORS;
  return anchors.map(toGraphAnchor);
}

async function resolvePassing(
  _root: unknown,
  args: { corridor: string; maxStalenessSeconds?: number | null; maxDeviationBps?: number | null }
) {
  const bad = (message: string) =>
    new GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } });

  const maxStalenessSeconds =
    args.maxStalenessSeconds ?? DEFAULT_ALLOWANCE_THRESHOLDS.maxStalenessSeconds;
  const maxDeviationBps = args.maxDeviationBps ?? DEFAULT_ALLOWANCE_THRESHOLDS.maxDeviationBps;
  if (maxStalenessSeconds < 60 || maxStalenessSeconds > 604800) {
    throw bad('maxStalenessSeconds must be from 60 to 604800');
  }
  if (maxDeviationBps < 0 || maxDeviationBps > 10000) {
    throw bad('maxDeviationBps must be from 0 to 10000');
  }

  try {
    return await evaluateCorridorAllowance(args.corridor, { maxStalenessSeconds, maxDeviationBps });
  } catch (err) {
    if (err instanceof UnknownCorridorError) throw bad(err.message);
    throw err;
  }
}

async function resolveRates(
  _root: unknown,
  args: { corridor: string; amount?: string | null; forceRefresh?: boolean | null }
) {
  if (!isValidCorridorId(args.corridor)) {
    throw new GraphQLError(`Unknown corridor: "${args.corridor}"`, {
      extensions: { code: 'BAD_USER_INPUT' },
    });
  }

  const amount = args.amount ?? '100';
  if (!AMOUNT_PATTERN.test(amount) || Number(amount) <= 0) {
    throw new GraphQLError('amount must be a positive decimal string', {
      extensions: { code: 'BAD_USER_INPUT' },
    });
  }

  // `forceRefresh` is accepted so existing queries still validate, but ignored:
  // honouring it would let an unauthenticated caller bypass the shared cache and
  // fan out to every anchor on each call.
  const { comparison } = await resolveCorridorRates(args.corridor, amount, {
    forceRefresh: false,
  });

  return { ...comparison, rates: comparison.rates.map(toGraphRate) };
}

function resolveHealth() {
  const degradedAnchors = getDegradedAnchorIds().map((anchorId) => {
    const health = getAnchorHealth(anchorId);
    return {
      anchorId,
      degraded: true,
      lastCheckedAt: health?.lastCheckedAt ?? null,
      lastStatus: health?.lastStatus ?? null,
    };
  });

  const publisher = getPublisherHealth();
  const { ratesCache } = getMetricsSnapshot();

  return { degradedAnchors, publisher, ratesCache };
}

async function resolveAnchorSla(
  _root: unknown,
  args: { anchorId: string; corridorId?: string | null }
) {
  const anchor = ANCHORS.find((a) => a.id === args.anchorId);
  if (!anchor) return null;

  const { anchorId, corridorId } = args;
  if (corridorId && !recordedCorridorIds(anchor).includes(corridorId)) {
    throw new GraphQLError(`Anchor "${anchorId}" does not serve corridor "${corridorId}"`, {
      extensions: { code: 'BAD_USER_INPUT' },
    });
  }

  // `query` leaves out unattested rows by default, as the REST route does. GraphQL
  // copies a thrown message into the response, so a driver error is logged here
  // rather than passed on.
  let rows: OutcomeLogRow[];
  try {
    const store = tryGetReputationStore();
    rows = store ? await store.query({ anchorId, direction: 'withdraw' }) : [];
  } catch (error) {
    getLogger('api.graphql').error({
      event: 'graphql_anchor_sla_error',
      anchorId,
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    throw new GraphQLError('Could not load the execution SLA', {
      extensions: { code: 'INTERNAL_ERROR' },
    });
  }

  return buildExecutionSlaReport(rows, anchorId, corridorId ? { corridor: corridorId } : {});
}

// ─── Mutation ─────────────────────────────────────────────────────────────────

async function resolveSubmitOfframpIntent(
  _root: unknown,
  args: {
    input: {
      sourceAsset: string;
      destinationAsset: string;
      amount: string;
      sender: string;
      recipient: string;
    };
  },
  ctx: GraphQLContext
) {
  if (!hasScope(ctx.caller.scopes, 'intents:write')) {
    throw new GraphQLError('This call needs the "intents:write" scope', {
      extensions: { code: 'FORBIDDEN' },
    });
  }

  const parsed = IntentSchema.safeParse({ type: 'offramp', ...args.input });
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new GraphQLError(first?.message ?? 'Invalid intent payload', {
      extensions: { code: 'BAD_USER_INPUT' },
    });
  }

  const result = await createOfframpIntent(parsed.data as Intent);
  if (!result.ok) {
    throw new GraphQLError(result.message, { extensions: { code: result.code } });
  }
  return result.response;
}

export const resolvers = {
  Query: {
    anchor: resolveAnchor,
    anchors: resolveAnchors,
    rates: resolveRates,
    passing: resolvePassing,
    health: resolveHealth,
    anchorSla: resolveAnchorSla,
  },
  Mutation: {
    submitOfframpIntent: resolveSubmitOfframpIntent,
  },
};
