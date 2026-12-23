/** @vitest-environment node */

import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runBatch, type BatchConfig } from '../src/batch';
import {
  createPublisherSchema,
  createSqliteExecutor,
  translatePostgres,
} from './helpers/sqlite-executor';

// `runBatch` end to end against an in-memory SQLite database shaped like the
// Postgres tables, with only the Soroban write mocked. The other publisher specs
// mock the executor row by row, so nothing there checks that the SQL really
// selects, publishes and marks rows against tables.

const sdkMocks = vi.hoisted(() => ({
  submitOutcome: vi.fn(),
  publishCorridorRate: vi.fn(),
  setCorridorMetrics: vi.fn(),
  addVolumeSavings: vi.fn(),
  publishProbeSignals: vi.fn(),
}));

vi.mock('@stellar/stellar-sdk', () => ({
  Keypair: {
    fromSecret: vi.fn().mockReturnValue({ publicKey: () => 'GPUBLISHERMOCK' }),
  },
  contract: {
    basicNodeSigner: vi.fn().mockReturnValue({ signTransaction: vi.fn() }),
    Client: {
      from: vi.fn().mockResolvedValue({
        submit_outcome: sdkMocks.submitOutcome,
        publish_corridor_rate: sdkMocks.publishCorridorRate,
        set_corridor_metrics: sdkMocks.setCorridorMetrics,
        add_volume_savings: sdkMocks.addVolumeSavings,
        publish_probe_signals: sdkMocks.publishProbeSignals,
      }),
    },
  },
}));

const sent = (hash: string) => ({
  signAndSend: vi.fn().mockResolvedValue({ sendTransactionResponse: { hash } }),
});

/** Every `submit_outcome` call confirms with its own hash: tx-1, tx-2, … */
function confirmEachSubmitWithItsOwnHash(): void {
  let n = 0;
  sdkMocks.submitOutcome.mockReset().mockImplementation(async () => sent(`tx-${(n += 1)}`));
}

let db: Database.Database;
let config: BatchConfig;

beforeEach(() => {
  db = new Database(':memory:');
  createPublisherSchema(db);
  config = {
    batchSize: 10,
    executor: createSqliteExecutor(db),
    oracleContractId: 'CABC123TEST',
    networkPassphrase: 'Test SDF Network ; September 2015',
    publisherSecret: 'STEST000000000000000000000000000000000000000000000000000000',
    horizonUrl: 'https://horizon-testnet.stellar.org',
    rpcUrl: 'https://soroban-testnet.stellar.org',
  };
  confirmEachSubmitWithItsOwnHash();
  sdkMocks.publishCorridorRate.mockReset().mockResolvedValue(sent('rate-tx'));
  sdkMocks.setCorridorMetrics.mockReset().mockResolvedValue(sent('metrics-tx'));
  sdkMocks.addVolumeSavings.mockReset().mockResolvedValue(sent('savings-tx'));
  sdkMocks.publishProbeSignals.mockReset().mockResolvedValue(sent('probe-tx'));
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

interface SeedOutcome {
  intent_hash: string;
  anchor_id: string;
  corridor: string;
  outcome: string;
  direction: string;
  attested: number;
  reconciled_at: string | null;
  published_at: string | null;
  oracle_tx_hash: string | null;
}

/** An eligible row by default: attested, reconciled, a withdrawal, not yet published. */
function seedOutcome(
  over: Partial<SeedOutcome> & { intent_hash: string; anchor_id: string }
): void {
  const row: SeedOutcome = {
    corridor: 'usdc-ngn',
    outcome: 'completed',
    direction: 'withdraw',
    attested: 1,
    reconciled_at: '2026-12-10T00:00:00.000Z',
    published_at: null,
    oracle_tx_hash: null,
    ...over,
  };
  db.prepare(
    `INSERT INTO outcome_log
       (intent_hash, anchor_id, corridor, outcome, settle_seconds, quoted_rate, delivered_rate,
        quoted_amount, delivered_amount, direction, attested, reconciled_at, published_at, oracle_tx_hash)
     VALUES (@intent_hash, @anchor_id, @corridor, @outcome, 120, '1550.00', '1548.50',
             '100.00', '154850.00', @direction, @attested, @reconciled_at, @published_at, @oracle_tx_hash)`
  ).run(row);
}

function readOutcome(intentHash: string): {
  published_at: string | null;
  oracle_tx_hash: string | null;
} {
  return db
    .prepare(`SELECT published_at, oracle_tx_hash FROM outcome_log WHERE intent_hash = ?`)
    .get(intentHash) as { published_at: string | null; oracle_tx_hash: string | null };
}

/** Anchor ids in the order `submit_outcome` was called. */
const submittedAnchors = (): string[] =>
  sdkMocks.submitOutcome.mock.calls.map(([args]) => (args as { anchor_id: string }).anchor_id);

/** Three eligible rows inserted out of order, plus the four kinds that must be left alone. */
function seedMixedQueue(): void {
  seedOutcome({
    intent_hash: 'h-b',
    anchor_id: 'anchor-b',
    reconciled_at: '2026-12-10T10:00:00.000Z',
  });
  seedOutcome({
    intent_hash: 'h-c',
    anchor_id: 'anchor-c',
    reconciled_at: '2026-12-11T10:00:00.000Z',
  });
  seedOutcome({
    intent_hash: 'h-a',
    anchor_id: 'anchor-a',
    reconciled_at: '2026-12-09T10:00:00.000Z',
  });
  seedOutcome({ intent_hash: 'h-unattested', anchor_id: 'anchor-x1', attested: 0 });
  seedOutcome({ intent_hash: 'h-unreconciled', anchor_id: 'anchor-x2', reconciled_at: null });
  seedOutcome({ intent_hash: 'h-deposit', anchor_id: 'anchor-x3', direction: 'deposit' });
  seedOutcome({
    intent_hash: 'h-published',
    anchor_id: 'anchor-x4',
    published_at: '2026-12-01T00:00:00.000Z',
    oracle_tx_hash: 'tx-old',
  });
}

describe('runBatch against SQLite', () => {
  it('publishes exactly the eligible rows, oldest reconciliation first, each with its own hash', async () => {
    seedMixedQueue();

    const result = await runBatch(config);

    expect(submittedAnchors()).toEqual(['anchor-a', 'anchor-b', 'anchor-c']);
    expect(result).toMatchObject({ submitted: 3, skipped: 0, txHash: 'tx-3' });

    for (const [hash, tx] of [
      ['h-a', 'tx-1'],
      ['h-b', 'tx-2'],
      ['h-c', 'tx-3'],
    ] as const) {
      const row = readOutcome(hash);
      expect(row.oracle_tx_hash).toBe(tx);
      expect(row.published_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }

    // the four that were not eligible are exactly as they were
    for (const hash of ['h-unattested', 'h-unreconciled', 'h-deposit']) {
      expect(readOutcome(hash)).toEqual({ published_at: null, oracle_tx_hash: null });
    }
    expect(readOutcome('h-published')).toEqual({
      published_at: '2026-12-01T00:00:00.000Z',
      oracle_tx_hash: 'tx-old',
    });
  });

  it('submits nothing the second time', async () => {
    seedMixedQueue();
    await runBatch(config);
    expect(sdkMocks.submitOutcome).toHaveBeenCalledTimes(3);

    const second = await runBatch(config);

    expect(second).toEqual({ submitted: 0, skipped: 0, txHash: null });
    expect(sdkMocks.submitOutcome).toHaveBeenCalledTimes(3);
  });

  it('works through the queue in batches', async () => {
    seedMixedQueue();

    const first = await runBatch({ ...config, batchSize: 2 });
    expect(first.submitted).toBe(2);
    expect(submittedAnchors()).toEqual(['anchor-a', 'anchor-b']);
    expect(readOutcome('h-c')).toEqual({ published_at: null, oracle_tx_hash: null });

    const second = await runBatch({ ...config, batchSize: 2 });
    expect(second.submitted).toBe(1);
    expect(submittedAnchors()).toEqual(['anchor-a', 'anchor-b', 'anchor-c']);
    expect(readOutcome('h-c').oracle_tx_hash).toBe('tx-3');

    expect((await runBatch({ ...config, batchSize: 2 })).submitted).toBe(0);
  });

  it('leaves the first row marked and the rest unmarked when the second write fails for good', async () => {
    seedMixedQueue();
    let n = 0;
    sdkMocks.submitOutcome.mockReset().mockImplementation(async () => {
      n += 1;
      if (n === 2) throw new Error('contract rejected the outcome');
      return sent(`tx-${n}`);
    });

    await expect(runBatch(config)).rejects.toThrow('contract rejected the outcome');

    expect(readOutcome('h-a').oracle_tx_hash).toBe('tx-1');
    expect(readOutcome('h-a').published_at).not.toBeNull();
    expect(readOutcome('h-b')).toEqual({ published_at: null, oracle_tx_hash: null });
    expect(readOutcome('h-c')).toEqual({ published_at: null, oracle_tx_hash: null });

    // the next tick picks up only the remainder
    confirmEachSubmitWithItsOwnHash();
    const retry = await runBatch(config);
    expect(retry.submitted).toBe(2);
    expect(submittedAnchors().slice(-2)).toEqual(['anchor-b', 'anchor-c']);
  });

  describe('probe signals', () => {
    const NOW = Date.now();
    const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
    const DAY = 24 * 60 * 60 * 1000;

    function seedProbe(
      domain: string,
      kind: string,
      reachable: number,
      latencyMs: number,
      probedAt: string
    ): void {
      db.prepare(
        `INSERT INTO probe_samples (domain, kind, corridor, reachable, latency_ms, failure_type, error, probed_at)
         VALUES (?, ?, NULL, ?, ?, NULL, NULL, ?)`
      ).run(domain, kind, reachable, latencyMs, probedAt);
    }

    function seedProbeHistory(): void {
      // two of three recent uptime checks passed
      seedProbe('a.example', 'uptime', 1, 40, iso(-3_000));
      seedProbe('a.example', 'uptime', 1, 45, iso(-2_000));
      seedProbe('a.example', 'uptime', 0, 5_000, iso(-1_000));
      // latency is taken from reachable quote samples
      for (const ms of [100, 200, 300, 400]) seedProbe('a.example', 'quote', 1, ms, iso(-500));
      // a failure from a month ago is outside the window and must not count
      seedProbe('a.example', 'uptime', 0, 9_999, iso(-30 * DAY));
    }

    it('publishes the aggregated signals for a mapped anchor, windowed by the query', async () => {
      seedOutcome({ intent_hash: 'h-a', anchor_id: 'anchor-a' });
      seedProbeHistory();

      const result = await runBatch({
        ...config,
        probeSignals: { domainToAnchorId: { 'a.example': 'a' } },
      });

      expect(result).toMatchObject({
        submitted: 1,
        probeSignalsPublished: 1,
        probeSignalsSkipped: false,
      });
      expect(sdkMocks.publishProbeSignals).toHaveBeenCalledTimes(1);
      expect(sdkMocks.publishProbeSignals).toHaveBeenCalledWith({
        publisher: 'GPUBLISHERMOCK',
        anchor_id: 'a',
        uptime_bps: 6667,
        p50_latency_ms: 200,
        p95_latency_ms: 400,
        drift_flag_count: 0,
        price_deviation_bps: undefined,
        status: 0,
        checked_at_ms: expect.any(BigInt),
      });
    });

    it('skips probe signals, without failing the batch, when the window has no samples', async () => {
      seedOutcome({ intent_hash: 'h-a', anchor_id: 'anchor-a' });
      seedProbe('a.example', 'uptime', 1, 40, iso(-30 * DAY));
      vi.spyOn(console, 'log').mockImplementation(() => {});

      const result = await runBatch({
        ...config,
        probeSignals: { domainToAnchorId: { 'a.example': 'a' } },
      });

      expect(result).toMatchObject({
        submitted: 1,
        probeSignalsPublished: 0,
        probeSignalsSkipped: true,
      });
      expect(sdkMocks.publishProbeSignals).not.toHaveBeenCalled();
    });

    // #2453 (FO056): runBatch returns before the probe phase when the outcome queue
    // is empty, so probe signals are not published on a quiet night. Un-skip this
    // when #2453 has merged.
    it.skip('still publishes probe signals when the outcome queue is empty (needs #2453)', async () => {
      seedProbeHistory();

      const result = await runBatch({
        ...config,
        probeSignals: { domainToAnchorId: { 'a.example': 'a' } },
      });

      expect(result).toMatchObject({ submitted: 0, probeSignalsPublished: 1 });
      expect(sdkMocks.submitOutcome).not.toHaveBeenCalled();
      expect(sdkMocks.publishProbeSignals).toHaveBeenCalledTimes(1);
    });
  });
});

describe('the SQLite executor itself', () => {
  it('rebuilds parameters in the order the placeholders appear', () => {
    expect(
      translatePostgres('UPDATE t SET a = $2 WHERE b = $1 AND c = $2', ['first', 'second'])
    ).toEqual({
      sql: 'UPDATE t SET a = ? WHERE b = ? AND c = ?',
      params: ['second', 'first', 'second'],
    });
  });

  it('translates NOW() and TRUE/FALSE', () => {
    const { sql } = translatePostgres('UPDATE t SET at = NOW() WHERE ok = TRUE AND bad = false');
    expect(sql).toContain("strftime('%Y-%m-%dT%H:%M:%fZ','now')");
    expect(sql).toContain('ok = 1');
    expect(sql).toContain('bad = 0');
  });

  it('refuses Postgres-only syntax and a placeholder with no parameter', () => {
    expect(() => translatePostgres('SELECT $1::text', ['x'])).toThrow(/Postgres-only/);
    expect(() => translatePostgres("SELECT * FROM t WHERE a ILIKE 'x'")).toThrow(/ILIKE/);
    expect(() => translatePostgres('SELECT * FROM t WHERE a = $2', ['only-one'])).toThrow(/\$2/);
  });
});
