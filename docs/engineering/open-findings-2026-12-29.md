# Two open findings from the INC-0015 recovery

Investigated 29 December 2026, after the recovery gates passed. Neither is
fixed here. Both are written down with the measurement that found them so the
fix can be scoped honestly rather than guessed at.

---

## 1. The expensive facet `COUNT(*)` is the price filter, not the facets

`wrangler d1 insights` put two `COUNT(*) AS n` statements at **291,688 rows a
day across 60 runs** — 7,302 and 3,448 rows per call. The obvious reading is
that the two unconditional classification-override joins are to blame.

**They are not.** Measured on production with `meta.rows_read`, the same count
with only those two joins costs **672 rows**:

```
SELECT COUNT(*) FROM catalog_published_product
  LEFT JOIN catalog_classification_override AS category_ov ...
  LEFT JOIN catalog_classification_override AS brand_ov ...
 WHERE first_generation <= 49 AND (last_generation IS NULL OR last_generation >= 49)
  → rows_read 672, 0.75 ms
```

And the query plan is clean — three index searches, no table scan:

```
SEARCH catalog_published_product USING INDEX published_interval (first_generation<?)
SEARCH category_ov USING INDEX sqlite_autoindex_..._2 (subject=? AND product_id=?) LEFT-JOIN
SEARCH brand_ov   USING INDEX sqlite_autoindex_..._2 (subject=? AND product_id=?) LEFT-JOIN
```

Reading the **full** statement text out of insights rather than its truncated
first 110 characters shows what the costly pair actually carries: a third join,
`ITEM_PRICE_JOIN`, a derived table that aggregates `catalog_offer` per product:

```sql
LEFT JOIN (
  SELECT po.product_id AS product_id,
         MIN(CASE WHEN o.sale_price_minor IS NOT NULL
                   AND o.sale_price_minor < o.list_price_minor
                  THEN o.sale_price_minor ELSE o.list_price_minor END) AS item_minor,
         COUNT(DISTINCT o.currency) AS currencies, ...
) AS ip ON ...
```

So the cost belongs to the **price filter**, which `JOINS_FOR` correctly gates —
it is only paid when a visitor actually filters by price. 60 runs a day says
somebody (or something) is using it.

**The shape of the fix, not yet taken.** The derived table aggregates offers
for **every** product in the table, including every historical row, and the
live-generation window is applied only in the outer query. That is the same
antipattern as the price-drop query: work done over the whole history, then
discarded. Pushing the live window into the subquery should cut it
proportionally — roughly 236 rows down to 218, which is not the win; the win is
that `catalog_offer` is scanned once per live product instead of once per row
ever published.

**It must not be guessed at.** The price-drop rewrite taught that the obvious
rewrite (`ROW_NUMBER() = 1`) silently drops tied rows. Any change here needs the
same treatment: the old SQL kept verbatim beside the new one, identical results
required on a fixture that contains the edge case — here, a product with offers
in several currencies, and one whose only offer is from an unapproved merchant.

**Cost of the investigation itself:** two bounded production statements, about
1,400 rows against a 5,000,000/day ceiling. The plan came from
`EXPLAIN QUERY PLAN`, which reads almost nothing.

---

## 2. `identity_swapped` is a flip-flop, and it will alert forever

Three warnings have been open since 02:41Z. They are genuine — nothing is
wrong with the detector — but the detail they report ("left the catalogue as
X and returned as Y") describes only half of what is happening.

Traced through the publication history, the merchant feed is **alternating the
GTIN for the same product between cycles**:

| product | generation | published as |
| --- | --- | --- |
| soundcore P20i Light Blue | 45 | `gtin:00194644296049` |
| | 46–47 | `gtin:00194644035815` |
| | 48 | `gtin:00194644296049` |
| | **49 (live)** | `gtin:00194644035815` |
| soundcore P20i Pink | 15–47 | `gtin:00194644035822` |
| | 48 | `gtin:00194644295936` |
| | **49 (live)** | `gtin:00194644035822` |
| Anker SOLIX C1000 Gen 2 | 48 | `gtin:00194644251307` |
| | **49 (live)** | not published |

The titles are byte-identical across each pair. This is one product wearing two
barcodes, not two products.

**Why it matters more than a warning.** The slug embeds the GTIN, so every flip
changes the product's canonical URL and **404s the previous one**. Google sees a
URL appear, 404, and reappear, on a site whose organic traffic collapsed in
September. The catalogue count moves with it: 219 at generation 48, 218 at 49.
And because the flip reverses, the next cycle raises the mirror-image alert, so
the alert list never settles.

**What must NOT be done.** Nothing here may infer an identity to tidy the
display, and no record may be rewritten to make the count stable. The standing
rule is that ambiguous identities are quarantined for review, and the original
merchant value is preserved with its evidence.

**What this is really asking for**, and it is a decision rather than a patch: a
product identity that is stable across feed cycles, with the merchant's GTIN
recorded as an attribute of the offer rather than as the primary key of the
product — and the retired URL answering **301 to the current one** instead of
404. That is a schema and routing change, and it is the open item memory already
flags as "identity keys on mutable GTIN/SKU and the GTIN direction is still
open". It needs the owner's decision before anything is built.

**Narrower thing that could be done first, if the decision takes time:** have
the detector recognise a reversal it has already seen and say so — "this pair
has swapped N times" — so the alert reports a flapping identity rather than N
separate migrations. That is a detector change, touches no product data, and
makes the real problem legible without pretending to solve it.
