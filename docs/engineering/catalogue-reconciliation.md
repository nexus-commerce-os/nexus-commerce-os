# Does the catalogue add up?

Five counts, one query, and what each difference has to mean. Run it when a
number looks wrong, after a withdrawal, or before believing any claim about how
many products the site has.

Every figure below was measured against `honesttotal-catalog-prod` on
**12 December 2026**, live generation **30**.

```sh
npx wrangler d1 execute honesttotal-catalog-prod --remote --command "
  SELECT
    (SELECT count(*) FROM catalog_product)                            AS unique_products,
    (SELECT count(*) FROM catalog_published_product)                  AS publication_rows,
    (SELECT count(*) FROM catalog_published_product
      WHERE first_generation <= (SELECT live_generation FROM catalog_publication_pointer)
        AND (last_generation IS NULL
             OR last_generation >= (SELECT live_generation FROM catalog_publication_pointer)))
                                                                      AS live_rows,
    (SELECT count(*) FROM catalog_merchant_offer WHERE state = 'active')     AS active_offers,
    (SELECT count(*) FROM catalog_merchant_offer WHERE state <> 'active')    AS inactive_offers,
    (SELECT count(*) FROM catalog_quarantined_row)                    AS quarantine_rows,
    (SELECT count(DISTINCT row_ref) FROM catalog_quarantined_row)     AS distinct_quarantined_skus"
```

## What it said, and what each line means

| count | value | what it must equal |
|---|---|---|
| unique products | 246 | live + withheld + duplicate records |
| publication rows | 227 | every product ever published, live or withdrawn |
| live rows | 217 | what `/products` and the sitemap serve |
| active offers | 217 | one per live product, with one merchant |
| inactive offers | 26 | offers the merchant stopped listing, kept for history |
| quarantine rows | 16 | rejected rows, **one row per run** |
| distinct quarantined SKUs | **1** | the actual number of products affected |

It reconciles exactly:

```
246 products  = 217 live + 25 whose every offer is inactive + 4 duplicate records
243 offers    = 217 active + 26 inactive
227 pub. rows = 217 live  + 10 withdrawn in earlier generations
242 candidates(gen 30) = 217 eligible + 25 no_active_offer
 16 quarantine rows    = 1 SKU x 16 daily import runs
```

## Three things worth knowing before you read these numbers again

**“16 quarantined records” was never 16 products.** It is one SKU, rejected
once per daily import run since 27 November. Always read
`count(DISTINCT row_ref)` alongside the row count; the row count measures how
long a defect has gone unfixed, not how much is wrong. (The record used to say
only `invalid-image-url` and not which way the URL was broken, which is why it
went unfixed for sixteen days — rejections now record a classification.)

**25 products are withheld for a reason that is not an error.** Every offer
they have is `inactive`: the merchant stopped listing them. The publisher
records `no_active_offer` and withholds them, which is correct — a product page
with nothing to buy is not a product page.

**4 offers are each linked to two products.** `catalog_product_offer` holds 246
links to 243 offers, and 246 distinct products. So four product identities are
duplicates of another four, sharing one offer. They never publish (the
candidate builder yields one product per offer), so nothing customer-facing is
wrong today — but the matcher created two identities for one thing, and that is
worth understanding before the catalogue is twenty times larger. Not fixed
here, because deleting a product record is not reversible and a merge may be
legitimate history.
