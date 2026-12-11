-- A NEW ALERT KIND, AND WHY THIS IS A WHOLE TABLE REBUILD.
--
-- `catalog_alert.kind` carries `CHECK (kind IN (...))`, which is what stops a
-- typo becoming a silent third category nobody groups by. SQLite cannot alter
-- a CHECK constraint, so adding a kind means rebuilding the table.
--
-- The new kind is `catalogue_shrank`: an import that removed a fifth of the
-- catalogue while every other signal reported a successful cycle. None of the
-- existing conditions can see that — the cycle fires, the feed arrives, the
-- import applies, zero sources fail, and the site is simply smaller.
--
-- ROWS ARE COPIED, not dropped. The production table holds none today, so a
-- plain DROP would have worked and would also have been a habit worth not
-- having: the next person to add a kind may run this against a table with a
-- month of alert history, and "how long did that fault last" is the question
-- asked immediately after it clears.
CREATE TABLE catalog_alert_new (
  key            TEXT PRIMARY KEY,
  kind           TEXT NOT NULL
                   CHECK (kind IN ('missed_cron','cycle_failed','source_failing','catalogue_shrank')),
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
