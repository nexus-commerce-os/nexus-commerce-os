# The 24-hour D1 observation window, 29–30 December 2026

**Why this is in the repository.** The window's definition, its baseline and the
reads taken during it existed only in a session scratchpad, which routine
cleanup can erase. A measurement whose baseline can vanish is not evidence, and
the figure read at the close is meaningless without the figure it is compared
against. Anyone can now complete this measurement, including someone who was not
there when it opened.

**Status at the time of writing: OPEN.** Nothing below claims a result. The
closing figure has not been read.

```
24-HOUR POST-DEPLOYMENT MEASUREMENT WINDOW — HonestTotal D1 row reads

WINDOW OPENS   2026-12-29T13:04:57Z  (deployment of Worker version
               a095cd6e-b68d-41f8-a1aa-7c881541b1c6, tagged 5b245c17)
WINDOW CLOSES  2026-12-30T13:05:00Z  — read it then, not before

WHAT TO READ, AND WHY THAT INSTRUMENT

  node tools/scripts/d1-row-cost.mjs insights --limit 12
  node tools/scripts/d1-row-cost.mjs insights --all

  Read at T+24h, `--days 1` covers exactly [T, T+24h]. This is NOT the
  discredited method: what fails is DIFFERENCING two rolling totals across a
  short interval, which gave minus 181,886 rows for ten page views. Reading
  ONE rolling 24-hour total at the moment its window equals the period of
  interest is sound, and it is the only account-wide instrument available
  without a paid plan.

  Also read, for the calendar-day figure the quota actually enforces:
  wrangler d1 info honesttotal-catalog-prod --json  → rows_read_24h,
  sampled near 23:5x UTC.

BASELINE, read 2026-12-29T12:55:31Z, BEFORE the fixes went live

  rows_read_24h (rolling)      3,245,290
  insights, top 8 statements   2,050,270 rows across 480 runs
    price drops                1,373,616  67.0%   99 runs  13,875/run
    unfinished deploys           151,657   7.4%   17 runs   8,921/run
    facet/total COUNT(*) (a)     146,028   7.1%   20 runs   7,301/run
    facet/total COUNT(*) (b)     117,168   5.7%   34 runs   3,446/run

WHAT WENT LIVE IN THIS WINDOW

  price drops          14,580 -> 7,306 rows per call  (-50.2%), measured on
                       production with meta.rows_read, identical 24 result rows
  unfinished deploys   8,921 -> 910 rows per call     (-89.8%), merged to main
                       but NOT in this Worker — it runs in the watchdog

EXPECTATION, NOT A MEASUREMENT. The price-drop fix alone should remove on the
order of 650,000 rows/day. That is arithmetic on a per-call figure times a
call count, and it is not evidence. Only the reading at T+24h is.

TARGET: below 2,000,000 rows/day, with headroom preserved for scheduled jobs,
migrations and emergency deploys. Free-tier ceiling is 5,000,000 per CALENDAR
day, reset 00:00 UTC.

STILL UNFIXED AND MEASURED: the two facet/total COUNT(*) statements, together
263,196 rows/day (12.8% of the top-8 baseline), reading 7,301 and 3,446 rows
per call from a 232-row table. Same correlated shape. Next target.

PRODUCTION READS MADE DURING THE WINDOW, so the closing figure can be read
honestly rather than wondered about:

  2026-12-29T~20:40Z   30 rows   do the oscillating GTIN pairs share a
                                 merchant SKU?  (Phase A/B feasibility)
  2026-12-29T~20:45Z  768 rows   how many merchant SKUs map to more than one
                                 product identity?  (answer: 6, all exactly 2)

  TOTAL 798 rows — 0.016% of the 5,000,000/day free-tier limit. Both were
  necessary: the first decided whether a stable internal identity can be
  anchored on the merchant's own SKU, which the whole Phase B design rests
  on. Neither was a page view and neither touched the Worker.
```

## How to close it

Run both, at or after `2026-12-30T13:05Z` — **not before**, because the rolling
24-hour total is only equal to this window at that moment:

```
node tools/scripts/d1-row-cost.mjs insights --limit 12
node tools/scripts/d1-row-cost.mjs insights --all
npx wrangler d1 info honesttotal-catalog-prod --json   # sample near 23:5x UTC
```

## What the result may and may not be used for

- It **may** be compared against the baseline above, because both are single
  readings of a rolling 24-hour total taken when that window equals the period
  of interest.
- It **may not** be produced by differencing two rolling totals across a shorter
  interval. That method is discredited in this repository: it returned minus
  181,886 rows for ten page views. See `CONTRIBUTING.md`, "Measuring D1 row
  reads".
- A reading below 2,000,000 rows **does not by itself** close INC-0015. It is
  one of the acceptance criteria, not all of them.

## What landed inside the window, and what did not

Merged during the window, **none of it deployed** — `deploy-web.yml` is
`workflow_dispatch` only, so a merge cannot deploy:

| PR | What |
|---|---|
| #296 | the per-product offer aggregates bounded to the live generation |
| #297 | identity alerts that count reversals and require real evidence |

So the closing figure measures the Worker version deployed at
`2026-12-29T13:04:57Z` — `a095cd6e-b68d-41f8-a1aa-7c881541b1c6`, tag
`5b245c17` — and **not** the #296 optimisation, which is merged but not live.
**CORRECTION, 2026-12-29T22:5xZ.** An earlier revision of this paragraph said
"the ~291,688 rows a day that #296 removes". That figure is not #296's. It
belongs to the two facet `COUNT(*)` statements recorded in
`open-findings-2026-12-29.md`, which this very document lists two sections above
as STILL UNFIXED and the next target. #296 bounds the per-product offer
aggregates, which is a different statement. The number was borrowed from the
wrong finding and attached to this PR, here and in the pull request that
introduced this file.

**What #296's production saving actually is: unmeasured.** It cannot be measured
until it is deployed, and its laboratory result does not extrapolate to a row
count. See `d1-296-impact-protocol.md` for the measurement that will settle it
and for why the honest expectation at today's catalogue size is *small*.

Whatever #296 saves is therefore still being spent throughout this window and
will still be present in the closing figure. That remains the correct reading
and not a disappointment: a window that measured an undeployed change would
measure nothing.
