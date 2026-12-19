# Capacity at 50,000 products — measured, not modelled

Phase 11 asks whether the system can carry 50,000 products without buying
infrastructure early or redesigning what works. This is the measurement, taken
on production D1 (`honesttotal-catalog-prod`) on 19 December 2026 with 213 live
products, 249 offers and 629 price observations.

## The number that decides it

One page of 48 products, same filter, same page size, three different orders:

| order | rows read | wall time |
| --- | ---: | ---: |
| `title` / `slug` (indexed) | 54 | 0.3 ms |
| `item_price_asc` | 1,257 | 7.2 ms |
| `biggest_drop` | 5,277 | 7.1 ms |

The indexed order reads 54 rows for 48 results, which is what an index is for.
The other two read the whole live set, because the value they sort by is a
**correlated subquery evaluated per candidate row** — the price sort visits
every live product's offers, and the drop sort visits every offer's price
history twice on top of that.

That is 24.8 rows read per live product per page view for the drop sort. It
does not improve with pagination: `LIMIT 48` applies after the sort, so page 1
and page 40 cost the same.

## Extrapolated

Linear in the live product count, because the subquery runs once per row:

| live products | `biggest_drop`, one page view |
| ---: | ---: |
| 213 (today) | 5,277 rows |
| 1,000 (Milestone A) | ~24,800 rows |
| 5,000 (Milestone B) | ~124,000 rows |
| 10,000 (Milestone C) | ~248,000 rows |
| 50,000 | **~1,240,000 rows** |

A single page view reading over a million rows is not a traffic problem, it is
a pricing problem: D1 bills rows read. At 50,000 products a handful of visitors
choosing "biggest price drop" would read more rows in a minute than the entire
catalogue pipeline writes in a month.

## What this does and does not mean

**It does not mean the sorts are wrong.** They are correct, and correctness was
the point: the drop is per offer so a cheaper merchant is never dressed up as a
saving, and a multi-currency product yields NULL rather than a comparison
nobody authorised. None of that changes.

**It does not mean buying anything.** Nothing here is fixed by a bigger plan.

**It means one bounded change, before Milestone B, not now.** The sortable
values — lowest item price, its currency, biggest verified drop in basis points
— are already computed at publication time for display. Writing them onto
`catalog_published_product` as columns, written by the publisher in the same
transaction that builds a generation, turns every sort into the 54-row case.
The ranking rules stay exactly where they are; only *when* they are evaluated
moves, from once per page view to once per generation.

Two things make that safe to defer and unsafe to forget:

- Deferring costs nothing today. At 213 products, 5,277 rows is noise.
- It must land before the catalogue grows, not after. A materialised column
  added at 10,000 products needs a backfill across every published generation;
  added at 213 it is one migration and one publisher change.

## Limits that are NOT the binding constraint

Measured on the same database so they are not confused with the above:

- **Storage.** 2.06 MB holds 250 products, 249 offers and 629 observations —
  about 8.4 KB per product including its history. 50,000 products extrapolates
  to roughly 420 MB, well inside D1's per-database limit. History grows with
  time rather than catalogue size, one row per offer per import run, so it is
  the term to watch at twenty merchants, not storage per product.
- **Write volume.** Previously measured at about 12 writes per new offer. A
  50,000-product import is a first-import problem (one-off, chunked), not a
  steady-state one: daily runs write only what changed — 181 updated, 5 removed,
  0 added on 18 December.
- **The 100-parameter statement ceiling** is already handled by chunking and
  does not change with scale.

So the catalogue can hold 50,000 products. What cannot carry 50,000 products is
**reading them in a sorted order that is computed at read time**, and that is a
one-migration fix whose cheapest moment is now.
