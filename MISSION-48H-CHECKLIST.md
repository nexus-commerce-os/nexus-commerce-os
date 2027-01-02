# Mission 48 hours — the sprint checklist, kept honest

**Started 2026-12-31T08:00Z** (14:00 Bangladesh). Hour markers below are from
that start. This file is updated as work lands, not at the end — a checklist
written afterwards is a report, and a report is not what the brief asked for.

Four words are used deliberately and never interchangeably:

| | |
|---|---|
| **LOCAL** | written and tested on this machine, in no pull request |
| **MERGED** | in a shipping branch, mandatory CI green, not necessarily deployed |
| **DEPLOYED** | running in production, Worker version recorded |
| **VERIFIED** | checked in production *by value*, not by status code |

A thing is only ticked at the level it has actually reached.

---

## Hours 0–6 — critical recovery

| | item | state | evidence |
|---|---|---|---|
| ✅ | Migration 0025 applied to production D1 | **VERIFIED** | `08:44:10Z→08:44:22Z`, runbook §8, four proofs |
| ✅ | Dependency vulnerability resolved | **MERGED** | otel 1.47.0 → 1.48.0, `e7765be1` |
| ✅ | Mandatory CI remediation, no gate weakened | **MERGED** | `ci-gate` green, `limit-severities-for-sarif` left alone |
| ✅ | PR #300 — identity registry Stage 1 | **MERGED** | `e7765be1`, 12:15:21Z |
| ✅ | `3 · Unit tests` runs at all | **MERGED** | 22 schema tests, first CI run ever |
| ✅ | D1 query optimisations written | **MERGED** | drops filter, availability facet; #305 `c47011f` |
| ✅ | PR #305 — Premium 4.5 identity and images | **MERGED** | `c47011f` |
| ✅ | PR #307 — drops caching, minimal recovery release | **MERGED** | `457c1c4` |
| ✅ | PR #308 — deploy shipped no D1-outage page | **MERGED** | `25da94a` |
| ✅ | PR #309 — regression tests for that defect | **MERGED** | `7e67c0f` |
| ✅ | Dependabot alerts enabled and verified | **VERIFIED** | 403 "disabled" → `[]`, zero open |
| ⬜ | D1 optimisations **deployed** and measured | **BLOCKED** | see the deploy blocker below |
| ⬜ | **Recovery acceptance** | **NOT MET** | under target, but not for a reason worth accepting — see below |
| ⬜ | Merchant application started | **BLOCKED** | founder sign-in, then the advertiser's residency rule |

### The one number that decides acceptance — and my estimate of it was wrong

I wrote **2,481,142 rows/day** here as the baseline, and projected ~2,019,000
after the fixes. Both were estimates. The **measured** figure, from
`wrangler d1 insights --timePeriod 1d` on 31 December, is:

| | |
|---|---|
| rows read | **1,595,854 / day** |
| statement runs | 295 |
| query shapes | 5 |
| against the 2,000,000 target | **79.8%** |
| against the 5,000,000 free limit | 31.9% |

So the site was **already under target before any fix shipped**, and my error
was in the direction that justifies work by overstating the problem. Recorded
rather than quietly corrected.

**This is still not acceptance**, and the reason matters. The site is under
target because almost nobody visited, not because the queries are cheap. At
the measured 5,410 rows per run, the free-tier limit arrives at **924 runs a
day — 3.13× today's volume**. One query shape, a price-history CTE, read
**1,005,752 rows over 137 runs (7,341 per run): 63% of everything read**.

Acceptance needs a measured window *after* the recovery release is live.
Baseline preserved in `apps/web/docs/d1-observation.jsonl`.

### The deploy blocker, stated plainly

Run `53060756474` was dispatched against `457c1c4`, approved by the founder at
`00:26:02Z`, and **failed at 00:26:58Z having changed nothing**:

```
deploy-cf: refusing — the deployment lock is unreachable.
"it's necessary to set a CLOUDFLARE_API_TOKEN environment variable"
```

**The repository secret `CLOUDFLARE_API_TOKEN` had never been created.** The
refusal was correct and failed closed: nothing reached Cloudflare, production
stayed on `a095cd6e` (100%, created 2026-12-29T13:04:57Z), and that version
remains the rollback target. Creating the token requires handling a credential
value, which is the founder's to do.

The same log carried a second defect — `gate-catalog: /products withheld from
the artifact` — fixed in #308 and made un-repeatable in #309.

### What was found on the way, and is not a tick

- The container gate **blocks on MEDIUM**, while its own comment says
  CRITICAL/HIGH. Cause recorded in `e7765be1`. Fixed the dependency rather
  than the gate; whether the gate should match its documentation is the
  owner's decision.
- **Dependabot alerts are disabled on this repository.** The weekly version
  updater runs with a cooldown, so a security fix arrives on a schedule rather
  than on publication. That is why a day-old CVE stopped every pull request.
- PR #284 had already made the availability-facet saving on 28 December. This
  sprint redid it without checking the open pull requests first. Its two better
  halves — tightened cost ceilings, and the uncounted fourth availability
  state — are now carried in `b7c779d`.

---

## Hours 6–12 — premium experience

| | item | state |
|---|---|---|
| ✅ | Brand identity: logo, favicon, app icons, manifest | **MERGED** (#305 `c47011f`) |
| ✅ | Social sharing card, original artwork, no count claim | **MERGED** (#305 `c47011f`) |
| ✅ | Responsive images 240/480/960 with real `sizes` | **MERGED** (#305 `c47011f`) |
| ✅ | LCP image prioritised, one eager image per page | **MERGED** (#305 `c47011f`) |
| ✅ | Skip link and keyboard access | **MERGED** (#305 `c47011f`) |
| ✅ | Category names read as names, not slugs | **MERGED** (#305 `c47011f`) |
| ✅ | Pagination: `?page=` works, page two is not page one | **MERGED** (#305 `c47011f`) |
| ✅ | Ten viewports × two themes, zero overflow, zero broken images | **VERIFIED locally** |
| ✅ | Desktop hero sizing — the gap below, closed | **MERGED** (#310 `8a399d3`) |
| ✅ | Family-first browsing on the drops page | **MERGED** (#310 `8a399d3`) |
| ✅ | Family-first browsing on the home page | **MERGED** (#305) |
| ✅ | Intelligent search | **ALREADY BUILT** — see the correction below |
| ✅ | Contextual filtering | **ALREADY BUILT** — one-value facets withheld |
| ✅ | Verified price-history charts | **ALREADY BUILT** — see the correction below |
| ⬜ | Multi-image gallery | **NOT POSSIBLE YET** — one authorised image per product; a carousel over one photograph would be a fabricated carousel |
| ⬜ | Watchlist and price-alert readiness | **NOT STARTED** |
| ⬜ | Outbound click analytics | **NOT STARTED** |

### Correction: two of these were already built and I had listed them as not started

Checked before building anything, which is the only reason this was caught.

**Verified price-history charts exist and are rendered.** The product page
draws an SVG `polyline` inside `.ht-chart`, and `test/price-chart.test.mjs`
holds twelve assertions that are mostly about honesty rather than drawing:
one observation is not drawn as a line, a flat price is drawn flat rather
than pinned to the top of the box, the series is the *effective* price, one
point per day lowest across offers rather than one point per offer row, the
days run oldest first, no script reaches the chart, and the chart states
whose observation it is and explicitly denies the comparison a reader would
otherwise assume.

**Search exists and is not decorative.** It is multi-term: the query is split
and each term becomes its own `LIKE`, ANDed, so "northwind travel mug" does
not have to appear as one substring. Terms also match the column with its
spaces removed, capped at eight terms, and a search with nothing searchable
in it matches nothing rather than everything.

Affiliate links already carry `rel="sponsored nofollow noopener"`.

Genuinely not started, and not claimed: watchlist, price alerts, and
outbound click analytics.

### Ten viewports, two themes, measured locally on the merged tip

Local Worker against the seeded fixture catalogue, 1 January, after #310:

| viewport | hero | | viewport | hero |
|---|---|---|---|---|
| 320 | 258px | | 1024 | 310px |
| 375 | 313px | | 1280 | 370px |
| 390 | 328px | | 1366 | 370px |
| 412 | 350px | | 1440 | **450px** |
| 480 | 390px | | 1920 | 450px |
| 768 | 310px | | | |

**Zero horizontal page overflow and zero broken images at every width, in
both themes.** The one element that bleeds past the viewport at 320 is an
`<li>` inside `ul.ht-cats`, which has `overflow-x: auto` and is scrollable —
a deliberate category scroller, not a defect. Dark mode renders Deep Jade
`rgb(9,44,37)` and the product photo tile correctly stays white, because the
photographs have white backgrounds and darkening the tile would ring them.

The `sizes` attribute was checked against measured layout rather than
assumed: at 1440 it claims `452px` and the element measures `450px`. The
browser picks the `480w` candidate at dpr 1, and a `960w` candidate is in the
`srcset` for dpr 2.

**Measured, not asserted** (local Worker, production catalogue, 31 December):
320/375/390/480/768/1024/1280/1366/1440/1920 in light and dark — zero
horizontal overflow, zero broken images, on home, listing and a product page.
A card at 375px measures 164px and the browser picks the 240 candidate; the
product hero measures 310px and picks 480.

**The gap that measurement found, and what closed it.** The product hero
rendered at **310px on a 1440px screen** — the same size it has on a phone,
because the grid gave the media column a share that never grew. Re-measured in
a real browser after #310: **370px at 1280, 450px at 1440**, with 390 and 1024
unchanged by design and `sizes` now describing those four bands honestly.

A second thing measurement found: `/price-drops` showed **24 cards carrying
about 12 products**. The P30i took five of them, and because the page is
ordered by how far each price fell, those five landed at positions **1, 2, 3,
22 and 23** — the same earbuds opened *and* closed the page. The folding rule
already existed and the home page already used it; the drops page had simply
never called it. Fixed in #310, together with a 503 that the fix itself
introduced: the folding read was unguarded, so a classifier failure withheld a
page of real verified price falls over a grouping nicety.

---

## Hours 12–20 — merchant and comparison engine

| | item | state |
|---|---|---|
| ✅ | Identity registry schema in production, empty | **VERIFIED** |
| ⬜ | Identity Stage 2 — reconciliation, four approved pairs | **NOT STARTED** |
| ⬜ | Identity Stage 3 — redirect activation | **NOT STARTED** |
| ✅ | Machine-readable qualification matrix | **MERGED** (#306 → extracted as #311) |
| ✅ | DailySteals and Tanga researched | **MERGED** (#311) |
| ✅ | Founder-eligibility question split into its two halves | **MERGED** (#311) |
| ⬜ | Reusable merchant ingestion adapter | **NOT STARTED** |
| ⬜ | Multiple offers per product | **NOT STARTED** |
| ⬜ | Target integration | **EXTERNALLY BLOCKED** |

**The honest position on "more products".** One authorized feed exists —
Soundcore, 228 rows, of which 219 are live. That is very nearly the whole legal
supply. Thousands of products is not an engineering task; it is merchant
authorization, and every decisive fact about a candidate sits behind a
dashboard only the founder can sign into.

And count is the wrong target anyway: four more single-brand feeds would give a
thousand product pages and **nothing to compare**, because a comparison is two
prices for one product matched on GTIN. See
`docs/engineering/merchant-candidates.md`.

---

## The merchant shortlist, after research rather than before it

The directive named UntilGone, DailySteals, Woot and Tanga. After looking:

| merchant | verdict | why |
|---|---|---|
| **UntilGone** | best candidate | official affiliate page, on CJ, so it reuses the existing ingestion path |
| **Tanga** | candidate | consistently on CJ, but directories conflict on open-vs-paused, commission and cookie |
| **DailySteals** | **deprioritised** | no official page; directories report it paused, closed on two networks, and rebranded |
| **Woot** | **ineligible** | programme restricted to US residents |

**Eligibility is two questions and only the easy one can be answered from
here.** Directories describe CJ publisher signup as open to nearly every
country with Payoneer for non-US publishers — REPORTED, since CJ's own terms
were never found. The half that decides is each *advertiser's* own publisher
rules, and it is UNKNOWN for all four. Woot is the proof that it bites.

Nothing is applied for. Every queue entry carries `eligibility_established:
false`.

---

## Hours 20–48 — mostly not begun

Shopping intelligence, price intelligence, revenue and growth readiness, and
release acceptance are largely untouched. They are listed here so the gap is
visible rather than implied. What *did* land in this stretch is recovery
engineering — #308, #309, #310, #311 — because the deploy failed and the
failure was worth understanding before anything was built on top of it.

---

## Standing refusals this sprint

Recorded because a sprint deadline is exactly when these get quietly traded
away:

- **No CI gate was weakened** to make a red build green.
- **No unverified binary was executed** — the Go toolchain's module hash was
  recomputed over 12,083 files and matched the checksum database before it ran.
- **No observation window was shortened**, and recovery acceptance is reported
  as NOT MET rather than rounded down to the free-tier limit it does satisfy.
- **No fabricated merchant data.** Where approval is pending, readiness is
  built against isolated fixtures and nothing is published.
- **No credential was handled.** The Cloudflare token's scope was derived from
  `deploy-cf.mjs` and `wrangler.toml` and the creation form was configured, but
  the value itself was never read, screenshotted or typed into a field.
- **My own wrong estimate was corrected in writing**, not overwritten. The
  2,481,142 figure was mine and it was an estimate; the measured baseline is
  1,595,854, and the error ran in the direction that would have justified work
  by overstating the problem.

---

## Hour 48 — the close, written at 2027-01-02T08:00Z (14:00 Bangladesh)

The brief asked for this report at hour 48 exactly, **even though the production
observation window is not finished**. It is not. Activation was
`2027-01-01T09:56:08Z` and the window closes `2027-01-02T09:56:08Z`, so at the
moment this is written it is **1 hour 56 minutes short**. Nothing below is
called acceptance, and the deadline was not moved to make the two line up.

### What actually shipped

Thirteen pull requests merged during the sprint — twelve on the release lineage,
one on main — and one production deployment, the activation at
`2027-01-01T09:56:08Z`. The release tip is frozen at `552e19b`, tagged
`rc/recovery-2027-01-01`, and has not moved.

Seven pull requests are open, **all seven `ci-gate` green and mergeable**, and
all seven deliberately unmerged because the window is frozen:

| PR | base | what it carries |
| --- | --- | --- |
| #318 | release | guide discovery |
| #319 | release | watchlist |
| #320 | release | condition comparison |
| #321 | main | identity Stage 2 |
| #322 | main | merchant application documents |
| #323 | release | the operator's name on privacy and terms |
| #324 | main | the operator's name in the identity record |

### The number that decides acceptance, measured five times

`wrangler d1 info --json`, account-wide, rolling 24 hours — not `insights`,
which is attribution only and runs about 9% below this counter even when every
shape is summed:

| reading | account total | of the 5,000,000 day |
| --- | --- | --- |
| 2027-01-01, earlier reading | 3,056,069 | 61.1% |
| 2027-01-01, later reading | 3,104,914 | 62.1% |
| 2027-01-01 22:59Z (CP2) | 3,174,075 | 63.5% |
| 2027-01-02 03:56Z (CP3) | lower bound 3,171,590 | not quoted — one database timed out |
| **2027-01-02 07:50Z** | **3,572,990** | **71.5%** |

**The internal target is under 2,000,000 a day. We are over it, and as of the
last reading we are moving the wrong way** — production rose 3,044,108 →
3,445,058 in four hours, with read queries up 5,902 → 8,410. Four readings
looked flat; the fifth does not, and calling the series "stable" now would be
reading the first four and ignoring the one that disagrees.

The cost is concentrated in queries that read far more rows than the catalogue
holds. With 218 published products:

| shape | rows / run | runs |
| --- | --- | --- |
| price-history CTE | **7,345** | 130 |
| a `COUNT(*)` over published products + classification | **7,266** | 48 |
| availability `SUM` | 4,603 | 42 |
| category override | 792 | 376 |

A `COUNT` that reads 7,266 rows to count 218 products is reading each product
about 33 times. That is the shape of a correlated subquery, not of a count, and
it is the strongest remaining lead on the row budget. **It is a lead, not a
diagnosis — the plan has not been read yet.**

### What held, across the whole window

- **Zero open critical alerts** at every checkpoint.
- **Watchdog** within its 3-hour limit at every checkpoint (0.2–0.3 h).
- **Pipeline** within its 15-hour limit (1.7–8.7 h).
- **Affiliate destination integrity** intact at every checkpoint: the offer link
  is offsite, carries `rel="sponsored nofollow noopener"`, and
  `OUTBOUND_REDIRECT` is off as required.
- **Catalogue count steady at 218** — no silent shrink, which is what INC-0015
  began as.

### Two observations that are not failures, and one that is mine

**The merchant feed has not refreshed for 17.6 hours.** `newestVerifiedAt` has
stood at `2027-01-01T14:17:12Z` since yesterday afternoon. Our own pipeline ran
at `02:17Z` and correctly wrote nothing, because the feed was unchanged. No
limit is breached and no alert is due. It is recorded because "the pipeline ran"
and "the data is fresh" are different claims.

**`/guides` has now shown a ~9.8-second p95 twice** (9,847 ms at CP3, 9,798 ms at
CP3.5) on a path whose median is 47–82 ms and which returned 20 of 20 under
170 ms when probed directly. Two near-identical durations look like a timeout
boundary rather than server work, and one slow sample was measurably almost all
DNS (`dns=1.0015 s` of a 1.17 s total). **Characterised, not explained.** It is
not being presented as a production fault and not being dismissed either.

**The measurement gap was mine.** CP3 reported `non-200 = 1/5` on `/` without
recording the status code, and in that script a network failure arrives as
`status 0` and is counted the same as a 5xx. Those are different faults and one
number could not tell them apart — it could have escalated a local network stall
as a production failure. The script now records every non-200 with its code.
A second tooling fault was found the same way: `honesttotal-catalog-staging`
read "UNAVAILABLE" at CP3 because spawning wrangler on this machine exceeded
120 seconds (`spawnSync … ETIMEDOUT`), which is a local failure printed as a
platform one. The budget is now 300 seconds, and the refuse-to-total guard is
unchanged: a timeout still means no account percentage is printed.

### Commercial state, in the founder's own figures

| | |
| --- | --- |
| Approved merchants | **1 — Soundcore** |
| Additional approved | 0 |
| Applications prepared | **3** — UntilGone/CJ, Target/Impact, Newegg/Rakuten |
| Applications submitted | **0** — submission is the founder's action |
| Verified multi-merchant comparisons | **0** |
| Affiliate revenue earnable today | **Yes, through Soundcore** |

The last row corrects something this file implied earlier: revenue does not wait
on a second merchant. **Comparison** waits on a second merchant. With one
merchant there is nothing to compare a price against, which is why the
comparison figure is 0 and not 1.

### Incidents, still open

INC-0015 (the row-budget incident) remains open, and on the last reading it has
to. INC-0019 and INC-0020 remain open on the main lineage. None is closed early
to make this report read better.

### Standing refusals, hour 48

Everything in the earlier list still holds, and these were added:

- **No CI gate was bypassed.** PR #323 went red on a Postgres pool test with a
  15-second deadline that burned all 15 seconds; the same job passed on two
  sibling branches off the same base, and the change is three string literals in
  `apps/web`. The failed jobs were re-run on the same commit and went green. The
  flaky test was **not** modified — weakening someone else's test to green your
  own pull request is exactly the trade a deadline invites.
- **No observation window was shortened.** This report is delivered at hour 48
  with the window 1 h 56 min short, and says so, rather than being held back
  until it could claim completion.
- **An identification-confirmed record was not overwritten on a directive
  alone.** The operator's name was changed only after the founder was asked
  directly and confirmed it; the earlier spelling is kept as *superseded*, not
  deleted.
