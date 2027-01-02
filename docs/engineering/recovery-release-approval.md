# Approval package: migration 0027 and the recovery release

For the founder, per Phase 3 §4. **Nothing here has been applied or deployed.**
Every figure is either a production measurement taken read-only or a clearly
labelled estimate.

## 1. Migration 0027

| | |
|---|---|
| file | `services/catalog/migrations-d1/0027_generation_read_model.sql` |
| SHA-256 | `305b0fb72fb7a7b92eabf2d8ada81c5dcf3282590bc3c37297a7b10a9edfffb5` |
| size | 5,454 bytes |
| creates | `catalog_generation_read_model`, `catalog_generation_read_model_seal` |
| alters | nothing |
| drops | nothing |

### Ledger position, read from production

`catalog_schema_migration` holds 0001 through 0025. **0025 is the highest
number spent** (`0025_product_identity_registry.sql`, applied
2026-12-31T08:44:13Z). **0026 is prepared and unapplied**, as instructed.

0027 references exactly three table names: the two it creates and
`catalog_schema_migration`, which it writes its own ledger row into. It
mentions `catalog_outbound_click` — 0026's table — **zero times**. The two
migrations are therefore independent: they may be applied in either order, or
0026 may never be applied at all, and neither outcome affects the other. 0026
and outbound analytics stay inactive.

### Data preservation

The migration is two `CREATE TABLE IF NOT EXISTS` statements and nothing else.
It does not read, write, alter, rename or delete a single existing row. The
evidence is the file itself: there is no `ALTER`, no `DROP`, no `UPDATE`, no
`DELETE` and no `INSERT` except the ledger row recording that it ran.

**If it is never applied, nothing breaks.** Every reader treats "no such table"
as "no precomputed answer" and computes live — that path has a test
(`A PUBLICATION STILL SUCCEEDS WHEN THE READ-MODEL TABLES ARE NOT THERE`) and
it is the state production is in right now.

## 2. Release SHA

| | |
|---|---|
| branch | `perf/precompute-readmodels` |
| head at writing | `99c9e40` (to be squashed; the release SHA is the merge commit) |
| base | `release/product-catalog` @ `1849d65` |
| frozen RC, unchanged | `rc/recovery-2027-01-01` → `552e19b` |

The exact release SHA will be the squash-merge commit and is quoted in the
deploy request, not predicted here.

## 3. The two Workers, which is the part most easily got wrong

| Worker | lineage | what it does | live version now |
|---|---|---|---|
| `honesttotal` | `release/product-catalog` | serves the pages; **reads** the precomputed answers | `b039e913-4bb6-4576-a165-920f77ae0585` — `release/product-catalog@552e19b8`, the frozen RC |
| `honesttotal-catalog-runner` | `main`, `tools/catalog-runner/` | cron `17 2,14 * * *`; **writes** them | `6f0887e3-34df-4ae7-b777-9bbff11310e6` — `main@43d9044`, 2026-12-27 |

Deploying the web Worker does not update the runner. The change to
`services/catalog` must also reach `main`, which the runner's build step
compiles. **The order between them is safe in both directions**: reader-only
writes nothing and every page computes live (today's behaviour); writer-only
writes nine rows a cycle that nothing reads.

## 4. The safe sequence

1. **Merge PR #328** after `ci-gate` passes. Merging deploys nothing.
2. **Apply migration 0027** to `honesttotal-catalog-prod` — *requires approval*:
   ```
   npx wrangler d1 execute honesttotal-catalog-prod --remote \
     --file services/catalog/migrations-d1/0027_generation_read_model.sql
   ```
   Then confirm with `SELECT filename FROM catalog_schema_migration WHERE filename LIKE '0027%'`.
3. **Port `services/catalog` to `main`** and deploy `honesttotal-catalog-runner`
   — the publisher activation. Compatible with the current reader, which simply
   does not look for the rows it writes.
4. **Wait one cycle** (02:17 or 14:17 UTC) and verify the backfill directly:
   `SELECT epoch, count, sealed_at FROM catalog_generation_read_model_seal`.
   No manual backfill and no manual SQL: the cycle is the backfill.
5. **Deploy the web Worker** through `deploy-web.yml` with `confirm=DEPLOY`,
   reviewer `shams0011`, 10-minute wait timer. This is the first point at which
   production behaviour changes for a visitor.
6. **Verify independently**, then start a fresh 24-hour observation window.

Steps 2, 3 and 5 each need authorisation. Steps 1 and 4 do not change
production behaviour.

## 5. Rollback

| step | how to undo | proven |
|---|---|---|
| web Worker | `wrangler versions deploy b039e913-4bb6-4576-a165-920f77ae0585@100` — the version live today | the same mechanism as every previous release |
| runner | `wrangler versions deploy 6f0887e3-34df-4ae7-b777-9bbff11310e6@100` | same |
| migration 0027 | **not rolled back, and does not need to be** | see below |

A rolled-back reader stops looking for the rows; a rolled-back writer stops
writing them. Neither needs the tables removed, and removing them would be a
destructive change to recover from a non-destructive one. Two empty tables and
~90 KB of payloads against a 2.86 MB database are not a cost worth a `DROP`.

## 6. Expected costs

**Reads — the point of the release.** Projected, not achieved:

| | account rows/day |
|---|---|
| measured now | 3,472,468 |
| projected, optimistic | ~1,310,000 |
| projected, pessimistic | ~1,550,000 |
| mandatory target | < 2,000,000 |
| preferred target | < 1,500,000 |

The spread is because `d1 insights` reports a query *shape*, not which cache key
asked for it, so the split between the unfiltered signature (precomputable) and
filtered ones (not) cannot be measured before activation. **Both figures are
hypotheses** and only production after activation settles them.

**Writes.** 9 rows changed per sealing cycle, ~18 billed with the implicit
index (estimated — the local harness reports `changes`, not D1's
`rows_written`), 2 cycles a day, plus at most 9 more for cleanup: **≈27 rows
changed a day against 100,000.** Skipped entirely when the existing write meter
says the budget is spent.

**Storage.** ~30 KB an epoch, three epochs retained, **≈90 KB steady state**
against 5 GB. Production's whole database is **2.86 MB** today.

**No paid infrastructure. No new service. No new endpoint.**

## 7. What this release does not claim

- It does not claim the read target is met. Nothing is deployed.
- It does not close INC-0015 or any other open incident.
- It does not change the shipping branches' protection, CI, signing or
  provenance requirements.
- The `/guides` p95 anomaly seen twice remains unexplained.
