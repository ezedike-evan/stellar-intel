import { NextRequest, NextResponse } from 'next/server';
import type pino from 'pino';
import { withRequestLogger } from '@/lib/logger';
import { isFlag } from '@/lib/flags';
import { enforceRateLimit } from '@/lib/api/response';
import { checkDurableStore } from '@/lib/api/store-guard';
import { getReputationStore } from '@/lib/reputation/store';
import {
  getStandingAuthorizationStore,
  type StandingExecutionRecord,
} from '@/lib/recurring/authorization-store';
import { computeAuthorizationState } from '@/lib/recurring/due';
import type { ExecutionSettlement } from '@/types/recurring';
import type { ApiError } from '@/types';

export const runtime = 'nodejs';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Outcome-log lookups per request: only the newest executions are joined (REC012). */
const MAX_SETTLEMENT_LOOKUPS = 50;

function notFound(): NextResponse {
  return NextResponse.json<ApiError>({ code: 'NOT_FOUND', message: 'Not found' }, { status: 404 });
}

type ExecutionWithSettlement = StandingExecutionRecord & {
  settlement: ExecutionSettlement | null;
};

function hasDurableStore(): boolean {
  try {
    return checkDurableStore() === null;
  } catch {
    return false;
  }
}

/**
 * Joins each confirmed execution to the outcome row stored under the intent hash
 * the user signed. Settlement is optional detail: with no durable store, past the
 * newest MAX_SETTLEMENT_LOOKUPS executions, or when a lookup fails, the execution
 * gets `settlement: null` and the read still succeeds.
 */
async function attachSettlements(
  authorizationId: string,
  executions: StandingExecutionRecord[],
  logger: pino.Logger
): Promise<ExecutionWithSettlement[]> {
  if (!hasDurableStore()) return executions.map((exec) => ({ ...exec, settlement: null }));

  const newest = new Set(
    [...executions]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, MAX_SETTLEMENT_LOOKUPS)
      .map((exec) => exec.id)
  );

  let failed = 0;
  const joined = await Promise.all(
    executions.map(async (exec): Promise<ExecutionWithSettlement> => {
      if (exec.status !== 'confirmed' || !newest.has(exec.id)) return { ...exec, settlement: null };
      try {
        const [row] = await getReputationStore().query({
          intentHash: exec.intentHash,
          includeUnattested: true,
        });
        const settlement: ExecutionSettlement | null = row
          ? {
              outcome: row.outcome,
              deliveredAmount: row.deliveredAmount,
              reconciledAt: row.reconciledAt,
              stellarTransactionId: row.stellarTransactionId,
            }
          : null;
        return { ...exec, settlement };
      } catch {
        failed += 1;
        return { ...exec, settlement: null };
      }
    })
  );

  if (failed > 0) {
    logger.warn({ event: 'standing_settlement_lookup_failed', id: authorizationId, failed });
  }
  return joined;
}

// ─── GET /api/recurring/[id] ──────────────────────────────────────────────────
//
// Reads one standing authorization back with its computed state and execution
// history (REC007). Each confirmed execution carries the settlement recorded in
// the reputation outcome log under its intent hash, or null (REC012). The UUID
// is the read capability. The signature is never returned.

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  if (!isFlag('recurringIntents')) return notFound();

  return withRequestLogger(request, 'api.recurring.read', async (logger) => {
    const limited = await enforceRateLimit(request, {
      bucket: 'api.recurring.read',
      maxRequests: 60,
    });
    if (limited) return limited;

    const { id } = await params;
    if (!UUID_PATTERN.test(id)) return notFound();

    const store = getStandingAuthorizationStore();
    const record = await store.get(id);
    if (!record) return notFound();

    const executions = await store.listExecutions(id);
    const state = computeAuthorizationState(record, executions, new Date());

    logger.info({
      event: 'standing_authorization_read',
      id: record.id,
      corridorId: record.authorization.terms.corridorId,
      period: record.authorization.terms.period,
    });

    return NextResponse.json({
      id: record.id,
      termsHash: record.termsHash,
      terms: record.authorization.terms,
      status: record.status,
      state,
      executions: await attachSettlements(record.id, executions, logger),
    });
  });
}
