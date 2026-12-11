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

**Now enforced, not merely documented.** The Unit tests job builds both
scheduled Workers the way wrangler really builds them and invokes each bundled
`scheduled()` against a stand-in database, failing on a throw and on a handler
that logs nothing. `--dry-run` needs no Cloudflare credentials, so it runs on
fork pull requests too.

The step has to `cd` into each Worker's directory first: every wrangler.toml
reaches the compiler as `../../node_modules/typescript/bin/tsc`, and wrangler
runs the `[build]` command in the INVOCATION directory rather than the
config's — from the repo root those two levels escape the checkout. My first
attempt did exactly that and failed with `Cannot find module
'.../node_modules/typescript/bin/tsc'`, which is worth recording because it is
also why a dry-run can succeed from one directory and fail from another.

**What is still not covered, stated plainly.** The smoke test uses a stand-in
database, so it proves the handler runs — not that it is correct. Nothing
asserts the two entry points export the same symbols, so a Worker importing
from `index.ts` instead of `worker.ts` is still caught only by invoking it.

**Recovery.** The missed window was run once via
`wrangler deploy --triggers "* * * * *"`, as the runner's own README documents,
and the real schedule restored immediately afterwards. The pipeline is
idempotent — content-hash keyed — so a catch-up run cannot double-import.

---

## INC-0002 — the code queried a column production did not have, and the feed had been unreadable for nineteen hours

**When.** Broke whenever the config-fingerprint change was deployed (same
session, 11 Dec 2026). Found 11 Dec ~16:07 UTC while verifying INC-0001's fix.
Resolved 16:28 UTC.

**Impact.** **Eight consecutive feed retrieval failures.** No successful
retrieval between 10 Dec 21:06 and 11 Dec 16:28 — about nineteen hours in
which no price could change. The public site served the last published
generation throughout, with its verification time stated honestly on every
page, so nothing was ever claimed to be fresher than it was. No data lost.

**What broke.** `0008_config_fingerprint.sql` adds
`catalog_feed_source.config_fingerprint`. The code that reads it shipped. The
migration was **never applied to the production database.** Every retrieval
failed with `D1_ERROR: no such column: config_fingerprint`.

**Why nobody noticed for nineteen hours.** This is the part worth keeping.

The cycles ran. The cycles were **recorded as `ran`**. Publication reported
`catalogue_unchanged` — which was *true*, and true for the worst possible
reason: the feed could not be read at all, so nothing could change. A
retrieval failure is recorded per source, in
`catalog_feed_source.consecutive_failures`, and nothing read that column.

Three different signals all said the system was fine. The one that would have
spoken up — the watchdog's `source_failing`, threshold 3 — shipped earlier the
same day, and at its 07:41 run the counter was still 1. By 16:07 it was 8, and
the 16:41 run would have raised it at critical severity. So the detector was
right and simply newer than the fault.

**Why every gate was green.** Same shape as INC-0001. The unit tests build a
SQLite database by replaying the *whole* migrations directory, so **the schema
under test is always the newest one.** The schema in production is whatever
somebody remembered to apply. Nothing compared them.

**How it was found.** By reading `catalog_feed_source` while checking whether
INC-0001's fix had restored ingestion. Not by an alert.

**The fix.** Applied `0008_config_fingerprint.sql` to production. Verified
after the next cycle: `consecutive_failures` 8 → **0**, `last_success_at`
2026-12-11T16:28:41, and the import applied +1/−4/~158 with
`rows_total = 218` — the first non-NULL value that column has ever held, which
also confirmed INC-0001's sibling fix.

**What catches it now.** `tools/scripts/check-schema-drift.mjs` reads every
migration on disk, extracts each table and added column (following `DROP` and
`RENAME TO`, so a rebuild-and-rename leaves no phantom), and asks the live
database whether it has them. Against production it reports 23 tables and 7
added columns present. Proved to fail by adding a probe migration naming a
table and a column that do not exist — it listed both and exited non-zero.

**And the check itself had a high-severity flaw on its first push.** The
obvious spelling of "run wrangler" — build one command string, hand it to a
shell — is a command injection, and CodeQL blocked the merge saying so. The
table names it interpolates come from this repository's own migrations, so it
was not exploitable; it was one careless caller away from being so. Fixed by
dropping the shell entirely: `execFileSync` on node with wrangler's own entry
point and an argument array. That is also why the binary is resolved by hand —
`npx wrangler` goes through a `.cmd` shim on Windows, which cannot be spawned
without a shell (EINVAL). **The gate caught a real fault in the code written
to close an incident, which is the gate working.**

**Honest limits.** It needs an authenticated wrangler session, so it belongs
in a deploy step and not in CI, which has neither — `--cwd` exists because
wrangler is not a dependency of this repository's root. And like the smoke
test, running it is currently part of deploying rather than enforced.

**A note on the real withdrawal this produced.** The recovery import removed
four products and added three, taking the catalogue 218 → 217. All five
withdrawn URLs answer **404 and are absent from the sitemap**, measured
immediately afterwards, and all three new ones answer 200 and are present.
That is the stale-window question settled on real data rather than a fixture:
there is no window, because Cloudflare does not edge-cache this Worker's
responses.

