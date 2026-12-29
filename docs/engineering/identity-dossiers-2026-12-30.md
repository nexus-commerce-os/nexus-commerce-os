# Six identity dossiers, for individual approval

**Status:** submitted for approval. **No merge, no redirect and no schema change
has been made.** Each dossier below ends with a recommendation that has not been
acted on.

**Evidence read from production** 2026-12-29T21:51Z to 22:10Z, live generation
**49**. Total cost 19,290 rows read — 0.39% of the 5,000,000/day free-tier limit.
The window observation was open throughout; these reads are recorded in
`d1-observation-window-2026-12-29.md`.

---

## What is true of all six, established once

### The pairs are not two identities. They are one offer with two links.

`catalog_merchant_offer` is UNIQUE on `(merchant_id, merchant_offer_id)`. Across
all six pairs there are **6 distinct offer rows and 12 link rows** in
`catalog_product_offer` — exactly two product identities per offer.

This is not inference from a shared SKU. **Both identities in each pair are
linked to the same single offer row**, and therefore report the same price, the
same availability and the same snapshot time, because they are reading one
record.

### In every pair, one identity matches the live feed GTIN and the other does not

| SKU | feed GTIN now | matches it | orphan |
|---|---|---|---|
| A17631A1 | `194644251307` | `…251307` | `…318154` |
| A3102016 | `848061070804` | `…848061070804` | `…227364` |
| A3875Z11 | `194644317744` | `…317744` | `…274511` |
| A3875Z31 | `194644274542` | `…274542` | `…317812` |
| A3949052 | `194644035822` | `…035822` | `…295936` |
| A3949062 | `194644035815` | `…035815` | `…296049` |

And in every pair, **the identity matching the live feed GTIN is the eligible
one** wherever the offer is active. The mechanism is now explicit: when the feed
changes its GTIN, the offer row updates in place, a new product row is created
for the new GTIN and a new link row is inserted — **and the old link row is
never deleted.** The orphan is a leftover, not a rival.

### A merge cannot lose price history

Price history is keyed per **offer**, not per product. Within every pair the
history is byte-identical — same observation count, same date range, same
minimum and maximum — because both identities read one offer's history. Merging
two identities that share one offer removes a duplicate *view* of one history.
It does not remove a history.

### The corroborating attributes the plan asks for are largely absent

Checked on all twelve identities:

- **MPN: absent on all twelve.**
- **`variant_group_id`: absent on all twelve.**
- **`brand`: "Soundcore" on all twelve** — and that field carries the
  *advertiser*, not the maker, as recorded in `read.ts`.

So "product model, brand and variant attributes" cannot corroborate anything
here. What is available instead is stronger: a shared offer row, and a title
that carries the variant.

### The titles carry the colour, and the SKU agrees with it

All six pairs have byte-identical titles **including the variant word**, and the
SKU distinguishes variants independently: `A3875Z11` is Matte Black and
`A3875Z31` is Gloss Blue, each paired with titles naming that same colour. The
two kinds of evidence agree rather than one covering for the other. This is the
case that would expose a title-only match and does not.

### What the evidence cannot supply

**There is no historical GTIN record.** Nothing in the schema logs that a
product once wore a different identifier. Every "historical GTIN" below is
reconstructed from the orphaned product row and its publication intervals — the
only surviving trace. If an orphan row were ever cleaned up, that history would
be gone and these dossiers could not be written.

That is the case for the alias registry, made by its absence.

---

## Class A — orphan never published, no URL ever retired

### Dossier 1 — A3875Z11, AeroFit 2 Pro Matte Black

| | |
|---|---|
| **Internal identities** | `gtin:00194644317744` (live) · `gtin:00194644274511` (orphan) |
| **GTINs / SKU** | one SKU `A3875Z11`; feed GTIN now `194644317744`; orphan preserves `194644274511` |
| **Model / brand / variant** | no MPN, no variant group; brand "Soundcore" (advertiser); variant **Matte Black**, in both titles |
| **Generation history** | live: eligible 45, 46, 47, 48, 49 · orphan: **never eligible in any retained generation** |
| **Canonical URLs** | live: `…-modes-194644317744` · orphan: **never published, no URL ever existed** |
| **Price / offer history** | one shared offer, **active**, 10999 USD, in_stock, snapshot 2026-12-29; 4 observations 2026-11-27 → 2026-12-03, range 10999–17999 |
| **Conflicting evidence** | **None found.** The orphan has no publication history to contradict |
| **Residual uncertainty** | The orphan row was created 2026-12-01, *after* the live row (2026-11-27), so the GTIN moved and returned before the orphan could be published. Why it never published is explained by eligibility, but the order of the moves is not recoverable without an alias log |

**Recommended mapping:** retire `…274511` into `…317744`. **No redirect** — the
orphan never had a public URL. The only action is removing a stale link row.

### Dossier 2 — A3875Z31, AeroFit 2 Pro Gloss Blue

| | |
|---|---|
| **Internal identities** | `gtin:00194644274542` (live) · `gtin:00194644317812` (orphan) |
| **GTINs / SKU** | one SKU `A3875Z31`; feed GTIN now `194644274542`; orphan preserves `194644317812` |
| **Model / brand / variant** | no MPN, no variant group; variant **Gloss Blue**, in both titles |
| **Generation history** | live: eligible 45–49, published interval **gen 20 → LIVE** · orphan: **never eligible** |
| **Canonical URLs** | live: `…-modes-194644274542` · orphan: **never published** |
| **Price / offer history** | one shared offer, **active**, 10999 USD, in_stock; 4 observations, range 10999–17999 |
| **Conflicting evidence** | **None found** |
| **Residual uncertainty** | Same as Dossier 1, mirrored: here the *live* identity is the older row |

**Recommended mapping:** retire `…317812` into `…274542`. **No redirect.**

> Note the pair of dossiers together: `A3875Z11` and `A3875Z31` are the two
> colourways of one model, each with its own pair. If a merge ever conflated
> them the catalogue would lose a real product. The SKUs and the titles both
> separate them, independently.

---

## Class B — both identities have been public; a URL is genuinely retired

### Dossier 3 — A3949062, soundcore P20i Light Blue

| | |
|---|---|
| **Internal identities** | `gtin:00194644035815` (live) · `gtin:00194644296049` (orphan, was public) |
| **GTINs / SKU** | one SKU `A3949062`; feed GTIN now `194644035815` |
| **Model / brand / variant** | no MPN, no variant group; variant **Light Blue**, in both titles |
| **Generation history** | `…296049` eligible 45, 48 · `…035815` eligible 46, 47, 49. Published intervals: `…035815` gen 46→47 and gen 49→LIVE; `…296049` gen 45→45 and gen 48→48 |
| **Canonical URLs** | live `…light-bl-194644035815` · retired `…light-bl-194644296049` — **this URL was public in generations 45 and 48 and answers 404 now** |
| **Price / offer history** | one shared offer, **active**, 2799 USD, in_stock; 4 observations 2026-11-27 → 2026-12-29, range 2372–3999 |
| **Conflicting evidence** | **None contradicting equivalence.** The conflict is in the feed's behaviour, not the evidence: it has reversed four times |
| **Residual uncertainty** | Which identity the feed will report next. The reversal pattern gives no reason to expect it has settled on `…035815` |

**Recommended mapping:** retire `…296049` into `…035815`, and **301 the retired
slug to the live one**. This is the pair where a redirect does real work.

### Dossier 4 — A3949052, soundcore P20i Pink

| | |
|---|---|
| **Internal identities** | `gtin:00194644035822` (live) · `gtin:00194644295936` (orphan, was public) |
| **GTINs / SKU** | one SKU `A3949052`; feed GTIN now `194644035822` |
| **Model / brand / variant** | no MPN, no variant group; variant **Pink**, in both titles |
| **Generation history** | `…035822` eligible 45, 46, 47, 49 and published **gen 15 → 47**, then 49 → LIVE · `…295936` eligible 48 only, published gen 48 → 48 |
| **Canonical URLs** | live `…big-bass-pink-194644035822` · retired `…big-bass-pink-194644295936` — **public in generation 48, 404 now** |
| **Price / offer history** | one shared offer, **active**, 2799 USD, in_stock; 4 observations, range 2372–3999 |
| **Conflicting evidence** | **None.** `…035822` has a 34-generation publication record (gen 15 onward); the orphan has one generation |
| **Residual uncertainty** | As Dossier 3. Lower: the live identity's record is far longer |

**Recommended mapping:** retire `…295936` into `…035822`, and **301 the retired
slug to the live one.**

---

## Class C — the product itself is withdrawn; there is no live target

### Dossier 5 — A17631A1, Anker SOLIX C1000 Gen 2

| | |
|---|---|
| **Internal identities** | `gtin:00194644251307` · `gtin:00194644318154` — **neither is live** |
| **GTINs / SKU** | one SKU `A17631A1`; last feed GTIN `194644251307` |
| **Model / brand / variant** | no MPN, no variant group; no category assigned; no variant word |
| **Generation history** | `…318154` eligible 45, 46, 47 (published 45→47) · `…251307` eligible 48 only (published 48→48), **withheld at 49 for `no_active_offer`** |
| **Canonical URLs** | both `…go-without-194644251307` and `…go-without-194644318154` are **retired and answer 404** |
| **Price / offer history** | one shared offer, **inactive since 2026-12-29**, was 79900 USD; 1 observation only, 2026-12-10 |
| **Conflicting evidence** | None about equivalence. The decisive fact is different: **the merchant stopped selling it** |
| **Residual uncertainty** | Whether it returns. The offer went inactive one day before this was read |

**Recommended mapping:** record the alias so the history survives, but **no
redirect** — there is no live product to send anyone to. Redirecting to a
different power station would be sending a customer to an unrelated product.
This is the rule the plan sets for the power banks, and it applies here.

### Dossier 6 — A3102016, soundcore 1 Black

| | |
|---|---|
| **Internal identities** | `gtin:00848061070804` · `gtin:00194644227364` — **neither has ever been published** |
| **GTINs / SKU** | one SKU `A3102016`; feed GTIN now `848061070804`. **The two GTINs have different GS1 company prefixes** (`0084806…` vs `0019464…`), not a digit change |
| **Model / brand / variant** | no MPN, no variant group; category `speaker`; variant **Black**, in both titles |
| **Generation history** | `…848061070804` withheld at 45, 46, 47, 48, 49, every time for `no_active_offer` · `…227364` has **no candidate rows at all** in the retained generations |
| **Canonical URLs** | **neither was ever published.** No URL to preserve, retire or redirect |
| **Price / offer history** | one shared offer, **inactive since 2026-12-11**, was 2799 USD; 2 observations 2026-11-27 → 2026-12-01 |
| **Conflicting evidence** | **The differing GS1 prefix is the one genuine conflict in these six.** A company-prefix change is consistent with a repackaged or relabelled product, which may not be the same physical item |
| **Residual uncertainty** | **The highest of the six.** The shared offer row is strong evidence, but a GS1 prefix change is exactly the case where "the merchant reused its SKU" and "it is the same product" can come apart |

**Recommended mapping:** record the alias as **ambiguous**, merge nothing, and
**no redirect**. Nothing public depends on this pair, so there is no cost to
leaving it unresolved — and it is the one pair where the evidence genuinely
does not settle the question.

---

## Summary of what is being asked

| # | SKU | Class | Merge | Redirect | Public impact today |
|---|---|---|---|---|---|
| 1 | A3875Z11 | A | yes | **no** | none, ever |
| 2 | A3875Z31 | A | yes | **no** | none, ever |
| 3 | A3949062 | B | yes | **301** | one URL 404 |
| 4 | A3949052 | B | yes | **301** | one URL 404 |
| 5 | A17631A1 | C | alias only | **no** | product withdrawn |
| 6 | A3102016 | C | **no** | **no** | none, ever |

Four merges, **two redirects**, one alias-only record, one left unresolved. Three
of the six have never had any public effect and two more have no live product to
redirect to — so the redirect surface of this whole exercise is two URLs.
