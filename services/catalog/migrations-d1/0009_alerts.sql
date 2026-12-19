-- ALERTS THAT OUTLIVE THE PROCESS THAT RAISED THEM.
--
-- The pipeline already records what every cycle did, in `catalog_sync_cycle`,
-- and that answers "did it run, and what did it do?" for anyone who looks.
-- Nobody looks at 02:17.
--
-- What it CANNOT answer is the one failure that matters most: a cycle that
-- never happened. A scheduler that stops firing writes no row, and a missing
-- row is indistinguishable from a quiet day — the record of a Worker that
-- died three weeks ago looks exactly like the record of one that ran and
-- found nothing to do.
--
-- So a separate Worker on a separate schedule asks the question from outside
-- and writes the answer here. Rows persist because the Worker that wrote them
-- is gone a moment later, and because a condition that cleared itself at 04:00
-- still needs to be visible at 09:00.
CREATE TABLE IF NOT EXISTS catalog_alert (
  -- STABLE PER CONDITION, not per observation: `missed-cron`, or
  -- `source-failing:cj:soundcore:shopping`. The watchdog runs hourly and the
  -- same fault is still true an hour later; a row per sighting would bury the
  -- second fault under a hundred copies of the first.
  key            TEXT PRIMARY KEY,
  -- Machine-readable, so a dashboard can group without parsing prose.
  kind           TEXT NOT NULL
                   CHECK (kind IN ('missed_cron','cycle_failed','source_failing')),
  severity       TEXT NOT NULL CHECK (severity IN ('warning','critical')),
  first_seen_at  TEXT NOT NULL,
  last_seen_at   TEXT NOT NULL,
  -- How many consecutive checks have seen it. A fault seen once may be a
  -- blip; one seen twelve times is not.
  seen_count     INTEGER NOT NULL DEFAULT 1,
  -- SET WHEN THE CONDITION STOPS BEING TRUE, and the row is kept. "It
  -- recovered" is information, and deleting the row would throw away both the
  -- fact that it happened and how long it lasted.
  resolved_at    TEXT,
  -- What a human needs in order to act, in words. Never a secret: this text
  -- reaches dashboards and, if one is configured, an outbound webhook.
  detail         TEXT NOT NULL,
  -- Whether the alert has been handed to a delivery channel yet, so a
  -- channel configured later does not replay a month of history.
  notified_at    TEXT
);

CREATE INDEX IF NOT EXISTS alert_open ON catalog_alert (resolved_at, last_seen_at DESC);
CREATE INDEX IF NOT EXISTS alert_kind ON catalog_alert (kind, last_seen_at DESC);
