-- THE FOURTH TIME THIS EXACT FAULT HAS TAKEN THE WATCHDOG DOWN (INC-0019).
--
-- `catalog_alert.kind` carries `CHECK (kind IN (...))`. SQLite cannot alter a
-- CHECK, so adding a kind rebuilds the table. 0010, 0013 and 0021 each did
-- that, and 0021's header is a plainly written warning against doing the thing
-- that has now been done again:
--
--     THIS MIGRATION MUST BE APPLIED BEFORE THE CODE THAT WRITES THE KIND IS
--     DEPLOYED ... the insert fails inside `runWatchdog`, which means the
--     whole assessment throws and NO alert is written, including the kinds
--     that were working.
--
-- On 26 December 2026 the content audit shipped. It raises conditions of kind
-- `claim_contradicted`, declared in the `AlertCondition` union in
-- services/catalog/src/automation/watchdog.ts and used in
-- services/catalog/src/automation/content-audit.ts. TypeScript accepted it
-- because the union was widened in the same change. No migration was written,
-- so the database had never heard of the kind.
--
-- MEASURED CONSEQUENCE, read from production on 2026-12-29T10:58Z:
--
--   catalog_watchdog_run
--     started_at       2026-12-29T10:41:11.000Z
--     last_checked_at  2026-12-28T06:41:11.000Z   <- 28 hours stale
--     outcome          failed
--     failure_detail   D1_ERROR: CHECK constraint failed: kind IN
--                      ('missed_cron','cycle_failed','source_failing',
--                       'catalogue_shrank','permission_stale',
--                       'identity_swapped','deploy_unfinished')
--
-- Every hourly run since 2026-12-28T07:41 has died at the same statement: the
-- UPSERT into `catalog_alert` in `runWatchdog`. Partial progress is visible in
-- the table — the three `identity_swapped` warnings written at 02:41:11Z went
-- in before the loop reached the rejected row — which is what makes this an
-- all-or-nothing cycle failure rather than a single lost alert.
--
-- The damage is wider than one missing alert. Because the throw happens
-- BEFORE `recordHeartbeat`, three alerts that were true yesterday and are not
-- true today cannot be resolved: generation 48 published at 02:17:12Z and the
-- watchdog completed none of the runs that would have cleared the two
-- `missed_cron` alerts. A watchdog that cannot close an alert is a watchdog
-- whose open alerts stop meaning anything.
--
-- THIS IS NOT A WEAKENING. The constraint keeps doing its job: it still
-- rejects every string that is not a declared kind, which is what caught the
-- 2026-12-20 typo. What changes is that the database's enumeration is made to
-- match the enumeration the code has already been type-checked against. A
-- constraint that disagrees with the only writer is not a stronger
-- constraint; it is an outage with extra steps.
--
--   claim_contradicted   warning   a public page states something the
--                                  catalogue no longer supports, or the audit
--                                  that would have checked could not run
--
-- Adding the kind is necessary but NOT sufficient, and on its own it would be
-- the fourth identical patch. The drift between the TypeScript union and this
-- CHECK is now asserted in CI by
-- services/catalog/test/alert-kind-drift.test.mjs, which reads BOTH this
-- directory and watchdog.ts and fails when either side gains a kind the other
-- lacks. That test is the actual fix; this migration is the arrears.
--
-- Rows are copied rather than dropped, for the reason 0010 gives.
CREATE TABLE catalog_alert_new (
  key            TEXT PRIMARY KEY,
  kind           TEXT NOT NULL
                   CHECK (kind IN ('missed_cron','cycle_failed','source_failing','catalogue_shrank','permission_stale','identity_swapped','deploy_unfinished','claim_contradicted')),
  severity       TEXT NOT NULL CHECK (severity IN ('warning','critical')),
  first_seen_at  TEXT NOT NULL,
  last_seen_at   TEXT NOT NULL,
  seen_count     INTEGER NOT NULL DEFAULT 1,
  resolved_at    TEXT,
  detail         TEXT,
  notified_at    TEXT
);

INSERT INTO catalog_alert_new
  (key, kind, severity, first_seen_at, last_seen_at, seen_count, resolved_at, detail, notified_at)
SELECT
  key, kind, severity, first_seen_at, last_seen_at, seen_count, resolved_at, detail, notified_at
FROM catalog_alert;

DROP TABLE catalog_alert;
ALTER TABLE catalog_alert_new RENAME TO catalog_alert;

-- The indexes went with the old table.
CREATE INDEX IF NOT EXISTS alert_open ON catalog_alert (resolved_at, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS alert_kind ON catalog_alert (kind, last_seen_at DESC);
