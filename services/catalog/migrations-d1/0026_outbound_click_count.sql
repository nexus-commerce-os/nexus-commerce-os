-- NUMBERED 0026, FOR THE REASON 0017 AND 0023 BOTH WROTE DOWN.
--
-- Two lineages share one production D1. The highest number SPENT against the
-- database is 0025 (`0025_product_identity_registry.sql`, main lineage), so
-- 0026 is the first number unambiguous from both sides.
--
-- APPLYING IT IS A SEPARATE ACT FROM DEPLOYING. Deploying a Worker does not
-- run a migration — that was INC-0002:
--
--   npx wrangler d1 execute honesttotal-catalog-prod --remote \
--     --file services/catalog/migrations-d1/0026_outbound_click_count.sql
--
-- and then recorded in the `catalog_schema_migration` ledger from a
-- main-lineage checkout, because the ledger tooling lives only there.
--
-- THE CODE DOES NOT REQUIRE THIS TABLE. The click counter is best-effort by
-- construction: if this migration has not been applied, the counting write
-- fails, the failure is swallowed, and the visitor is still redirected to the
-- merchant. That is deliberate. A shopper's click must never depend on our
-- bookkeeping, and a deploy that outruns its migration must not cost a sale.

-- WHAT THIS TABLE DELIBERATELY DOES NOT HOLD.
--
-- No IP address. No user agent. No session, cookie, visitor id, referrer or
-- timestamp finer than a date. There is no column here that could distinguish
-- one reader from another, because /cookies and /faq promise in public that
-- no such distinction is drawn, and that promise is the reason this table has
-- the shape it has rather than the shape analytics usually has.
--
-- What it holds is: this offer was clicked this many times on this UTC day.
-- That is enough to learn whether the catalogue sends anyone anywhere, and it
-- is the least that answers the question.
--
-- BOTS ARE IN HERE TOO, and nothing separates them out. A count from this
-- table is "recorded clicks", never "people" and never "verified interest".
-- Anything that renders it has to say so.
CREATE TABLE IF NOT EXISTS catalog_outbound_click (
  -- The offer clicked. Deliberately NOT a foreign key: offers are replaced
  -- wholesale on import and their ids churn, so a cascade would silently
  -- delete the history this table exists to keep. An orphaned row is a
  -- record of something that really happened and is worth more than
  -- referential tidiness.
  offer_id TEXT NOT NULL,
  -- UTC date, YYYY-MM-DD. A date and not a timestamp: an exact clock time is
  -- a weak identifier when traffic is this thin, and the question being asked
  -- is "does anyone click", not "when exactly".
  day TEXT NOT NULL,
  clicks INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (offer_id, day)
);
