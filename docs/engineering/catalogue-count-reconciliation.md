# 236, 225, 218, 256: what each number counts

**Read from production 2026-12-30T00:2x–00:4xZ, live generation 49.** Nothing
was changed. No product's eligibility was touched — the question was what the
numbers mean, and the answer turned out to be that all of them are correct.

## The four numbers

| | |
|---|---|
| **256** | rows in `catalog_product` — every product identity ever created |
| **225** | distinct products that have ever been published |
| **236** | rows in `catalog_published_product` — publication **episodes**, not products |
| **218** | products live in generation 49, and also the live **slug** count |

**236 was never a product count.** `catalog_published_product` holds one row per
*interval* — a product that leaves the catalogue and returns has two rows. That
is the whole discrepancy, and the arithmetic closes exactly:

```
live intervals (covering gen 49)        218
intervals closed before gen 49           18
intervals starting after gen 49           0
                                        ---
rows in catalog_published_product       236   ✓

distinct products ever published        225
products never published                 31
                                        ---
rows in catalog_product                 256   ✓
```

**11 products hold more than one interval, contributing 11 extra rows**
(236 − 225 = 11). That is re-publication, not duplication.

`live_interval_rows` and `live_distinct_products` are **both 218**, which is
worth stating separately: if any product held two overlapping live intervals
these would differ, and a product would be publishable at two URLs at once.
They do not differ. The 218 distinct slugs confirm it from the URL side.

## Why the 18 closed intervals are closed

| rows | reason at generation 49 | meaning |
|---|---|---|
| 10 | `eligible` | **re-published** — the old interval closed and a newer live one is open |
| 4 | `no_active_offer` | the merchant stopped selling it |
| 4 | no candidate row at all | an orphan identity from GTIN churn (3 products, one holding two closed intervals) |

The first row is the one that looks alarming and is not: those ten products are
*live right now*. Their closed interval is history, not absence.

## Why the 31 were never published

| products | reason at generation 49 | meaning |
|---|---|---|
| 28 | `no_active_offer` | the merchant withdrew the offer before it ever reached a catalogue |
| 3 | no candidate row at all | orphan identities from GTIN churn |

`no_active_offer` is the correct, honestly recorded reason. These are products
nobody is selling; publishing them would advertise stock that does not exist.

## The part that connects to the identity work

Six products have **no candidate row at generation 49** — three with closed
intervals, three never published. Every single one of them is an identity from
the six dossiers:

```
00194644295936   had-interval      A3949052 orphan
00194644296049   had-interval      A3949062 orphan
00194644318154   had-interval      A17631A1
00194644227364   never-published   A3102016 orphan
00194644274511   never-published   A3875Z11 orphan
00194644317812   never-published   A3875Z31 orphan
```

**Six out of six.** The catalogue-count discrepancy and the GTIN oscillation are
not two findings; they are the same phenomenon counted from different sides. An
orphan identity has no candidate row because nothing evaluates it, so it sits in
`catalog_product` forever, inflating the product count and — if it was ever
published — leaving a closed interval and a dead URL behind.

Stage 2 retiring four of these six removes four of the inflated rows. A17631A1's
two identities stay, because the product itself is withdrawn and the evidence
has to survive. A3102016 stays quarantined.

## What this does NOT mean

- **Nothing is broken.** No count needed correcting; the earlier figures were
  comparing different things.
- **No eligibility was modified.** The approval is explicit that eligibility
  must never be changed to match an expected count, and it was not. Every number
  above is a read.
- **218 remains the live product count** and the number of canonical URLs that
  must survive the identity migration unchanged.

## Cost

Five bounded reads, 3,496 rows — 0.07% of the daily free-tier limit. Taken
during the open observation window and recorded there.
