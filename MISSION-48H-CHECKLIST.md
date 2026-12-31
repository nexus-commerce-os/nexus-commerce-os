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
| ✅ | D1 query optimisations written | **LOCAL** | drops filter, availability facet; PR #305 |
| ⬜ | D1 optimisations deployed and measured | — | needs #305 merged, then a measurement window |
| ⬜ | **Recovery acceptance** | **NOT MET** | 2,481,142 reads/day vs a 2,000,000 target |
| ⬜ | Merchant application started | **BLOCKED** | needs the founder signed in to CJ |

**The one number that decides acceptance.** D1 read volume on 30→31 December
was **2,481,142 rows/day**: safely under the 5,000,000 free-tier limit, and
**24% over the internal 2,000,000 target**. Two fixes are waiting to be
measured against it. Nothing here claims acceptance.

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
| ✅ | Brand identity: logo, favicon, app icons, manifest | **LOCAL** (#305) |
| ✅ | Social sharing card, original artwork, no count claim | **LOCAL** (#305) |
| ✅ | Responsive images 240/480/960 with real `sizes` | **LOCAL** (#305) |
| ✅ | LCP image prioritised, one eager image per page | **LOCAL** (#305) |
| ✅ | Skip link and keyboard access | **LOCAL** (#305) |
| ✅ | Category names read as names, not slugs | **LOCAL** (#305) |
| ✅ | Pagination: `?page=` works, page two is not page one | **LOCAL** (#305) |
| ✅ | Ten viewports × two themes, zero overflow, zero broken images | **VERIFIED locally** |
| ⬜ | Premium product image gallery | **NOT STARTED** |
| ⬜ | Family-first browsing | **NOT STARTED** |
| ⬜ | Intelligent search and discovery | **NOT STARTED** |

**Measured, not asserted** (local Worker, production catalogue, 31 December):
320/375/390/480/768/1024/1280/1366/1440/1920 in light and dark — zero
horizontal overflow, zero broken images, on home, listing and a product page.
A card at 375px measures 164px and the browser picks the 240 candidate; the
product hero measures 310px and picks 480.

**The gap that measurement found:** the product hero renders at **310px on a
1440px screen** — the same size it has on a phone. "Premium image gallery" is
one small photograph. That is the next real piece of work, not a polish pass.

---

## Hours 12–20 — merchant and comparison engine

| | item | state |
|---|---|---|
| ✅ | Identity registry schema in production, empty | **VERIFIED** |
| ⬜ | Identity Stage 2 — reconciliation, four approved pairs | **NOT STARTED** |
| ⬜ | Identity Stage 3 — redirect activation | **NOT STARTED** |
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

## Hours 20–48 — not yet begun

Shopping intelligence, price intelligence, revenue and growth readiness, and
release acceptance are untouched. They are listed here so the gap is visible
rather than implied.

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
