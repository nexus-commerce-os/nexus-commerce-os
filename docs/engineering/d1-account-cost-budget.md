# The whole account's row budget, measured

**Read 2027-01-02, 10:30Z–10:50Z**, across all four D1 databases on the
account. Nothing was changed while measuring. The cost of measuring is at the
bottom. Every figure here is a production measurement; every figure about what
a change will save is marked as a projection and is **not** one.

## Where the 3,472,468 actually is

| database | rows read, rolling 24 h | share |
|---|---|---|
| `honesttotal-catalog-prod` | 3,344,043 | 96.3% |
| `ictzaman-fb-publisher` | 129,357 | 3.7% |
| `honesttotal-catalog-staging` | 800 | 0.02% |
| `honesttotal-catalog-dev` | 0 | 0% |
| **account** | **3,472,468** | **69.4% of the 5,000,000 free-tier day** |

`ictzaman-fb-publisher` is a **different project** sharing this account's
quota. It is measured here because the target is account-wide and measuring
only HonestTotal would understate it by 129,357 rows a day. Its two dearest
shapes are a `COUNT(*) … WHERE state = 'AMBIGUOUS'` at 60,679 rows over 857
runs, and a claim-and-update over `publishing_history` at 52,983 over 271. Both
look reducible. **Neither is touched**: changing another project's production
behaviour is not authorised, and 3.7% is not where this problem is.

## Production's fifteen dearest shapes

| rows/day | runs | rows per run | what it is |
|---|---|---|---|
| 1,057,678 | 144 | **7,345** | `priceDrops()` price-history CTE |
| 392,776 | 54 | **7,274** | facet `COUNT(*)` carrying `DROPPED_JOIN` |
| 349,846 | 442 | 792 | listing with the category/brand override joins |
| 193,326 | 42 | **4,603** | availability `SUM` facet |
| 153,968 | 232 | 664 | listing `COUNT(*)` |
| 151,421 | 53 | **2,857** | brand facet |
| 133,977 | 51 | **2,627** | price-range facet (`ITEM_PRICE_JOIN`) |
| 122,234 | 264 | 463 | listing `COUNT(*)`, another signature |
| 114,574 | 50 | **2,291** | licensed-images CTE |
| 104,114 | 133 | 783 | listing page rows |
| 83,085 | 29 | **2,865** | brand facet, another signature |
| 80,472 | 28 | **2,874** | category facet, another signature |
| 78,536 | 169 | 465 | listing page rows, another signature |
| 76,992 | 116 | 664 | listing `COUNT(*)`, another signature |
| 76,357 | 29 | **2,633** | `COUNT(*)`, another signature |
| **3,169,356** | | | **top-15 subtotal — 95% of production** |

Top-fifteen is an attribution sample and **not** complete account usage; the
remaining ~175,000 rows of production are the tail.

## Correcting the cost model

The founder's arithmetic was
`3,472,468 − 1,028,298 + 12,000 = 2,456,170`, and the arithmetic is right. What
it assumes is that only the price-history query moves. The measurement says
eight shapes are precomputable, not one:

```
priceDrops CTE            1,057,678
facet COUNT + DROPPED_JOIN  392,776
availability SUM            193,326
brand facet                 151,421
price-range facet           133,977
brand facet (2nd sig)        83,085
category facet (2nd sig)     80,472
COUNT (2nd sig)              76,357
                          ---------
                          2,169,092   = 65% of production
```

**And that is an upper bound, not a projection of the result.** Three of those
eight rows say "another signature", and `d1 insights` reports a query SHAPE,
not which cache key asked for it. Only the UNFILTERED signature can be
precomputed — `?brand=x&page=3` mints its own key and there is no bounded set
of them — so somewhere between a half and all of that 2,169,092 is reachable
and the split is not measurable from insights. Stated as a range rather than a
number:

| | projected account total |
|---|---|
| if every precomputable shape is the unfiltered signature | **~1,310,000** |
| if the three "another signature" rows are entirely filtered | **~1,550,000** |
| founder's model (price history alone) | 2,456,170 |

**All three are hypotheses.** Refill frequency, request independence and the
saving itself are verified only by a production measurement after activation,
and the only honest figure before then is the one above marked "measured".

## What the scale lab says about headroom

Isolated fixtures, **simulation and not billed production rows**
(`apps/web/scripts/lab/read-model-scale.mjs`):

```
products | publish ms | pub stmt/rm | cold / | cold /products | warm | 6-burst | rollback
     218 |         77 |    1209/8   |    8   |       11       |   1  |    16   | renders
    1000 |        311 |    5327/8   |    8   |       11       |   1  |    16   | renders
    5000 |       1591 |   26399/8   |    8   |       11       |   1  |    16   | renders
   10000 |       2899 |   52738/8   |    8   |       11       |   1  |    16   | renders
```

**Read cost is constant in catalogue size.** 218 products and 10,000 products
both cost 8 statements for a cold home page, 11 for a cold listing, 1 warm and
16 for a six-request burst. Publication cost is linear, which is the trade being
made: the work moves from per-request-per-colo-per-hour to once per
publication. A 10,000-product catalogue publishes in 2.9 seconds against a
15-hour limit.

Rollback renders at every size. The pointer moving back changes the live
generation, which changes the epoch, which makes the newer epoch's precomputed
rows unreachable rather than wrong — so the page computes live and is correct.

## What still needs finding, beyond price history

Even at the optimistic end, the listing shapes that are **not** precomputable
remain: 349,846 + 153,968 + 122,234 + 104,114 + 78,536 + 76,992 = **885,690
rows a day** across filtered and paginated signatures. They are 792, 664, 463,
783, 465 and 664 rows a run — an order of magnitude cheaper per run than the
aggregates, and they run 442, 232, 264, 133, 169 and 116 times. That is where
the next saving is, and it is a different problem: not "compute it once" but
"there are too many distinct keys". Nothing has been measured about it yet and
nothing is claimed.

## Cost of this measurement

`d1 insights` on four databases, `d1 info` on four, two `EXPLAIN QUERY PLAN`
(**0 rows** — the planner does not execute), two bounded statements for table
sizes and epoch inputs (**1,843 + 2,098 rows**), and thirty production page
requests whose renders the experiment shows made no `priceDrops` call at all.
Under **0.1%** of the free-tier day.
