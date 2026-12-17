-- Record the market reference rate next to every SEP-38 price sample. Without
-- it an anchor's price cannot be compared with the market after the fact:
-- recomputing with today's FX would rewrite history.
--   reference_mid     fiat per 1 unit of the sell asset at observed_at (decimal string)
--   reference_source  'fx' or 'sdex+fx': how the reference was derived
-- Both are NULL for samples written before this migration and whenever no
-- reference was available at probe time.
--
-- The Postgres and SQLite drivers apply the same change inline at startup
-- (lib/reputation/postgres.ts MIGRATE_QUOTE_REFERENCE_SQL, lib/reputation/sqlite.ts
-- migrateQuoteHistory()); this file records it.
ALTER TABLE quote_history
  ADD COLUMN IF NOT EXISTS reference_mid    TEXT,
  ADD COLUMN IF NOT EXISTS reference_source TEXT;
