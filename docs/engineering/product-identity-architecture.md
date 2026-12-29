# Product identity: why it moves, and what to anchor it to

**Status:** design, for review before implementation. Phase B and Phase C of the
approved identity plan. Phase A (detection and evidence) shipped separately and
is a prerequisite: it is what measures whether this design works.

**Written:** 29 December 2026. Every number here was read from production, and
the two incidents quoted are recorded in this repository, not recalled.

---

## 1. The one-sentence problem

`catalog_product.id` is `gtin:<gtin>`, the slug's stable suffix is the last
twelve characters of that id, and the merchant rewrites the GTIN on products it
is still selling — so the identifier the whole catalogue is keyed on is the one
field in the feed that moves.

The slug's own doc comment says it is "a URL slug that cannot collide and cannot
change under a product", and explains that the suffix "keeps the slug stable
when a merchant edits a title". Both claims are true. It is stable against
everything except the thing that actually changes.

## 2. What was measured

Six merchant SKUs across the catalogue map to two product identities each; none
maps to three. The problem is small and bounded. Read 2026-12-29:

```
A17631A1   gtin:00194644251307  +  gtin:00194644318154   SOLIX C1000
A3949052   gtin:00194644035822  +  gtin:00194644295936   P20i Pink
A3949062   gtin:00194644035815  +  gtin:00194644296049   P20i Light Blue
```

Three of the six have been observed reversing — changing identity and changing
back — across generations 45 to 49.

## 3. The finding that changes the design

**`catalog_merchant_offer` is UNIQUE on `(merchant_id, merchant_offer_id)`.**

So two product identities do not get two offers. They get two rows in
`catalog_product_offer` pointing at **the same offer**, each stamped
`match_basis = 'gtin'`. The merchant's offer is already a stable record; the
product identity is an unstable layer sitting on top of it.

This was found by a test fixture hitting the UNIQUE constraint, not by reading
the schema. It means the obvious plan — "introduce an immutable identifier" —
is half-done already, and the remaining question is narrower than it looked.

## 4. Why re-keying on the merchant SKU would be wrong

It is the tempting answer and this codebase already paid for it. From the
comment in `product/match.ts`, describing production:

> Soundcore renamed A1695H11 to A1119H11, keeping the GTIN. The retired offer
> was still in the table, still carried the same identity, and still came first
> — so the live offer was rejected as the duplicate, the product was left with
> no active offer, and two in-stock, correctly priced power banks were withdrawn
> from the catalogue at generation 35. Both URLs 404 today.

That is the **mirror image** of the present incident. In December the GTIN moved
and the SKU held. In generation 35 the SKU moved and the GTIN held.

**Neither external identifier is stable. The merchant rewrites both, at
different times, and never announces either.** A design that re-keys identity
onto the SKU would have survived this month and failed in generation 35. Any
design that derives identity from a single merchant-supplied field will fail
the next time that field is the one that moves.

## 5. The design

### 5.1 An internal identity, minted once

A new table whose primary key is ours and is never derived from feed content:

```sql
CREATE TABLE catalog_product_identity (
  identity_id   TEXT PRIMARY KEY,        -- minted once, never recomputed
  created_at    TEXT NOT NULL,
  retired_at    TEXT,                    -- set when merged INTO another identity
  merged_into   TEXT REFERENCES catalog_product_identity(identity_id),
  CHECK ((retired_at IS NULL) = (merged_into IS NULL))
);
```

`identity_id` is opaque. It is not a GTIN, a SKU, a hash of a title, or anything
a merchant can change. That is the entire point: an identifier derived from feed
content is not an identifier, it is a cached value.

### 5.2 External identifiers become observations, with provenance

```sql
CREATE TABLE catalog_identity_alias (
  identity_id   TEXT NOT NULL REFERENCES catalog_product_identity(identity_id),
  kind          TEXT NOT NULL CHECK (kind IN ('gtin','brand_mpn','merchant_sku')),
  value         TEXT NOT NULL,
  merchant_id   TEXT,                    -- required for merchant_sku, else NULL
  first_seen_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  source_feed   TEXT NOT NULL,
  -- Evidence and review are NOT optional: an alias nobody can audit is a guess.
  evidence      TEXT NOT NULL,
  review_state  TEXT NOT NULL
                  CHECK (review_state IN ('confirmed','ambiguous','rejected')),
  PRIMARY KEY (identity_id, kind, value, COALESCE(merchant_id, ''))
);
```

Every GTIN the product has ever been published under stays here with the
timestamps it was seen between and the evidence that attached it. Nothing is
overwritten; a changed GTIN **adds** a row.

### 5.3 What attaches an alias

The Phase A rule, promoted from reporting to writing, and no weaker:

- **`confirmed`** — the two identifiers are carried by offers sharing a
  `(merchant_id, merchant_offer_id)`, or a human recorded a decision.
- **`ambiguous`** — anything else, title matches included. An `ambiguous` alias
  is recorded and **never acted on**: it does not merge identities, does not
  redirect a URL, and does not change what is published. It sits in the review
  queue that already gates classification decisions.
- **`rejected`** — a reviewer said no. Kept, so the same guess is not re-made.

**Identical titles never produce a `confirmed` alias.** Two colourways of one
earbud share a title and have different SKUs; the earlier detector could not
tell that from an identity change, which is the defect Phase A corrected.

### 5.4 The slug stops being derived from a moving part

`productSlug(title, productKey)` keeps its shape and its reasons — a
title-derived slug collides, and the suffix protects against title edits — but
the suffix comes from `identity_id` instead of the GTIN. The function does not
change; what is passed to it does.

## 6. Redirects (Phase C)

A retired slug must answer **301 to the live one**, not 404.

Three failures to design against, named because each is worse than the 404 it
replaces:

- **Chains.** `A -> B -> C` costs crawl budget and loses link equity. Redirects
  resolve against `merged_into` **transitively at write time**, so every retired
  slug points at the terminal identity in one hop. A chain is a bug, and should
  be a test that fails.
- **Loops.** The feed reverses. If A redirects to B on Monday and B to A on
  Tuesday the site is broken. `merged_into` must be acyclic, enforced by
  refusing to retire an identity that the target already reaches.
- **Cross-product redirects.** A redirect built from an `ambiguous` alias sends
  a customer to the wrong product — worse than 404, because 404 is honest. Only
  `confirmed` aliases may produce a redirect.

And the reversal case specifically: when the feed flips back, the identity does
**not** flip back. The internal identity never moved; only the aliases
accumulated. That is what removes the 404, the churn and the alert flap in one
move.

Sitemap, internal links and structured data read the live slug for the
identity, so they follow without separate reconciliation.

## 7. What must survive the migration

Non-negotiable, each with the reason it is listed:

| Preserved | Why it is at risk |
|---|---|
| Price history | Keyed per offer, and offers are not re-keyed — but a merge that moves offers between products would move histories with them |
| Affiliate attribution | Tracking URLs are per offer; a merge must not rewrite one |
| Licensed images | Keyed per product today; a merge must carry the licence record, not re-derive it |
| Variant identity | `variant_group_id` groups colourways. A merge that collapsed two colourways would be the single worst outcome of this work |
| Quarantined records | Must stay inaccessible to the public, merged or not |
| Existing canonical URLs | Preserved wherever practical; a redirect is for URLs that have ALREADY been retired, not an excuse to renumber working ones |

## 8. Reversibility

The migration adds two tables and one nullable column. It does not drop
`catalog_product.id`, does not rewrite existing product ids, and does not change
any published slug on its own. Backing it out is dropping what was added.

The slug change is sequenced **after** and separately, because it is the only
step that alters a URL and so the only step that is not trivially reversible.
It should not ship in the same deployment as the schema.

## 9. What this does not solve

- It does not stop the merchant changing identifiers. Nothing can.
- It does not recover the two power banks withdrawn at generation 35. Their URLs
  have answered 404 since; whether to restore them is a separate decision with
  its own evidence requirement.
- It does not establish that the September organic-traffic collapse was caused
  by identity churn. **No measurement links them**, the collapse predates the
  observed reversals by months, and INC-0020 states this explicitly. Retiring
  live URLs is poor practice on its own terms and that is the whole of the case.

## 10. The decisions this needs before implementation

1. **Backfill.** Mint one identity per existing `catalog_product` row and attach
   its current GTIN as a `confirmed` alias — or mint identities only for the six
   known pairs and leave the rest until they move? The first is uniform and
   touches every row; the second is small and leaves two schemes running.
2. **The six known pairs.** Merge them on the SKU evidence as part of this work,
   or record them as `confirmed` aliases and let a reviewer approve each merge?
   The evidence is strong, but merging is the step that cannot be undone
   silently.
3. **Retired URLs.** 301 only for identities retired from now on, or also for
   the GTINs already retired in generations 45–49, whose URLs are 404 today?

None of these is a technical blocker. Each changes how much of production this
touches, which is why they are listed rather than assumed.
