-- 0014 — "we could not tell" is an outcome, and the ledger had no word for it.
--
-- `catalog_deployment.outcome` allowed started/activated/failed. On
-- 19 December the Cloudflare API timed out while the deploy script was
-- reading back the version tag, the reader returned null for "could not
-- ask" exactly as it did for "there is no tag", and two deploys that were
-- in fact live and correctly tagged were recorded as `failed`.
--
-- A provenance ledger exists to answer "which commit is live?". An entry
-- that says `failed` about a running Worker does not merely fail to answer
-- — it answers wrongly, and the next person reading it either rolls back
-- something healthy or learns to distrust the ledger. Both cost what
-- INC-0003 cost.
--
-- `unknown` is NOT a softer `failed`. It says: the upload was made, and we
-- could not confirm what Cloudflare did with it. Nothing downstream may
-- read it as proof the commit is live, and nobody should read it as proof
-- that it is not.
--
-- APPLY THIS BEFORE DEPLOYING THE SCRIPT THAT WRITES THE WORD. SQLite
-- cannot alter a CHECK, so the table is rebuilt (as 0010 and 0013 did).
-- Deploying does not apply migrations (INC-0002), and here the failed
-- insert would land AFTER a Worker went live — the deploy would succeed
-- and the record of it would throw.

PRAGMA foreign_keys = OFF;

CREATE TABLE catalog_deployment_new (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  worker           TEXT NOT NULL,
  git_sha          TEXT NOT NULL,
  shipping_branch  TEXT NOT NULL,
  artifact_digest  TEXT NOT NULL,
  worker_version   TEXT,
  rollback_target  TEXT,
  holder           TEXT NOT NULL,
  recorded_at      TEXT NOT NULL,
  outcome          TEXT NOT NULL CHECK (outcome IN ('started', 'activated', 'failed', 'unknown')),
  detail           TEXT
);

INSERT INTO catalog_deployment_new
  (id, worker, git_sha, shipping_branch, artifact_digest, worker_version,
   rollback_target, holder, recorded_at, outcome, detail)
SELECT id, worker, git_sha, shipping_branch, artifact_digest, worker_version,
       rollback_target, holder, recorded_at, outcome, detail
  FROM catalog_deployment;

DROP TABLE catalog_deployment;

ALTER TABLE catalog_deployment_new RENAME TO catalog_deployment;

CREATE INDEX IF NOT EXISTS idx_catalog_deployment_worker_time
  ON catalog_deployment (worker, recorded_at DESC);

PRAGMA foreign_keys = ON;
