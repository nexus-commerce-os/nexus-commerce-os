# Incidents

One entry per production fault, written when it is fixed and not later. The
format is fixed so the entries can be read against each other: what broke,
how it was noticed, why every gate let it through, and what now catches it.

An incident is logged whether the cause was a provider, a platform, or us.
Most of these will be us.

---

## Two files, two series — read the number with its lineage

This repository ships two things from two branches that share no files: the
**catalogue pipeline** (`main` — `services/catalog`, `tools/`) and the
**website** (`release/product-catalog` — `apps/web`). Each branch has its own
`INCIDENTS.md` and each numbers from INC-0001, so **a bare "INC-0004" is
ambiguous**.

The numbers below are the pipeline's. The website's INC-0001 to INC-0004 are
different incidents: a call-to-action that could not be clicked, a button
invisible in dark mode, a catalogue where every card showed no price, and a
deploy from a stale head that reverted two merged commits.

That last one and INC-0003 below are the same class of fault found twice, on
either side of the split, within hours of each other — and the guards are now
deliberately symmetrical. The deployment lock is not merely the same design on
both sides: it is literally the same row in the same database, because that is
the only place a laptop, a CI runner and a parallel agent can see each other.

Renaming either series would invalidate dozens of references in code comments,
CI step names and test titles on both sides, which is a worse outcome than one
paragraph of explanation.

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


**What catches it now, part two — 26 December 2026.** The shape check above
answers "does the database have these objects?". It cannot answer "which
migrations have run?", and the difference is not academic: `0018` was applied
to production by hand on 26 December and **nothing in the repository recorded
that it ran**, so the only way to know was to read the production schema. Worse,
`0018` changes a `CHECK` constraint and creates no new object, so the shape
check is blind to it by construction — asking production for its tables and
columns cannot distinguish `0018` applied from `0018` not applied.

`catalog_schema_migration` now records, per migration, the file name, a hash of
its statements, a hash of its bytes, when it was applied and by what.
`tools/scripts/d1-migration-ledger.mjs check` compares the directory against a
committed snapshot of that ledger and fails on an unapplied migration or on a
migration whose SQL changed after it ran. It needs **no credentials**, which is
what let it close the limit recorded directly above: it runs in CI, in the
`lint` job, as a mandatory gate rather than as part of remembering to deploy
carefully. The snapshot is confirmed against the live database by
`status --verify` in the deploy path, which is the only place with both a
checkout and a session.

**Two hashes, because one is a lie.** A single hash over the file's bytes calls
a comment edit "drift". That is not hypothetical here: on the day this was
built, `0018` existed on two lineages with **identical SQL and different
prose** — one copy had its measured figures re-dated. A checker that called
that drift would have been ignored within a week. So the statement hash decides
the build and the byte hash is reported beside it.

**The back-fill was verified, not assumed.** 0001–0019 are recorded as applied
because production's schema was read and compared against a replay of exactly
those nineteen files: 80 objects on each side, none on one and not the other,
every column list identical, and every `CREATE` statement's text identical
after normalising whitespace — including the `CHECK` constraint that is `0018`'s
only effect. `applied_by` says `backfill` and `applied_at` is the date of that
verification rather than nineteen invented timestamps, because nobody recorded
the real ones and that is the fact this table exists to stop repeating.

**And this gate also had a fault on its first run.** The first attempt to
bootstrap the ledger applied nothing and said
`Unknown argument: WHICH MIGRATIONS HAVE ACTUALLY RUN`: every migration here
opens with a `--` comment, and `--command <sql>` as two tokens makes wrangler
read that value as a flag. Migrations now go through `--file`. Nothing was
written, which was confirmed against production before retrying rather than
assumed from the error.

**Honest limits.** CI proves the tree against the snapshot; the deploy proves
the snapshot against the database. Nothing proves the snapshot between a merge
and the next deploy, so a hand-edited snapshot would be believed by CI until
then. Closing that needs a credential in CI, which is a larger decision than
this change. And the ledger records what was *applied*, not that it *worked* —
`check-schema-drift.mjs` still answers that and still runs.

## INC-0003 — a Worker was deployed from a tree that was behind the branch, and the deploy reported success

**When.** 11 Dec 2026, ~16:20 UTC. Noticed within about half an hour, by
reading production data rather than by any alert.

**Impact.** No customer impact and no data lost. The harm was to the truth: for
roughly twenty-five minutes the production runner was **not running the commit
that had been merged to fix INC-0001**, while every signal a deploy produces
said it had been deployed successfully.

**What broke.** The runner was redeployed from a worktree whose `HEAD` predated
`#171`. `wrangler deploy` does not know or care which commit a directory is at.
It compiled what was there, uploaded it, printed a new version id, and exited 0.

**How it was found.** `rows_total` — a column `#171` added — was **NULL on every
new `catalog_import_run` row.** The cycles were running; the field that proves
which code ran was empty. Had that column not existed, nothing would have
distinguished the stale deploy from the intended one.

**Why no gate caught it.** There was no gate. CI runs before a merge, against
the merge commit; deployment happened afterwards, from a local directory, and
nothing in between asked "is this directory the commit that CI passed on?"

**The fix.** `tools/scripts/deploy-worker.mjs` is now the only sanctioned route
to production for these Workers. It fetches the shipping branch, refuses unless
local `HEAD` **is** the branch tip, refuses a dirty tree, asks GitHub whether
the commit's signature is verified, requires `ci-gate` to be `success` **for
that exact sha** and no other check to have failed, and asks all of it a second
time immediately before activation. Every unknown refuses: a failed `git fetch`
or an unreachable GitHub is a stop, not a shrug.

Every deployed version is now **tagged with its full commit sha**
(`wrangler deploy --tag <sha>`), so the question "which commit is live?" has an
answer that does not depend on anyone's memory, and the script reads that tag
back after deploying to confirm the version it intended is the version serving.

**What catches it now.** Six tests in
`services/catalog/test/deploy-safety.test.mjs` drive the decision directly,
including the stale-head case by name and the five fail-closed unknowns. The
decision is a pure function precisely because the incident is not reproducible
against Cloudflare — you cannot ask the API to be four commits behind.

**Honest limits.** Nothing stops a human from typing `wrangler deploy` in the
worker directory and bypassing all of it; Cloudflare has no way to require a
provenance check. The guard is a route that is easier and safer than the bare
command, not a wall. And the web Worker on the release lineage still deploys
without it — that script lives on `main`.

## INC-0004 — two deployers wrote the same Worker's configuration at the same time

**When.** 11 Dec 2026, during the INC-0001 recovery, while restoring the
runner's cron schedule after a temporary one-minute trigger.

**Impact.** None, by luck: both deployers were writing the **same** intended
schedule. The risk, had they disagreed, was a production cron set by whichever
API call happened to land last.

**What broke.** A background task and an interactive session were both
restoring the schedule. The first attempt timed out at Cloudflare's API, so
retries overlapped. Afterwards the only way to learn which schedule was
actually live was to query Cloudflare — the deploy output of either deployer
was not evidence, because neither knew about the other.

**Why nothing caught it.** Deployment had no notion of exclusion. `wrangler
deploy` is a last-writer-wins API call; a laptop, a CI runner and a parallel
agent are indistinguishable to it, and none of them can see each other.

**The fix.** A lock row in the production database —
`catalog_deployment_lock`, one row per Worker, taken by a single `INSERT … ON
CONFLICT DO UPDATE … WHERE expires_at <= now`. SQLite applies that atomically,
so two racing deployers produce exactly one `changes = 1` and one
`changes = 0`; the loser is told when the lock was taken and when its lease
expires, and stops. D1 is the arbiter because it is the one place all three
deployers can reach.

The holder is a random id, not a user or machine name. The first version built
it from the environment, and code scanning was right to flag that: a user name
written into a table three deployers can read is personal data the deployment
record has no use for. The lock needs uniqueness, not identity — and "which
commit went out?" is answered by `git_sha`, which is the provenance that
matters.

The lease expires after twenty minutes so a deployer that crashes cannot wedge
deployment for ever, and a release only deletes the row if the holder matches,
so a late finisher cannot free somebody else's lock.

Alongside it, `catalog_deployment` records the full sha, the shipping branch,
the artifact's sha256, the Worker version, the rollback target, who deployed
and when — written once before activation and again after, so a deploy that
dies halfway leaves evidence instead of silence.

**What catches it now.** Four tests, including the race itself: two acquires
one second apart, asserting one win, one refusal, and that the lock still names
the first deployer.

**Honest limits.** Same as INC-0003: the lock binds whoever uses the script. It
also cannot protect a deploy made from the Cloudflare dashboard. `--strict` is
passed to `wrangler deploy` as a second line of defence, since Cloudflare
itself will reject an upload that conflicts with remote changes it did not
expect — but that check is Cloudflare's, and its exact scope is not documented
in terms this repository can rely on.

---

## INC-0005 — a fix was merged onto the lineage that does not run it, and a real product stayed withheld for twenty-three days

**When.** The defect began 27 November 2026, on the first import run after the
Soundcore feed went live. The *fix* for it was merged on 12 December, onto
`release/product-catalog`. It had no effect at all until 19 December, because
the Worker that imports feeds does not run that lineage's code.

**Impact.** One real, buyable product of an approved merchant
(SKU `D1301Z21`) was withheld from honesttotal.com for twenty-three days. It
was rejected once per daily import run, so by 19 December
`catalog_quarantined_row` held twenty-three rows — which is one product, not
twenty-three. No reader saw a wrong price and no merchant term was breached;
the cost was a product we were authorised to list and did not.

**What broke.** The guard rejected an offer whose `IMAGEURL` was empty, on a
site that renders no product images at all. The missing field cost the reader
nothing and cost them the product. The record said `["invalid-image-url"]` and
nothing else — the rule, never which way it was broken — so there was no way to
tell from the data whether it was a merchant error, an encoding accident or a
rule we should not have had.

**Why the fix did not take.** The repository carries two lineages that share no
files, each with its own copy of `services/catalog`. #179 changed the copy on
`release/product-catalog`, which builds the website. `tools/catalog-runner`
bundles the copy on `main`, and the runner is what reads feeds and writes
quarantine rows. Both CI runs were green, both suites passed, and the fix was
real — on a code path that imports nothing.

**How it was found.** By reading `catalog_quarantined_row` on production while
checking what a week of unattended cycles had done, and noticing the newest row
was dated 18 December and still said `["invalid-image-url"]`. Seven days after
the fix, with the same shape as before it.

**The fix.** #186 ports both halves to `main`, with validation untouched: an
empty image link is no longer a rejection, a non-empty one that is not a valid
https URL still is, `isHttpsUrl` is unchanged, and an empty *product* link is
still fatal because that is how the buyer gets there. Every URL rejection now
records a classification from a closed vocabulary (`invalid-image-url:not-https`).

**What the classification deliberately does not contain.** Any part of the URL.
The quarantine table states that it holds no URLs and no prices; a feed URL can
carry a credential in its query string and more things read that table than
wrote it. A test feeds in `?token=SUPERSECRET123` and asserts that neither the
token, the host, nor the parameter name reaches the record.

**What catches it now.** Nothing automatic, and that is the honest answer. The
tests prove the behaviour on both lineages; they cannot prove that a change
landed on the lineage that runs it. The practical guard is the question itself:
**when a fix touches `services/catalog`, ask which Worker bundles the copy you
changed.** The runner and the watchdog bundle `main`. The website bundles
`release/product-catalog`.

**Honest limits.** The port does not retroactively publish the product. It will
appear at the next import run after the runner is deployed with this code; the
twenty-three existing quarantine rows stay as history, and the reader of
`listQuarantine` reads both the old bare-array shape and the new one rather
than rewriting them.

---

## INC-0006 — a repaired feed went on reporting a fault that had been fixed a week earlier

**When.** From the INC-0002 recovery on 11 December until 19 December 2026.
Eight days, fourteen successful import runs.

**Impact.** No customer impact. The cost was to monitoring, which is a cost
worth recording: `catalog_feed_source` showed `consecutive_failures = 0` beside
`last_failure_reason = 'D1_ERROR: no such column: config_fingerprint …'`, and
the watchdog reports that reason next to the count. For eight days the row told
anyone who looked that a working feed was broken.

**What broke.** `recordHealth` in `services/catalog/src/automation/sync-cycle.ts`
had two branches. The failure branch wrote `consecutive_failures + 1`,
`last_failure_at` and `last_failure_reason`. The success branch reset the
counter and `last_attempt_at` — and left the other two exactly as they were.

**Why it is worse than untidy.** A monitor that repeats a fault somebody already
fixed teaches its reader to discount it. The next real failure arrives looking
like the stale one, and the habit formed over eight days is to ignore it.

**How it was found.** By reading the feed-source row on production while
checking whether a week of unattended cycles had succeeded. The success and the
error string were in the same row, contradicting each other.

**The fix.** #186. A success now clears `last_failure_reason` and
`last_failure_at` along with the counter. These two columns answer "why is this
source failing NOW" — they are state, not history.

**Why clearing them loses nothing.** `catalog_import_run` keeps every attempt
with its own status and timestamps. A stale reason preserves no history; it only
makes the present wrong.

**What catches it now.** A test in `sync-cycle.test.mjs` fails a source, asserts
the reason and timestamp are recorded, then succeeds it and asserts both are
null. The existing test only ever checked the counter, which is how a half-reset
passed for eight days.

**Honest limits.** The fix applies from the next successful run after the runner
is deployed. The stale string sits in production until then, and clearing it by
hand was deliberately not done: a fix that is only applied by hand is not
applied.

## INC-0007 — A merchant renamed a SKU and two in-stock products left the catalogue

**When.** Generation 35, 15 December 2026. Found 19 December by reconciling the published count
against the feed, not by any alert.

**Impact.** Two real, in-stock, correctly priced Anker power banks (`194644209476`,
`194644225841`) were withdrawn from the live catalogue and from the sitemap. Both product URLs
returned 404 for four days. An approved merchant's buyable stock, invisible, with every gate green.

**What broke.** The merchant relisted `A1695H11` as `A1119H11` and kept the GTIN. Product identity
is keyed on the GTIN, so the identity did not move. Offer identity is keyed on the merchant's SKU,
so the rename created a second offer row. The old row stayed in the table as `inactive`.

`matchOffers` enforces one offer per merchant per product — correctly, because a merchant listing
the same item twice would inflate the "3 merchants from $19" a visitor reads as choice. But it
enforced it **first-wins**, and `MatchableOffer` did not even carry `state`, so it could not have
preferred the live offer if it had wanted to. The retired offer came first, won, and the live one
was rejected as the duplicate. The product was then left with no active offer, which the
eligibility rules correctly treat as not publishable.

**Why nothing caught it.** Every component did exactly what it says. The dedupe deduped, the
eligibility rule withheld a product with no active offer, the import run reported
`rows_quarantined = 1` because nothing was quarantined — the offer was *unmatched*, which is a
different counter. Two correct rules composed into a wrong outcome, and no single test was wrong.

**How it was found.** By reconciling 216 feed rows against 213 published products and refusing to
round off the difference: 216 − 1 quarantined = 215 active offers, 215 − 2 unpublished = 213. Then
asking what those 2 were, rather than treating a 1% gap as noise.

**The fix.** An active offer now displaces a retired one in the dedupe, and the retired offer loses
its link so the group cannot publish something no longer for sale. Between two offers of the same
state the incumbent still wins, unchanged: a tie has no better answer, and re-keying live products
over one would cause the churn this is meant to prevent. `state` is optional on `MatchableOffer`
and absence means active, so every existing caller keeps its old behaviour exactly.

**What catches it now.** Six tests, including the production sequence with the retired offer read
first, the reverse order, and the tie that must NOT change. The reusable lesson is not about SKUs:
**two correct rules can compose into a wrong outcome, and the only thing that finds it is
reconciling the ends of the pipeline against each other.** The counts at each stage are in
`docs/engineering/catalogue-reconciliation.md` for exactly this reason.

**Honest limits.** This recovers products whose identity survived a SKU rename. The opposite case —
a GTIN that mutates under a stable SKU — is INC-0004 on the other lineage and is still open: it
produces duplicate identities that publish alternately, and one of those URLs still 404s. Both are
the same underlying weakness: identity derived from fields a merchant is free to change.

## INC-0008 — The deployment ledger recorded two live Workers as failed

**1. What happened.** On 19 December between 03:25 and 03:30 UTC, `catalog-runner` and
`catalog-watchdog` were both deployed from `e8c2157`. Both uploaded, activated, took 100% of
traffic and carried the correct commit tag. The deploy script printed `DEPLOY DID NOT ACTIVATE`
for each and wrote `outcome=failed` to `catalog_deployment` (rows 16 and 18).

**2. Impact.** No production impact on the site, the catalogue or the schedules. The damage was to
the record: the one table that answers *"which commit is live?"* said two running Workers had
failed to deploy. Nobody acted on it, because the same person who read it had just watched it
happen. Anyone else would have rolled back two healthy Workers or stopped trusting the ledger.

**3. Detection.** By disbelieving the script and asking Cloudflare directly —
`wrangler versions list` showed both versions tagged `e8c215745b81…`, and `wrangler deployments
list` showed each at 100%. No alarm fired, because the failure was *in* the thing that reports.

**4. Root cause.** `versionTag()` returned `null` for two different situations: Cloudflare
answering that a version carries no tag, and Cloudflare not answering at all. The caller did
`liveTag === sha`, so an unanswered question and a missing tag produced the same verdict. The
network between this machine and Cloudflare was dropping roughly half of all requests at the time,
so the read timed out — on both deploys.

**5. Why the gates did not catch it.** They did their job perfectly. Pre-flight, both scheduled-
handler gates, schema-drift and the pre-activation re-check all passed and are recorded. The
failure was *after* activation, in the verification of what had just happened. A gate that refuses
to proceed cannot help with a question asked once the work is already done.

**6. The fix.** `versionTag` now returns one of three answers — `read`, `absent` (Cloudflare
answered: no tag, a genuine failure) and `unreadable` (we could not ask) — and retries three times,
because a timeout is the common case and one more question usually settles it. `unreadable` records
`outcome=unknown` and prints the command to check by hand. It is deliberately neither `activated`
(nothing may read it as proof the commit is live) nor `failed` (we never learned anything went
wrong).

**7. Migration 0014.** `catalog_deployment.outcome` permitted only `started`/`activated`/`failed`,
so writing `unknown` would have failed the insert — and that insert runs *after* a Worker is live,
so the deploy would have succeeded while the record of it threw. Applied to production before the
script that writes the word, as 0013 was the same night. 18 rows preserved.

**8. The wrong rows were not rewritten.** Rows 16 and 18 stay exactly as written, as evidence.
Correction rows 19 and 20 state the verified outcome and name the row each corrects. A provenance
ledger that can be edited to match the story is not a provenance ledger.

**9. The pattern, stated plainly.** Hours earlier, #201 drew exactly this distinction for merchant
permissions: a revoked relationship and an unreachable API must never be the same verdict, because
one should withdraw products and the other must not. The same conflation was sitting one layer
down, in the tool that polices every deployment — written before the rule existed and never
revisited. Finding a principle and applying it in one place is not the same as applying it.

**10. Honest limits.** Three retries over fifteen seconds will not survive a long outage; a
genuinely unreachable Cloudflare still yields `unknown`, which is correct but still needs a human.
Nothing yet reconciles the ledger against Cloudflare *afterwards* — if a deploy records `unknown`
and the version really did go live, the row stays `unknown` until someone appends a correction by
hand, exactly as rows 19 and 20 were. That reconciliation is the obvious next piece and is not
built.

## INC-0009 — the fix for INC-0008 was applied in two places out of three

**Date:** 19 December 2026, 11:43–12:24 UTC
**Severity:** deployment tooling; no production outage
**Status:** fixed, with a test that compares all three places

### 1. What happened

Both Workers were deployed at `3345255`. Both uploads succeeded. Both were
tagged correctly and took 100% of traffic. **The deploy script reported
`DEPLOY ABORTED` for both**, and the ledger recorded no terminal row for
either.

### 2. The defect

INC-0008 added a third deployment outcome, `unknown`, for "we could not read
the tag" as distinct from "Cloudflare says there is no tag". It was added to:

- `catalog_deployment`'s CHECK constraint, via migration 0014 ✓
- `tools/scripts/deploy-worker.mjs`, which decides the value ✓
- `tools/scripts/lib/deploy-ledger.mjs`, which validates it before it reaches
  SQL ✗

That validator is a security control — values are interpolated into a SQL
literal, so anything not matching its pattern throws. `unknown` did not match.
Every deploy whose tag could not be read now threw out of the validator.

### 3. Why it was worse than the bug it replaced

Before INC-0008, an unreadable tag was recorded as `failed`: the wrong label,
but the deploy completed and the row existed. After it, the same condition
**threw after the upload had already succeeded** — so two live, correctly
tagged Workers had no terminal row at all, and the script told the operator
they had not deployed.

A fix that converts a mislabelled record into no record is a regression, and
it shipped as an improvement.

### 4. How it was found

By disbelieving the script and asking Cloudflare directly — the same way
INC-0008 was found, seven hours earlier, about the same field.

### 5. The fix

One value added to the pattern. The validator was **not** otherwise relaxed:
it still rejects anything outside the four known outcomes, and the second
layer in the database still rejects them too.

### 6. The test that should have existed first

`deploy-safety.test.mjs` now reads all three places — the validator's pattern,
the outcomes `deploy-worker.mjs` can write, and what the schema accepts — and
asserts the sets agree. Reverting the one-word fix makes it fail with the
reason stated in full. The next outcome cannot be added in two places again.

### 7. The ledger

Rows were appended recording both deploys as `activated`, naming this
incident. Nothing was rewritten: the absence is part of the record.

### 8. What this says

INC-0008 closed with "finding a principle and applying it in one place is not
the same as applying it". The response to that was to apply it in two places
out of three, and to write the sentence down instead of writing the test.

A principle recorded in prose is a principle that will be reapplied by hand,
once per site, until one is forgotten. The only durable form of "these must
agree" is code that compares them.

### 9. Still open

Nothing reconciles an `unknown` row against Cloudflare afterwards — the row
stays `unknown` for ever even though the answer becomes available minutes
later. That was listed as open in INC-0008 and is still open here, and it is
the reason both of today's ledger corrections had to be made by hand.

---

## INC-0010 — the third "DEPLOY ABORTED" about a Worker that was live

**Date:** 19 December 2026, 23:44–23:52 UTC
**Severity:** deployment tooling; no production outage
**Status:** fixed, with a retry, a different message, and a test

### 1. What happened

`catalog-watchdog` was deployed at `b17c252`. The upload succeeded, the
version was tagged correctly and took 100% of traffic. The script printed
`[live] version 39051cb0 tag b17c2528bf14… traffic 39051cb0=100%` and then,
four lines later, **`DEPLOY ABORTED: D1 unavailable`**.

The ledger held row 45, `outcome='started'`, and no terminal row.

### 2. The defect

The terminal ledger row is written **after** activation:

```js
d1(recordDeploymentSql({ …, outcome: provenance, … }));
```

`d1()` made exactly one attempt and threw on failure. The throw reached
`main().catch`, whose only vocabulary is `DEPLOY ABORTED`.

So one unreachable database — on a link that had failed perhaps a dozen times
in the preceding hour, needing five and six retries for ordinary reads —
turned a successful deploy into a failure report.

### 3. Why this is the third time

| | what was wrong | what it said |
|---|---|---|
| INC-0008 | an unreadable tag was recorded as `failed` | wrong outcome, deploy finished |
| INC-0009 | `unknown` was rejected by the SQL validator | `DEPLOY ABORTED`, no row |
| INC-0010 | the row could not be written at all | `DEPLOY ABORTED`, no row |

INC-0008 and INC-0009 were both about the *vocabulary* of outcomes: first the
wrong word, then a word the validator did not know. **INC-0010 is not about
the vocabulary.** `unknown` exists now and is accepted everywhere. The
failure is that no word can be written when the database holding the words is
unreachable — which is precisely the moment the ledger is least able to
describe itself.

Extending an enumeration does not help with a write that never lands. Each
fix was correct and none of them generalised, because each addressed the
instance rather than the shape: **a step that runs after the irreversible
part must not be able to report the irreversible part as not having
happened.**

### 4. How it was noticed

By disbelieving the script, for the third time, and asking Cloudflare
directly — the same way INC-0008 and INC-0009 were found. That habit is now
the only thing standing between this class of fault and a redeploy or a
rollback of something that was fine.

### 5. Why every gate let it through

- The provenance gates all passed; they run *before* the upload.
- The INC-0009 test compares the three places an outcome *value* must be
  known. Every one of them agreed. The value was never the problem.
- Nothing tested the failure of the ledger write itself. The ledger is the
  mechanism by which deploys are audited, and its own failure mode was
  unexamined.

### 6. The fix

- `d1()` retries three times with 5s/10s backoff. `fetch failed` from this
  link is routine, and a single attempt made every row a coin toss.
- The terminal write is wrapped. On failure the script prints **`LEDGER
  INCOMPLETE — THE DEPLOY ITSELF IS NOT IN DOUBT`**, names the live version,
  writes the closing statement to a file, prints a `wrangler … --file` command
  that reads it, and says **do not redeploy**. The first draft interpolated
  the SQL into a double-quoted `--command` and hand-escaped `"`; CodeQL
  pointed out that it did not escape backslashes. It was right in a way that
  mattered, because the single purpose of that line is to be pasted, and a
  command that is subtly wrong is worse than no command. A second `.replace()`
  would have fixed the input and kept the shape — shell quoting assembled by
  hand, differently wrong on PowerShell and bash. **A file has no quoting.**
- It exits 3 rather than 1, so a caller can tell "live but unrecorded" from
  "did not deploy".
- `ACTIVATED …` still prints, with ` LEDGER INCOMPLETE — see above.` appended.

### 7. What now catches it

`deploy-safety.test.mjs` asserts that exactly one ledger row is written as a
bare `d1(recordDeploymentSql(...))` call and that it is the pre-upload
`'started'` row — because that one *should* abort, nothing being live yet.
Verified by reverting the fix: the test fails with "found 2".

It also asserts that `LEDGER INCOMPLETE` still exists and that `d1()` still
takes an `attempts` parameter.

### 8. The honest limitation

This is a test that reads source code. It pins a shape, not a behaviour,
because exercising the real path means performing a real deploy. That is
weaker than the INC-0009 test and is recorded as weaker.

### 9. Still open

Row 45 was closed **by hand**, as rows 36/37 were for INC-0009. That is three
hand-corrections to a ledger whose purpose is to be trustworthy without
hand-correction. Nothing reconciles a `started` row with no terminal row
against Cloudflare afterwards, and until something does, the ledger's
completeness depends on an operator noticing. The `started`-with-no-terminal
shape is now at least *detectable* — it is a single query — and a watchdog
condition for it is the obvious next step, deliberately not taken in the same
change as the fix.

**CLOSED 27 December 2026.** That condition now exists: `deploy_unfinished`,
severity critical, raised for any `started` row with no terminal partner
after a thirty-minute grace period — longer than the deploy lock's own
twenty, so a deploy in progress is never reported as abandoned. Matched on
(worker, git_sha) with a later id, not on worker alone: four deploys ran on
26 December and matching by worker would have closed the orphan silently.

Measured against production when it shipped: **exactly one row**, id 49,
`web` at 2026-12-20T02:51, unreconciled for a week with nothing looking at
it. It is still unreconciled — the condition reports it, it does not decide
what was live, because the row genuinely cannot tell an aborted deploy from
an activated one that failed to record its outcome. Ask Cloudflare, then
close it.

---

## INC-0011 — a month of commission reports asked the wrong CJ host

**Date:** discovered 27 December 2026; in effect since commission reads began
**Severity:** no outage, no wrong data published; earnings unmeasurable
**Status:** fixed on `fix/cj-commission-endpoint`, not yet deployed

### 1. What happened

Every scheduled cycle, twice a day, `catalog_commission_report` recorded:

```
state='unknown'
reason="CJ answered HTTP 400: a body with no GraphQL errors array (2…"
credential_ref='CJ_PERSONAL_ACCESS_TOKEN'
commission_count=NULL  commission_amount=NULL
```

Every row since the integration began says the same thing. One row, on
24 December at 02:17, says HTTP 403 instead.

So the site has been live and earning-capable for a month with **no
measurement of whether it earns anything**.

### 2. The defect

CJ publishes several GraphQL APIs on **separate hosts**, each with its own
schema. `cj-commission.ts` opened with:

```ts
import { CJ_QUERY_URL, USER_AGENT } from './cj-feed';
```

`CJ_QUERY_URL` is `https://ads.api.cj.com/query` — the **Product Feed** API,
which `cj-feed.ts` uses correctly. Commission Detail is a different API at
`https://commissions.api.cj.com/query`.

The module posted a `publisherCommissions` query to the product-feed schema,
which has no such field. CJ answered 400, correctly.

The GraphQL document itself was right: `publisherCommissions(forPublishers:
[…], sincePostingDate:…, beforePostingDate:…)`, matching CJ's published
sample field for field. The publisher CID was right (`8038031`). The
credential was right. Only the address was wrong.

### 3. How it was noticed

By reading the production table rather than the code — `SELECT state, reason
FROM catalog_commission_report ORDER BY recorded_at DESC` — and then checking
the endpoint against CJ's own documentation at
`developers.cj.com/graphql/reference/Commission Detail`, which states the URL
in its first line.

It was not noticed by a test, an alert, or a dashboard.

### 4. Why every gate let it through

A test asserted the endpoint, and asserted the wrong one:

```js
assert.equal(calls[0].url, 'https://ads.api.cj.com/query', 'to the reporting endpoint only');
```

The test's purpose was to prove that asking for commissions creates no click
or order. The URL was incidental to that purpose, written from the same
mistaken premise as the code, and so it guarded the bug instead of the
behaviour. A test written from the implementation cannot find a defect the
implementation has.

Nothing else could have caught it: every response was handled correctly. The
module's design — `unknown` carries its reason, there is no fallback to zero
— is why a month of failure produced a month of accurate records rather than
a month of fabricated zeroes. That design worked. Nobody read the records.

### 5. The fix

`CJ_COMMISSION_URL` is now declared in `cj-commission.ts` and exported from
both `index.ts` and `worker.ts` (INC-0001). It is a separate constant rather
than a second import **because the two are different APIs**: sharing a name
is what let one look like the other.

### 6. What now catches it

Three tests, and a mutation control for each. Pointing the constant back at
`ads.api.cj.com` fails exactly three:

- `A COMMISSION QUERY GOES TO THE COMMISSION API, not the product feed`
- `THE EXPORTED CONSTANT NAMES THE COMMISSION HOST`
- `NOTHING HERE CREATES A CLICK OR AN ORDER` (its URL line, corrected)

A fourth asserts the reporting window stays inside CJ's documented 31-day
limit, which is the next way this call could start answering `unknown`
forever.

### 7. The honest limitation

**The shape of a successful response is still unverified against the live
API.** No commission report has ever been parsed, because none has ever
arrived. The parser follows CJ's published schema and reads every field
defensively, so an unexpected answer becomes `unknown` with the reason
attached rather than a zero. The first real call after deployment will
either confirm the shape or name the field that disagrees.

Fixing the address does not prove the account has reporting scope. A 403,
such as the one on 24 December, would say it does not.

### 8. Still open

Until the corrected runner is deployed and one cycle has run, commission
reporting remains **unknown**, and that is still the honest word for it.
Zero sales and no visibility are indistinguishable from the outside, and
nothing in this fix changes which of the two is true.

---

## INC-0012 — a live product 404'd for twelve hours because its GTIN changed

**Date:** occurred 26 December 2026, 02:17–14:17 UTC; measured 27 December
**Severity:** one product URL unreachable for one cycle; no wrong data served
**Status:** detection shipped on `feat/watchdog-identity-swap`; the identity
model itself is unchanged and the underlying issue stays open

### 1. What happened

`soundcore P20i True Wireless Earbuds … Light Blue` was published as
`gtin:00194644035815` from generation 15 through 44. In generation 45 it was
not a candidate at all; a product carrying the **identical title** appeared
instead as `gtin:00194644296049`. Generation 46 reversed it.

Measured on the live site on 27 December:

```
…-big-bass-light-bl-194644035815  →  200
…-big-bass-light-bl-194644296049  →  404
```

For the twelve hours between those cycles, those two answers were swapped.
A bookmark, a shared link or an indexed URL pointing at the first one found
nothing, while the same earbuds sold at the second.

### 2. The defect, and what is not one

Product identity keys on GTIN. The merchant changed the GTIN on a listing it
otherwise left alone, so the pipeline saw one product leave and another
arrive — and did exactly what it is built to do.

Nothing published was wrong. No price, no availability and no claim was ever
incorrect. **The defect is that nobody could have known.** The candidate
count was 249 in generations 43, 44, 45 and 46 alike; only the membership
moved. No `catalog_publication_decision` row was written, because the product
never reached a decision: a product absent from the feed's candidate set is
not withdrawn by a rule, it simply is not there.

That is the difference from the 98 recorded withdrawals, every one of which
carries `no_active_offer`. This one carried nothing at all.

### 3. How it was noticed

By diffing candidate membership between consecutive generations, after the
publication-interval table showed two products with gaps:

```
gtin:00194644035815   15-44 , 46-now
gtin:00194644197148   42-42 , 45-now
```

The second has a recorded reason (`no_active_offer`, 23 December) and is the
feed flapping, which is honest behaviour. The first had none, which is what
made it worth following.

### 4. The fix, and the limit of it

A watchdog condition, `identity_swapped`. It compares the two newest
generations and reports a product_id that left paired with one that arrived
carrying the **same exact title**, keyed on the direction so the swap back
raises its own alert instead of resolving the first.

Joined on exact title, not on a slug stem: the slug is truncated, and two
genuinely different P20i colours share a stem. Checked against production
both ways before shipping — one row for the real transition, **zero** for the
stable 43→44 one, across 249 candidates.

Mutation controls: loosening the join fails the "two different products are
not paired" test; removing the condition fails the two that raise it.

**This does not fix the swap.** It makes a silent one audible within twelve
hours. The identity model is unchanged, deliberately: keying a product on
something other than GTIN risks merging distinct variants, which is worse
than a URL that is briefly wrong, and is not a change to make in the same
session as four others.

### 5. Still open

- A GTIN change still withdraws a product and publishes a new one. The old
  URL still 404s rather than redirecting.
- The candidate table keeps only a handful of generations, so the watchdog
  answers "did identity move last cycle", not "has it ever moved". How often
  this happened before 23 December cannot be recovered.
- `docs/engineering/catalogue-reconciliation.md` holds the design for the
  real fix. It remains undone.

## INC-0013 — the watchdog was killed on arrival for two hours, by its own new alert

**Date:** 26 December 2026 22:57 UTC – 27 December 2026 01:41 UTC
**Severity:** the pipeline ran unmonitored for two scheduled checks; no
customer-facing surface affected, no wrong data served
**Status:** database fixed and verified; the durable-recording half follows on
`feat/watchdog-run-states`
**Cause:** mine, in this session

### 1. What happened

`identity_swapped` was added to `AlertCondition['kind']` and deployed at
22:57 UTC (version `031cb63c`, from `93da25d5`). `catalog_alert.kind` carries
`CHECK (kind IN (...))` and no migration extended it. Every run since threw on
the insert.

### 2. Why it was invisible

The insert fails inside `runWatchdog`, which runs **before** the heartbeat. So
the Worker left no durable trace at all:

| scheduled run | what the database showed |
|---|---|
| 23:41 UTC | nothing; heartbeat still `22:41:11` |
| 00:41 UTC | nothing; heartbeat still `22:41:11` |

The outage was found only because the heartbeat was queried by hand.

**A correction, because the first draft of this entry said something false.**
It claimed nothing reads `catalog_watchdog_run.last_checked_at` — not a page,
not an endpoint, not an alert. The first two are wrong. `/api/catalog/summary`
has served it publicly all along:

```json
"watchdogCheckedAt": "2026-12-26T22:41:11.000Z",
"watchdogOutcome": "checked"
```

`/health`, `/status` and `/api/health` are indeed 404, and checking those
three and the HTML pages is how the wrong conclusion was reached.

That makes the gap narrower and more precise than first written. Freshness was
**already machine-readable at a public URL** throughout the outage. What is
missing is not the signal but anything that LOOKS at it: no alert, no check,
no monitor consumes that field, so a timestamp two hours stale sat there in
public and nothing noticed.

### 3. The hour spent on the wrong question

A stale heartbeat was read as "the cron stopped firing", and the first
hypothesis was that the 22:57 deploy had dropped the trigger. It had not. That
theory was weakened by evidence (the watchdog had been deployed before and kept
running) but could not be settled from the database, because **one timestamp
cannot tell a Worker killed on arrival from a schedule that stopped**.

### 4. What actually settled it

`wrangler tail`, caught live at 00:41:11 — the cron firing exactly on time:

```
"41 * * * *" @ 00:41:11 - Exception Thrown
  (log) {"outcome":"audited","contradictions":0}
  (log) {"outcome":"failed","detail":"D1_ERROR: CHECK constraint failed:
         kind IN ('missed_cron','cycle_failed','source_failing',
                  'catalogue_shrank','permission_stale')"}
  at async runWatchdog (services/catalog/src/automation/watchdog.ts:686:5)
```

### 5. The warning was already written here

`0013_permission_alert_kind.sql`, November:

> THIS MIGRATION MUST BE APPLIED BEFORE THE CODE THAT WRITES THE KIND IS
> DEPLOYED ... a Worker writing the kind against the old CHECK fails the
> insert — which in the watchdog means the whole assessment throws and NO
> alert is written, including the kinds that were working.

This incident is that paragraph, in production. The file was not read.

### 6. Why the tests passed

Every test for the new condition called `assess()`, which builds objects and
inserts nothing. **No test ever wrote an `identity_swapped` row into a real
schema.** One would have caught it: the test added on the follow-up branch
fails against the old schema with the exact production error.

### 7. The detection was never wrong

Run against production D1 before and after, the shipped query returns exactly
one row — the real 26 December P20i swap — and nothing else. The database was
simply never told the kind existed.

### 8. Fixed

`0021_watchdog_alert_kinds.sql` adds `identity_swapped` and
`deploy_unfinished` by the table rebuild 0010 and 0013 established.
`deploy_unfinished` is included although its code (#250) is merged and not yet
deployed, because deploying it against the same CHECK would have repeated this
outage a second time.

Applied to production before the commit, because production was broken and the
fix needs no deploy. Verified after: one alert row preserved, both kinds
allowed, three indexes restored, ledger `check` and `status --verify` both
clean at 21 applied / 0 pending / 0 drifted.

### 9. Still open

A run that fails still leaves nothing. `catalog_watchdog_run.outcome` has its
own `CHECK (outcome IN ('checked','refused'))` — checked before writing
`'failed'`, rather than walking into the same wall twice. Separating start,
completion, failure, refusal and freshness is migration 0022 and follows
immediately.

### 10. The rule this should leave behind

A new value in a CHECK-constrained column is a **migration first, code second**
change, and the test that proves it must write the value into a real schema.
An enum extended in TypeScript alone is a deployment that will throw.

### 11. Why the migration gate did not catch it

`d1-migration-ledger.mjs check` exists precisely to stop code shipping ahead of
its schema, and it is wired into CI. It did not fire, and the reason matters:

> It compares migrations **declared on disk** against migrations **applied to
> the database**. INC-0013 declared none. The new kind lived only in a
> TypeScript union, so there was nothing for the ledger to find pending.

The gate protects against a migration someone wrote and forgot to apply. It
cannot protect against a migration nobody wrote. What closes that gap is the
test discipline in §6 — a value written into a real schema — because the
schema the tests build comes from the same `migrations-d1/` directory the
ledger reads. A kind with no migration fails such a test immediately, which is
exactly what happened once one was written.

A later follow-up proved the same gate can cut the other way: the first draft
of `0022_watchdog_run_states.sql` declared `started_at NOT NULL`, which would
have broken the LIVE Worker during the window between applying the migration
and deploying the code — repeating this outage while fixing it. Applying a
migration before its code is correct, and it means every migration must be
readable by the code **already running**.

## INC-0014 — the commission query named two fields CJ does not have

**Date:** discovered 27 December 2026 02:17 UTC, the first cycle after the host
was corrected
**Severity:** no commission figure has ever been read; nothing wrong was
published, and no zero was ever fabricated
**Status:** fixed against the published schema; awaiting the next cycle

### 1. What the first correct request got back

INC-0011 fixed the host — the query had been going to the product-feed API.
The 02:17 cycle was the first to reach `commissions.api.cj.com`, and the answer
changed from an unparseable body to a real GraphQL validation error:

```
CJ answered HTTP 400: Cannot query field 'pubCommissionCurrency'
on type 'PublisherCommission'.
```

That is progress with a precise shape: the endpoint is right and the
selection set is wrong.

**CORRECTION, measured on 27 December 2026.** This section first said the
error also proved "the token authenticates — an unauthorised call returns 401
or 403, not a schema error". That was reasoning, not measurement, and it is
WRONG. Three probes against the live endpoint settle it:

| request | answer |
|---|---|
| no `Authorization` header, VALID query | `401 Unauthorized` |
| obviously invalid token, VALID query | `401 Unauthorized` |
| **no `Authorization` header**, the invalid field | **`400`, the same schema error** |

CJ validates the query BEFORE it authenticates. A 400 therefore says nothing
whatever about the credential, and the sentence above claimed evidence the
response did not carry. Authentication remains UNPROVEN until a cycle sends a
valid query and gets something other than 401.

The probes also returned the answer to the question that caused all this:

```
Did you mean 'pubCommissionAmountPubCurrency' or 'pubCommissionAmountUsd'?
```

which is the field the fix moved to.

### 2. Two wrong fields, not one

Checked against the Commission Detail API Reference on developers.cj.com:

| asked for | reality |
|---|---|
| `pubCommissionCurrency` | **absent from the schema entirely** |
| `actionStatus` | not a record field; `actionStatuses` is an ARGUMENT to the query, and the record attribute is `reviewedStatus` |
| `saleAmountPubCurrency`, `pubCommissionAmountPubCurrency` | real, but name no currency anywhere |
| `saleAmountUsd`, `pubCommissionAmountUsd` | real, and state their own currency |

GraphQL stopped at the first invalid field, so the second would only have
surfaced after a fix and another twelve-hour wait. `actionStatus` was never
read by the folding code — it was dead weight in the selection set.

### 3. Why the currency is now a constant

`PublisherCommission` has no currency attribute to read. CJ returns each amount
twice: once in the publisher's currency, naming no currency, and once
converted. Only the converted pair states what it is, so only it can be
reported honestly.

The check this replaces refused to sum a window that mixed currencies. That
protection is not lost, it is made unnecessary — these fields are USD by their
own definition. An absent or unparseable amount still fails as before.

### 4. The docs could not be read the easy way

`developers.cj.com` serves a JavaScript shell: fetching it returns the 19
characters "CJ Developer Portal" and nothing else. A delegated fetch reported
exactly that and declined to guess field names, which was the right answer.
The reference was read in a real browser instead, where it renders.

### 5. The rule

A GraphQL selection set is a contract with someone else's schema. It cannot be
checked by compiling, and the only error surfaced is the first — so verify
every field against the published reference before deploying, not one error per
cycle. The test added here fails if either dead field returns.

---

## INC-0015 — the same require cycle, in the lineage that runs the feed

**Date:** latent for months; found 27 December 2026 ~07:10 UTC
**Severity:** the production feed cycle could throw a TypeError instead of handling a duplicate
**Status:** fixed, with the same guard

**1. What happened.** INC-0012 in the `release/product-catalog` lineage traced a flaky CI failure to
`src/sync/import-feed.ts` importing six names from `src/index.ts`, the package barrel that
re-exports import-feed itself. The two lineages keep separate copies of `services/catalog`, so the
fix there fixed nothing here. Compiling this lineage and grepping the output found
`dist/sync/import-feed.js` requiring `../index` exactly as the other one had.

**2. Impact.** Larger than where it was found, and that is the reason for a separate entry. The web
lineage builds a read path. This lineage builds `catalog-runner`, and `importFeedArchive` is the
function the production Worker executes on every feed cycle. With `DuplicateApplyError` undefined,
a duplicate import — the case the catch block exists for — raises `TypeError: Right-hand side of
'instanceof' is not an object` instead of being recorded as a duplicate. The cycle would fail, and
the failure would be a type error in the handler rather than the condition it was written for.

**3. Detection.** By asking whether the other lineage had the same arrangement, after fixing
INC-0012. Not by a test, not by CI: this lineage's suite was green, 650 tests, and stayed green
through the fix. The cycle is a hazard, not an error, and nothing here had yet been unlucky.

**4. Root cause.** Identical to INC-0012. Two copies of one package, one defect, fixed once.

**5. The fix.** `import-feed.ts` imports from `../catalog-guard`, `../freshness` and
`../feed/cj-shopping-feed`. The compiled module no longer requires `../index`.

**6. The guard.** `test/no-import-cycle.test.mjs`, the same file, now in both lineages. It reads
compiled output because `import type` is erased and never creates a cycle.

**7. What this says about the split.** A defect found in one lineage is not fixed in the other, and
nothing tells you to look. This one was found by asking. The next one will be too, unless asking
becomes something other than a habit.

---

## INC-0016 — the alarm cried wolf, then never said it was over

**Date:** 24 December 2026 19:13 UTC – 27 December 2026 08:41 UTC
**Severity:** no customer-facing surface affected and no wrong data served; the
damage is entirely to whether the alert channel can be believed
**Status:** both halves fixed, deployed and verified in production
**Cause:** mine, in the design of the checks

### 1. Two faults, one entry, because they are the same fault

A monitoring channel is worth exactly what its reader believes it is worth.
Two separate defects, three days apart, both spent that credit:

1. **It reported an outage that did not happen.** Two consecutive heartbeat
   runs failed, 24 December 19:13 and 25 December 01:45, for a pipeline that
   was running perfectly.
2. **It reported a fault and never reported the recovery.** A CRITICAL email
   went out at 05:41 on 27 December for `deploy-unfinished:49`. The row was
   closed at 08:34 and the watchdog resolved the alert at 08:41. Nothing told
   the person holding that email.

A reader who has met (1) discounts the next alert. A reader who has met (2)
cannot tell a fault that is still live from one that cleared hours ago. Both
end in the same place: the next real alert is not acted on.

### 2. The false alarm — "we checked" is not "it changed"

`automation-heartbeat.yml` read **one** freshness field, `newestVerifiedAt`,
and failed if it was older than 26 hours. That field moves when the catalogue
**changes**. It does not move when the pipeline **runs** and finds the feed
identical, which is the normal and correct outcome.

What actually happened over 23–25 December:

| cycle (UTC) | outcome | `newestVerifiedAt` after |
|---|---|---|
| 23 Dec 14:17 | published | 23 Dec 14:17 |
| 24 Dec 02:17 | `catalogue_unchanged` | 23 Dec 14:17 |
| 24 Dec 14:17 | `catalogue_unchanged` | 23 Dec 14:17 |
| 25 Dec 02:17 | `catalogue_unchanged` | 23 Dec 14:17 |

Four consecutive clean runs, and a clock frozen for 36 hours. The 26-hour
threshold fired on hour 26 of a pipeline that had checked four times and found
nothing to do.

**This entry corrects something stated earlier in this session.** Those two red
runs were reported as evidence that outage detection worked. They were not.
The channel delivered; what it delivered was false. A fault reported for the
wrong reason is not a working check that got lucky — it is an unworking check,
and counting it as a success is how it survives.

### 3. The fix for (2) — two clocks, not one

`catalogueCheckedAt` was added to the public summary as
`MAX(started_at) FROM catalog_sync_cycle WHERE outcome = 'ran'`, and the
heartbeat now reads both:

| field | question | limit | meaning if stale |
|---|---|---|---|
| `catalogueCheckedAt` | did OUR pipeline run? | 15 h | something is broken |
| `newestVerifiedAt` | has THEIR feed changed? | 72 h | possibly nothing at all |

The second is deliberately loose and its message says that a quiet feed is not
necessarily a fault. The first is the one that means something is wrong. Run
against the real 23–25 December history, the new logic reports healthy; run
against a genuinely stopped pipeline, it still fails.

### 4. The fix for (2) — recovery notices, with no new state

`alert-delivery.ts` had said recovery was "visible in the table; it is not
pushed", and that the missing piece was a second column it would not add for a
nicety. Both halves were wrong.

It was not a nicety, for the reason in §1. And it needed no column, because
`notified_at` already separated the two states — the watchdog's `raise` clears
it and its `resolve` deliberately leaves it alone:

```
resolved_at IS NULL     AND notified_at IS NULL     -> a fault to report
resolved_at IS NOT NULL AND notified_at IS NOT NULL -> a recovery to report
```

Sending the recovery **clears** `notified_at`, which drops the row out of both
sets for good; a recurrence sets `resolved_at` back to NULL and puts it back in
the first. Suppression and recurrence both fall out of state that was already
there. Rate limiting stays the one rule it was: at most one message per hourly
run, faults ahead of recoveries.

### 5. Why neither was caught by a test

Both were tested, and both tests asserted the implementation rather than the
behaviour. The heartbeat's freshness check had a test that a stale
`newestVerifiedAt` fails — which it did, correctly, for the input given. No
test asked what that field means when a correct run changes nothing, because
answering that needs the `catalog_sync_cycle` history and the test had only the
summary endpoint in front of it.

The delivery suite had fourteen tests and every one of them was about a fault.
Not one asked what happens after `resolved_at` is set, because the file said in
a comment that nothing happens, and a comment is not a thing a test contradicts.

### 6. The guards

- `automation-heartbeat.yml` is exercised by extracting its script and running
  six scenarios, including the real 23–25 December data as a negative control.
- `alert-delivery.test.mjs` gains twelve tests, four of them verified by
  mutation: dropping the `resolved_at` guard on the recovery write, ignoring
  `notified_at` in the recovery query, letting recoveries outrank faults, and
  not clearing `notified_at` each fail exactly the test written for them.
- One of the twelve goes through `runWatchdog` itself rather than writing the
  row by hand, because the mechanism rests on `resolve` leaving `notified_at`
  alone — and if that branch ever cleared it too, every other recovery test
  would still pass against a permanently empty set.

### 7. What this one is really about

INC-0013 ended on detection without delivery being "a diary, not an alarm".
This is the sentence after it: delivery without accuracy, and delivery without
an ending, are not an alarm either. The reader is the only part of the system
that acts, and every false or unfinished message makes them slower.

### 8. Still open

A recovery notice proves the channel can say "it is over". It does not prove
anyone reads it; that needs the same inbox confirmation the first critical
email got, and the next resolved episode is when that can be asked.

---

## INC-0017 — one apostrophe killed the only external monitor, and every gate was green

**Date:** 27 December 2026 06:40 UTC – 09:10 UTC
**Severity:** the pipeline's only check from outside Cloudflare could not start;
no customer-facing surface affected and no wrong data served
**Status:** fixed, tested and merged
**Cause:** mine, in the change that fixed INC-0016

### 1. What happened

`automation-heartbeat.yml` ran its check as a single-quoted argument:

```yaml
BODY="$body" node --input-type=module -e '
  ... 200 lines of JavaScript ...
'
```

The INC-0016 fix added an explanatory comment containing the words **"the
merchant's feed"**. An apostrophe ends a single-quoted shell string. Node
received a program truncated mid-comment and answered:

```
file:///home/runner/work/.../[eval1]:33
    /*
SyntaxError: Invalid or unexpected token
```

Three apostrophes were in the block; the first one was enough.

### 2. Why every gate let it through

| gate | why it saw nothing |
|---|---|
| prettier | does not format a string inside YAML |
| eslint / tsc | does not parse a string inside YAML |
| CodeQL / Semgrep | does not extract a script embedded in a workflow |
| `ci-gate` | does not run this workflow |
| the YAML parser | the file IS valid YAML — the defect is one level down, in the shell |

The program had no owner. It was JavaScript to nothing that reads JavaScript
and a string to everything that reads the file.

### 3. The verification that removed the defect before testing for it

This is the part worth keeping. Before merging the INC-0016 change, the script
WAS tested: it was extracted from the YAML into a file and run through six
scenarios, all passing.

Extracting it to a file is precisely the operation that cannot reproduce a
shell-quoting bug. The test method eliminated the only failure mode present.
The six scenarios were real and are still real — they just answered a question
nobody was asking, because the script they exercised was not the string the
runner would receive.

### 4. How it was found

Not by the schedule. By a manual `workflow_dispatch` fired while measuring
something else entirely — how often GitHub actually delivers a cron event.
Had that measurement not been running, the first sign would have been a real
outage nobody was told about.

### 5. The window, and what was and was not lost

The broken version merged at 06:40 UTC and was fixed by 09:10. **No scheduled
run hit it**, because GitHub delivered no scheduled event to this repository
at all between 26 December 22:23 and the time of writing — ten and a half
hours, two workflows, both `state=active`, GitHub Status reporting all systems
operational. That is a separate finding and not a mitigation: the monitor was
dead and the schedule was absent, and either alone would have been enough.

### 6. The fix

The script is a file: `tools/scripts/heartbeat-check.mjs`. The workflow runs
it by path with no quoting anywhere. It is now formatted by prettier,
syntax-checked, and unit-tested like any other file.

`feed-sync.yml` had the same arrangement in two steps. Neither contained an
apostrophe, so both worked — which is luck, not design, and the next
possessive in a comment would have ended them too. Both are now
`tools/scripts/assert-feed-cycle.cjs` and
`tools/scripts/assert-price-history.cjs`. The guard below has no exceptions
because there are none left to make.

### 7. The guards

`services/catalog/test/heartbeat-check.test.mjs`, twelve tests:

- **`node --check` on the real path** — the assertion that would have failed.
- **No workflow embeds a script in a quoted shell argument.** The defect
  class, not the defect: it greps every workflow for `node -e '`, `python -c
  '` and the same shape in ruby and perl. This test is what found the two
  `feed-sync.yml` instances.
- **The workflow runs the file these tests run** — a test passing against a
  script the workflow does not invoke is theatre.
- Nine behavioural scenarios run as a real process, including the 24 December
  data as a negative control and a genuinely stopped pipeline as the positive
  one.

Four mutations were checked: reinstating an inline `node -e`, truncating the
script, reverting to a single clock, and pointing the workflow at a different
file each fail exactly the test written for it.

### 8. The sentence to keep

A test that reshapes the artefact before examining it is testing the reshaping.
This one extracted a string into a file and then proved the file was fine —
which it was, in both senses. **The script was never the thing that was
broken; the quoting around it was, and nothing looked at the quoting.**

---

## INC-0018 — the fix for INC-0017 broke the job it was fixing, two hours later

**Date:** 27 December 2026 10:22 UTC – 11:05 UTC
**Severity:** the scheduled feed-sync job failed after the pipeline work inside
it had already succeeded; no customer-facing surface affected, no wrong data
served, and no production Worker involved

**1. What happened.** INC-0017 was fixed by moving three inline `node -e`
scripts out of the workflow YAML and into files, because an apostrophe in a
comment inside a single-quoted shell argument had silently truncated one of
them. The extraction was correct. It was also a *move*, and moving a CommonJS
file moves where `require` looks. At 10:22 UTC the scheduled `feed-sync` run
failed at **Price history must have accumulated** with:

```
Error: Cannot find module 'pg'
Require stack:
- /home/runner/work/.../tools/scripts/assert-price-history.cjs
```

**2. What the user saw.** Nothing. `feed-sync` is a scheduled verification job.
honesttotal.com, the catalogue, the runner and the watchdog were all unaffected
throughout, and the price-history data the step exists to check was written
normally — the step that *reads* it is what failed.

**3. Root cause.** The step runs with `working-directory: services/catalog`,
which is where pnpm installs `pg`. Inline, `node -e` resolved `pg` from that
working directory. As a file under `tools/scripts/`, CommonJS resolves from the
**file's own directory** upward: `tools/scripts/node_modules`,
`tools/node_modules`, `<root>/node_modules`. pnpm does not hoist, so none of
those exist and there is no root fallback. The dependency had been reachable
only by accident of *how* the script was invoked, and the extraction changed
exactly that.

**4. Why every gate passed.** The same reason as INC-0017, one layer along.
`node --check` parses the file and says nothing about resolution. `tsc` does
not see `.cjs` workflow helpers. Prettier formats them. The new INC-0017 guard
asserted the file **parses** — and the broken version parses perfectly. Nothing
in the offline suite runs these scripts with the working directory the workflow
gives them, so nothing could observe the one thing that changed.

**5. The fix.** `assert-price-history.cjs` now resolves `pg` with
`createRequire(join(process.cwd(), 'package.json'))` — explicitly from the
working directory, which is what the inline version did implicitly — and fails
with a sentence naming the directory instead of a raw `MODULE_NOT_FOUND`,
because the next person to see it will be reading a workflow log.

**6. The guard.** Two tests in `services/catalog/test/heartbeat-check.test.mjs`:

- *A SCRIPT RUN FROM ANOTHER DIRECTORY RESOLVES ITS MODULES FROM THE CWD* —
  finds every workflow step of the form `node ../../tools/scripts/x.cjs`, reads
  that file, and fails on any bare `require('x')` of a non-builtin. The builtin
  list comes from Node's own `builtinModules`, not a list typed here.
- *EVERY EXTRACTED WORKFLOW SCRIPT PARSES* — extends the INC-0017 parse check
  from the one heartbeat script to all of them.

**7. Verified by mutation.** Reverting the fix makes the first guard fail with
the exact remedy in its message, while `node --check` on the same mutant still
passes — which is the whole point: the class is invisible to every parser.

**8. What this incident is really about.** A fix that changes *where a thing
lives* changes every implicit relationship that thing had with its
surroundings, and those relationships are invisible precisely because nobody
wrote them down. INC-0017's lesson was "a test that reshapes the artefact
before examining it is testing the reshaping". This one is its neighbour: a
test that examines the artefact in a place it does not run is testing the
place.

**9. Timing.** Found 43 minutes after it fired, and not by the monitoring — by
reading `gh run list` and noticing that the same commit had passed at 09:22 and
failed at 10:22. A scheduled job that fails does not page anybody here; the
watchdog watches the pipeline, not the workflows that verify it. That gap is
recorded, not closed: building a second monitor for it was declined, because a
duplicate monitoring system is forbidden and one failing job does not justify
one.

**10. Not changed.** The INC-0017 extraction stands — inline scripts in YAML
remain banned by the class guard. `assert-feed-cycle.cjs` needed no change: it
requires only `fs`.


## INC-0019 — the watchdog died on an alert kind the database had never heard of

**Date:** 28 December 2026 07:41 UTC – ongoing at the time of writing
**Severity:** no customer-facing surface affected and no wrong data served; the
site, the catalogue and the twice-daily runner were all healthy throughout. The
damage is that the thing that watches them stopped finishing, could not close
alerts that had become false, and silently swallowed a real content finding

**1. What happened.** Every hourly watchdog run from 28 December 07:41 UTC
onward threw before recording a heartbeat. Read from production at 10:58 UTC on
29 December:

```
catalog_watchdog_run
  started_at       2026-12-29T10:41:11.000Z
  last_checked_at  2026-12-28T06:41:11.000Z   <- 28 hours stale
  outcome          failed
  failure_detail   D1_ERROR: CHECK constraint failed: kind IN
                   ('missed_cron','cycle_failed','source_failing',
                    'catalogue_shrank','permission_stale',
                    'identity_swapped','deploy_unfinished')
```

Caught live on `wrangler tail` at the 11:41 UTC run, which is what supplied the
input data the row does not carry:

```
{"at":"2026-12-29T11:41:11.000Z","cron":"41 * * * *","outcome":"audited","contradictions":1}
{"at":"2026-12-29T11:41:11.000Z","cron":"41 * * * *","outcome":"failed","detail":"D1_ERROR: CHECK constraint failed: ..."}
```

**2. What the user saw.** Nothing. honesttotal.com served all five critical
routes throughout, the scheduled runner published generation 48 with 219
products at 02:17:12 UTC on 29 December, and no page was wrong.

**3. Root cause.** `catalog_alert.kind` is constrained twice: by the
`AlertCondition` union in `services/catalog/src/automation/watchdog.ts`, which
the compiler enforces on every writer, and by `CHECK (kind IN (...))` in the
migrations, which SQLite enforces at the insert. The content audit shipped on
26 December raising conditions of kind `claim_contradicted` and widened the
union in the same change. TypeScript was satisfied. No migration was written,
so the database was not. The UPSERT in `runWatchdog` is rejected, and the throw
happens **before** `recordHeartbeat`.

**4. The exact statement and input.** The rejected statement is the
`INSERT INTO catalog_alert ... ON CONFLICT (key) DO UPDATE` in `runWatchdog`.
The input is one condition produced by `auditPublicClaims`, bound with
`kind = 'claim_contradicted'`. The cycle is all-or-nothing rather than
losing one alert: the three `identity_swapped` warnings written at 02:41:11 UTC
went in before the loop reached the rejected row.

**5. Why it is worse than a missing alert.** Three alerts that were true
yesterday are not true today, and the watchdog cannot resolve them because it
cannot finish. Two `missed_cron` alerts describe a runner that has since run.
A watchdog that can raise alerts but not close them makes its own open list
meaningless, which is the failure INC-0016 was about.

**6. And it was hiding a real finding.** `contradictions: 1` — the audit ran,
found something, and that finding was destroyed on the way to the table. It was
recovered by reproducing the audit against the live site with the compiled
module the Worker runs: the brand-label rule firing on `/products`. **The page
was right and the rule was wrong** — it matched the brand facet's own
"Any brand 219" row, where 219 counts products under a filter. Fixed separately
and narrowed rather than loosened; the page was not touched.

**7. The fourth time.** 0010, 0013 and 0021 are each the same fault with a
different kind. 0021's header is an explicit warning against repeating it,
written on 27 December — two days before it was repeated with
`claim_contradicted`, which had in fact already been merged when that warning
was typed.

**8. The fix.** Migration 0024 rebuilds `catalog_alert` with the kind added.
This is **not a weakened constraint**: the CHECK still rejects every string
that is not a declared kind, which is what caught the 2026-12-20 typo. What
changes is that the database's enumeration is made to match the one the code
has already been type-checked against. A constraint that disagrees with its
only writer is not stronger; it is an outage with extra steps.

**9. The guard, which is the actual fix.**
`services/catalog/test/alert-kind-drift.test.mjs` reads the TypeScript union
and the newest `CHECK (kind IN (...))` from disk and fails when either side
carries a kind the other lacks — in both directions, so a typo in the CHECK is
caught as well as a missing migration. It reads both sides from disk rather
than sharing a constant, deliberately: a shared constant would make them agree
by construction and prove nothing about the database, which is the side that
rejects the write. Verified by removing 0024 from the directory, which makes it
fail with the exact production error and the remedy. Prose in a migration does
not run in CI; this does.

**10. What this incident is really about.** A type and a constraint that
describe the same set, with nothing holding them together, will drift — and the
drift is invisible until the first value that needs both. Three migrations said
so in prose and it happened again. The lesson is not "remember the migration";
it is that two sources of truth about one set need a test, not a warning.

**11. Found how.** Not by the alerting — the alerting is what broke. It was
found by reading `catalog_alert` directly while answering a question about open
critical alerts, 28 hours after the first failure. The `cycle_failed` alert
raised at 08:41 on 28 December did say exactly what was wrong, in words, in the
database, from the first hour. Nobody read it.

## INC-0020 — the identity alert flapped for days and never said so

**Date:** first observable 27 December 2026; diagnosed 29 December 2026; the
underlying feed behaviour is older than the detector
**Severity:** no wrong data was served and no price was ever misstated. Real
product URLs that customers and search engines hold began answering 404 while
the same item sold at a different address, and the alert raised about it
reported each reversal as fresh news, so a condition that had persisted for
days looked like a series of unrelated events

**1. What happened.** `catalog_alert` carried `identity_swapped` warnings keyed
on the DIRECTION of a move — `identity-swapped:<gone>-><arrived>`. The merchant
feed changed the GTIN it reported for products it was still selling, and then
changed it back. In the scheduled watchdog cycle at 2026-12-29T14:41:11Z,
observed live:

```
resolved  identity-swapped:gtin:00194644035815->gtin:00194644296049
resolved  identity-swapped:gtin:00194644035822->gtin:00194644295936
resolved  identity-swapped:gtin:00194644318154->gtin:00194644251307
raised    identity-swapped:gtin:00194644296049->gtin:00194644035815   seen_count 1
raised    identity-swapped:gtin:00194644295936->gtin:00194644035822   seen_count 1
```

Three alerts closed and two mirror images opened in ONE cycle. Every reversal
reset `seen_count` to 1, so the field that exists to say "this has been going
on" always said "this just started".

**2. What the user saw.** A product page that had worked began answering 404,
and a few cycles later worked again. Nothing incorrect was ever displayed. The
organic-traffic effect is UNKNOWN and is not claimed here: search impressions
collapsed in September, months before these reversals were observed, and no
measurement links the two. Retiring live URLs is bad practice on its own terms
and that is the whole of the case being made.

**3. Root cause, in two parts.** The first is that product identity is keyed on
the merchant's GTIN, which the merchant rewrites. The second — the reporting
failure this incident is named for — is that the detector keyed its alert on
the ordered pair, so A→B and B→A were two different alerts that resolved each
other in turn. Its comment defended this deliberately: keyed on the product
alone, "a merchant flipping an identifier twice a day would raise one alert in
December and nothing ever again." That fear was sound. The remedy was not: it
traded a silent alert for an alert that could never settle, and neither tells
an operator that a pair has been reversing.

**4. And the evidence it relied on was the weakest available.** The detector
joined candidates on `a.title = v.title`. An identical title is not evidence
that two identifiers are one product — a merchant selling one accessory in two
sizes produces identical titles for genuinely different items. Acting on a
title match would merge two real products and lose a price history belonging to
a customer.

**5. The evidence that was there all along.** `catalog_merchant_offer` carries
`merchant_offer_id`, the merchant's own stock identifier, and it is UNIQUE per
`(merchant_id, merchant_offer_id)`. Read from production 2026-12-29:

```
A17631A1   gtin:00194644251307  +  gtin:00194644318154   SOLIX C1000
A3949052   gtin:00194644035822  +  gtin:00194644295936   P20i Pink
A3949062   gtin:00194644035815  +  gtin:00194644296049   P20i Light Blue
```

Every oscillating pair shares one. The colourways have DIFFERENT SKUs, which is
what makes the field usable: it separates variants that share a title, which is
exactly where the title match was wrong. Across the whole catalogue six SKUs map
to two product identities each and none maps to three, so the problem is bounded
and the evidence is sharp.

**6. The schema already modelled the right thing.** Because the offer is unique
per SKU, two product identities do not get two offers — they get two rows in
`catalog_product_offer` pointing at THE SAME offer, each stamped
`match_basis = 'gtin'`. The merchant's offer is already the stable record and
the product identity is the unstable layer on top of it. This was discovered by
a fixture hitting the UNIQUE constraint, not by reading the schema first, and
it changed what the remaining work is: no new immutable identifier needs
inventing.

**7. The fix, as far as this change goes.** Detection only. The alert is now
keyed on the UNORDERED pair, looks across a window of generations instead of one
transition, counts reversals, and refuses to call two identities one product
without a shared merchant SKU. A pair with only a matching title is reported as
`ambiguous` and says which evidence it lacked.

**8. Why changing the key is not suppression, said plainly.** `plan()` resolves
any open alert whose key stops appearing, so the directional rows resolve the
moment this ships — not because the condition cleared. The historical rows stay
in `catalog_alert` with their timestamps; the replacing alert states how many
times the pair has moved and whether it has moved back. The same instability is
reported once instead of alternately. The pair key is only safe BECAUSE the
count is now in the alert, and a test requires that count to rise with the
history.

**9. The guard.** `identity-evidence.test.mjs` runs the real production
sequences and requires a flap to be distinguished from a one-way migration,
from a settled pair, and from a one-cycle absence — that last being the trap
that would inflate every count. Four mutations were run against it: counting an
absence as a change, always reporting `confirmed`, never reporting oscillation,
and a direction-sensitive key. Each failed a test. The watchdog suite keeps the
old negative control — two different products must not be paired — and
strengthens it with the case the old detector got wrong by construction: two
items with byte-identical titles and different SKUs.

**10. What is deliberately NOT fixed here.** Nothing is merged, no URL is
redirected and no canonical identity is chosen. Those need a migration, a
redirect and a review, and they are Phase B of the approved plan. A detector
that quietly fixes things is a detector nobody can audit. The six known pairs
remain as they are and will keep being reported until the identity architecture
lands.

**11. Found how.** By tracing the publication history of the three alerts
manually while investigating why the alert list never settled, then predicting
that the next scheduled cycle would resolve all three and raise two mirror
images — and watching the 14:41:11Z cycle do exactly that. The detector itself
could not have found this: it had no memory beyond one transition.
