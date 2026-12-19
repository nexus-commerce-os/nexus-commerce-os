-- A FIFTH ALERT KIND, BY THE SAME REBUILD 0010 ESTABLISHED.
--
-- `catalog_alert.kind` carries `CHECK (kind IN (...))` so a typo cannot become
-- a silent category nobody groups by. SQLite cannot alter a CHECK constraint,
-- so adding a kind rebuilds the table. 0010 did this for `catalogue_shrank`;
-- this does it for `permission_stale`.
--
-- WHAT THE NEW KIND IS FOR. `verifyAdvertiserRelationship` existed since
-- November and nothing called it, so Soundcore read `approved` with a
-- 27 November `verified_at` for twenty-two days and no condition in the
-- watchdog could mention it. Selling under rights nobody has confirmed was
-- invisible, which is the same shape of fault as the silent shrink 0010 was
-- added for: every signal green, and a real commercial exposure underneath.
--
-- It covers two situations, deliberately at different severities:
--   warning   approved, but last confirmed longer ago than the threshold —
--             probably fine, certainly unchecked
--   critical  recorded as NOT approved while active offers remain — the
--             catalogue is selling under rights we know are gone, until the
--             next publication removes them
--
-- THIS MIGRATION MUST BE APPLIED BEFORE THE CODE THAT WRITES THE KIND IS
-- DEPLOYED. Deploying does not apply migrations (INC-0002), and a Worker
-- writing `permission_stale` against the old CHECK fails the insert — which
-- in the watchdog means the whole assessment throws and NO alert is written,
-- including the four kinds that were working.
--
-- Rows are copied rather than dropped, for the reason 0010 gives.
CREATE TABLE catalog_alert_new (
  key            TEXT PRIMARY KEY,
  kind           TEXT NOT NULL
                   CHECK (kind IN ('missed_cron','cycle_failed','source_failing','catalogue_shrank','permission_stale')),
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
