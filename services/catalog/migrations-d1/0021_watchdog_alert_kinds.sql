-- TWO MORE ALERT KINDS, BY THE SAME REBUILD 0010 AND 0013 ESTABLISHED.
--
-- `catalog_alert.kind` carries `CHECK (kind IN (...))`. SQLite cannot alter a
-- CHECK constraint, so adding a kind rebuilds the table.
--
-- WHY THIS MIGRATION EXISTS, written plainly because the mistake was avoidable.
-- 0013 already said, in this directory:
--
--     THIS MIGRATION MUST BE APPLIED BEFORE THE CODE THAT WRITES THE KIND IS
--     DEPLOYED ... a Worker writing the kind against the old CHECK fails the
--     insert — which in the watchdog means the whole assessment throws and NO
--     alert is written, including the kinds that were working.
--
-- On 26 December 2026 `identity_swapped` was added to the TypeScript union and
-- deployed at 22:57 UTC with no migration. The warning above describes exactly
-- what followed, and it was worse than "no alert is written":
--
--   · 23:41 UTC — run threw, no heartbeat. Silence.
--   · 00:41 UTC — run threw, no heartbeat. Silence.
--
-- The insert fails inside `runWatchdog`, which is called before the heartbeat
-- is recorded, so the Worker left NO durable trace of either run. The only
-- evidence was `wrangler tail`, caught live at 00:41:11:
--
--     D1_ERROR: CHECK constraint failed:
--     kind IN ('missed_cron','cycle_failed','source_failing',
--              'catalogue_shrank','permission_stale')
--
-- The detection itself was correct throughout: the query finds the real
-- 26 December P20i swap against production and nothing else. The database was
-- simply never told the kind existed.
--
-- BOTH kinds go in together, `deploy_unfinished` included, because it is
-- already merged on main and deploying it against this same CHECK would
-- repeat the outage a second time.
--
--   identity_swapped   warning   a published product's GTIN changed under a
--                                stable merchant listing, so one URL 404s
--                                while the same product sells at another
--   deploy_unfinished  critical  a deployment ledger row opened and never
--                                recorded how it ended
--
-- Rows are copied rather than dropped, for the reason 0010 gives.
CREATE TABLE catalog_alert_new (
  key            TEXT PRIMARY KEY,
  kind           TEXT NOT NULL
                   CHECK (kind IN ('missed_cron','cycle_failed','source_failing','catalogue_shrank','permission_stale','identity_swapped','deploy_unfinished')),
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
