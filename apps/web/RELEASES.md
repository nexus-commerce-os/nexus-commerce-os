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

| Deployed (UTC) | Git SHA | New version | Previous version (rollback target) |
| --- | --- | --- | --- |
| 2026-12-28T05:19:43Z | `95820304` | `edccf005-3974-4bc5-962b-d2c0d999c38d` | `3728c031-d633-4f49-bb29-d3bebfa604c5` |
| 2026-12-28T04:11:04Z | `10658d9e` | `3728c031-d633-4f49-bb29-d3bebfa604c5` | `cee0c6c1-2095-4ec4-929d-fc77170abc2a` |
| 2026-12-27T16:02:34Z | `ef9416f3` | `cee0c6c1-2095-4ec4-929d-fc77170abc2a` | `f907ebdf-743d-408c-a89c-5093f2aed9c8` |
| 2026-12-27T12:39:29Z | `c93a2d5a` | `f907ebdf-743d-408c-a89c-5093f2aed9c8` | — |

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
