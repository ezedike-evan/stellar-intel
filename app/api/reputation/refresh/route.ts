import { NextRequest, NextResponse } from 'next/server';
import { acquireLease, releaseLease } from '@/lib/reputation/lock';
import { withLoggerContext } from '@/lib/logger';
import { checkCronAuth } from '@/lib/api/cron-auth';
import { checkDurableStore } from '@/lib/api/store-guard';
import { getReputationStore } from '@/lib/reputation/store';
import {
  DurableProbeStore,
  probeAllAnchors,
  probeAllAnchorTls,
  probeAllAnchorPrices,
  probeAllAnchorQuotes,
  probeAllAnchorIssuers,
  probeAllAnchorDeposits,
  probeAllAnchorWithdrawals,
  probeAllAnchorIntegrity,
  probeAllAnchorSep31,
  probeSep38Prices,
} from '@/lib/reputation/probe';
import { TESTNET_ANCHORS } from '@/constants/testnet-anchors';
import { ANCHORS } from '@/constants/anchors';

// The sweep may run for the whole function budget. The lease outlives it by a
// minute, so it cannot expire under a run that is still going (#2528).
export const maxDuration = 300;

const LOCK_KEY = 'reputation-refresh';
const LOCK_TTL_MS = (maxDuration + 60) * 1000;

let lastRefreshAt: Date | null = null;

interface ProbeSweepCounts {
  /** Samples that reached the durable ledger. */
  persisted: number;
  /** Samples whose write rejected. Non-zero means the run accumulated less than it probed. */
  failed: number;
  uptime: number;
  quote: number;
  issuerMismatch: number;
  tomlIntegrity: number;
  sep31Info: number;
  /** SEP-24 deposit-availability samples, one per deposit asset (ONR029). */
  deposit: number;
  /** Cash-out availability samples, one per anchor with a live corridor. */
  withdraw: number;
  /** SEP-38 indicative price rows recorded into quote_history (#1509). */
  sep38Prices: number;
  /** Uptime samples for the testnet reference anchors. */
  testnetUptime: number;
  tlsExpiry: number;
  price: number;
}

// Runs every registered anchor through all five probe dimensions (Issue
// #D007) and persists every sample straight into the durable health ledger
// via `DurableProbeStore`, so a probe run survives past this invocation
// instead of only existing in memory.
async function runProbeSweep(): Promise<ProbeSweepCounts> {
  const store = getReputationStore();
  const uptimeSink = new DurableProbeStore(store, 'uptime');
  const quoteSink = new DurableProbeStore(store, 'quote');
  const issuerSink = new DurableProbeStore(store, 'issuer-mismatch');
  const integritySink = new DurableProbeStore(store, 'toml-integrity');
  const sep31Sink = new DurableProbeStore(store, 'sep31-info');
  const depositSink = new DurableProbeStore(store, 'deposit');
  const withdrawSink = new DurableProbeStore(store, 'withdraw');
  const tlsExpirySink = new DurableProbeStore(store, 'tls-expiry');
  const priceSink = new DurableProbeStore(store, 'price');
  // Testnet anchors get the uptime probe only: the issuer check reads mainnet
  // Horizon, and the quote, deposit and SEP-31 sweeps are routing checks.
  const testnetUptimeSink = new DurableProbeStore(store, 'uptime');

  const [
    uptimeSamples,
    quoteSamples,
    issuerSamples,
    integritySamples,
    sep31Samples,
    depositSamples,
    withdrawSamples,
    sep38PriceRows,
    testnetUptimeSamples,
    tlsExpiryRows,
    priceRows,
  ] = await Promise.all([
    probeAllAnchors(uptimeSink),
    probeAllAnchorQuotes(quoteSink),
    probeAllAnchorIssuers(issuerSink),
    probeAllAnchorIntegrity(integritySink),
    probeAllAnchorSep31(sep31Sink),
    probeAllAnchorDeposits(depositSink),
    probeAllAnchorWithdrawals(withdrawSink),
    probeSep38Prices(ANCHORS, store),
    probeAllAnchors(testnetUptimeSink, undefined, TESTNET_ANCHORS),
    probeAllAnchorTls(tlsExpirySink),
    probeAllAnchorPrices(priceSink),
  ]);

  const sinks = [
    uptimeSink,
    quoteSink,
    issuerSink,
    integritySink,
    sep31Sink,
    depositSink,
    withdrawSink,
    testnetUptimeSink,
    tlsExpirySink,
    priceSink,
  ];
  await Promise.all(sinks.map((sink) => sink.drain()));

  return {
    uptime: uptimeSamples.size,
    quote: quoteSamples.length,
    issuerMismatch: issuerSamples.length,
    tomlIntegrity: integritySamples.length,
    sep31Info: sep31Samples.length,
    deposit: depositSamples.length,
    withdraw: withdrawSamples.length,
    sep38Prices: sep38PriceRows.length,
    testnetUptime: testnetUptimeSamples.size,
    tlsExpiry: tlsExpiryRows.length,
    price: priceRows.length,
    // Counted rather than assumed: `DurableProbeStore.record()` swallows a
    // rejected write, so sample counts above say what was *probed*, not what
    // reached the ledger. Issue #906 was invisible for exactly that reason.
    persisted: sinks.reduce((total, sink) => total + sink.persisted, 0),
    failed: sinks.reduce((total, sink) => total + sink.failed, 0),
  };
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  const unauthorized = checkCronAuth(request);
  if (unauthorized) return unauthorized;

  return withLoggerContext('api.reputation.refresh', async (logger) => {
    // Checked before the lock: a sweep with nowhere to persist is not work
    // worth serialising, and `runProbeSweep` would otherwise throw out of
    // `getReputationStore()` and surface as an opaque INTERNAL_ERROR 500.
    const unavailable = checkDurableStore();
    if (unavailable) {
      logger.warn({ event: 'refresh_store_unavailable' });
      return unavailable;
    }

    const acquired = await acquireLease(LOCK_KEY, LOCK_TTL_MS);
    if (!acquired.ok) {
      if (acquired.reason === 'backend-error') {
        // Fail closed: with the lock store down there is no way to know another
        // run is not already going, so this one does not start.
        logger.warn({ event: 'refresh_lock_unavailable' });
        return NextResponse.json(
          { error: 'Lock backend unavailable', code: 'LOCK_UNAVAILABLE' },
          { status: 503 }
        );
      }
      logger.warn({ event: 'refresh_conflict' });
      return NextResponse.json({ error: 'Refresh already in progress' }, { status: 409 });
    }

    try {
      const probed = await runProbeSweep();

      // A sweep that probed anchors but persisted nothing is a failed sweep, not
      // a successful one — reporting 200 here is how the ledger stayed empty
      // without anyone noticing (Issue #906).
      if (probed.persisted === 0 && probed.failed > 0) {
        logger.error({ event: 'refresh_persist_failed', ...probed });
        return NextResponse.json(
          { ok: false, error: 'Probe sweep persisted no samples', probed },
          { status: 500 }
        );
      }

      lastRefreshAt = new Date();
      logger.info({
        event: 'refresh_completed',
        refreshedAt: lastRefreshAt.toISOString(),
        ...probed,
      });

      return NextResponse.json({
        ok: true,
        refreshedAt: lastRefreshAt.toISOString(),
        probed,
      });
    } finally {
      await releaseLease(acquired.lease);
    }
  });
}

export async function GET(): Promise<NextResponse> {
  return withLoggerContext('api.reputation.refresh', async (logger) => {
    logger.info({
      event: 'refresh_status_requested',
      lastRefreshAt: lastRefreshAt?.toISOString() ?? null,
    });
    return NextResponse.json({
      lastRefreshAt: lastRefreshAt?.toISOString() ?? null,
    });
  });
}
