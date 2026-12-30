-- =============================================================================
-- STAGE 1 OF THREE: THE TABLES ONLY. NOTHING WRITES TO THEM YET.
--
-- The approved plan separates schema migration, identity reconciliation and
-- routing activation into independently tested stages. This is the first.
-- After it runs, production holds two empty tables and one empty column, and
-- behaves in every respect exactly as it did before. That is the whole point:
-- it is deployable on its own, it is reversible on its own, and it cannot
-- change a single page.
--
-- WHY A REGISTRY AT ALL (INC-0020, and its mirror image).
--
-- `catalog_product.id` is `gtin:<gtin>`, and `productSlug()` ends the slug with
-- the last 12 characters of that key. So a product's identity, and its public
-- URL, are both derived from a field the merchant controls and changes.
--
-- Both directions have now happened in this database:
--
--   December 2026   the GTIN moved and the merchant SKU held. Six SKUs each
--                   wear two GTINs; three have reversed repeatedly. Two
--                   public URLs are 404 as a result.
--   Generation 35   the merchant SKU moved (A1695H11 -> A1119H11) and the
--                   GTIN held. The retired offer shadowed the live one and
--                   two in-stock power banks were kept out of the catalogue
--                   until the duplicate rule was fixed at generation 38.
--
-- Re-keying identity on the merchant SKU would have survived December and
-- failed at generation 35. There is no merchant-supplied field that is stable,
-- because an identifier derived from feed content is not an identifier — it is
-- a cached value. The stable identifier has to be internal, and the external
-- ones have to be recorded as observations that carry their evidence.
--
-- WHAT THE EVIDENCE ACTUALLY SUPPORTS, read from production 2026-12-29.
--
-- `catalog_merchant_offer` is UNIQUE on `(merchant_id, merchant_offer_id)`.
-- All six pairs therefore share 6 offer rows between 12 link rows in
-- `catalog_product_offer`: both identities in a pair read the SAME offer. The
-- orphan is a link row that was never deleted when the GTIN moved, not a
-- rival product.
--
-- Meanwhile MPN is absent on all twelve identities, `variant_group_id` is
-- absent on all twelve, and `brand` carries the advertiser. The corroborating
-- attributes one would want do not exist here — which is exactly why this
-- table makes evidence mandatory rather than optional, and why no alias can
-- reach 'confirmed' without a named reviewer.
--
-- WHY `slug` IS IN THE KIND LIST ALREADY, BEFORE ANYTHING READS IT.
--
-- Routing is Stage 3 and this migration does not serve a single redirect. The
-- kind is declared now anyway, because a CHECK constraint in SQLite cannot be
-- altered: adding one value rebuilds the table. This repository has paid that
-- bill four times on `catalog_alert.kind` (0010, 0013, 0021, 0024), the last
-- of which took the watchdog down for 28 hours. Declaring the value a stage
-- early costs nothing; declaring it a stage late costs a table rebuild on a
-- table that by then holds the identity history.
--
-- WHAT IS DELIBERATELY NOT HERE.
--
--   * No index on `catalog_product.identity_id`. An index would block
--     `ALTER TABLE ... DROP COLUMN`, and reversibility matters more than a
--     lookup across 218 rows. Stage 2 adds the index when it populates the
--     column.
--   * No backfill. Stage 2 seeds `identity_id` FROM THE EXISTING PRODUCT KEY,
--     so every one of the 218 current canonical URLs stays byte-identical and
--     the registry starts life agreeing with production rather than renaming
--     it.
--   * No index on `catalog_product.identity_id` — see above. Chains and loops
--     ARE prevented here, by the triggers at the end of this file, after a
--     probe showed the single-row CHECK caught only self-reference while a
--     two-step cycle and a three-step chain both inserted cleanly.
--
-- HOW TO REVERSE IT.
--
--   DROP TABLE IF EXISTS catalog_identity_alias;
--   DROP TABLE IF EXISTS catalog_product_identity;
--   ALTER TABLE catalog_product DROP COLUMN identity_id;
--
-- Nothing reads these tables and nothing writes the column, so the reversal
-- cannot lose data that anything depends on. It is additive in the strict
-- sense: no existing row is rewritten, no existing constraint is relaxed and
-- no existing table is rebuilt.
-- =============================================================================

-- The opaque internal identity. `identity_id` is meaningless by construction:
-- it is not parsed, not displayed and never derived from feed content.
CREATE TABLE IF NOT EXISTS catalog_product_identity (
  identity_id  TEXT PRIMARY KEY,
  created_at   TEXT NOT NULL,
  retired_at   TEXT,
  merged_into  TEXT REFERENCES catalog_product_identity (identity_id),
  note         TEXT,

  -- An identity cannot be merged into itself. This is the only part of
  -- acyclicity a single row can see.
  CHECK (merged_into IS NULL OR merged_into <> identity_id),

  -- An identity that points somewhere else must be retired. A live identity
  -- that also forwards is the state that produces a redirect to a page that
  -- itself redirects.
  CHECK (merged_into IS NULL OR retired_at IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS product_identity_merged
  ON catalog_product_identity (merged_into) WHERE merged_into IS NOT NULL;

-- Every external identifier an identity has ever worn, with the evidence that
-- put it there. This is the table whose absence meant the December history had
-- to be reconstructed from orphaned rows.
CREATE TABLE IF NOT EXISTS catalog_identity_alias (
  identity_id        TEXT NOT NULL REFERENCES catalog_product_identity (identity_id),
  kind               TEXT NOT NULL
                       CHECK (kind IN ('gtin','brand_mpn','merchant_sku','slug')),
  value              TEXT NOT NULL,

  -- WHO THE VALUE IS UNIQUE TO. A GTIN and a slug are global; a merchant's SKU
  -- means nothing without the merchant, and `A3949062` is Soundcore's string,
  -- not the world's. With one merchant live this distinction is invisible,
  -- which is exactly why it has to be made now: the first time a second
  -- merchant reused a SKU string the unique index below would have REFUSED a
  -- legitimate product, not merely mis-scoped one.
  --
  -- The empty string, not NULL. SQLite treats NULLs as distinct in a UNIQUE
  -- index, so a nullable scope would silently stop enforcing uniqueness on
  -- every global kind — the opposite of the intent.
  scope              TEXT NOT NULL DEFAULT '',

  -- NOT NULL, with no default. An alias with no evidence is the thing this
  -- whole exercise exists to prevent; there is no honest empty value for it.
  evidence           TEXT NOT NULL,

  -- 'ambiguous' is the quarantine state and the only one a machine may write.
  review_state       TEXT NOT NULL
                       CHECK (review_state IN ('confirmed','ambiguous','rejected')),

  first_observed_at  TEXT NOT NULL,
  last_observed_at   TEXT NOT NULL,
  reviewed_at        TEXT,
  reviewed_by        TEXT,

  PRIMARY KEY (identity_id, kind, value),

  CHECK (last_observed_at >= first_observed_at),

  -- A merchant SKU carries its merchant; nothing else may.
  CHECK ((kind = 'merchant_sku') = (scope <> '')),

  -- THE RULE THE PLAN ASKS FOR, WRITTEN WHERE IT CANNOT BE FORGOTTEN:
  -- identical titles or matching SKUs alone are insufficient. A row may only
  -- leave quarantine when a named reviewer and a time are recorded, so no
  -- automated matcher can promote its own guess to 'confirmed'.
  CHECK (
    (review_state = 'ambiguous' AND reviewed_at IS NULL AND reviewed_by IS NULL)
    OR (review_state IN ('confirmed','rejected')
        AND reviewed_at IS NOT NULL AND reviewed_by IS NOT NULL)
  )
);

-- ONE CONFIRMED IDENTIFIER BELONGS TO ONE IDENTITY. This is the guard against
-- an incorrect merge: two identities cannot both hold a confirmed claim on the
-- same GTIN, SKU or slug. Quarantined and rejected rows are exempt, because
-- recording a contested claim is the point of quarantine.
CREATE UNIQUE INDEX IF NOT EXISTS identity_alias_confirmed_value
  ON catalog_identity_alias (kind, scope, value) WHERE review_state = 'confirmed';

CREATE INDEX IF NOT EXISTS identity_alias_by_identity
  ON catalog_identity_alias (identity_id, kind);

CREATE INDEX IF NOT EXISTS identity_alias_quarantined
  ON catalog_identity_alias (review_state, last_observed_at DESC)
  WHERE review_state = 'ambiguous';

-- Nullable, unindexed, unpopulated. Stage 2 seeds it from the existing product
-- key so no slug changes, then adds the index.
ALTER TABLE catalog_product ADD COLUMN identity_id TEXT REFERENCES catalog_product_identity (identity_id);

-- =============================================================================
-- NO CHAINS AND NO LOOPS, ENFORCED BY THE DATABASE RATHER THAN BY INTENTION.
--
-- An earlier revision of this migration said chains and cycles would be
-- "resolved transitively at write time" by Stage 2. That was a promise about
-- code that does not exist yet, and the schema accepted both faults in the
-- meantime. Measured on this very file before these triggers were added:
--
--   pid_a -> pid_b -> pid_a      ACCEPTED   (a two-step cycle)
--   pid_c1 -> pid_c2 -> pid_c3   ACCEPTED   (a three-step chain)
--
-- The single-row CHECK above caught only self-reference, because a CHECK sees
-- one row and both faults need two.
--
-- THE INVARIANT, chosen because it makes both faults impossible at once
-- instead of detecting them: `merged_into` MUST point at a LIVE identity.
--
--   A cycle needs every identity in it retired. The target of the last hop
--   would have to be retired, and a retired target is refused.
--   A chain needs its middle identity retired. Same refusal.
--
-- So every retired identity points DIRECTLY at a live one, and a redirect is
-- always exactly one hop. There is no transitive resolution to get wrong, and
-- no depth limit to tune.
--
-- The cost is explicit and deliberate: retiring an identity that others point
-- at is refused until those pointers are moved. That is a real operation
-- somebody must perform, and it is the right place for the work — repointing
-- two aliases is cheap, while discovering a redirect loop in production from a
-- crawler report is not.
--
-- Written as triggers because SQLite cannot express "a column references
-- another row's state" declaratively. A foreign key constrains existence, not
-- the target's retirement.
-- =============================================================================

CREATE TRIGGER IF NOT EXISTS identity_merge_target_live_insert
BEFORE INSERT ON catalog_product_identity
WHEN NEW.merged_into IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'merged_into must point at a live identity: no chains, no loops')
  WHERE (
    SELECT retired_at FROM catalog_product_identity WHERE identity_id = NEW.merged_into
  ) IS NOT NULL;
END;

CREATE TRIGGER IF NOT EXISTS identity_merge_target_live_update
BEFORE UPDATE OF merged_into ON catalog_product_identity
WHEN NEW.merged_into IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'merged_into must point at a live identity: no chains, no loops')
  WHERE (
    SELECT retired_at FROM catalog_product_identity WHERE identity_id = NEW.merged_into
  ) IS NOT NULL;
END;

-- And the same invariant from the other side: an identity that others point at
-- cannot retire while they still point at it, because that would turn a
-- one-hop redirect into a chain after the fact.
CREATE TRIGGER IF NOT EXISTS identity_retire_blocked_by_pointers
BEFORE UPDATE OF retired_at ON catalog_product_identity
WHEN NEW.retired_at IS NOT NULL AND OLD.retired_at IS NULL
BEGIN
  SELECT RAISE(ABORT, 'cannot retire an identity that other identities are merged into; repoint them first')
  WHERE EXISTS (
    SELECT 1 FROM catalog_product_identity
     WHERE merged_into = NEW.identity_id AND identity_id <> NEW.identity_id
  );
END;
