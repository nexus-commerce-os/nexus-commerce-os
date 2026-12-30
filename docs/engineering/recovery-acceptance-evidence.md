# P0 recovery acceptance: what is verified, and what is still open

**Read from production 2026-12-30T00:2x–00:5xZ** (Bangladesh: 06:2x–06:5x,
UTC+6). Live generation **49**. Nothing was changed; every figure is a read.

**This is interim.** One criterion — the 24-hour observation window — closes at
**2026-12-30T13:05Z (19:05 BST)** and cannot be evaluated before then. It is
marked open below rather than guessed at.

---

## The criteria, one line each

| # | Criterion | Verdict |
|---|---|---|
| 1 | D1 rows read / quota | **open** — window closes 13:05Z |
| 2 | Scheduled runner cycles | **verified, with one recorded miss** |
| 3 | Watchdog cycles | **verified** |
| 4 | Zero unresolved critical alerts | **verified — 0 open critical** |
| 5 | Critical public routes | **verified — 8 of 8** |
| 6 | Accurate catalogue counts | **verified — see the reconciliation** |
| 7 | No misleading static fallback | **not re-verified here** |
| 8 | Sustainable free-tier operation | **open** — depends on (1) |

---

## 2. Scheduled runner cycles

The apparent gaps were not gaps. `catalog_import_run` holds a row only when a
feed import does something; reading it alone suggested the 02:17 cycle almost
never ran, and that nothing ran at all on 24 and 28 December.

`catalog_sync_cycle` is the record of invocations, and it disagrees:

```
2026-12-29T14:17  ran
2026-12-29T02:17  ran
2026-12-28T02:17  ran    publication skipped: catalogue_unchanged
2026-12-27T14:17  ran
2026-12-27T02:17  ran    publication skipped: catalogue_unchanged
2026-12-26T14:17  ran
2026-12-26T02:17  ran    publication skipped: catalogue_unchanged
2026-12-25T14:17  ran
2026-12-25T02:17  ran
2026-12-24T14:17  ran    publication skipped: catalogue_unchanged
2026-12-24T02:17  ran    publication skipped: catalogue_unchanged
```

**Eleven cycles, all `ran`.** The ones missing from `catalog_import_run` were
`catalogue_unchanged` — the runner woke, found nothing new and correctly wrote
no import row. That is right behaviour being mistaken for absence, and the
lesson is that `catalog_import_run` is not an attendance register.

**One genuine miss: 2026-12-28T14:17 did not run.** It is the only slot absent
from the cycle table. The watchdog caught it exactly:

```
missed_cron (critical)  "the last scheduled cycle was 22.4 hours ago
                         (2026-12-28T02:17…)"
raised 2026-12-29T00:41   resolved 2026-12-29T13:41
```

22.4 hours after 28T02:17 is 29T00:41 — the alert's arithmetic and the cycle
table agree to the minute. Cycles resumed at 29T02:17 and the alert resolved on
its own, which is what resolution is supposed to look like.

Feed imports in that period were clean: `applied`, **0 quarantined** on every
run.

## 3 and 4. Watchdog cycles and open alerts

Most recent watchdog run: **2026-12-30T00:41:11Z, outcome `checked`**, heartbeat
current. The INC-0019 outage is over.

**11 alert rows, 2 open, 0 open critical.** Every critical alert is resolved:

| kind | severity | window | state |
|---|---|---|---|
| `cycle_failed` | critical | 28T08:41 → 29T13:41 | resolved |
| `missed_cron` (watchdog-silent, 30.0 h) | critical | 29T00:41 → 29T13:41 | resolved |
| `missed_cron` (runner, 22.4 h) | critical | 29T00:41 → 29T12:41 | resolved |
| `deploy_unfinished` | critical | 27T04:41 → 27T08:41 | resolved |
| `permission_stale` | warning | 19T03:41 → 19T14:41 | resolved |
| `claim_contradicted` | warning | 29T12:41 → 29T13:41 | resolved |
| `identity_swapped` ×3 | warning | 29T02:41 → 29T14:41 | resolved |
| **`identity_swapped` ×2** | **warning** | **29T14:41 → 30T00:41** | **OPEN, seen 11** |

**None was manually cleared.** Each resolved because its condition stopped
appearing, which is how `plan()` is built.

The two open warnings are the identity oscillation, and they are **expected to
stay open**: they name A3949052 and A3949062, the two Class B dossier pairs, and
`seen_count = 11` is the flapping INC-0020 describes. PR #297 fixes the
*reporting* (one stable pair key carrying a reversal count) and Stage 2 fixes
the *cause*. Neither is deployed, so the old direction-keyed detector is still
live and still re-raising. This is a known, documented, non-critical condition —
not an unresolved fault.

## 5. Critical public routes

Checked by status **and byte count**, because a 200 that returns an empty body
is not a working page:

```
/                200    53,195 bytes
/products        200    91,846 bytes
/families        200    78,508 bytes
/categories      200    43,052 bytes
/price-drops     200    58,839 bytes
/how-we-rank     200    66,783 bytes
/robots.txt      200     2,761 bytes
/sitemap.xml     200       345 bytes   (valid <sitemapindex>)
```

`/sitemap.xml` returned **000** on the first attempt — a client-side connection
failure, not a site fault. It served 200 with a valid sitemap index on retry in
0.29 s. Recorded because a single transient failure reported as an outage is as
misleading as an outage reported as healthy.

## 6. Catalogue counts

Fully reconciled in `catalogue-count-reconciliation.md`. In short: **236 was
never a product count** — it is publication intervals, and
218 live + 18 closed + 0 future = 236 exactly, while
225 ever-published + 31 never = 256 product rows. No eligibility was modified.

## 7. What is deliberately NOT claimed

- **The static fallback** was not re-verified in this pass. It was addressed
  earlier in the recovery; this document does not re-assert it on old evidence.
- **Rows read and quota** cannot be stated before 13:05Z. Any figure now would
  measure a partial period.
- **Sustainability** follows from the row figure and is therefore also open.

## Cost of this verification

Fourteen bounded reads, **about 25,000 rows total including the identity
dossiers** — under 0.5% of the 5,000,000/day free-tier limit. Per-query costs
were recorded as each ran.
