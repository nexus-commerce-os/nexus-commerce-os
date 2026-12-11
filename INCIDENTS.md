# Incidents

One entry per production fault, written when it is fixed and not later. The
format is fixed so the entries can be read against each other: what broke,
how it was noticed, why every gate let it through, and what now catches it.

An incident is logged whether the cause was a provider, a platform, or us.
Most of these will be us.

---

## INC-0001 — the ingestion runner threw before it did anything, and one window was lost

**When.** Deployed 11 Dec 2026 ~08:00 UTC. Failed at the 14:17 UTC window.
Fixed and redeployed 11 Dec 2026 ~16:00 UTC.

**Impact.** One ingestion cycle did not run. No prices were updated between
10 Dec 21:06 and the recovery run, so the catalogue's stated verification time
was about nineteen hours old at its worst. **No data was lost or corrupted,
nothing was published incorrectly, and the public site served 218 products
with correct prices throughout** — the site reads what was last published, and
nothing had changed it. The only cost was staleness, and the site states its
verification time on every page, so it was never claiming to be fresher than
it was.

**What broke.** `tools/catalog-runner/src/worker.ts` called
`fetchCommissionReport`, which was exported from `services/catalog/src/index.ts`
and **not** from `services/catalog/src/worker.ts`. The runner imports from
`dist/worker.js`. The call was therefore `undefined`, and it threw
`fetchCommissionReport is not a function` on the first scheduled invocation.

**Why it was total rather than partial.** The call had been placed *before*
`runSyncCycle` and outside any `try`. So `scheduled()` unwound immediately and
**no cycle row was written at all** — which is indistinguishable from a cron
that never fired. A reporting nicety was able to stop the ingestion the entire
site runs on.

**Why every gate was green.**

- `tsc` checks the *source*, and the source was consistent: `index.ts` really
  did export the symbol.
- **esbuild bundles a missing named export as `undefined` rather than
  failing.** This is the heart of it.
- `wrangler deploy --dry-run` therefore succeeded and printed a bundle size,
  which reads as proof that the Worker is sound.
- The deploy succeeded.
- 446 unit tests passed, 13 of them covering the commission module itself.
  They import from `dist/index.js` — the entry point that *had* the export.

Every check examined whether the code was correct. **Nothing checked whether
the handler would run.**

**How it was noticed.** Not by an alert. While verifying something else I
listed the recent cycles and the 14:17 row was absent. The watchdog shipped
earlier the same day would have raised `missed_cron` at 16:17 UTC — two hours
after the window, by design — so it would have caught this, roughly an hour
after I did.

**The fix.**

1. `services/catalog/src/worker.ts` now exports the commission symbols.
   Anything the runner or the watchdog imports must be listed in **both**
   entry points.
2. The commission read moved to **after** the sync cycle and into its own
   `try`. Prices are the product; knowing what they earned is not, and it must
   never be able to say otherwise.

**What catches it now.** `tools/scripts/smoke-scheduled-worker.mjs` imports the
real bundle and invokes `scheduled()` against a stand-in database. It fails on
a throw, and also on a handler that returns having logged nothing — because the
quiet version of this bug is an `undefined` call inside a `try`. Verified
against the broken bundle, where it exits 1 with the exact message, and against
the fixed one, where both Workers pass.

**What is still not covered, stated plainly.** The smoke test uses a stand-in
database, so it proves the handler runs — not that it is correct. And it is a
script, not yet a required CI step for the two Worker bundles; running it is
currently part of deploying them. That is the next thing to close.

**Recovery.** The missed window was run once via
`wrangler deploy --triggers "* * * * *"`, as the runner's own README documents,
and the real schedule restored immediately afterwards. The pipeline is
idempotent — content-hash keyed — so a catch-up run cannot double-import.
