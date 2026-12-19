-- WHERE CJ'S ANSWER ABOUT MONEY IS KEPT.
--
-- The commission read runs on every cycle and its result was written to the
-- Worker log and nowhere else. Workers Logs retention is enabled, but this
-- account's credential has no observability scope — the API answers
-- `no_access_to_workers_observability` — so the one fact the whole business
-- rests on ("has this site earned anything, and if not, was CJ actually
-- asked?") was unreadable minutes after it was established.
--
-- That is the third time today the same shape has appeared: INC-0002 recorded
-- a feed failure where nothing read it, INC-0008 recorded live Workers as
-- failed, and the watchdog detected faults it could not send. A measurement
-- nobody can read is not a measurement.
--
-- APPEND-ONLY, like catalog_import_run, because "what did CJ say, and when"
-- is the question, and a single overwritten row cannot answer it. The
-- distinction this table exists to preserve is `state`:
--
--   known    CJ was asked and answered. A zero here is a MEASURED zero.
--   unknown  CJ was not asked, or could not answer. `reason` says which.
--
-- Amounts are nullable and only ever set when state = 'known', so there is no
-- zero sitting in a column waiting to be mistaken for an answer. The currency
-- is stored as CJ states it and never assumed.
CREATE TABLE IF NOT EXISTS catalog_commission_report (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  recorded_at           TEXT    NOT NULL,
  window_from           TEXT    NOT NULL,
  window_to             TEXT    NOT NULL,
  state                 TEXT    NOT NULL CHECK (state IN ('known', 'unknown')),
  -- Why it is unknown. NULL when state = 'known'.
  reason                TEXT,
  -- The NAME of the credential used, never its value: without it "not known"
  -- cannot be told apart from "asked with the wrong credential", which is the
  -- bug that made every commission read lie for weeks.
  credential_ref        TEXT,
  commission_count      INTEGER,
  sale_amount           TEXT,
  commission_amount     TEXT,
  currency              TEXT,
  CHECK (state = 'unknown' OR commission_count IS NOT NULL),
  CHECK (state = 'known' OR reason IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS catalog_commission_report_recorded
  ON catalog_commission_report (recorded_at DESC);
