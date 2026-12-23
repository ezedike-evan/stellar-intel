-- Migration 008: probe row version and numeric value (FO045)
-- Applied inline by PostgresReputationStore.init() (MIGRATE_PROBE_SCHEMA_SQL);
-- recorded here for reference. Rows written before it read as schema_version 1.

ALTER TABLE probe_samples ADD COLUMN IF NOT EXISTS value DOUBLE PRECISION, ADD COLUMN IF NOT EXISTS schema_version INTEGER NOT NULL DEFAULT 1;
