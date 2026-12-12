-- INC-0003 and INC-0004.
--
-- INC-0003: a Worker was deployed from a working tree whose HEAD was BEHIND the
-- merged shipping commit. The deploy succeeded, reported a new version id, and
-- shipped code that did not contain the fix it was deployed to ship. Nothing in
-- the output said which commit it came from, so the only way the staleness was
-- noticed was a column that stayed NULL in production data hours later.
--
-- INC-0004: two deployers (a background task and an interactive one) restored
-- the same Worker's cron schedule at the same time. Each read the state, each
-- wrote it, and the surviving schedule was whichever call landed last. The
-- Cloudflare API has no opinion about this; both calls are valid.
--
-- Neither has a technical fix inside the Worker. Both need something OUTSIDE
-- the deployer: a record of what was deployed from where, and ONE place that
-- says "somebody else is deploying this right now". D1 is that place because
-- a laptop, a CI runner and a parallel agent can all reach it, and none of
-- them can reach each other.

-- One row per Worker, held for the duration of a deploy. Keyed by Worker, so
-- deploying the runner does not block deploying the web Worker — the race that
-- actually happened was two deploys of the SAME Worker.
CREATE TABLE IF NOT EXISTS catalog_deployment_lock (
  worker       TEXT PRIMARY KEY,
  holder       TEXT NOT NULL,
  acquired_at  TEXT NOT NULL,
  -- A deployer that crashes must not wedge deployment forever, so the lock
  -- expires. It is deliberately longer than a deploy takes and shorter than a
  -- human would wait.
  expires_at   TEXT NOT NULL
);

-- What was actually deployed. Written BEFORE activation (outcome 'started') and
-- again after (outcome 'activated' | 'failed'), so a deploy that dies halfway
-- leaves evidence instead of silence.
CREATE TABLE IF NOT EXISTS catalog_deployment (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  worker           TEXT NOT NULL,
  git_sha          TEXT NOT NULL,
  shipping_branch  TEXT NOT NULL,
  artifact_digest  TEXT NOT NULL,
  worker_version   TEXT,
  rollback_target  TEXT,
  holder           TEXT NOT NULL,
  recorded_at      TEXT NOT NULL,
  outcome          TEXT NOT NULL CHECK (outcome IN ('started', 'activated', 'failed')),
  detail           TEXT
);

CREATE INDEX IF NOT EXISTS idx_catalog_deployment_worker_time
  ON catalog_deployment (worker, recorded_at DESC);
