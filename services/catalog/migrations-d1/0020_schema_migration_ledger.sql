-- WHICH MIGRATIONS HAVE ACTUALLY RUN.
--
-- INC-0002: `config_fingerprint` shipped in the code and its migration was
-- never applied. Every feed read failed for 19 hours, and the failure was
-- recorded per source rather than raised. The gates were green because the
-- tests replay the whole migrations directory into SQLite, so the schema under
-- test is always the newest one; the schema in production is whatever somebody
-- remembered to apply.
--
-- `tools/scripts/check-schema-drift.mjs` was the first answer to that: it asks
-- the live database whether the tables and columns the migrations create are
-- there. It needs wrangler and a Cloudflare session, so it can only run in a
-- deploy step, and it answers a different question from this one. It asks
-- "does the shape match?". This asks "WHAT RAN, WHEN, AND PUT THERE BY WHOM?".
--
-- The difference matters. A shape check cannot tell an applied migration from
-- a column somebody added by hand, cannot date anything, and goes quiet
-- entirely for a migration that creates no object it knows how to look for.
-- Migration 0018 was applied to production by hand on 2026-12-26 and nothing
-- in this repository recorded that it ran.
--
-- TWO HASHES, AND WHY.
--
--   statement_sha256  the executable statements, comments stripped and
--                     whitespace collapsed. This is the AUTHORITATIVE identity
--                     of a migration. A mismatch means the SQL that would run
--                     today is not the SQL that ran, which is drift, and the
--                     checker fails the build on it.
--
--   file_sha256       the raw bytes. A mismatch here while statement_sha256
--                     still matches means somebody edited a COMMENT. That is
--                     not drift and must not fail a build.
--
-- One hash cannot express that difference, and the difference is already real
-- in this repository: on 2026-12-26 this file's own neighbour 0018 existed in
-- two lineages with identical SQL and different prose, because one copy had its
-- measured figures re-dated. A single byte hash would have called that drift
-- and taught everyone to ignore the checker.
--
-- THE BACK-FILL BELOW IS VERIFIED, NOT ASSUMED.
--
-- 0001 through 0019 are recorded as applied because the production schema was
-- read on 2026-12-26 and compared against a replay of exactly those 19 files
-- into SQLite: 78 tables and indexes on each side, no object on one side and
-- not the other, and every table's column list identical. That is the evidence
-- for `applied_by = 'backfill'`. The real dates are not recoverable — nothing
-- recorded them, which is the whole reason this table exists — so applied_at is
-- the date of the verification rather than an invention.

CREATE TABLE IF NOT EXISTS catalog_schema_migration (
  -- The file name is the identity, because the file name is what an operator
  -- types and what the directory listing shows. An integer id would need a
  -- lookup to mean anything.
  filename          TEXT NOT NULL PRIMARY KEY,
  statement_sha256  TEXT NOT NULL,
  file_sha256       TEXT NOT NULL,
  applied_at        TEXT NOT NULL,
  -- 'backfill' for the 19 that predate this table, otherwise who or what ran
  -- it: a person, or `d1-migration-ledger apply`.
  applied_by        TEXT NOT NULL,
  note              TEXT,
  -- A hash that is not 64 hex characters is a hash somebody typed, and a
  -- ledger that accepts those proves nothing.
  CHECK (length(statement_sha256) = 64),
  CHECK (length(file_sha256) = 64)
);

CREATE INDEX IF NOT EXISTS catalog_schema_migration_applied
  ON catalog_schema_migration (applied_at DESC);

-- THE BACK-FILL.
--
-- `INSERT OR IGNORE` so that re-running this migration is harmless: the table
-- is created IF NOT EXISTS above, and a back-fill that exploded on a second
-- run would make the one safe recovery action -- run it again -- unsafe.
--
-- The note on every row says the same thing and says it in the data rather
-- than only here: nobody recorded when these ran, so applied_at is the date
-- the claim was CHECKED, not the date it happened. Inventing nineteen
-- plausible timestamps would have made this table look more trustworthy than
-- it is, which is the failure it exists to prevent.
--
-- 0018 is recorded from the copy on this lineage (PR #244). Its bytes differ
-- from the copy on release/product-catalog -- re-dated prose, identical SQL --
-- so the release lineage will report it as `annotated`, which is the correct
-- answer and not a problem.

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0001_catalog_init.sql',
  'aaee13d63a5bd8c3ca3ed732bc48b71ffe5dfe1bacf2740cd05149473c876456',
  '243ab9cafb58186f84aadbdeceee47d27ccbf4299c1054d2c0116e4d168585d5',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0002_publication_and_admin.sql',
  'f16d5e77b74fd42f7bf613096664f31ce45c936ce981f7a0862ca26bf35ff0c5',
  'e61e348325cfd6585291b1cfeb7ee0fb12f67c2eb76f6c7eabf6cf10c5b90076',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0003_publication_generations.sql',
  '83cfc70f05418d92fda26fb4d36e21d199ee761e53929b0b272c9515c2b47c66',
  '9b82d618aba7a8325977240dc8183ea75b0ba32ec0153ca6369931c293da143c',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0004_offer_product_type.sql',
  '9e7742abfcb88142ab4bfc73aa8cc4d3a5692afb695685349893f39f9d055299',
  'bc96d92e5e12af6bed407754722ef364e245175523e7ac557a3cbe840752631c',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0005_quota_and_health.sql',
  '411167453ec1b0c95200ff78706452110f5a84ab37e6cc6e92e776653d7ac723',
  '30410beec7e6da533e9d3a7c17fc4299b008eeb5edbf64beec7c2d416ce96942',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0006_environment_and_fingerprint.sql',
  'a8c7af9ef5a6034ea275848b4f9f526a293f39188caa47cd96523ea4e7a4a133',
  'a4f149b99ee61e477b2a1cb596881e7778cd3ac9e3cf9cdce8d368841bb62e5e',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0007_sync_requests.sql',
  'bed1cbdbe897fa8b7ca334b92fae8ad00edba76656b37629bf6487bc38f7bb93',
  '9e5645d40675139713df9110e4abd1da3cb418b1a57497419f4276977ea6a94b',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0008_config_fingerprint.sql',
  'c46882482dbd66d67b42c064d58d693e58714244d81fabf43a87d55e273d55ae',
  '8f1bb476b7a9fbd919fa485fa531221ed3d281a777b9241d9067ebb5d4bdb6d7',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0009_alerts.sql',
  '62daad018aba6daf86cb65e215feb3a0913323cdde134baf71faca7661321ca3',
  '1d558d1cf96425fe0b63f719cc19414f116e67cc26e9c40c072a8f4cc5acc9c3',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0010_alert_kinds.sql',
  '12ac21838d9205270a72d20250679b82fcce0ec6be2ed86ae96c7262f84a2643',
  'e4228a6169c2fc2d45c88b797ca16ad4ec28c0274499cd6303cb37b94f4b123e',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0011_watchdog_heartbeat.sql',
  '8fa1295e3ee85fbb33427b5ec97487877e3ab4d4f54224e5b651d0032ab64cc4',
  'f5def08ed69ccf95a80d4c23aa9b93bd6ff6d7fbbc732415c70d31a79495dfb3',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0012_deployment_ledger.sql',
  'e91d8284a8618758e94d15f4ca419269e559f361fdb1f5d5d2fda53849df7a52',
  '4bf8a466aac185a0ff237b737e0c6a30faac40d843b81e9f68838015d3f3546f',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0013_permission_alert_kind.sql',
  'e3c00b23171f3e54292b81ef7e87dbd70215f25fba20def7b97bd0d578536a3a',
  'c3eaf1f2caf07835f06914eae088666f509bd444c5e93a99ac7860267f2edb94',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0014_deployment_outcome_unknown.sql',
  '0ccfc858737cdd19747fc29d897dae83fb105285713dc426841f9fd30c155272',
  'a4fa7bf4b77c591fed67de6b0973bfabc10109da47aaeaa70393a187b48c0657',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0015_alert_webhook_ref.sql',
  'f08271fc3b4a13601cee7d9f3f05c8e707a650ed642c5e4c76b53b4dcd2744ce',
  '0c3297fe15bcaadd61b16519a0921ee0fa0f2c0ee8865994e221055653bcf85b',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0016_commission_report.sql',
  'd95d62ed008d7f416768f192335f42c036bb29fdef96ebc542f161fe1fc15c70',
  'bd61384350434cf821a42b513e2271ba492df67373ede78410d442ea6efbcd28',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0017_classification_override.sql',
  'e048d4557c4b0a57c0116d2c4b50ece48a98565c3dfc8204f2e50478c492d137',
  'ab7de3b73a1235bcc7bef31074a180126eee669fbf4bddf5584fb317f3da2e13',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0018_classification_subjects.sql',
  '21fe4c750101357de26c56058ff62bd615308f2ae59b8dee65a00a30506b74f7',
  '81f6195ec0dfc9b812bf8d90208f123b9c3d9a2aea29ef8a7c4572edbe822378',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');

INSERT OR IGNORE INTO catalog_schema_migration
  (filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (
  '0019_watchdog_audit_evidence.sql',
  '1f70cc65c046f9642c8f35e9c45dc169c91790ec4e4b1d68a1e0835162a77e29',
  'be7a5d82f14b6712e0a279a3840255ab95703dc861814a12c210098e02616f75',
  '2026-12-26T00:00:00Z', 'backfill', 'applied before this ledger existed; applied_at is the date the production schema was verified against a replay of these files, not the date it ran');
