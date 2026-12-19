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

**4 offers are each linked to two products — and it IS customer-facing.**

This entry first said the duplicates never publish and that nothing
customer-facing was wrong. That was wrong, and the way it was wrong is worth
keeping: the two identities do not publish *together*, so a query asking
"are both live in the current generation?" answers no and looks reassuring.
They publish **alternately**.

Measured on production, 19 December 2026, for offer `cj-soundcore:A17631A1`
(one Anker SOLIX C1000 power station):

| product identity | published in generations |
| --- | --- |
| `gtin:00194644318154` | 32–33, then 35 to live (37) |
| `gtin:00194644251307` | 34 only |

And on the live site, the same morning:

```
/products/anker-solix-…-194644251307  → 404
/products/anker-solix-…-194644318154  → 200, and in sitemap-products-1.xml
```

So honesttotal.com published a product URL, served it for one generation, and
now returns 404 for it while the same physical product is for sale at a
different URL. Anything that crawled it on 15 December has a dead link.

**The cause is that product identity is keyed on GTIN while an offer is keyed
on the merchant's SKU.** This merchant changes the GTIN of a SKU between feed
exports. One row comes in, the matcher sees a GTIN it has no product for, and
mints a second identity for a thing already in the catalogue; the previous
identity loses its only offer and is withdrawn. Nothing is duplicated *within*
a run, which is why the import reports no `duplicate-offer-id` rejections and
`rows_quarantined` stays at 1.

Not fixed here. The fix is not a delete — it is deciding what identifies a
product when a merchant contradicts itself, and 404 is the wrong answer for a
product that still exists under another URL. Both parts need their own change:

1. identity that survives a GTIN change (SKU-anchored, GTIN as an attribute);
2. a withdrawn URL that redirects to the live identity for the same offer
   rather than 404ing, which is the half that stops the SEO damage.

Four offers today. The same merchant behaviour at twenty merchants is a churn
of dead product URLs, so this is sized for now rather than later.

## 19 December 2026 — the two ends made to meet

The point of this page is to be checked, so here is the check, done against
production and not rounded off.

| Step | Count | Where it comes from |
| --- | ---: | --- |
| Rows in the newest feed | 216 | `catalog_import_run.rows_total`, 18 Dec 14:17 UTC |
| less quarantined | −1 | `D1301Z21`, one broken image URL |
| **Active offers** | **215** | `catalog_merchant_offer` where `state='active'` |
| less active offers no product publishes | −2 | the SKU rename below |
| **Live products in generation 37** | **213** | `catalog_published_product`, and `/api/catalog/summary` agrees |

Also measured, so the shape of the whole thing is on one page: 34 inactive
offers, 250 product identities (so 34 carry no active offer and correctly do
not publish), 23 quarantined rows, 249 offers in all, 629 price observations.

### The 218 that was never 218 products

Earlier notes, including one of mine, described the catalogue as "218
products". It never was. 218 was the **feed row count** on 11 December
(`rows_total=218`), which is a different thing from a published product in
three separate ways — quarantine, matching, and eligibility each sit between
them. The number was repeated often enough to feel measured. It was not.

That is why the table above names the column each figure comes from. A count
with no source is a rumour, including when it is roughly right.

### The two offers that could not publish

Both are in stock with valid prices, and both product URLs returned 404:
`194644209476` and `194644225841`, Anker power banks.

The merchant relisted `A1695H11` as `A1119H11` and kept the GTIN. Product
identity is keyed on the GTIN so it did not move; offer identity is keyed on
the SKU so a second offer appeared and the old one went `inactive` — still in
the table, still carrying the same identity, and still **first**. The
one-offer-per-merchant rule kept the first, which was the retired one, so the
product was left with no active offer and the eligibility rule withheld it.

Fixed on `main` (the lineage the runner bundles) and mirrored here: an active
offer displaces a retired one. INC-0007 has the full account.

### Both failures are the same weakness

This page already records the opposite case — a GTIN that mutates under a
stable SKU, producing two identities that publish alternately, one of whose
URLs still 404s. Put together:

| What the merchant changed | What breaks | Status |
| --- | --- | --- |
| the SKU, GTIN stable | the live offer loses the dedupe, product withdrawn | fixed 19 Dec |
| the GTIN, SKU stable | two identities, alternating URLs, one 404s | **open** |

Identity is derived from fields a merchant is free to change, and neither
field can be trusted alone. The durable fix is an identity that survives
either one changing, plus a withdrawn URL that redirects to the live identity
instead of 404ing. Neither is done. Both should be done before a second
merchant multiplies the surface, not after.
