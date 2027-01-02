# Recovery acceptance, 2027-01-02: the window closed and the gate did not pass

**Window.** Activation `2027-01-01T09:56:08Z` (15:56:08 Bangladesh, UTC+6).
Close `2027-01-02T09:56:08Z` (15:56:08 Bangladesh). The final reading was taken
at **`2027-01-02T09:56:00Z`–`09:57:02Z`**, i.e. at the close, not after it.

**Verdict: NOT ACCEPTED.** One criterion fails, and a second fails because it
depends on the first. Nothing was merged or deployed on the strength of this
reading. The prior interim record is
[`recovery-acceptance-evidence.md`](recovery-acceptance-evidence.md), whose
criteria 1 and 8 this document closes out and whose numbering it keeps.

---

## The criteria at the close

| # | Criterion | Verdict at 09:56Z |
|---|---|---|
| 1 | D1 rows read vs. the internal target | **FAIL — 3,472,468 against a < 2,000,000 target** |
| 2 | Scheduled runner cycles | verified — last cycle 7.7 h ago, limit 15 h |
| 3 | Watchdog cycles | verified — last run 0.3 h ago, limit 3 h |
| 4 | Zero unresolved critical alerts | verified — **0 open critical**, every checkpoint |
| 5 | Critical public routes | **partially** — 4 of 8 checked this pass, all 200 |
| 6 | Accurate catalogue counts | verified — 218 live, steady across all checkpoints |
| 7 | No misleading static fallback | **not re-verified** in this pass |
| 8 | Sustainable free-tier operation | **FAIL — follows from (1)** |

Criterion 5 is marked *partially* and not *verified*: the checkpoint script
samples four paths, and the earlier eight-path sweep was a different pass on
older evidence. Criterion 7 is carried forward unverified rather than
re-asserted, for the same reason it was carried forward last time.

## 1. The row budget, and why the falling number is not good news

Five readings of `rows_read_24h`, account-wide across all four databases. This
is the authoritative rolling-24-hour counter, not `d1 insights`, which is
attribution only and runs about 9% below it.

| reading (UTC) | account total | of the 5,000,000 free-tier day |
|---|---|---|
| 2027-01-01, earlier | 3,056,069 | 61.1% |
| 2027-01-01, later | 3,104,914 | 62.1% |
| 2027-01-01 22:59 | 3,174,075 | 63.5% |
| 2027-01-02 03:56 | lower bound 3,171,590 | not quoted — one database timed out locally |
| 2027-01-02 07:50 | 3,572,990 | 71.5% |
| **2027-01-02 09:56 (close)** | **3,472,468** | **69.4%** |

The last figure is **lower** than the one before it, and that must not be read
as improvement. Over the same 2 h 06 min the production database's *read query
count* went **8,410 → 8,751**: more statements ran, not fewer. The total fell
because the rolling 24-hour window shed the heavier hours of 1 January off its
trailing edge. A falling rolling total with a rising query count is the window
moving, not the load dropping.

So the gate is not failed by a single spike either: across the window the
account sat between 61% and 72% of the free-tier day and never approached the
internal target. The free-tier **quota** was never at risk. The internal
**target** was never met.

## The five most expensive query shapes at the close

Production, rolling 1 day. These five are 2,081,216 rows of the production
database's 3,344,043 — about 62%. They are an attribution sample and **not**
the complete account usage.

| rows in the day | runs | rows per run | statement |
|---|---|---|---|
| 998,914 | 136 | **7,345** | `priceDrops()` — the price-history CTE |
| 392,776 | 54 | **7,274** | facet `COUNT(*)` carrying the same history CTE via `DROPPED_JOIN` |
| 343,558 | 434 | 792 | listing with the category/brand override joins |
| 193,326 | 42 | 4,603 | availability `SUM` aggregate |
| 152,642 | 230 | 664 | listing `COUNT(*)`, override joins only |

## 2. What the tables actually hold

Measured at the close, one statement, **1,843 rows read** (0.04% of the
free-tier day):

```
catalog_offer_price_history        877
catalog_product_offer              257
catalog_merchant_offer             255
catalog_published_product          227 rows / 225 distinct products
```

**7,345 rows read per render against an 877-row history table is 8.4× the whole
table, for one page.** The two history statements together are **1,391,690 rows,
41.6% of everything the production database read in the day.**

## 3. The query plan, read rather than guessed at

`EXPLAIN QUERY PLAN` on production, **0 rows read** — the planner does not
execute the statement, so this costs nothing and there was no reason not to do
it before naming a cause:

```
MATERIALIZE ranked
  CO-ROUTINE (subquery-6)
    SCAN po USING COVERING INDEX sqlite_autoindex_catalog_product_offer_1
    SEARCH ho USING INDEX sqlite_autoindex_catalog_merchant_offer_1 (id=?)
    SEARCH hm USING INDEX sqlite_autoindex_catalog_merchant_1 (id=?)
    SEARCH h  USING INDEX offer_price_history_once_per_run (offer_id=?)
  SCAN (subquery-6)
MATERIALIZE peak
  SCAN ranked
  USE TEMP B-TREE FOR GROUP BY
SCAN peak
SEARCH p USING INDEX sqlite_autoindex_catalog_published_product_1 (product_id=? AND first_generation<?)
BLOOM FILTER ON ranked (pid=?)
SEARCH ranked USING AUTOMATIC PARTIAL COVERING INDEX (pid=?)
USE TEMP B-TREE FOR ORDER BY
```

Three things in it are worth naming, and one thing that is in it corrects a
guess made earlier in the window.

**The CTE is materialised once.** `MATERIALIZE ranked` settles that. An earlier
note in this window guessed the CTE was being re-computed per use; the plan says
it is not, and the guess is withdrawn.

**`ranked` is then traversed three more times**: the window pass
(`SCAN (subquery-6)`), `peak`'s own `SCAN ranked`, and — the one that matters —
`SEARCH ranked USING AUTOMATIC PARTIAL COVERING INDEX`. *Automatic* means SQLite
finds no index it can use to join `latest` back to the outer query, so it builds
a transient index over `ranked` **on every single run**, then throws it away. A
page render pays for an index build.

**The live-window bound is missing here, and present in its twin.**
`DROPPED_JOIN` — documented in `read.ts` as the same membership rule — bounds its
`eff` CTE with `po.product_id IN (LIVE_PRODUCT_IDS(live))`. `priceDrops()` does
not; the plan shows it driving off a full `SCAN po` over all 257 offer links, and
the live window only applied at the outer `SEARCH p`, after the history has
already been read and windowed.

**But that asymmetry is not the saving, and saying it was would be wrong.**
225 distinct products have ever been published and 218 are live, so bounding
`eff` removes the history of roughly seven products — on the order of **3%**, not
the 80% the shape invites one to assume. It is a real inconsistency between two
spellings of one rule and it should be closed, but it is a correctness tidy-up
wearing the costume of a performance fix. The arithmetic says so and the
arithmetic is what decides.

**Where the cost actually is: 877 rows, read 7,345 at a time, 136 times a day.**
Of the three, the automatic index is the only structural defect; the other two
traversals are what the statement is for. And the largest multiplier is not in
the SQL at all — it is that the statement runs once per request, because
Cloudflare does not edge-cache Worker responses (measured, 11 December).

Nothing here was changed. Production is frozen, the gate did not pass, and a
diagnosis is not a licence to deploy.

## 4. What held for the whole window

- **Zero open critical alerts at every checkpoint.** None was manually cleared.
- **Watchdog** 0.2–0.3 h against a 3 h limit, every reading.
- **Runner** 1.7–7.7 h against a 15 h limit, every reading.
- **Catalogue 218 live, unchanged.** This is checked deliberately: a silent
  shrink to zero is how INC-0015 began, and a catalogue that merely *responds*
  is not a catalogue that is *intact*.
- **Affiliate destination integrity**: offsite, `rel="sponsored nofollow
  noopener"`, `/go/` carrying nothing, `OUTBOUND_REDIRECT` off as required.

## 5. Two faults in the measuring, not in the site

Both were in the checkpoint script. Both are recorded because a measurement
tool that misreports is a worse problem than the thing it mismeasures.

**A non-200 count with no status code.** Checkpoint 3 printed `non-200 = 1/5`
for `/`. In the script a network failure returns `status: 0`, which that counter
could not distinguish from a 5xx — so a stall on this machine and an error from
the site produced the identical line. Thirty fresh probes returned **30/30 HTTP
200**, and the one slow sample was 1.17 s of which **1.0015 s was DNS**. The
script now records every non-200 with its code. Had it not been checked, a local
network hiccup would have been escalated as a production failure.

**A local timeout reported as a platform outage.** Checkpoint 3 printed
`honesttotal-catalog-staging: UNAVAILABLE`. A manual retry returned
`spawnSync … ETIMEDOUT` — the 120-second local budget for starting wrangler, not
anything from Cloudflare. Raised to 300 s; staging answered normally at the next
two checkpoints. The refuse-to-total guard behaved correctly throughout: with
one database unread it declined to publish an account total rather than quote a
number that was short by an unknown amount.

## 6. One thing characterised and still unexplained

`/guides` reported a p95 near **9.8 seconds twice** — 9,847 ms and 9,798 ms —
on a path whose median is 47–82 ms and which returned **20/20 under 170 ms** on
direct probe, and which at the close reported p95 168 ms. Two nearly identical
durations look like a timeout boundary rather than server work, and the vantage
point is a single machine in Dhaka. It is neither a confirmed production fault
nor something to drop, so it is written down as what it is: observed twice,
unreproduced, unexplained.

## 7. What follows from a failed gate

- **INC-0015 stays open.** It is the row-budget incident and the row budget
  missed its target; closing it now would be closing it for the calendar.
- **Nothing merges on this reading.** Merge authorisation for the three identity
  PRs was conditional on the gate passing.
- **Nothing deploys.** Production stays on the frozen release candidate
  `rc/recovery-2027-01-01` = `552e19b`, rollback readiness preserved, migration
  0026 unapplied.
- **The free-tier quota was never at risk** and should not be described as
  though it were. 69.4% of a limit is not an outage. The gate that failed is
  the stricter internal one, and it failed on the measurement, not on a forecast.
