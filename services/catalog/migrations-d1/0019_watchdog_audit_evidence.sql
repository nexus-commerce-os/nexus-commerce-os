-- WHAT THE CONTENT AUDIT DID, WHERE SOMEONE CAN SEE IT.
--
-- The audit logs one line per run through console.log. That line only
-- exists while someone is tailing the Worker, and an attempt to tail it
-- timed out before it ever attached — so after the first scheduled run
-- there was no way to tell "the audit ran and found nothing" apart from
-- "the audit is not running at all". Both look like silence.
--
-- That is the same mistake watchdog.ts already warns about in its own
-- comments: a finding that lives only where nobody reaches has not been
-- found. A log nobody is tailing is exactly such a place.
--
-- So each run records what it checked. Three columns, and the one that
-- matters is `audit_outcome`: 'audited' when it ran, 'failed' when it
-- could not, NULL on a run from a build that predates the audit — three
-- states that silence alone cannot distinguish.

ALTER TABLE catalog_watchdog_run ADD COLUMN audit_outcome TEXT
  CHECK (audit_outcome IS NULL OR audit_outcome IN ('audited', 'failed'));

ALTER TABLE catalog_watchdog_run ADD COLUMN audit_pages INTEGER;

ALTER TABLE catalog_watchdog_run ADD COLUMN audit_contradictions INTEGER;
