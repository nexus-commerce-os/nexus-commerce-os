# Writes, storage and the scheduled publisher

Phase 3 §2 and §3. The question is whether optimising reads creates a write or
storage problem, and whether the publisher that actually runs in production
contains this code. Both are answered with measurements; where a figure is an
estimate it says so and says why it cannot be measured here.

## What runs in production, measured

Asked of the production database on 2027-01-02, 16:5xZ (cost: 343 + 6 rows
read, two statements):

```
trigger     outcome   n     newest
scheduled   ran       171   2027-01-02T14:17:12.000Z
```

The publisher is the Worker **`honesttotal-catalog-runner`**, cron
`17 2,14 * * *` — 02:17 and 14:17 UTC, twice a day, and the cycle timestamps
match the cron exactly. 171 cycles, every one `scheduled`, every one `ran`.

**And half of them publish nothing:**

```
2027-01-02T14:17:12Z  ran  publication skipped: catalogue_unchanged
2027-01-02T02:17:12Z  ran  publication skipped: catalogue_unchanged
2027-01-01T14:17:12Z  ran  (published)
2027-01-01T02:17:12Z  ran  publication skipped: catalogue_unchanged
2026-12-31T14:17:12Z  ran  (published)
2026-12-31T02:17:12Z  ran  publication skipped: catalogue_unchanged
```

**This is the measurement that changes the design.** Every one of those cycles
imports a feed, and the cache epoch digests `MAX(rowid)` over the import runs —
so each cycle mints a new epoch whether or not anything publishes. With the
publication hook alone, the precomputed answers would exist for the epoch
created by a publishing cycle and be **absent for the epoch created by the next
non-publishing one**, which on this record is most of the time, in 12-hour
stretches, with no error anywhere and the D1 bill as the only symptom.

`refreshReadModels`, called from the cycle after publication regardless of its
outcome, is what closes that. It was written before this query was run and the
query is what proves it was necessary rather than defensive.

## The publisher is on the other lineage

`tools/catalog-runner/` lives on **`main`**, not on `release/product-catalog`.
It imports `runSyncCycle` from `services/catalog/dist/worker.js` and its build
step compiles `services/catalog/tsconfig.json`, so it executes this change —
**once `services/catalog` on `main` carries it.** Deploying the web Worker does
not update the runner. The release therefore needs two deployments, and the
order between them is safe in both directions:

| deployed | effect |
|---|---|
| reader only (web Worker) | nothing is written, every page computes live — today's behaviour, no regression and no benefit |
| writer only (runner) | 9 rows a cycle are written and nothing reads them — harmless |
| both | the saving |

## Writes

### Per publication or refresh

Eight payloads and one seal, in one `batch()`. **Nine rows changed**, measured
on fixtures. The billed figure is higher and this harness cannot measure it:
`PRIMARY KEY (epoch, name)` creates a `sqlite_autoindex`, and Cloudflare bills
index maintenance as rows written. A defensible estimate is **9 × 2 = 18 rows
written** per sealing cycle — stated as an estimate, because the local SQLite
stand-in reports `changes`, not D1's `rows_written`, and a number taken from
the wrong counter is worse than an admitted estimate.

### Per day

Two cycles. One seals, one refreshes, neither exceeds nine rows, and cleanup
removes at most nine more when an epoch ages out:

```
 2 cycles × 9 rows          = 18 rows changed   (~36 billed, estimated)
 + cleanup, at most          = 27 rows changed  (~54 billed, estimated)
 against a daily limit of                         100,000
```

**Under 0.06% of the write budget**, and it cannot run away: the only caller is
the scheduled cycle, so the frequency is the cron's, and the call is skipped
entirely when `meter.exhausted` — the existing budget governs it like every
other write. The cleanup cap is passed by the caller as
`Math.min(200, meter.remaining)`.

One fault found and fixed while testing this: the cap was applied to each of
the two DELETE statements separately, so a cap of 5 removed 10 rows. A write
cap that the number of tables multiplies is not a cap. One allowance is now
shared, seals first.

### Repeated and failed publication

A repeated publication is the `catalogue_unchanged` case above: the refresh
reads one row to see the epoch is already sealed and writes nothing. A failed
publication writes nothing either — `writeReadModels` is on the success path,
and `refreshReadModels` seals whatever epoch is live, which after a failure is
the one that was live before.

## Storage

Production's whole database, reported by D1 on the query above:

```
size_after: 3,002,368 bytes = 2.86 MB   against a 5 GB limit
```

Read-model payloads, measured on fixtures across four catalogue sizes:

```
products |  rows | payload bytes
     218 |    16 |        59.9 K
    1000 |    16 |        60.1 K
    5000 |    16 |        60.2 K
   10000 |    16 |        60.4 K
```

**Payload size is flat in catalogue size.** Every read model is a bounded
aggregate: a summary, a 48-item first page, its facets, a 250-row drop pool.
Two epochs of them are 60 KB, so one is about 30 KB.

**The honest caveat**: this fixture has one merchant and one brand, so `brands`
and `families` are near-empty in it. Those two grow with the number of distinct
brands and families, not with products — in production, 212 products across one
advertiser. A catalogue with 500 brands would carry a larger `brands` payload,
and that is not measured here.

Growth is bounded by the cleanup rather than by the payload size: three epochs
retained, ~30 KB each, **~90 KB steady state**. Without the cleanup it would be
30 KB per cycle forever — 21 MB a year, which is not a crisis and is still
unbounded growth, which is the reason it is bounded.

Three epochs are kept rather than one because **a rollback makes an
unreachable epoch reachable again**, and that is the one case where an old row
is worth more than its bytes.

## Index maintenance

Two tables, two implicit indexes, nothing explicit. `catalog_generation_read_model`
is read by `(epoch, name)` — the primary key — and
`catalog_generation_read_model_seal` by `epoch`. No added index, so no added
maintenance beyond the two the primary keys already imply. The cleanup's
`ORDER BY sealed_at DESC` scans the seal table, which holds one row per retained
epoch: three.

## The limits this does not establish

- **Billed rows written.** Estimated above, from the row count and one implicit
  index apiece. Only production reports the real figure.
- **Worker CPU and wall time for a publication.** The 2.9 s measured for 10,000
  products is local SQLite in Node, not a Worker against D1 over the network.
  It says the work is linear and small; it is not a Worker time limit.
- **Whether the 26-hour freshness bound is comfortable.** It is 26 against a
  12-hour cron: one missed cycle is tolerated, two are not. On a record of 171
  consecutive `ran` cycles that is a wide margin, and it is an argument, not a
  measurement.
