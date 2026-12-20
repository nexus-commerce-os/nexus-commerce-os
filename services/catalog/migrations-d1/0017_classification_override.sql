-- NUMBERED 0017, NOT 0015, AND THE REASON MATTERS.
--
-- This repository carries TWO lineages that share no files and ONE production
-- D1 that they both write to. Migrations 0001-0014 are byte-identical in both
-- `services/catalog/migrations-d1` directories. From 0015 they diverge:
--
--   main    0015_alert_webhook_ref.sql, 0016_commission_report.sql
--   release 0017_classification_override.sql  (this file)
--
-- Written as 0015 this file would have taken a number already spent on a
-- different migration against the same database, leaving the applied order
-- ambiguous and two unrelated files answering to one name. 0017 is after
-- everything either lineage has issued, so it is unambiguous from both sides.
--
-- The divergence itself is older than this file and is not fixed here: the
-- release lineage's directory is simply missing main's 0015 and 0016, so its
-- test helper (which concatenates every .sql in this folder) builds a schema
-- without `alert_webhook_ref` or `catalog_commission_report`. Nothing in this
-- migration touches either, so nothing here depends on that gap — but the
-- next person to add a table should know the two sets are not the same set.

-- 0015 — a classification we can defend, beside the one the feed sent.
--
-- The feed's own fields were being published as facts about the product.
-- Measured on production on 20 December 2026: every one of the 251 imported
-- offers carries brand="Soundcore", because that column holds the CJ
-- ADVERTISER — programme 7382109 — which sells Anker, eufy, Nebula and
-- AnkerWork hardware. 98 of 215 published products therefore told Google a
-- false manufacturer. A voice-recorder bracelet sits in
-- "home-theater-projectors" for the same kind of reason: the category is the
-- merchant's own shelf label, not a taxonomy.
--
-- THE SOURCE ROW IS NEVER EDITED. catalog_merchant_offer and catalog_product
-- keep saying exactly what arrived, forever: an import that cannot be
-- replayed to the same result is not an import, and a correction that
-- destroys its own input cannot be reviewed or reversed. Every correction is
-- a SEPARATE row here, carrying the value it replaces.
--
-- Each row answers, without anyone having to ask:
--   what did the source say            source_value
--   what do we publish instead         normalised_value   (NULL = publish nothing)
--   on what evidence                   evidence
--   under which rule                   rules_version + reason_code
--   decided how, and by whom           basis + review_state + decided_by
--
-- NULL normalised_value is a first-class answer and the table must keep it
-- sayable. 19 of 215 titles name no brand, and one of those is a eufy video
-- doorbell the feed calls Soundcore: publishing nothing is correct there, and
-- is a DIFFERENT statement from "not yet classified", which is why
-- review_state carries 'unresolved' separately.

CREATE TABLE catalog_classification_override (
  id TEXT PRIMARY KEY,

  -- Which field of the product this row speaks about.
  subject TEXT NOT NULL CHECK (subject IN ('brand', 'category')),
  product_id TEXT NOT NULL REFERENCES catalog_product(id),

  -- VERBATIM from the source, copied at decision time. Kept even when it is
  -- identical to the normalised value: "the feed already agreed" is evidence,
  -- and a row that drops it cannot prove the rule was ever applied.
  source_value TEXT,

  -- What the public surfaces use. NULL means PUBLISH NOTHING — never "fall
  -- back to the source", which is the behaviour this table exists to stop.
  normalised_value TEXT,

  -- How it was decided.
  --   rule       a deterministic rule matched; no human looked
  --   review     a person decided, and said why in `evidence`
  --   unresolved nothing matched and nobody has ruled; publish nothing
  basis TEXT NOT NULL CHECK (basis IN ('rule', 'review', 'unresolved')),

  -- WHY, in words a reviewer can check against the product: the token the
  -- title matched, the sentence a reviewer wrote. Never empty.
  evidence TEXT NOT NULL,

  -- Which version of the rules produced this. A rule change is a new version
  -- and a new decision; old rows keep saying what the old rule concluded.
  rules_version TEXT NOT NULL,

  -- Machine-readable, so a dashboard can group thousands of these.
  reason_code TEXT NOT NULL,

  -- Whether a human has ruled on it. 'automatic' is the honest default: it
  -- says a machine decided and nobody has checked, which is NOT the same as
  -- 'accepted'. A rule's output must never be born already approved.
  review_state TEXT NOT NULL DEFAULT 'automatic'
    CHECK (review_state IN ('automatic', 'accepted', 'rejected', 'unresolved')),
  decided_by TEXT NOT NULL DEFAULT 'automatic',
  decided_at TEXT NOT NULL,

  -- One live decision per field per product. A second one is a replacement,
  -- not an addition, so the public surface can never have two answers.
  UNIQUE (subject, product_id),

  -- A rejected decision must not be publishable: it is kept as history.
  CHECK (review_state <> 'rejected' OR normalised_value IS NULL),
  -- An unresolved row states no value, by definition.
  CHECK (basis <> 'unresolved' OR normalised_value IS NULL),
  CHECK (length(evidence) > 0)
);

-- The read path asks "what do we publish for these products?" one subject at
-- a time, so that is the index. D1 bills rows read.
CREATE INDEX catalog_classification_override_subject
  ON catalog_classification_override (subject, product_id);
