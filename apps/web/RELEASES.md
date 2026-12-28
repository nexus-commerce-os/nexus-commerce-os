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
| 2026-12-28, Premium Commerce 4.0 / Jade Intelligence X | `415187d` | _pending_ | `cee0c6c1-2095-4ec4-929d-fc77170abc2a` |
| 2026-12-27T16:02:34Z | `ef9416f3` | `cee0c6c1-2095-4ec4-929d-fc77170abc2a` | `f907ebdf-743d-408c-a89c-5093f2aed9c8` |
| 2026-12-27T12:39:29Z | `c93a2d5a` | `f907ebdf-743d-408c-a89c-5093f2aed9c8` | — |

## The 2026-12-28 release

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
