import type Database from 'better-sqlite3';
import type { QueryExecutor } from '../../src/batch';

/**
 * Test helpers that run the publisher's real SQL against an in-memory SQLite
 * database shaped like the Postgres tables. Only the columns the publisher reads
 * or writes are modelled. Nothing here ships in `packages/publisher/src`.
 */

/** Creates `outcome_log` and `probe_samples` with the columns `batch.ts` touches. */
export function createPublisherSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE outcome_log (
      intent_hash      TEXT PRIMARY KEY,
      anchor_id        TEXT NOT NULL,
      corridor         TEXT NOT NULL,
      outcome          TEXT NOT NULL,
      settle_seconds   REAL,
      quoted_rate      TEXT NOT NULL,
      delivered_rate   TEXT,
      quoted_amount    TEXT NOT NULL,
      delivered_amount TEXT,
      direction        TEXT NOT NULL DEFAULT 'withdraw',
      attested         INTEGER NOT NULL DEFAULT 0,
      reconciled_at    TEXT,
      published_at     TEXT,
      oracle_tx_hash   TEXT
    );
    CREATE TABLE probe_samples (
      domain       TEXT NOT NULL,
      kind         TEXT NOT NULL,
      corridor     TEXT,
      reachable    INTEGER NOT NULL,
      latency_ms   REAL NOT NULL,
      failure_type TEXT,
      error        TEXT,
      probed_at    TEXT NOT NULL
    );
  `);
}

/**
 * Postgres-only syntax that SQLite would either reject confusingly or, worse,
 * accept and mean something else. A query that uses one fails the test loudly
 * instead of being quietly mistranslated.
 */
const POSTGRES_ONLY: ReadonlyArray<[RegExp, string]> = [
  [/::/, 'a `::` cast'],
  [/\bILIKE\b/i, 'ILIKE'],
  [/\bINTERVAL\b/i, 'INTERVAL'],
  [/\bANY\s*\(/i, 'ANY(...)'],
  [/\bARRAY\s*\[/i, 'ARRAY[...]'],
  [/\bFOR\s+UPDATE\b/i, 'FOR UPDATE'],
  [/\bDISTINCT\s+ON\b/i, 'DISTINCT ON'],
  [/\bJSONB?\b/i, 'JSON/JSONB'],
  [/->>?/, 'a JSON operator'],
  [/\bTIMESTAMPTZ\b/i, 'TIMESTAMPTZ'],
  [/\bCURRENT_TIMESTAMP\b/i, 'CURRENT_TIMESTAMP (use NOW())'],
];

const SQLITE_NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

/**
 * Turns a Postgres statement into SQLite: `NOW()`, `TRUE`/`FALSE`, and `$n`
 * placeholders (rebuilt as `?` with the params in the order they appear, so a
 * statement that uses `$2 … $1` still binds correctly).
 */
export function translatePostgres(
  sql: string,
  params: readonly unknown[] = []
): { sql: string; params: unknown[] } {
  for (const [pattern, name] of POSTGRES_ONLY) {
    if (pattern.test(sql)) {
      throw new Error(`sqlite-executor: Postgres-only syntax is not translated: ${name}`);
    }
  }

  const bound: unknown[] = [];
  const translated = sql
    .replace(/\bNOW\(\)/gi, SQLITE_NOW)
    .replace(/\bTRUE\b/gi, '1')
    .replace(/\bFALSE\b/gi, '0')
    .replace(/\$(\d+)/g, (_match, n: string) => {
      const index = Number(n) - 1;
      if (index < 0 || index >= params.length) {
        throw new Error(`sqlite-executor: $${n} has no parameter (got ${params.length})`);
      }
      bound.push(params[index]);
      return '?';
    });

  return { sql: translated, params: bound };
}

/**
 * A `QueryExecutor` over a SQLite database. `SELECT` returns its rows; anything
 * else runs and returns `{ rows: [] }`.
 */
export function createSqliteExecutor(db: Database.Database): QueryExecutor {
  return async (sql, params = []) => {
    const translated = translatePostgres(sql, params);
    const statement = db.prepare(translated.sql);
    if (/^\s*SELECT\b/i.test(translated.sql)) {
      return { rows: statement.all(...translated.params) as Record<string, unknown>[] };
    }
    statement.run(...translated.params);
    return { rows: [] };
  };
}
