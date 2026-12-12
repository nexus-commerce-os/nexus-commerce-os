-- THE WATCHDOG'S OWN PULSE, because a healthy one leaves no trace.
--
-- `catalog_alert` records faults. When the pipeline is fine the watchdog
-- writes nothing — so an empty table means either "checked, all well" or
-- "this Worker has not run since November", and THOSE ARE NOT THE SAME THING.
--
-- That is precisely the failure the watchdog was built to catch, turned on
-- itself: a missing row is indistinguishable from a quiet day. Measured on 11
-- Dec 2026, when the alert table was legitimately empty and there was no way
-- to tell from the data whether the 16:41 check had happened at all.
--
-- One row, overwritten every run. Not a history: how often it ran is not the
-- question, and an hourly cron would put nine thousand rows a year into a
-- table nobody queries for trends.
CREATE TABLE IF NOT EXISTS catalog_watchdog_run (
  -- Exactly one row, enforced rather than assumed.
  id               INTEGER PRIMARY KEY CHECK (id = 1),
  last_checked_at  TEXT    NOT NULL,
  -- What it concluded, so the heartbeat answers "and was anything wrong?"
  -- without a second query.
  conditions_open  INTEGER NOT NULL DEFAULT 0,
  -- Written LAST in the run, after the alert writes. A heartbeat recorded
  -- before the work would say the watchdog is alive while its writes fail.
  outcome          TEXT    NOT NULL CHECK (outcome IN ('checked', 'refused'))
);
