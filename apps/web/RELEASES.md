# Releases — `honesttotal` Worker

What was live before each deploy, so a rollback does not have to be
reconstructed from memory while the site is wrong.

A deploy is not proven by its command exiting zero. `wrangler` has exited 0
on an upload that did not happen, so the version id below is read back from
`wrangler versions list` after the fact, not copied from the deploy log.

## How to roll back

```
wrangler rollback --name honesttotal <previous version id>
```

Roll back to the id in the **Previous version** column of the row you are
undoing — never to the newest id in the table, which is the one you are
trying to leave.

| Deployed (UTC)       | Git SHA    | New version                            | Previous version (rollback target)     |
| -------------------- | ---------- | -------------------------------------- | -------------------------------------- |
| 2026-12-29T13:04:57Z | `5b245c17` | `a095cd6e-b68d-41f8-a1aa-7c881541b1c6` | `20dd6c70-4b9a-4eca-9076-f997e48afe70` |
| 2026-12-29T00:43:47Z | `73534164` | `20dd6c70-4b9a-4eca-9076-f997e48afe70` | `5b7e3fc3-fa50-4494-b0c6-be6f259630ed` |
| 2026-12-28T12:28:59Z | `848c645e` | `5b7e3fc3-fa50-4494-b0c6-be6f259630ed` | `4e0abb58-4388-46d0-b345-4a799f3f5d23` |
| 2026-12-28T06:52:11Z | `1ae49e24` | `4e0abb58-4388-46d0-b345-4a799f3f5d23` | `edccf005-3974-4bc5-962b-d2c0d999c38d` |
| 2026-12-28T05:19:43Z | `95820304` | `edccf005-3974-4bc5-962b-d2c0d999c38d` | `3728c031-d633-4f49-bb29-d3bebfa604c5` |
| 2026-12-28T04:11:04Z | `10658d9e` | `3728c031-d633-4f49-bb29-d3bebfa604c5` | `cee0c6c1-2095-4ec4-929d-fc77170abc2a` |
| 2026-12-27T16:02:34Z | `ef9416f3` | `cee0c6c1-2095-4ec4-929d-fc77170abc2a` | `f907ebdf-743d-408c-a89c-5093f2aed9c8` |
| 2026-12-27T12:39:29Z | `c93a2d5a` | `f907ebdf-743d-408c-a89c-5093f2aed9c8` | —                                      |

### 2026-12-29 — the same read-back timeout, and why the ledger still says `unknown`

The INC-0015 recovery release did it again, for the second time in two days.
`deploy-cf` uploaded, `wrangler` exited 0, and the post-deploy read-back timed
out against Cloudflare's API:

```
deploy-cf: wrangler exit 0
Current Version ID: a095cd6e-b68d-41f8-a1aa-7c881541b1c6
deploy-cf: COULD NOT VERIFY 5b245c17 — unreadable (no live version id).
  Recorded as outcome=unknown.
```

Correct behaviour again. The deploy had in fact succeeded, confirmed the way
the script's own message says to:

```
wrangler deployments list --name honesttotal
  Created:  2026-12-29T13:04:57.582Z
  Message:  release/product-catalog@5b245c17
  (100%) a095cd6e-b68d-41f8-a1aa-7c881541b1c6
      Tag: 5b245c175ae667e207c4553f6b791bdfcc096c87
```

That tag equals the `release/product-catalog` tip exactly, and the live
behaviour was verified independently: both withdrawn demo URLs answer 404,
`/products` serves the real D1 catalogue, all five smoke routes answer 200.

**The D1 deployment ledger still reads `unknown`, and that is where it stays.**
Row 247 (`started`, 13:04:11Z) was closed by row 248 (`unknown`, 13:05:43Z).
`reconcile-deployment.mjs` exists to close a `started` row nobody ever closed,
and it refuses any row that a later row already closed:

```
reconcile-deployment: row 247 is already closed by a later row. Nothing to do.
```

That refusal is the duplicate guard doing its job. Appending an `activated`
row anyway would mean hand-writing SQL into the deployment ledger, which is
exactly what that ledger exists to make unnecessary — so it was not done. The
`unknown` row stands as honest evidence that the script could not see the
result at the time, and this file carries the evidence that it nevertheless
went live.

**The real fix is upstream of both.** Two read-back timeouts in two days is not
bad luck; `deploy-cf` reads the live version once and treats a timeout as an
unknown. It should retry that read the way its other API calls already retry,
and only record `unknown` when the retries are exhausted. Filed as follow-up
work rather than smuggled into a recovery release.

### Also deployed this day, from the other lineage

`honesttotal-catalog-watchdog` version
`29582068-d618-4366-b2bc-5793f4a24212`, tag `522958b3393659ad2c6916c778c6e447a64d3b16`,
activated 2026-12-29T13:30:19Z at 100%, rollback target
`a22de03f-2295-4ad1-bdba-f245e98fc7dc`. That Worker is built from `main`, not
from this lineage, so it has no row in the table above. Its deploy was clean:
`deploy-worker.mjs` verified the version back and recorded `activated`.

### 2026-12-28 — the filtering release reported `outcome=unknown`

`deploy-cf` uploaded `1ae49e24` and then could not read the live version
back, so it recorded **`outcome=unknown`** rather than claiming success:

```
deploy-cf: COULD NOT VERIFY 1ae49e24 — unreadable (no live version id).
  This is not a failure report, and it is not a success.
```

That is the script behaving correctly. `wrangler` exits 0 on an upload that
did not happen, so the deploy log is not evidence either way, and the script
refuses to turn a failed read into a verdict.

The deploy had in fact succeeded. Confirmed the way the script's own message
says to, by reading the versions back:

```
wrangler deployments list --name honesttotal
  (100%) 4e0abb58-4388-46d0-b345-4a799f3f5d23
      Tag: 1ae49e243529defbf70a663bab43f524fc597862
```

Nothing was rolled back, and the row above is the rollback target either way.

## The 2026-12-28 release

Shipped as version `3728c031-d633-4f49-bb29-d3bebfa604c5` at 04:11:04Z,
read back from `wrangler deployments list` rather than from the deploy log.

Rollback target **`cee0c6c1-2095-4ec4-929d-fc77170abc2a`**, built from
`ef9416f37eccb8279ae6aa3d738bbd3e4142eace`, deployed 2026-12-27T16:02:34Z
and serving 100% of traffic at the time this row was written.

That version predates the home page moving into the Worker. Rolling back to
it therefore returns `/` to the exported static page — which is the honest
fallback, and which this release also corrected: it no longer claims price
and shipping are normalised, a thing this site cannot do while no merchant
in the feed states shipping.

Rolling back does **not** touch D1. The catalogue, its price history and its
classification overrides are unaffected by a Worker rollback, because the
Worker reads them and does not own them.

### What the first deploy attempt proved

It was refused. `verify-deploy-provenance` would not deploy `10658d9e`
because `ci-gate` had not yet reported for that exact SHA — CI on the
squash-merge commit had started seconds earlier. Nothing was uploaded and
nothing was rolled back; the lock released cleanly and the live version
stayed `cee0c6c1`.

That is the gate doing the job it was written for. The deploy went ahead
only once `ci-gate` reported success on `10658d9e` itself, not on the
branch it came from.

### 2026-12-28 — the INC-0015 hotfix, deployed while D1 was still refusing reads

`848c645e` → version `5b7e3fc3-fa50-4494-b0c6-be6f259630ed`, read back from
`wrangler deployments list` at 12:29Z and confirmed at 100% with tag
`848c645e7a496abae8685c96b57b3c35c53aaa81`. Rollback target
`4e0abb58-4388-46d0-b345-4a799f3f5d23`.

**`deploy-cf` could not release its lock**, and that is not a failure of this
deploy. The lock lives in D1, and D1 was still over the free-tier daily row
limit that INC-0015 is about:

```
deploy-cf: ACTIVATED 5b7e3fc3-... from 848c645e.
deploy-cf: could not release the lock — D1 unreachable after 3 attempts:
  Your account has exceeded D1's free tier daily row read limit.
```

The lock self-expires in twenty minutes. **It must not be deleted by hand** —
that is how a deploy ends up racing a stale holder.

**What this deploy did and did not fix.** It cut the D1 reads a page view
costs, and it removed the "Catalog · 2 products" heading from the page served
when the database cannot be read — verified live at 12:30:10Z, where
`/products` now reads "Catalog · manufacturer specifications" and says plainly
that it is not the live merchant catalogue.

It did NOT bring the catalogue back. `/families`, `/price-drops` and
`/categories` were still answering 503 at 12:30:10Z, because the quota is
spent for the day and resets at 00:00 UTC. Recovery has to be verified after
that, not claimed now.
