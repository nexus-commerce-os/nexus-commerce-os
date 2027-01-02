-- NUMBERED 0027, AND IT FOLLOWS 0026 RATHER THAN REPLACING IT.
--
-- Two lineages share one production D1. The highest number SPENT against the
-- database is 0025 (`0025_product_identity_registry.sql`, main lineage). 0026
-- (`0026_outbound_click_count.sql`) is PREPARED AND NOT YET APPLIED, so 0027 is
-- the next number unambiguous from both sides. The ledger rule that 0017, 0023
-- and 0026 all wrote down is unchanged: a number, once prepared, is spent.
--
-- THIS MIGRATION DOES NOT DEPEND ON 0026. It references no table 0026 creates,
-- so the two may be applied in either order or 0026 may never be applied at
-- all. That is deliberate: 0026 is an analytics table held back on purpose, and
-- a performance fix must not become the reason to apply it.
--
-- APPLYING IT IS A SEPARATE ACT FROM DEPLOYING. Deploying a Worker does not run
-- a migration -- that was INC-0002:
--
--   npx wrangler d1 execute honesttotal-catalog-prod --remote \
--     --file services/catalog/migrations-d1/0027_generation_read_model.sql
--
-- and then recorded in the `catalog_schema_migration` ledger from a
-- main-lineage checkout, because the ledger tooling lives only there.
--
-- THE CODE DOES NOT REQUIRE THIS TABLE, and that is the whole safety argument.
-- Every read that consults it falls through to computing the answer live when
-- the table is absent, unsealed, stale or unreadable. A deploy that outruns
-- this migration is slower than intended and not wrong, which is the same
-- contract `generationScoped` already holds to: an optimisation is not allowed
-- to become a dependency.

-- WHY THERE IS A TABLE HERE AT ALL, with the measurement that caused it.
--
-- On 2027-01-02, at the close of the observation window, this account read
-- 3,472,468 D1 rows in a rolling day against a 5,000,000 free-tier limit and an
-- internal target below 2,000,000. Production's own share was 3,344,043, and
-- nine aggregate query shapes were 2,283,666 of it -- 68%. Each of those nine
-- recomputes, from the whole catalogue, an answer that changes only when the
-- catalogue is republished: the verified price drops (7,345 rows a run), the
-- availability tally (4,603), the brand and category facets (~2,860 each), the
-- price-range facet (2,627).
--
-- Thirty consecutive production requests added ZERO calls to any of them, so
-- this is not per-visitor work that caching failed to absorb. They run because
-- the Cache API is per-colocation and its entries live an hour, so every key is
-- refilled once an hour per colo whether anyone visits or not. Caching cannot
-- fix that; the refill is the cost. Computing the answer ONCE, when the
-- catalogue is published, is what fixes it.
CREATE TABLE IF NOT EXISTS catalog_generation_read_model (
  -- THE CACHE EPOCH, NOT THE GENERATION NUMBER, and the difference is the
  -- correctness of this table.
  --
  -- `PublicCatalogue.cacheEpoch()` digests the live generation, the newest
  -- import run, the newest classification decision, every image licence and
  -- every merchant relationship. The GENERATION alone moves only on
  -- republication, so a row keyed by it would survive a revoked licence, a
  -- suspended merchant or an edited category -- all of which change these
  -- answers and none of which republish anything.
  --
  -- Keyed by the epoch, a row for a superseded epoch is UNREACHABLE rather
  -- than merely old: nothing asks for it, there is no purge to get wrong, and
  -- the reader that cannot find one computes the answer live. This is the same
  -- property the Cache API key already relies on, spelled into a table.
  epoch TEXT NOT NULL,
  -- The read model's name, matching the cache key the Worker asks under, so
  -- one name means one answer in both tiers.
  name TEXT NOT NULL,
  -- The answer, as the JSON the Worker would have cached. Deliberately NOT
  -- rendered HTML: every page carries a per-response CSP nonce, and a stored
  -- page would serve one nonce to everybody for as long as the row lived,
  -- which is precisely the reuse a nonce exists to prevent.
  payload TEXT NOT NULL,
  -- WHEN, so a reader can refuse a row that is too old.
  --
  -- The epoch is meant to be sufficient on its own. This column exists because
  -- "meant to be" is not a guarantee: the Cache API bounded the same risk with
  -- a one-hour TTL, and a table with no TTL would remove that bound. A reader
  -- that ignores rows past a fixed age keeps it.
  computed_at TEXT NOT NULL,
  PRIMARY KEY (epoch, name)
);

-- THE SEAL, WHICH IS WHY A PARTIAL SET CANNOT BE READ.
--
-- The read models are written one statement at a time and a publication can be
-- interrupted between any two of them. Without this, a reader could find the
-- drops for an epoch and not the facets, and serve a page assembled from two
-- different pictures of the catalogue.
--
-- So the writer inserts every payload first and this row LAST, and no reader
-- consults any payload for an epoch that has no sealed row. An interrupted
-- write leaves rows nobody reads, which the next publication's epoch makes
-- unreachable anyway.
--
-- `count` is the completeness assertion: a reader checks that the number of
-- payloads it can see matches the number the writer says it wrote, so a row
-- lost after sealing is detected rather than assumed away.
CREATE TABLE IF NOT EXISTS catalog_generation_read_model_seal (
  epoch TEXT NOT NULL PRIMARY KEY,
  count INTEGER NOT NULL,
  sealed_at TEXT NOT NULL
);
