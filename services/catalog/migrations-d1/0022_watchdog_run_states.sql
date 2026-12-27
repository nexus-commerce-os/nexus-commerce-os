-- A RUN THAT FAILS MUST SAY SO, DURABLY.
--
-- `catalog_watchdog_run` held one row with one timestamp and
-- `CHECK (outcome IN ('checked','refused'))`. Its own comment explains the
-- design: the heartbeat is "written LAST in the run, after the alert writes.
-- A heartbeat recorded before the work would say the watchdog is alive while
-- its writes fail."
--
-- That reasoning is sound and its consequence is severe. On 26-27 December
-- 2026 two consecutive runs threw inside `runWatchdog` — before the heartbeat
-- — and left NOTHING. The table still read 22:41:11 while the cron fired at
-- 23:41 and 00:41 exactly as scheduled. From the database, a Worker killed on
-- arrival and a cron that stopped firing look identical, and they need
-- opposite responses.
--
-- So: keep the original guarantee, and add the one it was missing.
--
--   started_at        written FIRST, every run. The cron fired.
--   last_checked_at   unchanged meaning: the last run that COMPLETED. This is
--                     freshness, and a failing run must never advance it.
--   finished_at       when the most recent run stopped, however it stopped.
--   outcome           how it stopped, 'started' while it is still going.
--   failure_detail    why, when it failed. Not a log line: a row.
--
-- READING IT:
--   started_at fresh, last_checked_at stale   → running and failing
--   both stale                                → not running at all
--   outcome 'started' and finished_at NULL    → in flight, or died so hard it
--                                               could not even record failure
--
-- The three are different faults. One timestamp could not tell them apart,
-- which is why the first hour of that outage was spent on the wrong question.
--
-- `started` and `failed` join the CHECK. The CHECK is kept rather than dropped
-- for the reason 0010 gives about `kind`: a typo must not become a silent
-- state nobody groups by.
CREATE TABLE catalog_watchdog_run_new (
  -- Exactly one row, enforced rather than assumed.
  id               INTEGER PRIMARY KEY CHECK (id = 1),
  -- Written FIRST in every run. Proves the schedule fired, whatever follows.
  --
  -- NULLABLE, and deliberately so. A migration must be applied BEFORE the code
  -- that uses it (INC-0002, INC-0013), which means there is always a window
  -- where the LIVE Worker still sends the old statement — one that names no
  -- `started_at`. Declared NOT NULL, that statement fails with
  --
  --     NOT NULL constraint failed: catalog_watchdog_run.started_at
  --
  -- inside the same `runWatchdog` call that INC-0013 died in, which would have
  -- repeated that outage while fixing it. Measured against this exact schema
  -- before it shipped, not reasoned about.
  --
  -- So NULL has a meaning: this run's start was never recorded, because it was
  -- written by code older than the column. The test
  -- `THE STATEMENT THE DEPLOYED WORKER SENDS STILL WORKS` holds the line.
  started_at       TEXT,
  -- The last run that COMPLETED. Freshness. A failed run does not touch it.
  last_checked_at  TEXT    NOT NULL,
  -- When the most recent run stopped, however it stopped. NULL while in flight.
  finished_at      TEXT,
  conditions_open  INTEGER NOT NULL DEFAULT 0,
  outcome          TEXT    NOT NULL
                     CHECK (outcome IN ('started','checked','refused','failed')),
  -- Why it failed, when it failed. A row, not a log line nobody tails.
  failure_detail   TEXT,
  audit_outcome    TEXT CHECK (audit_outcome IS NULL OR audit_outcome IN ('audited','failed')),
  audit_pages      INTEGER,
  audit_contradictions INTEGER
);

-- The existing row carries forward. Its single timestamp was a COMPLETION, so
-- it seeds both columns: nothing is invented about when that run started.
INSERT INTO catalog_watchdog_run_new
  (id, started_at, last_checked_at, finished_at, conditions_open, outcome,
   failure_detail, audit_outcome, audit_pages, audit_contradictions)
SELECT
  id, last_checked_at, last_checked_at, last_checked_at, conditions_open, outcome,
  NULL, audit_outcome, audit_pages, audit_contradictions
FROM catalog_watchdog_run;
-- The carried-forward row DOES get a started_at: its single timestamp was a
-- completion, so that run certainly started no later. Nothing is invented —
-- only rows written by old code AFTER this migration can be NULL.

DROP TABLE catalog_watchdog_run;
ALTER TABLE catalog_watchdog_run_new RENAME TO catalog_watchdog_run;
