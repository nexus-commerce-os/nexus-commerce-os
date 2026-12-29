# Measuring what PR #296 actually saves in production

**Status:** protocol only. The measurement has not been taken, because #296 is
merged and **not deployed**. Written before the deploy so the comparison is
fixed in advance and cannot be chosen after the fact to flatter the change.

This is the second measurement window the recovery plan asks for, separate from
the recovery observation window in `d1-observation-window-2026-12-29.md`.

---

## 1. First, a correction

An earlier revision of the window record said #296 removes "~291,688 rows a
day". **It does not, and that figure was never #296's.** It belongs to the two
facet `COUNT(*)` statements in `open-findings-2026-12-29.md` — a different
statement, which the window record itself lists as still unfixed and the next
target. The number was borrowed from the wrong finding.

The error was repeated to the owner twice and merged in the pull request that
created the window record. Correcting it here and there is the fix; nothing
about #296's code changes.

## 2. What #296 actually did, and what was actually measured

It bounds three per-product offer aggregates — `ITEM_PRICE_JOIN`,
`AVAILABILITY_JOIN` and `DROPPED_JOIN` — to the live generation, so an
aggregate that previously grouped **every offer ever linked to any product**
now groups only offers belonging to products in the live window.

What was measured is a **laboratory** benchmark on `node:sqlite`, with a live
window held at 218 products while the offer table grew:

| offer rows | old (ms) | new (ms) | groups before → after |
|---|---|---|---|
| 400 | 0.885 | 0.809 | 400 → 218 |
| 1,200 | 2.656 | 0.976 | 1,200 → 218 |
| 3,000 | 6.619 | 1.175 | 3,000 → 218 |
| 6,000 | 13.463 | 1.413 | 6,000 → 218 |

Both versions returned identical results at every scale.

**That is a timing measurement, not a row count, and it is laboratory, not
field.** It was never a production row-read figure and must not be reported as
one.

## 3. The honest expectation, stated before the measurement

**At today's catalogue size the saving is probably small.** The table above is
the reason: at 400 offer rows the two versions differ by about 9% in time, and
the catalogue is at 218 live products. The divergence that makes this change
worth having appears between 1,200 and 6,000 offer rows — a scale the catalogue
has **not reached**.

So the value of #296 is mostly **bounded growth**, not a saving today: the old
shape costs more with every offer ever recorded, including offers of products
long withdrawn, while the new shape stays flat as the live window stays flat.

Predicting this now matters. If a reader expects ~291,688 rows and sees a few
thousand, they will conclude the optimisation failed, when the correct
conclusion is that it has not yet been needed — and that it will be.

**Falsifiable prediction, recorded in advance:**

- The price-drop statement's `avgRowsRead` **will fall**, because the grouped
  set shrinks from all linked offers to live-window offers.
- The reduction **will be well under 100,000 rows/day** at the current
  catalogue size.
- The result set **will not change at all**: same products, same prices, same
  counts.

If the second of those is wrong in the generous direction, that is a pleasant
surprise and still a result. If the third is wrong, #296 must be rolled back.

## 4. The measurement

### Before deploying

Take a per-query reading on the current Worker, so the comparison is
like-for-like:

```
node tools/scripts/d1-row-cost.mjs insights --limit 12
wrangler d1 insights honesttotal-catalog-prod --time-period 1d \
  --sort-by reads --limit 12 --json
```

Record, for the price-drop statement and the availability statement:
`totalRowsRead`, `avgRowsRead`, `numberOfTimesRun`. **Read the full query text,
not the truncated first 110 characters** — two statements in this schema differ
only past that point.

### After deploying

Wait a **full 24 hours** so the rolling period contains only post-deploy
traffic, then take the same reading with the same command and the same limit.

`avgRowsRead` is the figure that settles it, not `totalRowsRead`: traffic
volume varies between the two periods and `avgRowsRead` divides it out. Compare
per-call cost, then multiply by the observed call count to state a daily
figure — and label that multiplication as arithmetic, not measurement.

### What must not be done

- **Do not difference two rolling 24-hour totals.** That method returned minus
  181,886 rows for ten page views and is recorded as invalid in
  `CONTRIBUTING.md`.
- **Do not compare a pre-deploy figure taken during a quiet hour with a
  post-deploy figure taken during a busy one.** Use `avgRowsRead`.
- **Do not report the laboratory table above as a production result.** Lab and
  field are reported separately, always.

## 5. Correctness, which matters more than the saving

The row count is the secondary question. The primary one is whether the
catalogue still answers identically. Three layers already guard this and all
three must still hold after the deploy:

1. `live-window-aggregate-equivalence.test.mjs` — five tests comparing against
   the preserved original SQL, on a fixture with three generations and the
   pointer rolled back to the middle, including a product whose interval is
   closed but which still carries an active offer.
2. The TypeScript compiler — removing the restriction entirely makes `live`
   unused and fails with TS6133.
3. A structural test requiring each per-product aggregate to name either
   `catalog_published_product AS lw` or the page-bounded form.

After deploying, confirm on production that a sample of product pages, the
price-drop list and the facet counts return the same values as before. **A 200
response is not evidence**; compare the values.

## 6. What this window does not do

- It does not close INC-0015, and it is not one of its acceptance gates.
- It does not measure the two facet `COUNT(*)` statements, which remain
  unfixed — those are the 291,688 rows a day, and they are a separate piece of
  work with its own evidence in `open-findings-2026-12-29.md`.
- It does not measure the watchdog's `unfinished deploys` statement, which runs
  in a different Worker.
