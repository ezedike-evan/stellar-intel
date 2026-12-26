import { NextRequest, NextResponse } from 'next/server';
import {
  runBatch,
  resolveNetwork,
  isOverrideEnabled,
  DEFAULT_BATCH_SIZE,
  type BatchConfig,
  type BatchResult,
  type QueryExecutor,
  type ProbeCoverageSummary,
} from '@stellarintel/publisher';
import { withLoggerContext } from '@/lib/logger';
import { checkCronAuth } from '@/lib/api/cron-auth';
import { checkDurableStore } from '@/lib/api/store-guard';
import { acquireLease, releaseLease } from '@/lib/reputation/lock';
import { recordPublisherError, recordPublisherRun } from '@/lib/metrics';
import { getPool } from '@/lib/reputation/pool';
import { getReputationStore } from '@/lib/reputation/store';
import { loadProbeCoverageReport } from '@/lib/reputation/probeCoverage';
import {
  recordNetwork,
  resolveOracleContractId,
  TESTNET_ORACLE_CONTRACT_ID,
} from '@/lib/oracle/deployment';
import { deriveAllCorridorRates } from '@/lib/oracle/corridor-rate';
import { deriveCorridorMetrics } from '@/lib/oracle/corridor-metrics';
import { mapOutcomeRow } from '@/lib/oracle/outcome-rows';
import { emitHealthChanges } from '@/lib/webhooks/health-diff';
import { emitStatusChanges } from '@/lib/webhooks/status-diff';
import { emitWebhookEvent } from '@/lib/webhooks/emit';
import { domainToAnchorIdForNetwork, probeRowsForNetwork } from '@/lib/reputation/network-filter';
import type { ProbeLedgerRow } from '@/types/reputation';

export const runtime = 'nodejs';
// Fluid Compute: allow the function to run for up to 5 minutes per tick so a
// large pending batch is not cut short by the default 10-second timeout.
export const maxDuration = 300;

const LOCK_KEY = 'publisher-tick';
// Outlives the function (`maxDuration`) so the lease cannot expire under a live run (#2528).
const LOCK_TTL_MS = (maxDuration + 60) * 1_000;

// Shares the one process-wide pool with the reputation store rather than
// opening a second one (Issue #906). The publisher's `QueryExecutor` is a
// function while the store's `SqlExecutor` is an object, so this adapts shape
// only — the underlying connections are the same.
function getExecutor(): QueryExecutor {
  const activePool = getPool();
  return (sql, params) => activePool.query(sql, params as unknown[]);
}

/**
 * Probe coverage for the gate, or `null` when it cannot be read.
 *
 * `null` is a refusal on mainnet, so a store that is down fails closed rather
 * than publishing against an unknown probe history. On testnet the gate never
 * consults this, so a missing store there is not an error.
 */
async function loadCoverage(): Promise<ProbeCoverageSummary | null> {
  try {
    return await loadProbeCoverageReport(getReputationStore());
  } catch {
    return null;
  }
}

/**
 * Corridor rates derived from settled outcomes (#961).
 *
 * `deriveAllCorridorRates` and the contract's `publish_corridor_rate` both
 * shipped under #810 and were connected by nothing, so no rate has ever
 * reached the chain. This is the wire.
 *
 * Reads the whole reconciled log rather than just this tick's rows: a rate is a
 * block-level aggregate, not a per-row fact, and a tick that publishes two
 * outcomes should still derive its rate from every settlement available.
 */
async function loadCorridorRates() {
  try {
    const { rows } = await getExecutor()(
      `SELECT anchor_id, corridor, outcome, quoted_rate, delivered_rate, quoted_amount,
              delivered_amount, settle_seconds, reconciled_at
         FROM outcome_log
        WHERE reconciled_at IS NOT NULL
          AND attested = TRUE
          AND direction = 'withdraw'
        ORDER BY reconciled_at DESC
        LIMIT 5000`
    );
    return deriveAllCorridorRates(rows.map((r) => mapOutcomeRow(r as Record<string, unknown>)));
  } catch {
    // A rate is a best-effort refresh of a value the next tick overwrites.
    // Failing the whole tick over it would strand outcomes that did publish.
    return [];
  }
}

/**
 * Per-anchor corridor metrics derived from settled outcomes (#1401).
 *
 * Same shape as {@link loadCorridorRates}: the same rows, read for the whole
 * block rather than only the rows this tick published, and a failure is "no
 * metrics this tick" rather than a failed tick. The raw rows are mapped from
 * `pg`'s snake_case first - the derivation is written against `OutcomeLogRow`.
 */
async function loadCorridorMetrics() {
  try {
    const { rows } = await getExecutor()(
      `SELECT anchor_id, corridor, outcome, quoted_rate, delivered_rate, settle_seconds
         FROM outcome_log
        WHERE reconciled_at IS NOT NULL
          AND attested = TRUE
          AND direction = 'withdraw'
        ORDER BY reconciled_at DESC
        LIMIT 5000`
    );
    return deriveCorridorMetrics(rows.map((r) => mapOutcomeRow(r as Record<string, unknown>)));
  } catch {
    // Metrics are overwritten next tick; failing the tick over them would
    // strand outcomes that did publish.
    return [];
  }
}

/**
 * Probe-derived signals for the publisher tick (#D070 / #785).
 *
 * Reads uptime + quote-latency + drift probe samples via the ReputationStore
 * rather than raw SQL so it reuses the same store abstraction the rest of the
 * app uses. A missing table or empty ledger is treated as "no data yet" — the
 * probe runner (D007) may not have run — and the batch will publish outcomes
 * only (empty-data path).
 */
async function loadProbeSamples(network: string): Promise<readonly ProbeLedgerRow[]> {
  try {
    const store = getReputationStore();
    const rows = await store.queryProbeSamples();
    // The testnet record also holds the mainnet anchors (see the map below).
    return network === 'testnet' ? rows : probeRowsForNetwork(rows, 'mainnet');
  } catch {
    return [];
  }
}

async function tick(): Promise<{ result: BatchResult; network: string; oracleContractId: string }> {
  const publisherSecret = process.env.PUBLISHER_SECRET;
  if (!publisherSecret) {
    throw new Error('PUBLISHER_SECRET is required for the publisher tick');
  }

  // Was three hardcoded testnet defaults here, while the CLI defaulted to
  // mainnet from the same env — the split #912 fixed everywhere except this
  // route. resolveNetwork throws when STELLAR_NETWORK is unset, which is the
  // point: the gate below cannot be trusted while a caller guesses the network.
  const network = resolveNetwork();

  // The recorded deployment for the network the tick publishes to. With no
  // mainnet oracle recorded yet, fall back to the testnet id rather than throw:
  // the gate below exists to refuse exactly "a mainnet run pointed at the
  // testnet contract" with a clear verdict, and a throw here would turn that
  // into a failing tick on every cron run instead.
  let oracleContractId: string;
  try {
    oracleContractId = resolveOracleContractId(undefined, network.network);
  } catch {
    oracleContractId = TESTNET_ORACLE_CONTRACT_ID;
  }

  const windowDays = process.env.PROBE_WINDOW_DAYS
    ? parseInt(process.env.PROBE_WINDOW_DAYS, 10)
    : undefined;

  const config: BatchConfig = {
    batchSize: process.env.BATCH_SIZE ? parseInt(process.env.BATCH_SIZE, 10) : DEFAULT_BATCH_SIZE,
    executor: getExecutor(),
    oracleContractId,
    networkPassphrase: network.networkPassphrase,
    publisherSecret,
    horizonUrl: network.horizonUrl,
    rpcUrl: network.rpcUrl,
    gate: {
      network: network.network,
      loadCoverage,
      overrideEnabled: isOverrideEnabled(),
      contractId: oracleContractId,
      testnetContractId: TESTNET_ORACLE_CONTRACT_ID,
    },
    loadCorridorRates,
    loadCorridorMetrics,
    probeSignals: {
      ...(windowDays ? { windowDays } : {}),
      // The testnet contract currently holds the mainnet anchors' records too,
      // so a testnet tick carries both (#2500, #2505).
      domainToAnchorId:
        network.network === 'testnet'
          ? { ...domainToAnchorIdForNetwork('mainnet'), ...domainToAnchorIdForNetwork('testnet') }
          : domainToAnchorIdForNetwork('mainnet'),
      loadProbeSamples: () => loadProbeSamples(network.network),
    },
  };

  const result = await runBatch(config);
  return { result, network: network.network, oracleContractId };
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const unauthorized = checkCronAuth(request);
  if (unauthorized) return unauthorized;

  return withLoggerContext('api.publisher.tick', async (logger) => {
    // The batch reads pending rows through the shared pool, so with no
    // `DATABASE_URL` there is nothing to publish and nothing to record. Say so
    // rather than reporting a generic tick failure.
    const unavailable = checkDurableStore();
    if (unavailable) {
      logger.warn({ event: 'publisher_tick_store_unavailable' });
      return unavailable;
    }

    // The publisher must write to the network the site reads. An unset
    // STELLAR_NETWORK is left for the tick itself to report.
    let publisherNetwork: string | null = null;
    try {
      publisherNetwork = resolveNetwork().network;
    } catch {
      publisherNetwork = null;
    }
    const readNetwork = recordNetwork();
    if (publisherNetwork && publisherNetwork !== readNetwork) {
      logger.error({ event: 'publisher_tick_network_mismatch', publisherNetwork, readNetwork });
      return NextResponse.json(
        {
          error: `STELLAR_NETWORK is ${publisherNetwork} but NEXT_PUBLIC_ORACLE_RECORD_NETWORK is ${readNetwork}; the publisher must write to the network the site reads.`,
        },
        { status: 500 }
      );
    }

    const acquired = await acquireLease(LOCK_KEY, LOCK_TTL_MS);
    if (!acquired.ok) {
      if (acquired.reason === 'backend-error') {
        // Fail closed: publishing twice is worse than skipping a tick.
        logger.warn({ event: 'publisher_tick_lock_unavailable' });
        return NextResponse.json(
          { error: 'Lock backend unavailable', code: 'LOCK_UNAVAILABLE' },
          { status: 503 }
        );
      }
      logger.warn({ event: 'publisher_tick_conflict' });
      return NextResponse.json({ error: 'Publisher tick already in progress' }, { status: 409 });
    }

    // Tell subscribers about anchors whose degraded flag changed since the last tick.
    // Independent of publishing, so it can neither fail the tick nor be skipped by it.
    try {
      const emitted = await emitHealthChanges();
      if (emitted > 0) logger.info({ event: 'anchor_health_changes_emitted', count: emitted });
    } catch (err) {
      logger.warn({
        event: 'anchor_health_changes_failed',
        error: err instanceof Error ? err.message : String(err),
      });
    }

    try {
      const { result, network, oracleContractId } = await tick();
      // Actually record the run. These recorders existed but had zero call
      // sites, which is why /api/publisher/health always reported "never ran"
      // (#910).
      recordPublisherRun(result.submitted);

      // Tell subscribers about anchors whose record status moved. Like the health
      // changes above, it can never fail the tick.
      if (result.probePayload?.signals.length) {
        try {
          const count = await emitStatusChanges(result.probePayload.signals, network);
          if (count > 0) logger.info({ event: 'anchor_status_changes_emitted', count });
        } catch (err) {
          logger.warn({
            event: 'anchor_status_changes_failed',
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (
        (!result.gate || result.gate.allowed) &&
        result.submitted +
          (result.corridorRatesPublished ?? 0) +
          (result.corridorMetricsPublished ?? 0) +
          (result.probeSignalsPublished ?? 0) >
          0
      ) {
        const publishedAt = new Date().toISOString();
        const idempotencyKey = result.txHash
          ? `oracle.published:${result.txHash}`
          : `oracle.published:${publishedAt}`;
        try {
          emitWebhookEvent(
            'oracle.published',
            {
              network,
              contractId: oracleContractId,
              txHash: result.txHash ?? null,
              outcomesPublished: result.submitted,
              corridorRatesPublished: result.corridorRatesPublished ?? 0,
              corridorMetricsPublished: result.corridorMetricsPublished ?? 0,
              probeSignalsPublished: result.probeSignalsPublished ?? 0,
              publishedAt,
            },
            { idempotencyKey }
          );
        } catch (err) {
          logger.warn({
            event: 'oracle_published_emit_failed',
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }

      // A closed gate returns 200, not 4xx (#786). The cron calls this every 5
      // minutes with `curl -f`, so a 4xx during a legitimate 90-day
      // accumulation window would file a publisher alert 288 times a day for
      // three months — which is exactly how people learn to ignore publisher
      // alerts. A withheld batch is the gate working, not an incident. The CLI
      // exits non-zero for the operator-facing case.
      if (result.gate && !result.gate.allowed) {
        logger.warn({
          event: 'publish_gate_blocked',
          reason: result.gate.reason,
          thresholdDays: result.gate.thresholdDays,
          skipped: result.skipped,
          shortfall: result.gate.shortfall,
        });
      } else if (result.probeSignalsError) {
        // Nothing reached the record although there was something to write. The cron
        // only fails on a non-2xx, so a 200 here would hide a wrong key.
        const error = `No health record was written: ${result.probeSignalsError}`;
        recordPublisherError(error);
        logger.error({ event: 'publisher_probe_signals_failed', error });
        return NextResponse.json(
          { ...result, ok: false, error, tickedAt: new Date().toISOString() },
          { status: 502 }
        );
      } else {
        logger.info({ event: 'publisher_tick_complete', ...result });
      }

      return NextResponse.json({ ok: true, ...result, tickedAt: new Date().toISOString() });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      recordPublisherError(message);
      logger.error({
        event: 'publisher_tick_failed',
        error: message,
      });
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Publisher tick failed' },
        { status: 500 }
      );
    } finally {
      await releaseLease(acquired.lease);
    }
  });
}

export const POST = GET;
