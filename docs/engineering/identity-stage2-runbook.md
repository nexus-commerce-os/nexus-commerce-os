# Identity registry, Stage 2: the runbook

Stage 1 (`0025`) put three empty things in production and changed nothing.
Stage 2 fills them. Stage 3 serves the two redirects that follow. They are
separate because each is separately reversible.

**Nothing in this document has been applied to production.** The plan below was
computed from production on 1 January 2027 by reading it; the apply is gated on
recovery acceptance and has not been authorised.

## 1. What Stage 2 does

| | |
|---|---|
| Mints | one identity per product, **seeded from the product's own key** |
| Writes | one alias row per external identifier each product wears |
| Merges | the four pairs a human approved, and only those |
| Changes | **no URL, no offer, no price, no price-history row, no published row** |

## 2. The measured plan

`node tools/scripts/identity-stage2.mjs plan`, against production,
**2027-01-01T07:44:17Z** (13:44 Bangladesh):

```
  identities to mint      257
  alias rows to write     779
    of which confirmed    8
  merges                  4 of 4 approved
  slugs that would move   0   (must be 0)
  rows read to produce it 1,248
```

Read 1,248 rows of a 5,000,000 daily allowance. Wrote nothing.

**`slugs that would move  0` is the number that matters.** It is not an
argument that URLs are preserved; it is the result of recomputing
`productSlug(title, identityId)` for all 257 real products from their real
titles and comparing each against the slug in the database. `applyIdentityStage2`
refuses the entire batch if that number is not zero.

The four merges, each validated against what is published rather than taken
from the decisions file:

| SKU | retiring | survivor |
|---|---|---|
| A3875Z11 | `gtin:00194644274511` | `gtin:00194644317744` |
| A3875Z31 | `gtin:00194644317812` | `gtin:00194644274542` |
| A3949062 | `gtin:00194644296049` | `gtin:00194644035815` |
| A3949052 | `gtin:00194644295936` | `gtin:00194644035822` |

## 3. Two dossier decisions, re-measured

Production, 1 January 2027, read directly:

- **A17631A1** — `gtin:00194644251307` and `gtin:00194644318154` are **both**
  absent from the live generation. The product is withdrawn. The dossier's
  "alias only" decision is therefore not a preference: there is no redirect
  target, and the planner reaches the same conclusion independently by refusing
  any merge whose survivor is not published.
- **A3102016** — only `gtin:00848061070804` exists as a product at all.
  `848061227364` has no row, so there is not even a second identity to merge.
  It stays quarantined, as approved.

## 4. Why the identity is the product key and not something new

Minting a fresh identifier is the obvious implementation and it is wrong. The
slug suffix is the last twelve alphanumerics of whatever the slug function is
given, so a new identity moves **every** slug: 257 redirects to fix a problem
affecting six, and the whole catalogue through the exact churn this work exists
to stop.

Seeding from the product's own key means the slug function receives the string
it receives today. The value is frozen from that moment and never recomputed.
It happens to look like the GTIN that was current on the day it was minted, and
that resemblance is the one thing a reader must not rely on — it is opaque
because of how it is treated, not because of how it looks.

## 5. What cannot be confirmed by a machine, and is not

`catalog_identity_alias` refuses `confirmed` without a reviewer and a time, so
an automated matcher cannot promote its own guess. This implementation does not
smuggle one in by inventing them: the reviewer and timestamp arrive as **input**,
from `services/catalog/data/identity-decisions-2026-12-30.json`, and every one
of the 771 rows the backfill writes is `ambiguous`.

The 8 confirmed rows are two per approved merge — the retired GTIN and the
retired slug — each carrying the dossier that authorised it. The retired slug is
what Stage 3 will read to serve the 301. Stage 2 records it and serves nothing.

## 6. What the guards refuse

Each is a refusal in the plan, before anything is written, rather than a
constraint violation halfway through a batch:

| reason | what it prevents |
|---|---|
| `survivor-not-published` | retiring the URL that works and forwarding it to a 404 |
| `retiring-still-published` | breaking a live URL when both identities are public |
| `survivor-already-retired` | a redirect to a page that itself redirects |
| `already-merged` | re-running doing something different the second time |
| `alias-collision` | one confirmed identifier meaning two products |
| `merge-into-self`, `unknown-identity`, `duplicate-decision` | malformed input |

## 7. Local validation

`services/catalog/test/identity-stage2.test.mjs` — 15 tests. The fixture is not
a hand-written products table: it imports a real Shopping-format feed through
the real guard, matches it through the real matcher and publishes it through the
real generation publisher **twice, with the GTIN changed the second time**,
which is precisely the event this work exists to survive. That produces what
production has: one SKU, two products, the older one no longer published.

Ten mutations were run against the guards with a control verified at zero
failures first. All ten were caught, including the two that matter most:
minting a fresh identity, and the backfill forging itself a reviewer.

## 8. What has NOT been done

- **No production write.** No identity, no alias, no merge.
- **No rehearsal against a copy of production.** The suite's catalogue is
  synthetic-but-real-pipeline; a copy would add what a synthetic catalogue
  cannot contain and needs `wrangler d1 export` to exist first. That is the step
  before the production apply.
- **No redirect.** That is Stage 3, and nothing here serves one.
- **No migration.** Stage 2 needs no schema change; `0025` already carries it.

## 9. The order, when it is authorised

1. Recovery acceptance closes. (Gate. Not yet met.)
2. `wrangler d1 export` a copy; rehearse the apply against it; verify slugs
   byte-identical and publication rows untouched.
3. Re-run `plan` against production and confirm `slugs that would move 0`.
4. Apply, with the founder's explicit authorisation for that step.
5. Re-read the five baseline counts and one product page by value, not by
   status code.
6. Stage 3, separately, for the two redirects.
