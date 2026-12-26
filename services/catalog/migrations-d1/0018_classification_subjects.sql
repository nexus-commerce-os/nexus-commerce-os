-- Two more identities the catalogue has always had and never named.
--
-- `catalog_classification_override` was created with
-- CHECK (subject IN ('brand', 'category')), which was right for what
-- existed. The data holds four identities that are now distinct —
-- merchant, advertiser, manufacturer, product — and two that are not:
--
--   PRODUCT FAMILY   the model, independent of its colourway. Measured on
--                    the live catalogue of 2026-12-20: 212 offers collapse
--                    to 192 families, and 13 of those families hold 33
--                    offers between them. The catalogue has grown since
--                    (217 on 2026-12-26); the figures above are the
--                    measurement this migration was written from, not a
--                    running total.
--
--   VARIANT          the colourway or finish within a family. "Gloss
--                    Blue", "Matte Black".
--
-- Today those 33 offers are 33 unrelated products. The first screen of
-- /products is four near-identical "AeroFit 2 Pro" cards, and a visitor
-- on one of them has no way to reach the other three.
--
-- NOTHING ABOUT THE PUBLISHED COUNT CHANGES. A GTIN is still a product,
-- and the published total is whatever it was before this ran. This
-- records which products are siblings, so the
-- pages can say so. Collapsing them would silently restate a figure the
-- site publishes, which is the opposite of the point.
--
-- SQLite cannot alter a CHECK, so the table is rebuilt. Every column,
-- index, constraint and row is carried across unchanged — the only
-- difference is the two new subjects.

PRAGMA foreign_keys = OFF;

CREATE TABLE catalog_classification_override_new (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL
    CHECK (subject IN ('brand', 'category', 'family', 'variant')),
  product_id TEXT NOT NULL REFERENCES catalog_product(id),
  source_value TEXT,
  normalised_value TEXT,
  basis TEXT NOT NULL CHECK (basis IN ('rule', 'review', 'unresolved')),
  evidence TEXT NOT NULL,
  rules_version TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  review_state TEXT NOT NULL DEFAULT 'automatic'
    CHECK (review_state IN ('automatic', 'accepted', 'rejected', 'unresolved')),
  decided_by TEXT NOT NULL DEFAULT 'automatic',
  decided_at TEXT NOT NULL,
  UNIQUE (subject, product_id),
  CHECK (review_state <> 'rejected' OR normalised_value IS NULL),
  CHECK (basis <> 'unresolved' OR normalised_value IS NULL),
  CHECK (length(evidence) > 0)
);

INSERT INTO catalog_classification_override_new
  (id, subject, product_id, source_value, normalised_value, basis, evidence,
   rules_version, reason_code, review_state, decided_by, decided_at)
SELECT id, subject, product_id, source_value, normalised_value, basis, evidence,
       rules_version, reason_code, review_state, decided_by, decided_at
  FROM catalog_classification_override;

DROP TABLE catalog_classification_override;

ALTER TABLE catalog_classification_override_new
  RENAME TO catalog_classification_override;

CREATE INDEX catalog_classification_override_subject
  ON catalog_classification_override (subject, product_id);

PRAGMA foreign_keys = ON;
