# Why the cached drops query still costs 1,000,000 rows a day

**Measured on production 2027-01-02, between 10:30Z and 10:45Z.** Nothing was
changed while measuring. The cost of measuring is stated at the bottom.

## The contradiction, stated fairly

PR #307 put the price-history query behind a generation-scoped cache and is
live. At the close of the observation window that query had still read
**1,028,298 rows across 140 calls** in a rolling day — 7,345 a call against an
877-row history table, and the largest single consumer in the account.

Two readings fit that: the cache is not working, or the calls are not coming
from requests. They are distinguishable by experiment, so they were
distinguished rather than argued about.

## The experiment

Thirty consecutive requests against production — **12 × `/price-drops`,
12 × `/`, 6 × `/products`** — with `d1 insights` read immediately before and
about 150 seconds after.

| query shape | before | after | delta |
|---|---|---|---|
| price-history CTE (`priceDrops`) | 140 | **140** | **0** |
| facet `COUNT(*)` carrying `DROPPED_JOIN` | 54 | **54** | **0** |
| availability `SUM` | 42 | **42** | **0** |
| listing `COUNT(*)` | 232 | **232** | **0** |
| listing with override joins | 428 | 436 | +8 |

**Thirty page views added zero calls to the expensive query.** The cache works.
The next person to look at this should not go hunting for an uncached call
site — all three were found and fixed in #307, and there are no others: the
call sites are `apps/web/worker/catalog.ts` lines ~729 (`/price-drops`), ~828
(the home strip) and `verifiedDrops()` (home and listing badges), and every one
of them is behind `generationScoped`.

## So where do 140 calls come from

The cache **refilling**, at a rate that has nothing to do with traffic.

- **Scope.** The Cache API is per-colocation. An entry written in one
  Cloudflare data centre is not readable from another, so each colo serving
  traffic pays its own first computation.
- **Expiry.** `TTL_SECONDS = 3600`. Each key is recomputed at most once an hour
  per colo, and at least once if anything asks for it in that hour.
- **Key count.** Three distinct keys covered this one query:
  `priceDrops:pool` (limit 250), `verifiedDrops` (limit 250 again — the same
  rows in a different shape) and `home:drops8` (limit 8). The limit does not
  change the price: the cost is the history scan, measured at ~7,345 rows at
  both 8 and 250.

Three keys × one refill an hour × the colos in play ≈ six an hour, which is
what the counter actually climbed by while no test traffic was running
(136 at 09:56Z, 140 at 10:35Z, still 140 at 10:42Z). **140 a day is
3 keys × 24 hours × ~2 colos.** Traffic is not the variable. Keys are.

## The other seven things that were checked

| asked | found |
|---|---|
| Cache hits and misses | not directly instrumented; inferred from the zero-delta experiment above, which is the stronger evidence |
| Cache expiration | `TTL_SECONDS = 3600`, one hour, unchanged |
| Generation changes and invalidation frequency | **not a factor.** `cacheEpoch()` digests the live generation, `MAX(rowid)` of `catalog_import_run`, `MAX(decided_at)` of `catalog_classification_override`, and the whole of `catalog_source_permission` and `catalog_merchant`. Measured: `max_decided` is `2026-12-31T14:17:12Z` — two days old — `import_runs` is 37 and unmoved, 1 merchant, 1 permission row, live generation 52. **The epoch has not changed during the window**, so no refill was caused by invalidation |
| Cache scope across Worker instances and locations | per-colo, as above. Cross-colo coordination would need a Durable Object; this project is on the free tier deliberately, so it is not available |
| Query-limit fragmentation | **confirmed, and it was the cost.** Two of the three keys ran the identical `priceDrops(250)` statement |
| Concurrent cache misses | **confirmed, and it was unhandled.** `generationScoped` was match → compute → put with no de-duplication, so every request in flight at an expiry computed separately. Measured on isolated fixtures: six concurrent cold home renders cost **66 statements**; with in-isolate single-flight, **16** |
| Failed cache serialization or writes | no evidence of any. Entries round-trip: a test asserts the warm page shows the same figures as the cold one, and a `put` failure falls through to the real read by design |
| All remaining `priceDrops` and `DROPPED_JOIN` call sites | enumerated above; `DROPPED_JOIN` is reached only via `onlyDrops`, from the `?drops=1` filter and the facet counts, both behind `facets:${signature}` |

## What was changed, and what it is worth

**One key instead of three**, and **in-isolate single-flight**. No schema
change, no migration, nothing deployed.

Measured on isolated fixtures — these are **simulations, not production
rows_read**:

```
cold home render        11 -> 10 statements
six concurrent renders  66 -> 16 statements
warm render              1 ->  1 statement   (unchanged; it was already right)
control suite          473 pass, 0 fail  ->  474 pass, 0 fail
```

Mutations, run to prove the tests discriminate rather than merely pass:

| mutation | result |
|---|---|
| ask the shared pool at limit 8 | fails, 9 badges for 10 dropped products |
| restore the second `home:drops8` key | fails, "a second entry for the same query came back" |
| remove single-flight | fails, 66 statements for six renders |

**The expected production saving is an UPPER BOUND, not a measurement.** Three
keys becoming one bounds the refill cost at a third of what it was, which on
the closing figures would be about 1,028,298 → ~345,000 rows a day. The three
keys do not refill at equal rates, so the real figure will be somewhere below
that saving, and it can only be established after a deployment — which has not
happened. **It does not reach the mandatory target on its own**: 3,472,468 less
~683,000 is ~2,789,000, against a target below 2,000,000.

## What is deliberately NOT claimed

- That this fixes the budget. It does not; see the arithmetic above.
- That the automatic SQLite index named in the acceptance record is the cause.
  It is a real defect and it is not the cause: the query runs 140 times a day,
  not once per request, so the per-run shape is second-order behind the number
  of runs. Recorded in `recovery-acceptance-2027-01-02.md` and left open.
- That the live-window pushdown matters. **PR #307 already measured all four
  SQL variants read-only against production** — 7,344 current, 7,301 with the
  pushdown (0.6% better), 8,479 and 62,493 worse. The acceptance record
  estimated 3% from table sizes and was more pessimistic than the measurement
  by a factor of five, in the wrong direction. The measured 0.6% supersedes it.

## Cost of this investigation

`EXPLAIN QUERY PLAN` ×2: **0 rows** (the planner does not execute). Table
sizes and epoch inputs: **1,843 + 2,098 rows**. Thirty production page
requests: whatever those renders cost, which the experiment shows was no
priceDrops call at all. Total under **0.1%** of the free-tier day.
